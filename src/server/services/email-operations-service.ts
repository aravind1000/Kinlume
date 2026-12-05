import type { PrismaClient } from "@prisma/client";

const MAXIMUM_DUE_DISPATCHES = 1_000;
const MAXIMUM_OLDEST_DUE_AGE_SECONDS = 15 * 60;
const MAXIMUM_HEALTHY_RUN_AGE_SECONDS = 15 * 60;
const WORKER_NAME = "email-delivery";

const emailJobStatuses = ["QUEUED", "DISPATCHED", "SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"] as const;
const emailDispatchStatuses = ["PENDING", "SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"] as const;
const workerRunStates = new Set(["IDLE", "RUNNING", "SUCCEEDED", "FAILED", "INTERRUPTED"]);

type EmailJobStatusName = (typeof emailJobStatuses)[number];
type EmailDispatchStatusName = (typeof emailDispatchStatuses)[number];
type WorkerStateName = "IDLE" | "RUNNING" | "SUCCEEDED" | "FAILED" | "INTERRUPTED";
type CountGroup = Readonly<{ status: string; _count: Readonly<{ _all: number }> }>;
type ErrorGroup = Readonly<{ lastErrorCode: string | null; _count: Readonly<{ _all: number }> }>;

export type EmailOperationsHealth = Readonly<{
  generatedAt: Date;
  healthy: boolean;
  healthCodes: readonly string[];
  thresholds: Readonly<{
    maximumDueDispatches: number;
    maximumOldestDueAgeSeconds: number;
    maximumHealthyRunAgeSeconds: number;
  }>;
  queue: Readonly<{
    jobs: Readonly<{
      counts: Readonly<Record<EmailJobStatusName, number>>;
      due: number;
      oldestDueAgeSeconds: number | null;
    }>;
    dispatches: Readonly<{
      counts: Readonly<Record<EmailDispatchStatusName, number>>;
      due: number;
      oldestDueAgeSeconds: number | null;
    }>;
    oldestDueAgeSeconds: number | null;
    errorCodes: readonly Readonly<{ code: string; count: number }>[];
  }>;
  lease: Readonly<{
    active: boolean;
    heartbeatAt: Date | null;
    expiresAt: Date | null;
  }>;
  worker: Readonly<{
    state: WorkerStateName;
    lastStartedAt: Date | null;
    lastCompletedAt: Date | null;
    lastHealthyCheckAt: Date | null;
    lastHealthyApplyAt: Date | null;
    lastInterruptedAt: Date | null;
    lastErrorCode: string | null;
  }>;
}>;

function safeCount(value: unknown): number {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
}

function countRecord<TStatus extends string>(statuses: readonly TStatus[], groups: readonly CountGroup[]): Record<TStatus, number> {
  const result = Object.fromEntries(statuses.map((status) => [status, 0])) as Record<TStatus, number>;
  const knownStatuses = new Set<string>(statuses);
  for (const group of groups) {
    if (knownStatuses.has(group.status)) result[group.status as TStatus] = safeCount(group._count._all);
  }
  return result;
}

function safeErrorCode(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return /^[A-Z][A-Z0-9_]{0,99}$/.test(value) ? value : "OTHER";
}

function errorCodeCounts(groups: readonly ErrorGroup[]): readonly Readonly<{ code: string; count: number }>[] {
  const totals = new Map<string, number>();
  for (const group of groups) {
    const code = safeErrorCode(group.lastErrorCode);
    if (!code) continue;
    totals.set(code, (totals.get(code) ?? 0) + safeCount(group._count._all));
  }
  return [...totals]
    .map(([code, count]) => ({ code, count }))
    .sort((left, right) => right.count - left.count || left.code.localeCompare(right.code));
}

function ageSeconds(now: Date, instant: Date | null | undefined): number | null {
  if (!(instant instanceof Date) || !Number.isFinite(instant.getTime())) return null;
  return Math.max(0, Math.floor((now.getTime() - instant.getTime()) / 1_000));
}

function maximumNullable(left: number | null, right: number | null): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return Math.max(left, right);
}

function safeWorkerState(value: string | undefined): WorkerStateName {
  return value && workerRunStates.has(value) ? value as WorkerStateName : "IDLE";
}

export async function getEmailOperationsHealth(providedDatabase?: PrismaClient): Promise<EmailOperationsHealth> {
  const database = providedDatabase ?? (await import("@/lib/db/prisma")).prisma;
  const [clock] = await database.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  if (!(clock?.now instanceof Date) || !Number.isFinite(clock.now.getTime())) {
    throw new Error("Database clock was unavailable");
  }
  const now = clock.now;

  const [
    rawJobGroups,
    rawDispatchGroups,
    dueJobs,
    dueDispatches,
    oldestJob,
    oldestDispatch,
    rawErrorGroups,
    leaseRow,
    runRow,
  ] = await Promise.all([
    database.emailJob.groupBy({ by: ["status"], _count: { _all: true }, orderBy: { status: "asc" } }),
    database.emailDispatch.groupBy({ by: ["status"], _count: { _all: true }, orderBy: { status: "asc" } }),
    database.emailJob.count({ where: { status: "QUEUED", availableAt: { lte: now } } }),
    database.emailDispatch.count({ where: { status: "PENDING", nextAttemptAt: { lte: now } } }),
    database.emailJob.findFirst({
      where: { status: "QUEUED", availableAt: { lte: now } },
      orderBy: [{ availableAt: "asc" }, { id: "asc" }],
      select: { availableAt: true },
    }),
    database.emailDispatch.findFirst({
      where: { status: "PENDING", nextAttemptAt: { lte: now } },
      orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
      select: { nextAttemptAt: true },
    }),
    database.emailDispatch.groupBy({
      by: ["lastErrorCode"],
      where: { lastErrorCode: { not: null } },
      _count: { _all: true },
      orderBy: { lastErrorCode: "asc" },
    }),
    database.workerLease.findUnique({
      where: { name: WORKER_NAME },
      select: { holderId: true, heartbeatAt: true, expiresAt: true },
    }),
    database.workerRun.findUnique({
      where: { name: WORKER_NAME },
      select: {
        state: true,
        lastStartedAt: true,
        lastCompletedAt: true,
        lastHealthyCheckAt: true,
        lastHealthyApplyAt: true,
        lastInterruptedAt: true,
        lastErrorCode: true,
      },
    }),
  ]);

  const jobCounts = countRecord(emailJobStatuses, rawJobGroups as readonly CountGroup[]);
  const dispatchCounts = countRecord(emailDispatchStatuses, rawDispatchGroups as readonly CountGroup[]);
  const oldestJobAge = ageSeconds(now, oldestJob?.availableAt);
  const oldestDispatchAge = ageSeconds(now, oldestDispatch?.nextAttemptAt);
  const oldestDueAge = maximumNullable(oldestJobAge, oldestDispatchAge);
  const leaseActive = Boolean(leaseRow?.holderId && leaseRow.expiresAt && leaseRow.expiresAt.getTime() > now.getTime());
  const workerState = safeWorkerState(runRow?.state);
  const healthyRunAge = ageSeconds(now, runRow?.lastHealthyCheckAt);
  const healthCodes = new Set<string>();

  if (jobCounts.DEAD_LETTER > 0 || dispatchCounts.DEAD_LETTER > 0) healthCodes.add("DEAD_LETTER_BACKLOG");
  if (safeCount(dueDispatches) > MAXIMUM_DUE_DISPATCHES) healthCodes.add("DUE_DISPATCH_COUNT_SLA_EXCEEDED");
  if (oldestDueAge !== null && oldestDueAge > MAXIMUM_OLDEST_DUE_AGE_SECONDS) healthCodes.add("DUE_DISPATCH_AGE_SLA_EXCEEDED");
  if (!runRow?.lastHealthyCheckAt) healthCodes.add("WORKER_NEVER_HEALTHY");
  else if (healthyRunAge !== null && healthyRunAge > MAXIMUM_HEALTHY_RUN_AGE_SECONDS) healthCodes.add("HEALTHY_RUN_SLA_EXCEEDED");
  if (workerState === "FAILED" || workerState === "INTERRUPTED") healthCodes.add("LAST_RUN_UNHEALTHY");
  if (workerState === "RUNNING" && !leaseActive) healthCodes.add("RUNNING_WITHOUT_ACTIVE_LEASE");

  const sortedHealthCodes = [...healthCodes].sort();
  return {
    generatedAt: now,
    healthy: sortedHealthCodes.length === 0,
    healthCodes: sortedHealthCodes,
    thresholds: {
      maximumDueDispatches: MAXIMUM_DUE_DISPATCHES,
      maximumOldestDueAgeSeconds: MAXIMUM_OLDEST_DUE_AGE_SECONDS,
      maximumHealthyRunAgeSeconds: MAXIMUM_HEALTHY_RUN_AGE_SECONDS,
    },
    queue: {
      jobs: { counts: jobCounts, due: safeCount(dueJobs), oldestDueAgeSeconds: oldestJobAge },
      dispatches: { counts: dispatchCounts, due: safeCount(dueDispatches), oldestDueAgeSeconds: oldestDispatchAge },
      oldestDueAgeSeconds: oldestDueAge,
      errorCodes: errorCodeCounts(rawErrorGroups as readonly ErrorGroup[]),
    },
    lease: {
      active: leaseActive,
      heartbeatAt: leaseRow?.heartbeatAt ?? null,
      expiresAt: leaseRow?.expiresAt ?? null,
    },
    worker: {
      state: workerState,
      lastStartedAt: runRow?.lastStartedAt ?? null,
      lastCompletedAt: runRow?.lastCompletedAt ?? null,
      lastHealthyCheckAt: runRow?.lastHealthyCheckAt ?? null,
      lastHealthyApplyAt: runRow?.lastHealthyApplyAt ?? null,
      lastInterruptedAt: runRow?.lastInterruptedAt ?? null,
      lastErrorCode: safeErrorCode(runRow?.lastErrorCode),
    },
  };
}
