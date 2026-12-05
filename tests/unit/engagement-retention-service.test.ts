import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    engagementEvent: { findMany: vi.fn(), deleteMany: vi.fn() },
    emailJob: { findMany: vi.fn(), updateMany: vi.fn() },
    emailDispatch: { findMany: vi.fn(), updateMany: vi.fn() },
    ephemeralSignal: { findMany: vi.fn(), deleteMany: vi.fn() },
  };
  return {
    tx,
    transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  };
});

vi.mock("@/lib/db/prisma", () => ({ prisma: { $transaction: mocks.transaction } }));

import { cleanupExpiredEngagementData } from "@/server/services/engagement-retention-service";

describe("durable engagement retention cleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tx.engagementEvent.findMany.mockResolvedValue([{ sequence: 2n }, { sequence: 3n }]);
    mocks.tx.engagementEvent.deleteMany.mockResolvedValue({ count: 2 });
    mocks.tx.emailJob.findMany.mockResolvedValue([{ id: "job-1" }]);
    mocks.tx.emailJob.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.emailDispatch.findMany.mockResolvedValue([{ id: "dispatch-1" }]);
    mocks.tx.emailDispatch.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.ephemeralSignal.findMany.mockResolvedValue([{ sequence: 7n }, { sequence: 8n }]);
    mocks.tx.ephemeralSignal.deleteMany.mockResolvedValue({ count: 2 });
  });

  it("deletes expired events and erases only expired terminal ciphertext in bounded batches", async () => {
    const now = new Date("2026-10-01T12:00:00.000Z");
    const result = await cleanupExpiredEngagementData({ now, batchSize: 250 });

    expect(mocks.tx.engagementEvent.findMany).toHaveBeenCalledWith({
      where: { expiresAt: { lte: now } },
      orderBy: { sequence: "asc" },
      take: 250,
      select: { sequence: true },
    });
    expect(mocks.tx.engagementEvent.deleteMany).toHaveBeenCalledWith({ where: { sequence: { in: [2n, 3n] } } });
    expect(mocks.tx.ephemeralSignal.findMany).toHaveBeenCalledWith({
      where: { expiresAt: { lte: now } },
      orderBy: { sequence: "asc" },
      take: 250,
      select: { sequence: true },
    });
    expect(mocks.tx.ephemeralSignal.deleteMany).toHaveBeenCalledWith({
      where: { sequence: { in: [7n, 8n] } },
    });
    expect(mocks.tx.emailJob.findMany).toHaveBeenCalledWith({
      where: {
        status: { in: ["SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"] },
        sensitiveDataExpiresAt: { lte: now },
      },
      orderBy: [{ sensitiveDataExpiresAt: "asc" }, { id: "asc" }],
      take: 250,
      select: { id: true },
    });
    expect(mocks.tx.emailJob.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["job-1"] }, status: { in: ["SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"] } },
      data: { encryptedPayload: null, nonce: null, authTag: null, sensitiveDataExpiresAt: null },
    });
    expect(mocks.tx.emailDispatch.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["dispatch-1"] }, status: { in: ["SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"] } },
      data: { encryptedMessage: null, nonce: null, authTag: null, sensitiveDataExpiresAt: null },
    });
    expect(result).toEqual({
      engagementEventsDeleted: 2,
      ephemeralSignalsDeleted: 2,
      emailJobsErased: 1,
      emailDispatchesErased: 1,
    });
  });

  it("rejects unbounded or invalid cleanup requests", async () => {
    await expect(cleanupExpiredEngagementData({ batchSize: 0 })).rejects.toThrow(/batch/i);
    await expect(cleanupExpiredEngagementData({ batchSize: 1_001 })).rejects.toThrow(/batch/i);
    await expect(cleanupExpiredEngagementData({ now: new Date("invalid") })).rejects.toThrow(/date/i);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
