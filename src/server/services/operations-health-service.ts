import type { Prisma } from "@prisma/client";

import { requireRole } from "@/lib/auth/authorization";
import type { SessionIdentity } from "@/lib/auth/session";
import { prisma } from "@/lib/db/prisma";
import { assertReleaseMigrationLedger, type AppliedMigrationLedgerRow } from "@/lib/db/release-schema";
import { ApiError } from "@/lib/http/errors";
import { operationsHealthSchema, OPERATIONS_QUEUE_KINDS, type OperationsAgeBucket, type OperationsHealth } from "@/lib/operations/contract";

export type { OperationsHealth } from "@/lib/operations/contract";

type QueueAggregate = { kind: string; pending: bigint; due: bigint; deadLetters: bigint; oldestDueAgeSeconds: number | null };
type EventAggregate = { retained: bigint; expired: bigint; oldestExpiredAgeSeconds: number | null };
type WorkerAggregate = { kind: string; state: string; lease: string; healthyAgeSeconds: number | null };

function counter(value: unknown): number {
  if (typeof value !== "bigint" || value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid aggregate count");
  return Number(value);
}

function ageBucket(value: number | null): OperationsAgeBucket {
  if (value === null) return "NONE";
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid aggregate age");
  if (value < 300) return "UNDER_5M";
  if (value < 900) return "5M_TO_15M";
  if (value < 3_600) return "15M_TO_1H";
  if (value < 86_400) return "1H_TO_24H";
  return "OVER_24H";
}

async function readQueueAggregates(tx: Prisma.TransactionClient): Promise<QueueAggregate[]> {
  return tx.$queryRaw<QueueAggregate[]>`
    WITH work AS (
      SELECT 'EMAIL_JOBS'::text AS kind, "status" = 'QUEUED' AS pending,
        "status" = 'QUEUED' AND "availableAt" <= CURRENT_TIMESTAMP AS due,
        "status" = 'DEAD_LETTER' AS dead, "availableAt" AS "dueAt"
      FROM "EmailJob" WHERE "status" IN ('QUEUED', 'DEAD_LETTER')
      UNION ALL
      SELECT 'EMAIL_DISPATCHES', "status" = 'PENDING', "status" = 'PENDING' AND "nextAttemptAt" <= CURRENT_TIMESTAMP,
        "status" = 'DEAD_LETTER', "nextAttemptAt"
      FROM "EmailDispatch" WHERE "status" IN ('PENDING', 'DEAD_LETTER')
      UNION ALL
      SELECT 'BILLING_CHECKOUTS', "status" <> 'QUARANTINED', "status" <> 'QUARANTINED' AND "nextCheckAt" <= CURRENT_TIMESTAMP,
        "status" = 'QUARANTINED', "nextCheckAt"
      FROM "BillingCheckoutAttempt" WHERE "status" IN ('RESERVED', 'OPEN', 'COMPLETED', 'FAILED', 'QUARANTINED')
      UNION ALL
      SELECT 'BILLING_WEBHOOKS', "status" <> 'QUARANTINED', "status" <> 'QUARANTINED' AND "nextReconcileAt" <= CURRENT_TIMESTAMP,
        "status" = 'QUARANTINED', "nextReconcileAt"
      FROM "PaymentWebhookReceipt" WHERE "status" IN ('PENDING', 'FAILED', 'QUARANTINED')
      UNION ALL
      SELECT 'BILLING_SUBSCRIPTIONS', true, "nextReconcileAt" <= CURRENT_TIMESTAMP, false, "nextReconcileAt"
      FROM "Subscription" WHERE "providerSubscriptionId" IS NOT NULL
      UNION ALL
      SELECT 'MODERATION_REVIEWS', true, true, false, "createdAt"
      FROM "ModerationReview" WHERE "status" IN ('OPEN', 'CLAIMED')
      UNION ALL
      SELECT 'MODERATION_APPEALS', true, true, false, "createdAt"
      FROM "ModerationAppeal" WHERE "status" = 'OPEN'
      UNION ALL
      SELECT 'STORAGE_DELETION', "status" <> 'DELETE_FAILED',
        CASE WHEN "status" = 'DELETE_PENDING' THEN "nextAttemptAt" IS NULL OR "nextAttemptAt" <= CURRENT_TIMESTAMP
          WHEN "status" = 'DELETE_IN_PROGRESS' THEN "claimExpiresAt" IS NULL OR "claimExpiresAt" <= CURRENT_TIMESTAMP
          WHEN "status" IN ('PENDING_UPLOAD', 'STAGED') THEN "expiresAt" <= CURRENT_TIMESTAMP ELSE false END,
        "status" = 'DELETE_FAILED',
        CASE WHEN "status" IN ('PENDING_UPLOAD', 'STAGED') THEN "expiresAt"
          WHEN "status" = 'DELETE_IN_PROGRESS' THEN COALESCE("claimExpiresAt", "createdAt")
          ELSE COALESCE("nextAttemptAt", "deleteRequestedAt", "createdAt") END
      FROM "StorageObject" WHERE "status" IN ('DELETE_PENDING', 'DELETE_IN_PROGRESS', 'DELETE_FAILED')
        OR ("status" IN ('PENDING_UPLOAD', 'STAGED') AND "expiresAt" <= CURRENT_TIMESTAMP)
    ), kinds AS (SELECT jsonb_array_elements_text(${JSON.stringify(OPERATIONS_QUEUE_KINDS)}::jsonb) AS kind)
    SELECT kinds.kind, count(*) FILTER (WHERE work.pending) AS pending,
      count(*) FILTER (WHERE work.due) AS due, count(*) FILTER (WHERE work.dead) AS "deadLetters",
      CASE WHEN min(work."dueAt") FILTER (WHERE work.due) IS NULL THEN NULL
        ELSE greatest(0, extract(epoch FROM CURRENT_TIMESTAMP - min(work."dueAt") FILTER (WHERE work.due)))::double precision END AS "oldestDueAgeSeconds"
    FROM kinds LEFT JOIN work ON work.kind = kinds.kind GROUP BY kinds.kind
  `;
}

async function collectOperationsHealth(tx: Prisma.TransactionClient): Promise<OperationsHealth> {
  await tx.$executeRaw`SET TRANSACTION READ ONLY`;
  await tx.$executeRaw`SET LOCAL statement_timeout = '2000ms'`;
  const queues = await readQueueAggregates(tx);
  const events = await tx.$queryRaw<EventAggregate[]>`
    SELECT count(*) AS retained, count(*) FILTER (WHERE "expiresAt" <= CURRENT_TIMESTAMP) AS expired,
      CASE WHEN min("expiresAt") FILTER (WHERE "expiresAt" <= CURRENT_TIMESTAMP) IS NULL THEN NULL
        ELSE greatest(0, extract(epoch FROM CURRENT_TIMESTAMP - min("expiresAt") FILTER (WHERE "expiresAt" <= CURRENT_TIMESTAMP)))::double precision END AS "oldestExpiredAgeSeconds"
    FROM "EngagementEvent"
  `;
  const workers = await tx.$queryRaw<WorkerAggregate[]>`
    WITH expected(kind, name) AS (VALUES
      ('EMAIL_DELIVERY', 'email-delivery'), ('BILLING_RECONCILIATION', 'billing-reconciliation'),
      ('ACCOUNT_CLEANUP', 'account-deletion-cleanup'), ('STORAGE_CLEANUP', 'storage-object-cleanup'),
      ('MODERATION_EXPIRY', 'moderation-expiry'), ('MEDIA_RECONCILIATION', 'private-media-reconciliation'))
    SELECT expected.kind, COALESCE(run.state::text, 'NOT_RUN') AS state,
      CASE WHEN lease."holderId" IS NULL THEN 'NONE'
        WHEN lease."expiresAt" > CURRENT_TIMESTAMP THEN 'ACTIVE' ELSE 'EXPIRED' END AS lease,
      CASE WHEN run."lastHealthyCheckAt" IS NULL THEN NULL
        ELSE greatest(0, extract(epoch FROM CURRENT_TIMESTAMP - run."lastHealthyCheckAt"))::double precision END AS "healthyAgeSeconds"
    FROM expected LEFT JOIN "WorkerRun" run ON run.name = expected.name
      LEFT JOIN "WorkerLease" lease ON lease.name = expected.name
  `;
  const ledger = await tx.$queryRaw<AppliedMigrationLedgerRow[]>`
    SELECT "id", "migration_name" AS "migrationName", "checksum", "started_at" AS "startedAt",
      "finished_at" AS "finishedAt", "rolled_back_at" AS "rolledBackAt", "applied_steps_count" AS "appliedStepsCount"
    FROM "_prisma_migrations" ORDER BY "started_at", "id" LIMIT 513
  `;
  let migrations: OperationsHealth["readiness"]["migrations"] = "UNAVAILABLE";
  try {
    if (ledger.length <= 512) { assertReleaseMigrationLedger(ledger); migrations = "CURRENT"; }
  } catch { /* Only the fixed admission state leaves this boundary. */ }

  if (events.length !== 1) throw new Error("Invalid event aggregate");
  const event = events[0]!;
  return operationsHealthSchema.parse({
    version: 1,
    readiness: { database: "UP", migrations, schema: "NOT_CHECKED" },
    queues: queues.map((row) => ({ kind: row.kind, pending: counter(row.pending), due: counter(row.due), deadLetters: counter(row.deadLetters), oldestDueAge: ageBucket(row.oldestDueAgeSeconds) })),
    events: { retained: counter(event.retained), expired: counter(event.expired), oldestExpiredAge: ageBucket(event.oldestExpiredAgeSeconds), deliveryLag: "NOT_MEASURED" },
    workers: workers.map((row) => ({ kind: row.kind, state: row.state, lease: row.lease, lastHealthyAge: ageBucket(row.healthyAgeSeconds) })),
  });
}

/** Fixed aggregates only. Provider failures and database error text never escape. */
export async function getOperationsHealth(actor: Pick<SessionIdentity, "role">): Promise<OperationsHealth> {
  requireRole(actor, ["ADMIN"]);
  try {
    return await prisma.$transaction(collectOperationsHealth, { maxWait: 500, timeout: 3_000, isolationLevel: "RepeatableRead" });
  } catch {
    throw new ApiError(503, "INTERNAL_ERROR", "Operations health is temporarily unavailable");
  }
}
