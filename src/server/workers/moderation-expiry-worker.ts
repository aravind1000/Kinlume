import { randomUUID } from "node:crypto";
import { Prisma, type ModerationActionType, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { logger } from "@/lib/logging/logger";
import { enqueueActionNotice, accountStatusFromEffectiveActions } from "@/server/services/moderation-admin-service";
import { measureWorkerRun } from "@/server/workers/observability";
import {
  acquireWorkerLease,
  createWorkerClaimIdentity,
  createWorkerHolderId,
  releaseWorkerLease,
  renewWorkerLease,
  type WorkerLeaseGrant,
} from "@/server/services/worker-lease";

const WORKER_NAME = "moderation-expiry";
const LEASE_TTL_MS = 30_000;
const CLAIM_TTL_MS = 45_000;
const MAX_LIMIT = 100;

type DueAction = Readonly<{
  id: string;
  type: ModerationActionType | "SUSPEND";
  createdAt: Date;
  expiresAt: Date | null;
  effective: boolean;
  expiryProcessedAt: Date | null;
}>;

type EffectiveAction = Readonly<{
  id: string;
  type: ModerationActionType | "SUSPEND" | "BAN";
  createdAt: Date;
  effective: boolean;
}>;

type ClaimedAction = DueAction & Readonly<{
  targetUserId: string;
  expiryClaimId: string;
  expiryClaimHolderId: string;
  expiryClaimFencingToken: bigint;
}>;

export type ModerationExpiryDecision =
  | Readonly<{ kind: "SKIP" }>
  | Readonly<{ kind: "MARK_PROCESSED" }>
  | Readonly<{ kind: "RESTORE_ACCOUNT"; reversalKey: string }>;

export type ModerationExpiryWorkerSummary = Readonly<{
  state: "SUCCEEDED" | "OVERLAP" | "INTERRUPTED" | "FAILED";
  leaseAcquired: boolean;
  fencingToken?: bigint;
  actionsProcessed: number;
  restored: number;
  superseded: number;
  appealsMooted: number;
  failed: number;
  continuationRequired: boolean;
  errors: ReadonlyMap<string, number>;
}>;

export type ModerationExpiryWorkerOptions = Readonly<{
  database?: PrismaClient;
  maxActions?: number;
  signal?: AbortSignal;
  holderId?: string;
  hooks?: Readonly<{ afterClaim?: (claim: ClaimedAction, lease: WorkerLeaseGrant) => Promise<void> | void }>;
}>;

export function decideModerationExpiry(due: DueAction, currentActions: readonly EffectiveAction[], now: Date): ModerationExpiryDecision {
  if (due.type !== "SUSPEND" || !due.effective || due.expiryProcessedAt || !due.expiresAt || due.expiresAt > now) return { kind: "SKIP" };
  const superseded = currentActions.some((action) =>
    action.id !== due.id
    && action.effective
    && ["SUSPEND", "BAN"].includes(action.type)
    && action.createdAt > due.createdAt,
  );
  return superseded
    ? { kind: "MARK_PROCESSED" }
    : { kind: "RESTORE_ACCOUNT", reversalKey: `moderation-expiry:${due.id}` };
}

function boundedLimit(value: number | undefined): number {
  const selected = value ?? 50;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > MAX_LIMIT) throw new RangeError("Moderation expiry limit must be an integer from 1 to 100");
  return selected;
}

function addError(errors: Map<string, number>, code: string): void { errors.set(code, (errors.get(code) ?? 0) + 1); }

async function claimNextAction(database: PrismaClient, lease: WorkerLeaseGrant): Promise<ClaimedAction | null> {
  const identity = createWorkerClaimIdentity(lease);
  const rows = await database.$queryRaw<Array<ClaimedAction>>(Prisma.sql`
    WITH "expiryClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now"),
    "selectedAction" AS (
      SELECT "action"."id"
      FROM "ModerationAction" AS "action", "expiryClock"
      WHERE "action"."type" = 'SUSPEND'::"ModerationActionType"
        AND "action"."targetUserId" IS NOT NULL
        AND "action"."effective" = TRUE
        AND "action"."expiryProcessedAt" IS NULL
        AND "action"."expiresAt" <= "expiryClock"."now"
        AND ("action"."expiryClaimId" IS NULL OR "action"."expiryClaimExpiresAt" <= "expiryClock"."now")
      ORDER BY "action"."expiresAt" ASC, "action"."id" ASC
      FOR UPDATE OF "action" SKIP LOCKED
      LIMIT 1
    )
    UPDATE "ModerationAction" AS "candidate"
    SET
      "expiryClaimId" = ${identity.claimId}::uuid,
      "expiryClaimHolderId" = ${identity.claimHolderId},
      "expiryClaimFencingToken" = ${identity.claimFencingToken},
      "expiryClaimedAt" = "expiryClock"."now",
      "expiryClaimExpiresAt" = "expiryClock"."now" + (${CLAIM_TTL_MS} * INTERVAL '1 millisecond')
    FROM "expiryClock"
    WHERE "candidate"."id" = (SELECT "id" FROM "selectedAction")
      AND EXISTS (
        SELECT 1 FROM "WorkerLease"
        WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId}
          AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > "expiryClock"."now"
      )
    RETURNING "candidate"."id", "candidate"."type", "candidate"."targetUserId", "candidate"."createdAt",
      "candidate"."expiresAt", "candidate"."effective", "candidate"."expiryProcessedAt",
      "candidate"."expiryClaimId"::text AS "expiryClaimId", "candidate"."expiryClaimHolderId",
      "candidate"."expiryClaimFencingToken"
  `);
  const row = rows[0];
  if (!row) return null;
  if (
    typeof row.id !== "string" || typeof row.targetUserId !== "string" || !(row.createdAt instanceof Date)
    || typeof row.expiryClaimId !== "string" || typeof row.expiryClaimHolderId !== "string"
    || typeof row.expiryClaimFencingToken !== "bigint"
  ) throw new Error("PostgreSQL returned an invalid moderation expiry claim");
  return Object.freeze(row);
}

type ApplyResult = Readonly<{ kind: "RESTORED" | "SUPERSEDED" | "SKIPPED" | "FENCED"; appealsMooted: number }>;

async function applyClaim(database: PrismaClient, lease: WorkerLeaseGrant, claim: ClaimedAction): Promise<ApplyResult> {
  return database.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${claim.targetUserId} FOR UPDATE`);
    const rows = await tx.$queryRaw<Array<DueAction & { targetUserId: string; now: Date }>>(Prisma.sql`
      WITH "expiryClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
      SELECT "action"."id", "action"."type", "action"."targetUserId", "action"."createdAt", "action"."expiresAt",
        "action"."effective", "action"."expiryProcessedAt", "expiryClock"."now"
      FROM "ModerationAction" AS "action"
      CROSS JOIN "expiryClock"
      JOIN "WorkerLease" AS "lease" ON
        "lease"."name" = ${lease.name} AND "lease"."holderId" = ${lease.holderId}
        AND "lease"."fencingToken" = ${lease.fencingToken} AND "lease"."expiresAt" > "expiryClock"."now"
      WHERE "action"."id" = ${claim.id}
        AND "action"."expiryClaimId" = ${claim.expiryClaimId}::uuid
        AND "action"."expiryClaimHolderId" = ${claim.expiryClaimHolderId}
        AND "action"."expiryClaimFencingToken" = ${claim.expiryClaimFencingToken}
        AND "action"."expiryClaimExpiresAt" > "expiryClock"."now"
      FOR UPDATE OF "action", "lease"
    `);
    const due = rows[0];
    if (!due) return { kind: "FENCED", appealsMooted: 0 };
    const current = await tx.moderationAction.findMany({
      where: { targetUserId: claim.targetUserId, effective: true, type: { in: ["SUSPEND", "BAN"] } },
      select: { id: true, type: true, createdAt: true, effective: true },
    });
    const decision = decideModerationExpiry(due, current, due.now);
    if (decision.kind === "SKIP") {
      await tx.moderationAction.update({
        where: { id: due.id },
        data: { expiryClaimId: null, expiryClaimHolderId: null, expiryClaimFencingToken: null, expiryClaimedAt: null, expiryClaimExpiresAt: null },
      });
      return { kind: "SKIPPED", appealsMooted: 0 };
    }

    let reversalId: string | null = null;
    if (decision.kind === "RESTORE_ACCOUNT") {
      const reversal = await tx.moderationAction.create({
        data: {
          targetUserId: claim.targetUserId,
          actorId: null,
          type: "RESTORE_ACCOUNT",
          reason: "Temporary suspension expired automatically.",
          memberReason: "Your temporary account suspension expired.",
          reversesActionId: due.id,
          idempotencyKey: decision.reversalKey,
        },
      });
      reversalId = reversal.id;
    }
    await tx.moderationAction.update({
      where: { id: due.id },
      data: {
        effective: false,
        expiryProcessedAt: due.now,
        expiryClaimId: null,
        expiryClaimHolderId: null,
        expiryClaimFencingToken: null,
        expiryClaimedAt: null,
        expiryClaimExpiresAt: null,
      },
    });
    const remaining = await tx.moderationAction.findMany({
      where: { targetUserId: claim.targetUserId, effective: true, type: { in: ["SUSPEND", "BAN"] } },
      select: { type: true },
    });
    const target = await tx.user.findUnique({ where: { id: claim.targetUserId }, select: { id: true, email: true, status: true } });
    if (target && target.status !== "DELETED") {
      await tx.user.update({ where: { id: target.id }, data: { status: accountStatusFromEffectiveActions(target.status, remaining) } });
    }
    const mooted = await tx.moderationAppeal.updateMany({
      where: { actionId: due.id, status: "OPEN" },
      data: { status: "MOOT", resolvedAt: due.now, resolutionReason: "The temporary suspension expired." },
    });
    await tx.auditLog.create({
      data: {
        actorId: null,
        targetUserId: claim.targetUserId,
        action: decision.kind === "RESTORE_ACCOUNT" ? "MODERATION_SUSPENSION_EXPIRED" : "MODERATION_EXPIRY_SUPERSEDED",
        entityType: "ModerationAction",
        entityId: due.id,
        metadata: { reversalActionId: reversalId },
      },
    });
    if (decision.kind === "RESTORE_ACCOUNT" && reversalId && target) {
      await enqueueActionNotice(tx, {
        actionId: reversalId,
        actorId: null,
        target,
        title: "Your Kinlume suspension expired",
        message: "Your temporary account suspension has ended. Any newer account restriction remains in effect.",
        now: due.now,
      });
    }
    return { kind: decision.kind === "RESTORE_ACCOUNT" ? "RESTORED" : "SUPERSEDED", appealsMooted: mooted.count };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

async function hasOverdueBacklog(database: PrismaClient): Promise<boolean> {
  const rows = await database.$queryRaw<Array<{ present: boolean }>>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1 FROM "ModerationAction"
      WHERE "type" = 'SUSPEND'::"ModerationActionType" AND "effective" = TRUE
        AND "expiryProcessedAt" IS NULL AND "expiresAt" <= clock_timestamp()
    ) AS "present"
  `);
  return rows[0]?.present === true;
}

async function startWorkerRun(database: PrismaClient, lease: WorkerLeaseGrant, runId: string): Promise<boolean> {
  const changed = await database.$executeRaw(Prisma.sql`
    INSERT INTO "WorkerRun" ("name", "lastRunId", "lastHolderId", "lastFencingToken", "state", "lastStartedAt", "lastHealthyCheckAt", "createdAt", "updatedAt")
    SELECT ${lease.name}, ${runId}::uuid, ${lease.holderId}, ${lease.fencingToken}, 'RUNNING'::"WorkerRunState", clock_timestamp(), clock_timestamp(), clock_timestamp(), clock_timestamp()
    WHERE EXISTS (SELECT 1 FROM "WorkerLease" WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId} AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > clock_timestamp())
    ON CONFLICT ("name") DO UPDATE SET "lastRunId" = EXCLUDED."lastRunId", "lastHolderId" = EXCLUDED."lastHolderId", "lastFencingToken" = EXCLUDED."lastFencingToken", "state" = EXCLUDED."state", "lastStartedAt" = EXCLUDED."lastStartedAt", "lastCompletedAt" = NULL, "lastHealthyCheckAt" = EXCLUDED."lastHealthyCheckAt", "lastErrorCode" = NULL, "lastSummary" = NULL, "updatedAt" = EXCLUDED."updatedAt"
  `);
  return changed === 1;
}

async function finishWorkerRun(database: PrismaClient, lease: WorkerLeaseGrant, runId: string, summary: ModerationExpiryWorkerSummary): Promise<void> {
  const errorCode = summary.errors.keys().next().value ?? null;
  const json: Prisma.InputJsonObject = {
    actionsProcessed: summary.actionsProcessed,
    restored: summary.restored,
    superseded: summary.superseded,
    appealsMooted: summary.appealsMooted,
    failed: summary.failed,
    continuationRequired: summary.continuationRequired,
    errors: Object.fromEntries(summary.errors),
  };
  await database.$executeRaw(Prisma.sql`
    UPDATE "WorkerRun" SET "state" = ${summary.state}::"WorkerRunState", "lastCompletedAt" = clock_timestamp(),
      "lastHealthyApplyAt" = CASE WHEN ${summary.state} = 'SUCCEEDED' THEN clock_timestamp() ELSE "lastHealthyApplyAt" END,
      "lastInterruptedAt" = CASE WHEN ${summary.state} = 'INTERRUPTED' THEN clock_timestamp() ELSE "lastInterruptedAt" END,
      "lastErrorCode" = ${errorCode}, "lastSummary" = ${json}, "updatedAt" = clock_timestamp()
    WHERE "name" = ${lease.name} AND "lastRunId" = ${runId}::uuid AND "lastHolderId" = ${lease.holderId} AND "lastFencingToken" = ${lease.fencingToken}
  `);
}

async function executeModerationExpiryWorker(options: ModerationExpiryWorkerOptions): Promise<ModerationExpiryWorkerSummary> {
  const database = options.database ?? prisma;
  const maxActions = boundedLimit(options.maxActions);
  const errors = new Map<string, number>();
  let actionsProcessed = 0; let restored = 0; let superseded = 0; let appealsMooted = 0; let failed = 0;
  let continuationRequired = false;
  let state: ModerationExpiryWorkerSummary["state"] = "SUCCEEDED";
  let lease = await acquireWorkerLease(WORKER_NAME, options.holderId ?? createWorkerHolderId(), LEASE_TTL_MS, database);
  if (!lease) return { state: "OVERLAP", leaseAcquired: false, actionsProcessed, restored, superseded, appealsMooted, failed, continuationRequired, errors };
  const runId = randomUUID();
  if (!(await startWorkerRun(database, lease, runId))) {
    await releaseWorkerLease(lease, database).catch(() => false);
    return { state: "INTERRUPTED", leaseAcquired: true, fencingToken: lease.fencingToken, actionsProcessed, restored, superseded, appealsMooted, failed, continuationRequired: true, errors };
  }
  try {
    while (actionsProcessed < maxActions) {
      if (options.signal?.aborted) { state = "INTERRUPTED"; continuationRequired = true; break; }
      const renewed = await renewWorkerLease(lease, LEASE_TTL_MS, database);
      if (!renewed) { state = "INTERRUPTED"; continuationRequired = true; addError(errors, "LEASE_LOST"); break; }
      lease = renewed;
      const claim = await claimNextAction(database, lease);
      if (!claim) break;
      actionsProcessed += 1;
      try {
        await options.hooks?.afterClaim?.(claim, lease);
        const result = await applyClaim(database, lease, claim);
        if (result.kind === "FENCED") { state = "INTERRUPTED"; continuationRequired = true; addError(errors, "CLAIM_LOST"); break; }
        if (result.kind === "RESTORED") restored += 1;
        if (result.kind === "SUPERSEDED") superseded += 1;
        appealsMooted += result.appealsMooted;
      } catch (error) {
        logger.error("moderation.expiry.action_apply_failed", { actionId: claim.id, error });
        failed += 1;
        state = "FAILED";
        continuationRequired = true;
        addError(errors, "ACTION_APPLY_FAILED");
      }
    }
    if (actionsProcessed >= maxActions && await hasOverdueBacklog(database)) continuationRequired = true;
  } catch {
    state = "FAILED"; continuationRequired = true; addError(errors, "WORKER_FAILURE");
  } finally {
    const summary: ModerationExpiryWorkerSummary = { state, leaseAcquired: true, fencingToken: lease.fencingToken, actionsProcessed, restored, superseded, appealsMooted, failed, continuationRequired, errors };
    await finishWorkerRun(database, lease, runId, summary).catch(() => undefined);
    await releaseWorkerLease(lease, database).catch(() => false);
  }
  return { state, leaseAcquired: true, fencingToken: lease.fencingToken, actionsProcessed, restored, superseded, appealsMooted, failed, continuationRequired, errors };
}

export async function runModerationExpiryWorker(options: ModerationExpiryWorkerOptions = {}): Promise<ModerationExpiryWorkerSummary> {
  return measureWorkerRun(WORKER_NAME, () => executeModerationExpiryWorker(options));
}
