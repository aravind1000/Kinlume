import { describe, expect, it } from "vitest";
import {
  acquireWorkerLease,
  createWorkerHolderId,
  releaseWorkerLease,
  renewWorkerLease,
} from "@/server/services/worker-lease";

const validHolder = "084528b4-75b8-4a70-863f-df6e8c8991ec";

function rejectingDatabase() {
  return {
    $queryRaw: async () => {
      throw new Error("database should not be called");
    },
  };
}

describe("worker lease input boundary", () => {
  it("creates an unguessable per-run UUID holder", () => {
    const first = createWorkerHolderId();
    const second = createWorkerHolderId();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second).not.toBe(first);
  });

  it.each([
    ["", validHolder, 1_000],
    [" invalid", validHolder, 1_000],
    ["billing/reconcile", validHolder, 1_000],
    ["billing-reconciliation", "stable-hostname", 1_000],
    ["billing-reconciliation", validHolder, 0],
    ["billing-reconciliation", validHolder, 86_400_001],
  ])("rejects malformed acquisition input before touching PostgreSQL", async (name, holderId, ttlMs) => {
    await expect(acquireWorkerLease(name, holderId, ttlMs, rejectingDatabase())).rejects.toThrow();
  });

  it("rejects malformed renewal and release identities before touching PostgreSQL", async () => {
    const lease = {
      name: "billing-reconciliation",
      holderId: validHolder,
      fencingToken: 0n,
      heartbeatAt: new Date(0),
      expiresAt: new Date(1),
    };
    await expect(renewWorkerLease(lease, 1_000, rejectingDatabase())).rejects.toThrow("fencing token");
    await expect(releaseWorkerLease(lease, rejectingDatabase())).rejects.toThrow("fencing token");
  });
});
