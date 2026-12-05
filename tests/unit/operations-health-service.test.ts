import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ transaction: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { $transaction: mocks.transaction } }));

import { RELEASE_SCHEMA_MANIFEST } from "@/lib/db/migration-manifest";
import { OPERATIONS_QUEUE_KINDS, OPERATIONS_WORKER_KINDS } from "@/lib/operations/contract";
import { getOperationsHealth } from "@/server/services/operations-health-service";

function queueRows() {
  return OPERATIONS_QUEUE_KINDS.map((kind) => ({ kind, pending: 3n, due: 2n, deadLetters: 1n, oldestDueAgeSeconds: 901 }));
}

function workerRows() {
  return OPERATIONS_WORKER_KINDS.map((kind) => ({ kind, state: "SUCCEEDED", lease: "NONE", healthyAgeSeconds: 61 }));
}

function ledger() {
  return RELEASE_SCHEMA_MANIFEST.migrations.map(({ name, sha256 }, index) => ({
    id: `row-${index}`, migrationName: name, checksum: sha256,
    startedAt: new Date("2026-09-30T00:00:00Z"), finishedAt: new Date("2026-09-30T00:00:01Z"),
    rolledBackAt: null, appliedStepsCount: 1,
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockReset();
  mocks.execute.mockResolvedValue(0);
  mocks.transaction.mockImplementation((run: (tx: unknown) => Promise<unknown>) => run({ $queryRaw: mocks.query, $executeRaw: mocks.execute }));
  mocks.query.mockResolvedValueOnce(queueRows()).mockResolvedValueOnce([{ retained: 10n, expired: 3n, oldestExpiredAgeSeconds: 86_401 }])
    .mockResolvedValueOnce(workerRows()).mockResolvedValueOnce(ledger());
});

describe("aggregate operations health", () => {
  it("uses one bounded transaction and emits fixed aggregates and age buckets", async () => {
    const result = await getOperationsHealth({ role: "ADMIN" });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 500, timeout: 3_000, isolationLevel: "RepeatableRead" });
    expect(mocks.execute.mock.calls.map(([strings]) => Array.from(strings as TemplateStringsArray).join("")).join(" ")).toContain("statement_timeout");
    expect(mocks.execute.mock.calls.map(([strings]) => Array.from(strings as TemplateStringsArray).join("")).join(" ")).toContain("READ ONLY");
    expect(result.readiness).toEqual({ database: "UP", migrations: "CURRENT", schema: "NOT_CHECKED" });
    expect(result.queues[0]).toEqual({ kind: "EMAIL_JOBS", pending: 3, due: 2, deadLetters: 1, oldestDueAge: "15M_TO_1H" });
    expect(result.events).toEqual({ retained: 10, expired: 3, oldestExpiredAge: "OVER_24H", deliveryLag: "NOT_MEASURED" });
    expect(result.workers).toHaveLength(6);
    expect(result.workers[0]).toEqual({ kind: "EMAIL_DELIVERY", state: "SUCCEEDED", lease: "NONE", lastHealthyAge: "UNDER_5M" });
  });

  it.each(["USER", "MODERATOR"] as const)("denies %s service callers before reading the database", async (role) => {
    await expect(getOperationsHealth({ role })).rejects.toMatchObject({ status: 403 });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("discards unexpected source fields including sentinel identifiers, payloads and provider errors", async () => {
    const secret = "sentinel-member@example.test/private/key?token=secret";
    mocks.query.mockReset();
    mocks.query.mockResolvedValueOnce(queueRows().map((row) => ({ ...row, id: secret, payload: { secret }, error: secret })))
      .mockResolvedValueOnce([{ retained: 0n, expired: 0n, oldestExpiredAgeSeconds: null, secret }])
      .mockResolvedValueOnce(workerRows().map((row) => ({ ...row, lastSummary: { secret }, lastErrorCode: secret, holderId: secret })))
      .mockResolvedValueOnce(ledger());
    const serialized = JSON.stringify(await getOperationsHealth({ role: "ADMIN" }));
    expect(serialized).not.toContain(secret);
    for (const forbidden of ["payload", "holderId", "lastErrorCode", "lastSummary", "providerId", "sourceId"]) expect(serialized).not.toContain(forbidden);
  });

  it("labels unavailable migration admission without claiming complete readiness", async () => {
    mocks.query.mockReset();
    mocks.query.mockResolvedValueOnce(queueRows()).mockResolvedValueOnce([{ retained: 0n, expired: 0n, oldestExpiredAgeSeconds: null }])
      .mockResolvedValueOnce(workerRows()).mockResolvedValueOnce([]);
    expect((await getOperationsHealth({ role: "ADMIN" })).readiness).toEqual({ database: "UP", migrations: "UNAVAILABLE", schema: "NOT_CHECKED" });
  });

  it.each([-1n, 9_007_199_254_740_992n, NaN, "sentinel"])("fails safely on an invalid aggregate value %s", async (value) => {
    mocks.query.mockReset().mockResolvedValueOnce([{ ...queueRows()[0], pending: value }, ...queueRows().slice(1)]);
    await expect(getOperationsHealth({ role: "ADMIN" })).rejects.toMatchObject({ status: 503, message: "Operations health is temporarily unavailable" });
  });

  it("rejects incomplete or unknown queue groups instead of silently showing zero", async () => {
    mocks.query.mockReset().mockResolvedValueOnce(queueRows().slice(1));
    await expect(getOperationsHealth({ role: "ADMIN" })).rejects.toMatchObject({ status: 503 });
  });

  it("does not leak a database/provider exception into the surfaced error", async () => {
    mocks.transaction.mockRejectedValueOnce(new Error("postgresql://secret:password@database/private sentinel-provider-response"));
    const error: unknown = await getOperationsHealth({ role: "ADMIN" }).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ status: 503, message: "Operations health is temporarily unavailable" });
    expect(error).not.toHaveProperty("cause");
    expect(String(error)).not.toContain("secret");
  });
});
