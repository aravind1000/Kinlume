import type { PrismaClient } from "@prisma/client";

const WORKER_NAME = "billing-reconciliation";
const MAXIMUM_DUE_RECORDS = 1_000;
const MAXIMUM_OLDEST_DUE_AGE_SECONDS = 15 * 60;
const MAXIMUM_HEALTHY_RUN_AGE_SECONDS = 15 * 60;
const realPaymentProviders = ["stripe-compatible", "razorpay"];
const checkoutStatuses = ["RESERVED", "OPEN", "COMPLETED", "EXPIRED", "RECONCILED", "FAILED", "QUARANTINED"] as const;
const webhookStatuses = ["PENDING", "APPLIED", "IGNORED", "QUARANTINED", "FAILED"] as const;
const workerStates = new Set(["IDLE", "RUNNING", "SUCCEEDED", "FAILED", "INTERRUPTED"]);

type CountGroup = Readonly<{ status: string; _count: Readonly<{ _all: number }> }>;
type ErrorGroup = Readonly<{ lastErrorCode?: string | null; reconciliationErrorCode?: string | null; _count: Readonly<{ _all: number }> }>;

function safeCount(value: unknown): number {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
}

function countRecord<T extends string>(statuses: readonly T[], groups: readonly CountGroup[]): Record<T, number> {
  const result = Object.fromEntries(statuses.map((status) => [status, 0])) as Record<T, number>;
  const known = new Set<string>(statuses);
  for (const group of groups) if (known.has(group.status)) result[group.status as T] = safeCount(group._count._all);
  return result;
}

function safeErrorCode(value: string | null | undefined): string | null {
  if (!value) return null;
  return /^[A-Z][A-Z0-9_]{0,99}$/.test(value) ? value : "OTHER";
}

function aggregateErrors(groups: readonly ErrorGroup[][]): Array<{ code: string; count: number }> {
  const totals = new Map<string, number>();
  for (const group of groups.flat()) {
    const code = safeErrorCode(group.lastErrorCode ?? group.reconciliationErrorCode);
    if (code) totals.set(code, (totals.get(code) ?? 0) + safeCount(group._count._all));
  }
  return [...totals].map(([code, count]) => ({ code, count })).sort((left, right) => right.count - left.count || left.code.localeCompare(right.code));
}

function ageSeconds(now: Date, instant: Date | null | undefined): number | null {
  if (!(instant instanceof Date) || !Number.isFinite(instant.getTime())) return null;
  return Math.max(0, Math.floor((now.getTime() - instant.getTime()) / 1_000));
}

export async function getBillingOperationsHealth(providedDatabase?: PrismaClient) {
  const database = providedDatabase ?? (await import("@/lib/db/prisma")).prisma;
  const [clock] = await database.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  if (!(clock?.now instanceof Date) || !Number.isFinite(clock.now.getTime())) throw new Error("Database clock was unavailable");
  const now = clock.now;
  const [
    rawCheckoutGroups,
    rawWebhookGroups,
    dueCheckouts,
    dueWebhooks,
    dueSubscriptions,
    oldestCheckout,
    oldestWebhook,
    oldestSubscription,
    checkoutErrors,
    webhookErrors,
    subscriptionErrors,
    lease,
    run,
  ] = await Promise.all([
    database.billingCheckoutAttempt.groupBy({ by: ["status"], _count: { _all: true }, orderBy: { status: "asc" } }),
    database.paymentWebhookReceipt.groupBy({ by: ["status"], _count: { _all: true }, orderBy: { status: "asc" } }),
    database.billingCheckoutAttempt.count({ where: { status: { in: ["RESERVED", "OPEN", "COMPLETED", "FAILED"] }, nextCheckAt: { lte: now } } }),
    database.paymentWebhookReceipt.count({ where: { status: { in: ["PENDING", "FAILED"] }, nextReconcileAt: { lte: now } } }),
    database.subscription.count({ where: { provider: { in: realPaymentProviders }, providerSubscriptionId: { not: null }, nextReconcileAt: { lte: now } } }),
    database.billingCheckoutAttempt.findFirst({ where: { status: { in: ["RESERVED", "OPEN", "COMPLETED", "FAILED"] }, nextCheckAt: { lte: now } }, orderBy: [{ nextCheckAt: "asc" }, { id: "asc" }], select: { nextCheckAt: true } }),
    database.paymentWebhookReceipt.findFirst({ where: { status: { in: ["PENDING", "FAILED"] }, nextReconcileAt: { lte: now } }, orderBy: [{ nextReconcileAt: "asc" }, { id: "asc" }], select: { nextReconcileAt: true } }),
    database.subscription.findFirst({ where: { provider: { in: realPaymentProviders }, providerSubscriptionId: { not: null }, nextReconcileAt: { lte: now } }, orderBy: [{ nextReconcileAt: "asc" }, { id: "asc" }], select: { nextReconcileAt: true } }),
    database.billingCheckoutAttempt.groupBy({ by: ["lastErrorCode"], where: { lastErrorCode: { not: null } }, _count: { _all: true }, orderBy: { lastErrorCode: "asc" } }),
    database.paymentWebhookReceipt.groupBy({ by: ["lastErrorCode"], where: { lastErrorCode: { not: null } }, _count: { _all: true }, orderBy: { lastErrorCode: "asc" } }),
    database.subscription.groupBy({ by: ["reconciliationErrorCode"], where: { reconciliationErrorCode: { not: null } }, _count: { _all: true }, orderBy: { reconciliationErrorCode: "asc" } }),
    database.workerLease.findUnique({ where: { name: WORKER_NAME }, select: { holderId: true, heartbeatAt: true, expiresAt: true } }),
    database.workerRun.findUnique({ where: { name: WORKER_NAME }, select: { state: true, lastStartedAt: true, lastCompletedAt: true, lastHealthyCheckAt: true, lastHealthyApplyAt: true, lastInterruptedAt: true, lastErrorCode: true } }),
  ]);
  const checkoutCounts = countRecord(checkoutStatuses, rawCheckoutGroups as readonly CountGroup[]);
  const webhookCounts = countRecord(webhookStatuses, rawWebhookGroups as readonly CountGroup[]);
  const oldestDueAgeSeconds = Math.max(
    ageSeconds(now, oldestCheckout?.nextCheckAt) ?? 0,
    ageSeconds(now, oldestWebhook?.nextReconcileAt) ?? 0,
    ageSeconds(now, oldestSubscription?.nextReconcileAt) ?? 0,
  ) || null;
  const due = { checkouts: safeCount(dueCheckouts), webhooks: safeCount(dueWebhooks), subscriptions: safeCount(dueSubscriptions) };
  const healthCodes = new Set<string>();
  if (checkoutCounts.QUARANTINED > 0 || webhookCounts.QUARANTINED > 0) healthCodes.add("QUARANTINED_RECORDS");
  if (due.checkouts + due.webhooks + due.subscriptions > MAXIMUM_DUE_RECORDS) healthCodes.add("DUE_RECORD_COUNT_SLA_EXCEEDED");
  if (oldestDueAgeSeconds !== null && oldestDueAgeSeconds > MAXIMUM_OLDEST_DUE_AGE_SECONDS) healthCodes.add("OLDEST_DUE_AGE_SLA_EXCEEDED");
  const healthyAge = ageSeconds(now, run?.lastHealthyCheckAt);
  if (!run?.lastHealthyCheckAt) healthCodes.add("WORKER_NEVER_HEALTHY");
  else if (healthyAge !== null && healthyAge > MAXIMUM_HEALTHY_RUN_AGE_SECONDS) healthCodes.add("HEALTHY_RUN_SLA_EXCEEDED");
  // A dry-run can successfully inspect a growing queue forever without applying
  // one payment. Only recent apply-mode work proves delivery of entitlements.
  const applyAge = ageSeconds(now, run?.lastHealthyApplyAt);
  if (!run?.lastHealthyApplyAt) healthCodes.add("WORKER_NEVER_APPLIED");
  else if (applyAge !== null && applyAge > MAXIMUM_HEALTHY_RUN_AGE_SECONDS) healthCodes.add("HEALTHY_APPLY_SLA_EXCEEDED");
  const workerState = run?.state && workerStates.has(run.state) ? run.state : "IDLE";
  if (workerState === "FAILED" || workerState === "INTERRUPTED") healthCodes.add("LAST_RUN_UNHEALTHY");
  const leaseActive = Boolean(lease?.holderId && lease.expiresAt && lease.expiresAt > now);
  if (workerState === "RUNNING" && !leaseActive) healthCodes.add("RUNNING_WITHOUT_ACTIVE_LEASE");
  const sortedHealthCodes = [...healthCodes].sort();
  return {
    generatedAt: now,
    healthy: sortedHealthCodes.length === 0,
    healthCodes: sortedHealthCodes,
    thresholds: { maximumDueRecords: MAXIMUM_DUE_RECORDS, maximumOldestDueAgeSeconds: MAXIMUM_OLDEST_DUE_AGE_SECONDS, maximumHealthyRunAgeSeconds: MAXIMUM_HEALTHY_RUN_AGE_SECONDS },
    queue: {
      checkoutCounts,
      webhookCounts,
      due,
      oldestDueAgeSeconds,
      errorCodes: aggregateErrors([checkoutErrors as unknown as ErrorGroup[], webhookErrors as unknown as ErrorGroup[], subscriptionErrors as unknown as ErrorGroup[]]),
    },
    lease: { active: leaseActive, heartbeatAt: lease?.heartbeatAt ?? null, expiresAt: lease?.expiresAt ?? null },
    worker: { state: workerState, lastStartedAt: run?.lastStartedAt ?? null, lastCompletedAt: run?.lastCompletedAt ?? null, lastHealthyCheckAt: run?.lastHealthyCheckAt ?? null, lastHealthyApplyAt: run?.lastHealthyApplyAt ?? null, lastInterruptedAt: run?.lastInterruptedAt ?? null, lastErrorCode: safeErrorCode(run?.lastErrorCode) },
  };
}
