import { describe, expect, it, vi } from "vitest";
import {
  acquireStreamLease,
  hashStreamIpKey,
  releaseStreamLease,
  renewStreamLease,
} from "@/server/services/stream-lease";

const now = new Date("2026-09-30T03:00:00.000Z");
const connectionId = "4b6e0df4-a955-4de0-9dbc-62b727d4e297";

function database(options: { userCount?: number; ipCount?: number; renewCount?: number } = {}) {
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue([{ now }]),
    streamLease: {
      deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      count: vi.fn()
        .mockResolvedValueOnce(options.userCount ?? 0)
        .mockResolvedValueOnce(options.ipCount ?? 0),
      create: vi.fn().mockImplementation(async ({ data }) => data),
      updateMany: vi.fn().mockResolvedValue({ count: options.renewCount ?? 1 }),
    },
  };
  return {
    tx,
    client: {
      $transaction: vi.fn().mockImplementation(async (operation) => operation(tx)),
      streamLease: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    },
  };
}

describe("stream lease identity", () => {
  it("creates a deterministic keyed digest without retaining the network identity", () => {
    const first = hashStreamIpKey("198.51.100.40", "test-secret-with-sufficient-entropy");
    const replay = hashStreamIpKey("198.51.100.40", "test-secret-with-sufficient-entropy");
    expect(first).toBe(replay);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toContain("198.51.100.40");
  });
});

describe("stream lease lifecycle", () => {
  it("reclaims expired rows before counting and creates a database-clock lease under advisory locks", async () => {
    const { client, tx } = database();
    const lease = await acquireStreamLease({
      connectionId,
      userId: "user-1",
      sessionId: "session-1",
      ipKey: "a".repeat(64),
      scope: "engagement:v1",
      ttlMs: 30_000,
      maxPerUser: 2,
      maxPerIp: 5,
    }, client as never);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(tx.streamLease.deleteMany).toHaveBeenCalledWith({ where: { expiresAt: { lte: now } } });
    expect(tx.streamLease.create).toHaveBeenCalledWith({ data: {
      connectionId,
      userId: "user-1",
      sessionId: "session-1",
      ipKey: "a".repeat(64),
      scope: "engagement:v1",
      heartbeatAt: now,
      expiresAt: new Date(now.getTime() + 30_000),
    } });
    expect(lease.expiresAt).toEqual(new Date(now.getTime() + 30_000));
  });

  it.each([
    ["user", { userCount: 2, ipCount: 0 }],
    ["network", { userCount: 0, ipCount: 5 }],
  ])("rejects a saturated %s lease budget without creating a row", async (_label, counts) => {
    const { client, tx } = database(counts);
    await expect(acquireStreamLease({
      connectionId,
      userId: "user-1",
      sessionId: "session-1",
      ipKey: "b".repeat(64),
      scope: "engagement:v1",
      ttlMs: 30_000,
      maxPerUser: 2,
      maxPerIp: 5,
    }, client as never)).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED" });
    expect(tx.streamLease.create).not.toHaveBeenCalled();
  });

  it("renews only a live lease owned by the same user and persisted session", async () => {
    const { client, tx } = database();
    await expect(renewStreamLease({
      connectionId,
      userId: "user-1",
      sessionId: "session-1",
      ttlMs: 30_000,
    }, client as never)).resolves.toBe(true);
    expect(tx.streamLease.updateMany).toHaveBeenCalledWith({
      where: { connectionId, userId: "user-1", sessionId: "session-1", expiresAt: { gt: now } },
      data: { heartbeatAt: now, expiresAt: new Date(now.getTime() + 30_000) },
    });
  });

  it("reports an expired or stolen lease and releases idempotently by full ownership", async () => {
    const expired = database({ renewCount: 0 });
    await expect(renewStreamLease({ connectionId, userId: "user-1", sessionId: "session-1", ttlMs: 30_000 }, expired.client as never))
      .resolves.toBe(false);

    const releasing = database();
    await expect(releaseStreamLease({ connectionId, userId: "user-1", sessionId: "session-1" }, releasing.client as never))
      .resolves.toBeUndefined();
    expect(releasing.client.streamLease.deleteMany).toHaveBeenCalledWith({
      where: { connectionId, userId: "user-1", sessionId: "session-1" },
    });
  });
});
