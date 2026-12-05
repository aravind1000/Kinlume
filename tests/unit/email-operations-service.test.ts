import type { PrismaClient } from "@prisma/client";
import { getEmailOperationsHealth } from "@/server/services/email-operations-service";

const now = new Date("2026-09-30T12:00:00.000Z");

function databaseFixture(overrides: {
  jobGroups?: unknown[];
  dispatchGroups?: unknown[];
  dueJobs?: number;
  dueDispatches?: number;
  oldestJob?: object | null;
  oldestDispatch?: object | null;
  errorGroups?: unknown[];
  lease?: object | null;
  run?: object | null;
} = {}): PrismaClient {
  return {
    $queryRaw: vi.fn(async () => [{ now }]),
    emailJob: {
      groupBy: vi.fn(async () => overrides.jobGroups ?? [{ status: "QUEUED", _count: { _all: 2 } }]),
      count: vi.fn(async () => overrides.dueJobs ?? 2),
      findFirst: vi.fn(async () => overrides.oldestJob === undefined ? { availableAt: new Date("2026-09-30T11:55:00.000Z") } : overrides.oldestJob),
    },
    emailDispatch: {
      groupBy: vi.fn(async (input: { by: string[] }) => input.by.includes("lastErrorCode")
        ? overrides.errorGroups ?? []
        : overrides.dispatchGroups ?? [{ status: "PENDING", _count: { _all: 1 } }]),
      count: vi.fn(async () => overrides.dueDispatches ?? 1),
      findFirst: vi.fn(async () => overrides.oldestDispatch === undefined ? { nextAttemptAt: new Date("2026-09-30T11:55:00.000Z") } : overrides.oldestDispatch),
    },
    workerLease: {
      findUnique: vi.fn(async () => overrides.lease === undefined ? {
        holderId: null,
        fencingToken: 42n,
        heartbeatAt: null,
        expiresAt: null,
        internalSecret: "lease-secret",
      } : overrides.lease),
    },
    workerRun: {
      findUnique: vi.fn(async () => overrides.run === undefined ? {
        state: "SUCCEEDED",
        lastStartedAt: new Date("2026-09-30T11:54:00.000Z"),
        lastCompletedAt: new Date("2026-09-30T11:55:00.000Z"),
        lastHealthyCheckAt: new Date("2026-09-30T11:55:00.000Z"),
        lastHealthyApplyAt: new Date("2026-09-30T11:55:00.000Z"),
        lastInterruptedAt: null,
        lastErrorCode: null,
        lastHolderId: "holder-secret",
        lastSummary: { recipient: "private@example.com" },
      } : overrides.run),
    },
  } as unknown as PrismaClient;
}

describe("email operations health", () => {
  it("returns explicit aggregate counts and age SLAs without operational secrets", async () => {
    const health = await getEmailOperationsHealth(databaseFixture({
      jobGroups: [
        { status: "QUEUED", _count: { _all: 3 } },
        { status: "DEAD_LETTER", _count: { _all: 1 } },
      ],
      dispatchGroups: [
        { status: "PENDING", _count: { _all: 2 } },
        { status: "DEAD_LETTER", _count: { _all: 1 } },
      ],
      dueJobs: 3,
      dueDispatches: 2,
      oldestJob: { availableAt: new Date("2026-09-30T11:20:00.000Z"), encryptedPayload: "ciphertext" },
      oldestDispatch: { nextAttemptAt: new Date("2026-09-30T11:30:00.000Z"), encryptedMessage: "ciphertext" },
      errorGroups: [
        { lastErrorCode: "PROVIDER_TIMEOUT", _count: { _all: 2 } },
        { lastErrorCode: "private@example.com", _count: { _all: 3 } },
      ],
      run: {
        state: "FAILED",
        lastStartedAt: new Date("2026-09-30T11:20:00.000Z"),
        lastCompletedAt: new Date("2026-09-30T11:21:00.000Z"),
        lastHealthyCheckAt: new Date("2026-09-30T11:00:00.000Z"),
        lastHealthyApplyAt: new Date("2026-09-30T11:00:00.000Z"),
        lastInterruptedAt: null,
        lastErrorCode: "DATABASE_URL=private",
        lastSummary: { token: "secret" },
      },
    }));

    expect(health.healthy).toBe(false);
    expect(health.healthCodes).toEqual([
      "DEAD_LETTER_BACKLOG",
      "DUE_DISPATCH_AGE_SLA_EXCEEDED",
      "HEALTHY_RUN_SLA_EXCEEDED",
      "LAST_RUN_UNHEALTHY",
    ]);
    expect(health.queue).toEqual({
      jobs: {
        counts: { QUEUED: 3, DISPATCHED: 0, SENT: 0, SUPPRESSED: 0, SUPERSEDED: 0, DEAD_LETTER: 1 },
        due: 3,
        oldestDueAgeSeconds: 2_400,
      },
      dispatches: {
        counts: { PENDING: 2, SENT: 0, SUPPRESSED: 0, SUPERSEDED: 0, DEAD_LETTER: 1 },
        due: 2,
        oldestDueAgeSeconds: 1_800,
      },
      oldestDueAgeSeconds: 2_400,
      errorCodes: [
        { code: "OTHER", count: 3 },
        { code: "PROVIDER_TIMEOUT", count: 2 },
      ],
    });
    expect(health.worker.lastErrorCode).toBe("OTHER");
    expect(health.lease).toEqual({ active: false, heartbeatAt: null, expiresAt: null });
    const serialized = JSON.stringify(health);
    expect(serialized).not.toMatch(/ciphertext|holder-secret|lease-secret|private@example\.com|DATABASE_URL|token|fencing/i);
  });

  it("reports a recent successful run with a bounded due queue as healthy", async () => {
    const health = await getEmailOperationsHealth(databaseFixture());

    expect(health.healthy).toBe(true);
    expect(health.healthCodes).toEqual([]);
    expect(health.generatedAt).toEqual(now);
    expect(health.thresholds).toEqual({
      maximumDueDispatches: 1_000,
      maximumOldestDueAgeSeconds: 900,
      maximumHealthyRunAgeSeconds: 900,
    });
  });

  it("detects excessive due volume, stale running state, and a never-healthy worker", async () => {
    const stale = await getEmailOperationsHealth(databaseFixture({
      dueDispatches: 1_001,
      lease: {
        holderId: null,
        heartbeatAt: new Date("2026-09-30T11:59:00.000Z"),
        expiresAt: new Date("2026-09-30T12:01:00.000Z"),
      },
      run: {
        state: "RUNNING",
        lastStartedAt: new Date("2026-09-30T11:59:00.000Z"),
        lastCompletedAt: null,
        lastHealthyCheckAt: null,
        lastHealthyApplyAt: null,
        lastInterruptedAt: null,
        lastErrorCode: null,
      },
    }));

    expect(stale.healthCodes).toEqual([
      "DUE_DISPATCH_COUNT_SLA_EXCEEDED",
      "RUNNING_WITHOUT_ACTIVE_LEASE",
      "WORKER_NEVER_HEALTHY",
    ]);
  });
});
