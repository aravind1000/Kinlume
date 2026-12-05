import { describe, expect, it } from "vitest";
import {
  ADMIN_ELEVATION_COOKIE,
  ADMIN_ELEVATION_MAX_AGE_SECONDS,
  assertElevationRecord,
  assertLockedElevationRecord,
  createElevationCookieOptions,
  elevationScopes,
  stableUserLockOrder,
} from "@/server/services/admin-elevation-service";

const now = new Date("2026-09-30T10:00:00.000Z");

function record(overrides: Record<string, unknown> = {}) {
  return {
    id: "elevation_1",
    sessionId: "session_1",
    userId: "admin_1",
    roleAtIssue: "ADMIN" as const,
    scopes: ["MODERATION_WRITE", "APPEAL_RESOLVE"] as const,
    issuedAt: new Date(now.getTime() - 60_000),
    expiresAt: new Date(now.getTime() + 60_000),
    revokedAt: null,
    ...overrides,
  };
}

describe("session-bound administrator elevation", () => {
  it("declares every launch-sensitive scope and a ten-minute maximum", () => {
    expect(elevationScopes).toEqual([
      "MODERATION_WRITE",
      "APPEAL_RESOLVE",
      "LAUNCH_ACCESS_WRITE",
      "DEAD_LETTER_RETRY",
      "ROLE_WRITE",
    ]);
    expect(ADMIN_ELEVATION_MAX_AGE_SECONDS).toBe(600);
    expect(ADMIN_ELEVATION_COOKIE).toBe("nexion_admin_step_up");
  });

  it("uses a host-only, HTTP-only, SameSite Strict cookie", () => {
    expect(createElevationCookieOptions("production")).toEqual({
      httpOnly: true,
      sameSite: "strict",
      secure: true,
      path: "/",
      maxAge: 600,
    });
    expect(createElevationCookieOptions("development")).toMatchObject({ secure: false });
    expect(createElevationCookieOptions("production")).not.toHaveProperty("domain");
  });

  it("orders and de-duplicates actor/target locks to prevent cross-admin deadlocks", () => {
    expect(stableUserLockOrder(["user-z", "user-a", "user-z"])).toEqual(["user-a", "user-z"]);
    expect(stableUserLockOrder(["user-a", "user-z"])).toEqual(stableUserLockOrder(["user-z", "user-a"]));
  });

  it("accepts only an active record bound to the exact session, user, role, and scope", () => {
    expect(() => assertElevationRecord(record(), {
      now,
      sessionId: "session_1",
      userId: "admin_1",
      role: "ADMIN",
      accountStatus: "ACTIVE",
      sessionExpiresAt: new Date(now.getTime() + 120_000),
      requiredScope: "MODERATION_WRITE",
    })).not.toThrow();
  });

  it.each([
    ["copied to another session", { sessionId: "session_2" }],
    ["copied to another user", { userId: "admin_2" }],
    ["used after role downgrade", { role: "MODERATOR" }],
    ["used after suspension", { accountStatus: "SUSPENDED" }],
    ["used after primary session expiry", { sessionExpiresAt: now }],
    ["used for a different scope", { requiredScope: "ROLE_WRITE" }],
  ])("rejects elevation %s", (_label, override) => {
    const context: Parameters<typeof assertElevationRecord>[1] = {
      now,
      sessionId: "session_1",
      userId: "admin_1",
      role: "ADMIN",
      accountStatus: "ACTIVE",
      sessionExpiresAt: new Date(now.getTime() + 120_000),
      requiredScope: "MODERATION_WRITE",
      ...override,
    } as Parameters<typeof assertElevationRecord>[1];
    expect(() => assertElevationRecord(record(), context)).toThrowError(expect.objectContaining({ code: "ADMIN_REAUTHENTICATION_REQUIRED" }));
  });

  it("rejects expiry at the exact boundary and revoked records with the same generic error", () => {
    for (const candidate of [record({ expiresAt: now }), record({ revokedAt: new Date(now.getTime() - 1) })]) {
      expect(() => assertElevationRecord(candidate, {
        now,
        sessionId: "session_1",
        userId: "admin_1",
        role: "ADMIN",
        accountStatus: "ACTIVE",
        sessionExpiresAt: new Date(now.getTime() + 120_000),
        requiredScope: "MODERATION_WRITE",
      })).toThrowError(expect.objectContaining({ code: "ADMIN_REAUTHENTICATION_REQUIRED" }));
    }
  });

  it("uses the locked database clock for the final expiry boundary", () => {
    expect(() => assertLockedElevationRecord({
      ...record({ expiresAt: new Date("2026-09-30T10:00:05.000Z") }),
      accountStatus: "ACTIVE",
      currentRole: "ADMIN",
      sessionExpiresAt: new Date("2026-09-30T10:00:06.000Z"),
      databaseNow: new Date("2026-09-30T10:00:05.000Z"),
    }, {
      tokenHash: "a".repeat(64),
      sessionId: "session_1",
      userId: "admin_1",
      role: "ADMIN",
      requiredScope: "MODERATION_WRITE",
    })).toThrowError(expect.objectContaining({ code: "ADMIN_REAUTHENTICATION_REQUIRED" }));
  });
});
