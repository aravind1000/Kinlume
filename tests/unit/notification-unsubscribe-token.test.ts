import { createHash } from "node:crypto";
import { EncryptJWT } from "jose";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ env: { AUTH_SECRET: "unsubscribe-test-secret-that-is-long-enough-for-production" } }));
vi.mock("@/lib/config/env", () => ({ getEnv: () => mocks.env }));

import {
  createNotificationUnsubscribeUrl,
  createNotificationUnsubscribeToken,
  readNotificationUnsubscribeToken,
} from "@/server/services/notification-unsubscribe-token";

const issuedAt = new Date("2026-09-30T00:00:00.000Z");

describe("notification unsubscribe tokens", () => {
  beforeEach(() => { mocks.env.AUTH_SECRET = "unsubscribe-test-secret-that-is-long-enough-for-production"; });

  it("round-trips an opaque global token bound to the preference revision", async () => {
    const token = await createNotificationUnsubscribeToken({
      userId: "user-1",
      scope: { kind: "GLOBAL" },
      revision: 7n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 3_600_000),
    });
    expect(token).not.toContain("user-1");
    expect(token).not.toContain("GLOBAL");
    await expect(readNotificationUnsubscribeToken(token, new Date(issuedAt.getTime() + 1_000))).resolves.toEqual({
      version: 1,
      userId: "user-1",
      scope: { kind: "GLOBAL" },
      revision: 7n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 3_600_000),
    });
  });

  it("round-trips a nonessential category token", async () => {
    const token = await createNotificationUnsubscribeToken({
      userId: "user-1",
      scope: { kind: "CATEGORY", category: "OPPORTUNITIES" },
      revision: 8n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    });
    await expect(readNotificationUnsubscribeToken(token, new Date(issuedAt.getTime() + 1_000))).resolves.toMatchObject({
      scope: { kind: "CATEGORY", category: "OPPORTUNITIES" },
      revision: 8n,
    });
  });

  it("places the opaque credential only in a same-origin URL fragment", () => {
    const url = createNotificationUnsubscribeUrl("https://app.nexion.example/base", "opaque.token-value");
    expect(url).toBe("https://app.nexion.example/notifications/unsubscribe#token=opaque.token-value");
    expect(url).not.toContain("?token=");
    expect(() => createNotificationUnsubscribeUrl("https://user:password@app.nexion.example", "token")).toThrow(/origin/i);
  });

  it.each(["SECURITY", "LEGAL"] as const)("never issues an unsubscribe token for %s", async (category) => {
    await expect(createNotificationUnsubscribeToken({
      userId: "user-1",
      scope: { kind: "CATEGORY", category },
      revision: 1n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    })).rejects.toThrow(/essential/i);
  });

  it("rejects tamper, expiry, future issuance, unsafe revision, and oversized input generically", async () => {
    const token = await createNotificationUnsubscribeToken({
      userId: "user-1",
      scope: { kind: "GLOBAL" },
      revision: 1n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    });
    const segments = token.split(".");
    segments[3] = `${segments[3]!.startsWith("a") ? "b" : "a"}${segments[3]!.slice(1)}`;
    await expect(readNotificationUnsubscribeToken(segments.join("."), new Date(issuedAt.getTime() + 1_000))).rejects.toMatchObject({ status: 400 });
    await expect(readNotificationUnsubscribeToken(token, new Date(issuedAt.getTime() + 60_001))).rejects.toMatchObject({ status: 400 });
    await expect(readNotificationUnsubscribeToken("x".repeat(2_049), issuedAt)).rejects.toMatchObject({ status: 400 });
    await expect(createNotificationUnsubscribeToken({
      userId: "user-1",
      scope: { kind: "GLOBAL" },
      revision: 0n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    })).rejects.toThrow("revision");
  });

  it("rejects a correctly encrypted credential that is not bound to the email channel", async () => {
    const key = createHash("sha256")
      .update("nexion:notification-unsubscribe:v1\0", "utf8")
      .update(mocks.env.AUTH_SECRET, "utf8")
      .digest();
    const token = await new EncryptJWT({
      v: 1,
      p: "email-unsubscribe",
      a: "notification-preferences",
      r: "2",
      k: "g",
    })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "nexion-notification-unsubscribe+jwt" })
      .setSubject("user-1")
      .setIssuedAt(Math.floor(issuedAt.getTime() / 1_000))
      .setExpirationTime(Math.floor(issuedAt.getTime() / 1_000) + 60)
      .encrypt(key);

    await expect(readNotificationUnsubscribeToken(token, new Date(issuedAt.getTime() + 1_000)))
      .rejects.toMatchObject({ status: 400 });
  });
});
