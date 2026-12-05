import { createHash, randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getStorageProvider } from "@/server/providers/storage";
import { measureWorkerRun } from "@/server/workers/observability";
import {
  acquireWorkerLease,
  createWorkerClaimIdentity,
  createWorkerHolderId,
  releaseWorkerLease,
  renewWorkerLease,
  type WorkerLeaseGrant,
} from "@/server/services/worker-lease";

const WORKER_NAME = "account-deletion-cleanup";
const LEASE_TTL_MS = 15 * 60_000;
const CLAIM_TTL_MS = 10 * 60_000;
const MAX_LIMIT = 100;
const RETRY_CAP_MS = 6 * 60 * 60_000;
const usage = "Usage: npm run account:cleanup -- [--limit=1..100] [--object-limit=1..100]";

type ClaimedCleanup = Readonly<{
  id: string;
  userId: string;
  attemptCount: number;
  claimId: string;
  claimHolderId: string;
  claimFencingToken: bigint;
}>;

export type AccountDeletionWorkerOptions = Readonly<{
  maxJobs?: number;
  maxObjectsPerJob?: number;
  onlyUserId?: string;
  signal?: AbortSignal;
  database?: PrismaClient;
}>;

export type AccountDeletionWorkerSummary = Readonly<{
  state: "SUCCEEDED" | "OVERLAP" | "INTERRUPTED" | "FAILED";
  leaseAcquired: boolean;
  fencingToken?: bigint;
  jobsProcessed: number;
  objectsRemoved: number;
  finalized: number;
  retried: number;
  continuationRequired: boolean;
  errors: ReadonlyMap<string, number>;
}>;

class LostCleanupClaimError extends Error {}

function boundedInteger(value: number | undefined, fallback: number): number {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > MAX_LIMIT) {
    throw new RangeError("Account deletion cleanup limits must be integers from 1 to 100");
  }
  return selected;
}

export function parseAccountDeletionWorkerOptions(args: readonly string[]): { maxJobs: number; maxObjectsPerJob: number } {
  if (args.some((argument) => !/^--(?:limit|object-limit)=\d+$/.test(argument))) throw new Error(usage);
  const limitArguments = args.filter((argument) => argument.startsWith("--limit="));
  const objectArguments = args.filter((argument) => argument.startsWith("--object-limit="));
  if (limitArguments.length > 1 || objectArguments.length > 1) throw new Error(usage);
  const maxJobs = Number(limitArguments[0]?.slice("--limit=".length) ?? "25");
  const maxObjectsPerJob = Number(objectArguments[0]?.slice("--object-limit=".length) ?? "25");
  try {
    return { maxJobs: boundedInteger(maxJobs, 25), maxObjectsPerJob: boundedInteger(maxObjectsPerJob, 25) };
  } catch {
    throw new Error(usage);
  }
}

export function classifyAccountDeletionFailure(error: unknown): "STORAGE_REMOVE_FAILED" {
  // Provider exception messages can contain object keys or upstream details.
  // Persist only a fixed operational code.
  void error;
  return "STORAGE_REMOVE_FAILED";
}

export function accountDeletionRetryDelayMs(cleanupId: string, attemptCount: number): number {
  const boundedAttempt = Math.max(1, Math.min(16, Math.trunc(attemptCount)));
  const base = Math.min(RETRY_CAP_MS, 60_000 * (2 ** (boundedAttempt - 1)));
  const hash = createHash("sha256").update(`${cleanupId}:${boundedAttempt}`, "utf8").digest();
  const jitter = 0.8 + (hash.readUInt16BE(0) / 0xffff) * 0.4;
  return Math.min(RETRY_CAP_MS, Math.max(1_000, Math.round(base * jitter)));
}

function addError(errors: Map<string, number>, code: string): void {
  errors.set(code, (errors.get(code) ?? 0) + 1);
}

function selectedUserPredicate(userId: string | undefined): Prisma.Sql {
  return userId ? Prisma.sql`AND "cleanup"."userId" = ${userId}` : Prisma.empty;
}

async function claimNextCleanup(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  onlyUserId: string | undefined,
): Promise<ClaimedCleanup | null> {
  const identity = createWorkerClaimIdentity(lease);
  const rows = await database.$queryRaw<Array<ClaimedCleanup>>(Prisma.sql`
    WITH "cleanupClock" AS MATERIALIZED (
      SELECT clock_timestamp() AS "now"
    ), "selectedCleanup" AS (
      SELECT "cleanup"."id", "cleanup"."userId"
      FROM "AccountDeletionCleanup" AS "cleanup", "cleanupClock"
      WHERE "cleanup"."inventorySealedAt" IS NOT NULL
        AND "cleanup"."nextAttemptAt" <= "cleanupClock"."now"
        AND ("cleanup"."claimId" IS NULL OR "cleanup"."claimExpiresAt" <= "cleanupClock"."now")
        AND EXISTS (
          SELECT 1 FROM "User"
          WHERE "User"."id" = "cleanup"."userId" AND "User"."status" = 'DELETED'
        )
        ${selectedUserPredicate(onlyUserId)}
      ORDER BY "cleanup"."nextAttemptAt" ASC, "cleanup"."id" ASC
      FOR UPDATE OF "cleanup" SKIP LOCKED
      LIMIT 1
    )
    UPDATE "AccountDeletionCleanup" AS "candidate"
    SET
      "claimId" = ${identity.claimId}::uuid,
      "claimHolderId" = ${identity.claimHolderId},
      "claimFencingToken" = ${identity.claimFencingToken},
      "claimedAt" = "cleanupClock"."now",
      "claimExpiresAt" = "cleanupClock"."now" + (${CLAIM_TTL_MS} * INTERVAL '1 millisecond'),
      "lastAttemptAt" = "cleanupClock"."now",
      "attemptCount" = "candidate"."attemptCount" + 1,
      "updatedAt" = "cleanupClock"."now"
    FROM "cleanupClock"
    WHERE "candidate"."id" = (SELECT "id" FROM "selectedCleanup")
      AND EXISTS (
        SELECT 1 FROM "WorkerLease"
        WHERE "name" = ${lease.name}
          AND "holderId" = ${lease.holderId}
          AND "fencingToken" = ${lease.fencingToken}
          AND "expiresAt" > "cleanupClock"."now"
      )
    RETURNING
      "candidate"."id",
      "candidate"."userId",
      "candidate"."attemptCount",
      "candidate"."claimId"::text AS "claimId",
      "candidate"."claimHolderId",
      "candidate"."claimFencingToken"
  `);
  const row = rows[0];
  if (!row) return null;
  if (
    typeof row.id !== "string"
    || typeof row.userId !== "string"
    || !Number.isSafeInteger(row.attemptCount)
    || typeof row.claimId !== "string"
    || typeof row.claimHolderId !== "string"
    || typeof row.claimFencingToken !== "bigint"
  ) throw new Error("PostgreSQL returned an invalid account deletion cleanup claim");
  return Object.freeze(row);
}

function claimPredicate(claim: ClaimedCleanup): Prisma.Sql {
  return Prisma.sql`
    "cleanup"."id" = ${claim.id}
    AND "cleanup"."claimId" = ${claim.claimId}::uuid
    AND "cleanup"."claimHolderId" = ${claim.claimHolderId}
    AND "cleanup"."claimFencingToken" = ${claim.claimFencingToken}
  `;
}

async function recordObjectRemoved(database: PrismaClient, lease: WorkerLeaseGrant, claim: ClaimedCleanup, objectId: string): Promise<void> {
  const rows = await database.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH "cleanupClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
    UPDATE "AccountDeletionStorageObject" AS "object"
    SET
      "removedAt" = "cleanupClock"."now",
      "lastAttemptAt" = "cleanupClock"."now",
      "attemptCount" = "object"."attemptCount" + 1,
      "lastErrorCode" = NULL,
      "updatedAt" = "cleanupClock"."now"
    FROM "cleanupClock", "AccountDeletionCleanup" AS "cleanup"
    WHERE "object"."id" = ${objectId}
      AND "object"."cleanupId" = "cleanup"."id"
      AND ${claimPredicate(claim)}
      AND EXISTS (
        SELECT 1 FROM "WorkerLease"
        WHERE "name" = ${lease.name}
          AND "holderId" = ${lease.holderId}
          AND "fencingToken" = ${lease.fencingToken}
          AND "expiresAt" > "cleanupClock"."now"
      )
    RETURNING "object"."id"
  `);
  if (rows.length !== 1) throw new LostCleanupClaimError("Account deletion cleanup claim was lost");
}

async function recordCleanupFailure(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  claim: ClaimedCleanup,
  objectId: string,
  code: string,
): Promise<void> {
  const delayMs = accountDeletionRetryDelayMs(claim.id, claim.attemptCount);
  const rows = await database.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH "cleanupClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now"),
    "validClaim" AS (
      SELECT "cleanup"."id"
      FROM "AccountDeletionCleanup" AS "cleanup", "cleanupClock"
      WHERE ${claimPredicate(claim)}
        AND EXISTS (
          SELECT 1 FROM "WorkerLease"
          WHERE "name" = ${lease.name}
            AND "holderId" = ${lease.holderId}
            AND "fencingToken" = ${lease.fencingToken}
            AND "expiresAt" > "cleanupClock"."now"
        )
      FOR UPDATE OF "cleanup"
    ), "objectFailure" AS (
      UPDATE "AccountDeletionStorageObject" AS "object"
      SET
        "lastAttemptAt" = "cleanupClock"."now",
        "attemptCount" = "object"."attemptCount" + 1,
        "lastErrorCode" = ${code},
        "updatedAt" = "cleanupClock"."now"
      FROM "cleanupClock", "validClaim"
      WHERE "object"."id" = ${objectId}
        AND "object"."cleanupId" = "validClaim"."id"
      RETURNING "object"."cleanupId"
    )
    UPDATE "AccountDeletionCleanup" AS "cleanup"
    SET
      "lastErrorCode" = ${code},
      "nextAttemptAt" = "cleanupClock"."now" + (${delayMs} * INTERVAL '1 millisecond'),
      "claimId" = NULL,
      "claimHolderId" = NULL,
      "claimFencingToken" = NULL,
      "claimedAt" = NULL,
      "claimExpiresAt" = NULL,
      "updatedAt" = "cleanupClock"."now"
    FROM "cleanupClock", "objectFailure"
    WHERE "cleanup"."id" = "objectFailure"."cleanupId"
    RETURNING "cleanup"."id"
  `);
  if (rows.length !== 1) throw new LostCleanupClaimError("Account deletion cleanup claim was lost");
}

async function releaseCleanupForContinuation(database: PrismaClient, lease: WorkerLeaseGrant, claim: ClaimedCleanup): Promise<void> {
  const rows = await database.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH "cleanupClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
    UPDATE "AccountDeletionCleanup" AS "cleanup"
    SET
      "lastErrorCode" = NULL,
      "nextAttemptAt" = "cleanupClock"."now",
      "claimId" = NULL,
      "claimHolderId" = NULL,
      "claimFencingToken" = NULL,
      "claimedAt" = NULL,
      "claimExpiresAt" = NULL,
      "updatedAt" = "cleanupClock"."now"
    FROM "cleanupClock"
    WHERE ${claimPredicate(claim)}
      AND EXISTS (
        SELECT 1 FROM "WorkerLease"
        WHERE "name" = ${lease.name}
          AND "holderId" = ${lease.holderId}
          AND "fencingToken" = ${lease.fencingToken}
          AND "expiresAt" > "cleanupClock"."now"
      )
    RETURNING "cleanup"."id"
  `);
  if (rows.length !== 1) throw new LostCleanupClaimError("Account deletion cleanup claim was lost");
}

async function finalizeCleanup(database: PrismaClient, lease: WorkerLeaseGrant, claim: ClaimedCleanup): Promise<boolean> {
  return database.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; userId: string }>>(Prisma.sql`
      SELECT "cleanup"."id", "cleanup"."userId"
      FROM "AccountDeletionCleanup" AS "cleanup"
      WHERE ${claimPredicate(claim)}
        AND NOT EXISTS (
          SELECT 1 FROM "AccountDeletionStorageObject"
          WHERE "cleanupId" = "cleanup"."id" AND "removedAt" IS NULL
        )
        AND EXISTS (
          SELECT 1 FROM "WorkerLease"
          WHERE "name" = ${lease.name}
            AND "holderId" = ${lease.holderId}
            AND "fencingToken" = ${lease.fencingToken}
            AND "expiresAt" > clock_timestamp()
        )
      FOR UPDATE OF "cleanup"
    `);
    if (rows.length !== 1) return false;
    const deleted = await tx.user.deleteMany({ where: { id: claim.userId, status: "DELETED" } });
    return deleted.count === 1;
  }, { timeout: 60_000, maxWait: 10_000 });
}

async function startWorkerRun(database: PrismaClient, lease: WorkerLeaseGrant, runId: string): Promise<boolean> {
  const changed = await database.$executeRaw(Prisma.sql`
    INSERT INTO "WorkerRun" (
      "name", "lastRunId", "lastHolderId", "lastFencingToken", "state", "lastStartedAt", "lastCompletedAt",
      "lastHealthyCheckAt", "lastErrorCode", "lastSummary", "createdAt", "updatedAt"
    )
    SELECT ${lease.name}, ${runId}::uuid, ${lease.holderId}, ${lease.fencingToken}, 'RUNNING'::"WorkerRunState",
      clock_timestamp(), NULL, clock_timestamp(), NULL, NULL, clock_timestamp(), clock_timestamp()
    WHERE EXISTS (
      SELECT 1 FROM "WorkerLease"
      WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId}
        AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > clock_timestamp()
    )
    ON CONFLICT ("name") DO UPDATE SET
      "lastRunId" = EXCLUDED."lastRunId",
      "lastHolderId" = EXCLUDED."lastHolderId",
      "lastFencingToken" = EXCLUDED."lastFencingToken",
      "state" = EXCLUDED."state",
      "lastStartedAt" = EXCLUDED."lastStartedAt",
      "lastCompletedAt" = NULL,
      "lastHealthyCheckAt" = EXCLUDED."lastHealthyCheckAt",
      "lastErrorCode" = NULL,
      "lastSummary" = NULL,
      "updatedAt" = EXCLUDED."updatedAt"
  `);
  return changed === 1;
}

function jsonSummary(summary: AccountDeletionWorkerSummary): Prisma.InputJsonObject {
  return {
    jobsProcessed: summary.jobsProcessed,
    objectsRemoved: summary.objectsRemoved,
    finalized: summary.finalized,
    retried: summary.retried,
    continuationRequired: summary.continuationRequired,
    errors: Object.fromEntries([...summary.errors].sort(([left], [right]) => left.localeCompare(right))),
  };
}

async function finishWorkerRun(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  runId: string,
  summary: AccountDeletionWorkerSummary,
): Promise<void> {
  const errorCode = summary.errors.keys().next().value ?? null;
  await database.$executeRaw(Prisma.sql`
    UPDATE "WorkerRun" AS "run"
    SET
      "state" = ${summary.state}::"WorkerRunState",
      "lastCompletedAt" = clock_timestamp(),
      "lastHealthyApplyAt" = CASE WHEN ${summary.state} = 'SUCCEEDED' THEN clock_timestamp() ELSE "run"."lastHealthyApplyAt" END,
      "lastInterruptedAt" = CASE WHEN ${summary.state} = 'INTERRUPTED' THEN clock_timestamp() ELSE "run"."lastInterruptedAt" END,
      "lastErrorCode" = ${errorCode},
      "lastSummary" = ${jsonSummary(summary)},
      "updatedAt" = clock_timestamp()
    WHERE "run"."name" = ${lease.name}
      AND "run"."lastRunId" = ${runId}::uuid
      AND "run"."lastHolderId" = ${lease.holderId}
      AND "run"."lastFencingToken" = ${lease.fencingToken}
  `);
}

async function executeAccountDeletionCleanupWorker(
  options: AccountDeletionWorkerOptions = {},
): Promise<AccountDeletionWorkerSummary> {
  const database = options.database ?? prisma;
  const maxJobs = boundedInteger(options.maxJobs, 25);
  const maxObjectsPerJob = boundedInteger(options.maxObjectsPerJob, 25);
  if (options.onlyUserId !== undefined && !/^[A-Za-z0-9_-]{1,191}$/.test(options.onlyUserId)) {
    throw new TypeError("Account deletion cleanup user ID is invalid");
  }

  const errors = new Map<string, number>();
  let jobsProcessed = 0;
  let objectsRemoved = 0;
  let finalized = 0;
  let retried = 0;
  let continuationRequired = false;
  let state: AccountDeletionWorkerSummary["state"] = "SUCCEEDED";
  const holderId = createWorkerHolderId();
  const runId = randomUUID();
  let lease = await acquireWorkerLease(WORKER_NAME, holderId, LEASE_TTL_MS, database);
  if (!lease) {
    return { state: "OVERLAP", leaseAcquired: false, jobsProcessed, objectsRemoved, finalized, retried, continuationRequired, errors };
  }

  if (!(await startWorkerRun(database, lease, runId))) {
    await releaseWorkerLease(lease, database).catch(() => false);
    return { state: "INTERRUPTED", leaseAcquired: true, fencingToken: lease.fencingToken, jobsProcessed, objectsRemoved, finalized, retried, continuationRequired: true, errors };
  }

  try {
    while (jobsProcessed < maxJobs) {
      if (options.signal?.aborted) { state = "INTERRUPTED"; continuationRequired = true; break; }
      const renewedBeforeClaim = await renewWorkerLease(lease, LEASE_TTL_MS, database);
      if (!renewedBeforeClaim) throw new LostCleanupClaimError("Account deletion cleanup lease was lost");
      lease = renewedBeforeClaim;
      const claim = await claimNextCleanup(database, lease, options.onlyUserId);
      if (!claim) break;
      jobsProcessed += 1;
      const objects = await database.accountDeletionStorageObject.findMany({
        where: { cleanupId: claim.id, removedAt: null },
        orderBy: { id: "asc" },
        take: maxObjectsPerJob + 1,
        select: { id: true, provider: true, objectKey: true },
      });
      const selected = objects.slice(0, maxObjectsPerJob);
      let failed = false;
      for (const object of selected) {
        if (options.signal?.aborted) {
          state = "INTERRUPTED";
          continuationRequired = true;
          await releaseCleanupForContinuation(database, lease, claim);
          failed = true;
          break;
        }
        try {
          const renewedBeforeProvider = await renewWorkerLease(lease, LEASE_TTL_MS, database);
          if (!renewedBeforeProvider) throw new LostCleanupClaimError("Account deletion cleanup lease was lost");
          lease = renewedBeforeProvider;
          await getStorageProvider(object.provider).remove(object.objectKey);
          await recordObjectRemoved(database, lease, claim, object.id);
          objectsRemoved += 1;
        } catch (error) {
          if (error instanceof LostCleanupClaimError) throw error;
          const code = classifyAccountDeletionFailure(error);
          await recordCleanupFailure(database, lease, claim, object.id, code);
          addError(errors, code);
          retried += 1;
          continuationRequired = true;
          state = "FAILED";
          failed = true;
          break;
        }
      }
      if (state === "INTERRUPTED") break;
      if (failed) continue;
      if (objects.length > maxObjectsPerJob) {
        await releaseCleanupForContinuation(database, lease, claim);
        continuationRequired = true;
        continue;
      }
      if (await finalizeCleanup(database, lease, claim)) finalized += 1;
      else {
        state = "INTERRUPTED";
        continuationRequired = true;
        addError(errors, "CLAIM_LOST");
        break;
      }
    }
    if (jobsProcessed === maxJobs) continuationRequired = true;
  } catch (error) {
    state = error instanceof LostCleanupClaimError ? "INTERRUPTED" : "FAILED";
    continuationRequired = true;
    addError(errors, error instanceof LostCleanupClaimError ? "CLAIM_LOST" : "WORKER_FAILURE");
  } finally {
    const summary: AccountDeletionWorkerSummary = {
      state,
      leaseAcquired: true,
      fencingToken: lease.fencingToken,
      jobsProcessed,
      objectsRemoved,
      finalized,
      retried,
      continuationRequired,
      errors,
    };
    await finishWorkerRun(database, lease, runId, summary).catch(() => undefined);
    await releaseWorkerLease(lease, database).catch(() => false);
  }

  return {
    state,
    leaseAcquired: true,
    fencingToken: lease.fencingToken,
    jobsProcessed,
    objectsRemoved,
    finalized,
    retried,
    continuationRequired,
    errors,
  };
}

export async function runAccountDeletionCleanupWorker(
  options: AccountDeletionWorkerOptions = {},
): Promise<AccountDeletionWorkerSummary> {
  return measureWorkerRun(WORKER_NAME, () => executeAccountDeletionCleanupWorker(options));
}
