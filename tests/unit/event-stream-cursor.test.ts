import { beforeEach, describe, expect, it, vi } from "vitest";
import { compactDecrypt, decodeProtectedHeader } from "jose";

const mocks = vi.hoisted(() => ({
  env: {
    AUTH_SECRET: "event-stream-test-secret-that-is-long-enough-for-production",
  },
}));

vi.mock("@/lib/config/env", () => ({ getEnv: () => mocks.env }));

import {
  createEventStreamCursor,
  readEventStreamCursor,
} from "@/server/services/event-stream-cursor";

const issuedAt = new Date("2026-09-30T00:00:00.000Z");

describe("event stream cursors", () => {
  beforeEach(() => {
    mocks.env.AUTH_SECRET = "event-stream-test-secret-that-is-long-enough-for-production";
  });

  it("round-trips a versioned encrypted cursor bound to user and scope", async () => {
    const cursor = await createEventStreamCursor({
      userId: "user-1",
      scope: "engagement",
      sequence: 42n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    });

    const segments = cursor.split(".");
    expect(segments).toHaveLength(5);
    expect(decodeProtectedHeader(cursor)).toEqual({
      alg: "dir",
      enc: "A256GCM",
      typ: "nexion-event-stream-cursor+jwt",
    });
    expect(segments[1]).toBe("");
    expect(Buffer.from(segments[2]!, "base64url")).toHaveLength(12);
    expect(Buffer.from(segments[3]!, "base64url").length).toBeGreaterThan(0);
    expect(Buffer.from(segments[4]!, "base64url")).toHaveLength(16);
    await expect(readEventStreamCursor(cursor, {
      userId: "user-1",
      scope: "engagement",
      now: new Date(issuedAt.getTime() + 30_000),
      highWaterSequence: 42n,
    })).resolves.toEqual({
      version: 1,
      userId: "user-1",
      scope: "engagement",
      sequence: 42n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    });
  });

  it("refuses decryption without the issuing server's key", async () => {
    const cursor = await createEventStreamCursor({
      userId: "user-1",
      scope: "engagement",
      sequence: 42n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    });
    await expect(compactDecrypt(cursor, new Uint8Array(32))).rejects.toMatchObject({
      code: "ERR_JWE_DECRYPTION_FAILED",
    });

    mocks.env.AUTH_SECRET = "different-event-stream-test-secret-that-is-long-enough";
    await expect(readEventStreamCursor(cursor, {
      userId: "user-1",
      scope: "engagement",
      now: new Date(issuedAt.getTime() + 30_000),
      highWaterSequence: 42n,
    })).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
  });

  it.each([
    ["wrong user", { userId: "user-2", scope: "engagement" }],
    ["wrong scope", { userId: "user-1", scope: "conversation:private" }],
  ])("rejects a cursor bound to the %s", async (_label, binding) => {
    const cursor = await createEventStreamCursor({
      userId: "user-1",
      scope: "engagement",
      sequence: 3n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    });

    await expect(readEventStreamCursor(cursor, {
      ...binding,
      now: new Date(issuedAt.getTime() + 1_000),
      highWaterSequence: 3n,
    })).rejects.toMatchObject({ status: 400, code: "BAD_REQUEST" });
  });

  it("rejects tampered, malformed, expired, future-issued, and future-sequence cursors", async () => {
    const cursor = await createEventStreamCursor({
      userId: "user-1",
      scope: "engagement",
      sequence: 9n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    });
    const now = new Date(issuedAt.getTime() + 30_000);
    const common = { userId: "user-1", scope: "engagement", now, highWaterSequence: 9n };

    const segments = cursor.split(".");
    segments[3] = `${segments[3]!.startsWith("a") ? "b" : "a"}${segments[3]!.slice(1)}`;
    await expect(readEventStreamCursor(segments.join("."), common)).rejects.toMatchObject({ status: 400 });
    await expect(readEventStreamCursor("not-a-compact-jwe", common)).rejects.toMatchObject({ status: 400 });
    await expect(readEventStreamCursor(cursor, { ...common, now: new Date(issuedAt.getTime() + 60_001) })).rejects.toMatchObject({ status: 400 });

    const futureIssued = await createEventStreamCursor({
      userId: "user-1",
      scope: "engagement",
      sequence: 9n,
      issuedAt: new Date(now.getTime() + 31_000),
      expiresAt: new Date(now.getTime() + 91_000),
    });
    await expect(readEventStreamCursor(futureIssued, common)).rejects.toMatchObject({ status: 400 });
    await expect(readEventStreamCursor(cursor, { ...common, highWaterSequence: 8n })).rejects.toMatchObject({ status: 400 });
  });

  it("rejects unsafe creation inputs and oversized tokens", async () => {
    await expect(createEventStreamCursor({
      userId: "user-1",
      scope: "engagement",
      sequence: -1n,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    })).rejects.toThrow("sequence");

    await expect(createEventStreamCursor({
      userId: "user-1",
      scope: "engagement",
      sequence: 1n,
      issuedAt,
      expiresAt: issuedAt,
    })).rejects.toThrow("expiry");

    await expect(readEventStreamCursor("x".repeat(2_049), {
      userId: "user-1",
      scope: "engagement",
      now: issuedAt,
      highWaterSequence: 1n,
    })).rejects.toMatchObject({ status: 400 });
  });
});
