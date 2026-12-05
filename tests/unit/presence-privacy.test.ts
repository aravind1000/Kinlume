import { describe, expect, it, vi } from "vitest";
import { getPresenceSnapshot, heartbeatPresence } from "@/server/services/presence-service";

const now = new Date("2026-09-30T08:00:00.000Z");

function database(records: unknown[] = []) {
  const transaction = {
    $queryRaw: vi.fn().mockResolvedValue([{ now }]),
    presenceState: { upsert: vi.fn().mockResolvedValue({}) },
    contentRestriction: { findMany: vi.fn().mockResolvedValue([]) },
    user: {
      findFirst: vi.fn().mockResolvedValue({ id: "viewer_1", profile: { id: "profile-viewer" } }),
      findMany: vi.fn().mockResolvedValue(records),
    },
  };
  return {
    transaction,
    database: {
      $transaction: vi.fn(async (operation: (tx: typeof transaction) => Promise<unknown>) => operation(transaction)),
    },
  };
}

function target(overrides: Record<string, unknown>) {
  return {
    id: "peer-public",
    profile: { id: "profile-peer" },
    discoverable: true,
    discoveryMode: "VISIBLE",
    preference: { presenceVisibility: "EVERYONE", defaultProfileVisibility: "PUBLIC" },
    connectionsAsA: [],
    connectionsAsB: [],
    ...overrides,
  };
}

describe("privacy-aware presence", () => {
  it("renews one user-wide heartbeat from database time for exactly sixty seconds", async () => {
    const fixture = database();
    await expect(heartbeatPresence("member_1", fixture.database as never)).resolves.toEqual({
      online: true,
      expiresInSeconds: 60,
    });

    expect(fixture.transaction.presenceState.upsert).toHaveBeenCalledWith({
      where: { userId: "member_1" },
      create: {
        userId: "member_1",
        heartbeatAt: now,
        expiresAt: new Date("2026-09-30T08:01:00.000Z"),
        updatedAt: now,
      },
      update: {
        heartbeatAt: now,
        expiresAt: new Date("2026-09-30T08:01:00.000Z"),
        updatedAt: now,
      },
    });
  });

  it("does not renew presence after the account becomes ineligible", async () => {
    const fixture = database();
    fixture.transaction.user.findFirst.mockResolvedValue(null);
    await expect(heartbeatPresence("member_1", fixture.database as never))
      .rejects.toMatchObject({ status: 401, code: "UNAUTHENTICATED" });
    expect(fixture.transaction.presenceState.upsert).not.toHaveBeenCalled();
  });

  it("returns only coarse online IDs authorized by EVERYONE or an active connection", async () => {
    const fixture = database([
      target({ id: "peer-public" }),
      target({
        id: "peer-connection",
        discoverable: false,
        discoveryMode: "HIDDEN",
        preference: { presenceVisibility: "CONNECTIONS", defaultProfileVisibility: "PRIVATE" },
        connectionsAsA: [{ id: "connection-1" }],
      }),
      target({ id: "peer-private", preference: { presenceVisibility: "NOBODY", defaultProfileVisibility: "PUBLIC" } }),
      target({ id: "peer-not-public", preference: { presenceVisibility: "EVERYONE", defaultProfileVisibility: "MATCHING_ONLY" } }),
      target({ id: "peer-not-connected", preference: { presenceVisibility: "CONNECTIONS", defaultProfileVisibility: "PUBLIC" } }),
    ]);

    const result = await getPresenceSnapshot("viewer_1", [
      "peer-public",
      "peer-connection",
      "peer-private",
      "peer-not-public",
      "peer-not-connected",
    ], fixture.database as never);

    expect(result).toEqual({ onlineUserIds: ["peer-connection", "peer-public"] });
    expect(Object.keys(result)).toEqual(["onlineUserIds"]);
  });

  it("pushes active-account, staleness, block, and bidirectional unsafe-report checks into the bounded query", async () => {
    const fixture = database([]);
    await getPresenceSnapshot("viewer_1", ["peer_1"], fixture.database as never);

    expect(fixture.transaction.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: { in: ["peer_1"] },
        status: "ACTIVE",
        emailVerifiedAt: { not: null },
        onboardingCompleted: true,
        presenceState: { is: { expiresAt: { gt: now } } },
        initiatedBlocks: { none: { blockedId: "viewer_1" } },
        receivedBlocks: { none: { blockerId: "viewer_1" } },
        submittedReports: { none: expect.objectContaining({ reportedUserId: "viewer_1" }) },
        receivedReports: { none: expect.objectContaining({ reporterId: "viewer_1" }) },
      }),
    }));
  });

  it("fails closed when the viewer account is no longer currently eligible", async () => {
    const fixture = database([target({ id: "peer-public" })]);
    fixture.transaction.user.findFirst.mockResolvedValue(null);
    await expect(getPresenceSnapshot("viewer_1", ["peer-public"], fixture.database as never))
      .resolves.toEqual({ onlineUserIds: [] });
    expect(fixture.transaction.user.findMany).not.toHaveBeenCalled();
    expect(fixture.transaction.user.findFirst).toHaveBeenCalledWith({
      where: {
        id: "viewer_1",
        status: "ACTIVE",
        emailVerifiedAt: { not: null },
        adultEligibilityConfirmedAt: { not: null },
        onboardingCompleted: true,
      },
      select: { id: true, profile: { select: { id: true } } },
    });
  });

  it.each(["USER", "PROFILE"] as const)("does not expose a still-online member after an active %s removal", async (subjectType) => {
    const fixture = database([target({ id: "peer-public" })]);
    fixture.transaction.contentRestriction.findMany.mockResolvedValue([{ subjectType, subjectId: subjectType === "USER" ? "peer-public" : "profile-peer" }]);
    await expect(getPresenceSnapshot("viewer_1", ["peer-public"], fixture.database as never)).resolves.toEqual({ onlineUserIds: [] });
    expect(fixture.transaction.contentRestriction.findMany).toHaveBeenCalledWith({
      where: { active: true, OR: [{ subjectType: "USER", subjectId: { in: ["viewer_1", "peer-public"] } }, { subjectType: "PROFILE", subjectId: { in: ["profile-viewer", "profile-peer"] } }] },
      select: { subjectType: true, subjectId: true },
    });
  });

  it("does not expose another member to a currently removed viewer", async () => {
    const fixture = database([target({ id: "peer-public" })]);
    fixture.transaction.contentRestriction.findMany.mockResolvedValue([{ subjectType: "USER", subjectId: "viewer_1" }]);
    await expect(getPresenceSnapshot("viewer_1", ["peer-public"], fixture.database as never)).resolves.toEqual({ onlineUserIds: [] });
  });

  it("rejects duplicate, invalid, and oversized target batches before touching PostgreSQL", async () => {
    const fixture = database([]);
    await expect(getPresenceSnapshot("viewer_1", ["peer_1", "peer_1"], fixture.database as never))
      .rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
    await expect(getPresenceSnapshot("viewer_1", [" bad"], fixture.database as never))
      .rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
    await expect(getPresenceSnapshot("viewer_1", Array.from({ length: 51 }, (_, index) => `peer_${index}`), fixture.database as never))
      .rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
    expect(fixture.database.$transaction).not.toHaveBeenCalled();
  });
});
