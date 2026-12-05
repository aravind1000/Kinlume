import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getStorageProvider, type StorageProvider } from "@/server/providers/storage";
import { measureWorkerRun } from "@/server/workers/observability";
import {
  acquireWorkerLease,
  createWorkerClaimIdentity,
  createWorkerHolderId,
  releaseWorkerLease,
  renewWorkerLease,
  type WorkerLeaseGrant,
} from "@/server/services/worker-lease";

const WORKER_NAME = "storage-object-cleanup";
const LEASE_TTL_MS = 15 * 60_000;
const CLAIM_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 8;
const MAX_LIMIT = 200;
const RETRY_CAP_MS = 6 * 60 * 60_000;
const usage = "Usage: npm run storage:cleanup -- [--limit=1..200]";

export type ClaimedStorageObject = Readonly<{
  id: string;
  provider: string;
  objectKey: string;
  attemptCount: number;
  claimId: string;
  claimFencingToken: bigint;
}>;

type StorageRemover = Pick<StorageProvider, "remove">;

export type StorageCleanupWorkerOptions = Readonly<{
  maxObjects?: number;
  onlyObjectId?: string;
  signal?: AbortSignal;
  database?: PrismaClient;
  providerFor?: (providerName: string) => StorageRemover;
}>;

export type StorageCleanupWorkerSummary = Readonly<{
  state: "SUCCEEDED" | "OVERLAP" | "INTERRUPTED" | "FAILED";
  leaseAcquired: boolean;
  fencingToken?: bigint;
  claimed: number;
  removed: number;
  retried: number;
  deadLettered: number;
  continuationRequired: boolean;
  errors: ReadonlyMap<string, number>;
}>;

class LostStorageCleanupClaimError extends Error {}

function boundedLimit(value: number | undefined, fallback: number): number {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > MAX_LIMIT) throw new RangeError(usage);
  return selected;
}

export function parseStorageCleanupWorkerOptions(args: readonly string[]): { maxObjects: number } {
  if (args.some((argument) => !/^--limit=\d+$/.test(argument))) throw new Error(usage);
  const limits = args.filter((argument) => argument.startsWith("--limit="));
  if (limits.length > 1) throw new Error(usage);
  try {
    return { maxObjects: boundedLimit(Number(limits[0]?.slice("--limit=".length) ?? "50"), 50) };
  } catch {
    throw new Error(usage);
  }
}

export function classifyStorageCleanupFailure(error: unknown): "STORAGE_REMOVE_FAILED" {
  // Provider messages may contain credentials, bucket names, or opaque keys.
  void error;
  return "STORAGE_REMOVE_FAILED";
}

export function storageCleanupFailureDisposition(attemptCount: number): "RETRY" | "DEAD_LETTER" {
  return attemptCount >= MAX_ATTEMPTS ? "DEAD_LETTER" : "RETRY";
}

export function storageCleanupRetryDelayMs(objectId: string, attemptCount: number): number {
  const boundedAttempt = Math.max(1, Math.min(16, Math.trunc(attemptCount)));
  const base = Math.min(RETRY_CAP_MS, 60_000 * (2 ** (boundedAttempt - 1)));
  const hash = createHash("sha256").update(`${objectId}:${boundedAttempt}`, "utf8").digest();
  const jitter = 0.8 + (hash.readUInt16BE(0) / 0xffff) * 0.4;
  return Math.min(RETRY_CAP_MS, Math.max(1_000, Math.round(base * jitter)));
}

function selectedObjectPredicate(objectId: string | undefined): Prisma.Sql {
  return objectId ? Prisma.sql`AND "object"."id" = ${objectId}` : Prisma.empty;
}

export async function claimNextStorageObjectForCleanup(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  onlyObjectId?: string,
): Promise<ClaimedStorageObject | null> {
  const claim = createWorkerClaimIdentity(lease);
  const rows = await database.$queryRaw<Array<ClaimedStorageObject>>(Prisma.sql`
    WITH "cleanupClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now"),
    "candidate" AS (
      SELECT "object"."id"
      FROM "StorageObject" AS "object", "cleanupClock"
      WHERE (
        ("object"."status" = 'PENDING_UPLOAD' AND "object"."expiresAt" <= "cleanupClock"."now")
        OR ("object"."status" = 'STAGED' AND "object"."expiresAt" <= "cleanupClock"."now")
        OR ("object"."status" = 'DELETE_PENDING' AND ("object"."nextAttemptAt" IS NULL OR "object"."nextAttemptAt" <= "cleanupClock"."now"))
        OR ("object"."status" = 'DELETE_IN_PROGRESS' AND "object"."claimExpiresAt" <= "cleanupClock"."now")
        OR ("object"."status" = 'ATTACHED'
          AND NOT EXISTS (SELECT 1 FROM "Profile" WHERE "avatarStorageObjectId" = "object"."id")
          AND NOT EXISTS (SELECT 1 FROM "MessageAttachment" WHERE "storageObjectId" = "object"."id")
          AND NOT EXISTS (SELECT 1 FROM "PostImage" WHERE "storageObjectId" = "object"."id"))
      )
      AND "object"."status" <> 'DELETE_FAILED'
      AND NOT EXISTS (SELECT 1 FROM "Profile" WHERE "avatarStorageObjectId" = "object"."id")
      AND NOT EXISTS (SELECT 1 FROM "MessageAttachment" WHERE "storageObjectId" = "object"."id")
      AND NOT EXISTS (SELECT 1 FROM "PostImage" WHERE "storageObjectId" = "object"."id")
      ${selectedObjectPredicate(onlyObjectId)}
      ORDER BY COALESCE("object"."nextAttemptAt", "object"."expiresAt", "object"."createdAt"), "object"."id"
      FOR UPDATE OF "object" SKIP LOCKED
      LIMIT 1
    )
    UPDATE "StorageObject" AS "object"
    SET
      "status" = 'DELETE_IN_PROGRESS',
      "claimId" = ${claim.claimId}::uuid,
      "claimFencingToken" = ${claim.claimFencingToken},
      "claimExpiresAt" = "cleanupClock"."now" + (${CLAIM_TTL_MS} * INTERVAL '1 millisecond'),
      "attemptCount" = "object"."attemptCount" + 1,
      "lastErrorCode" = NULL,
      "updatedAt" = "cleanupClock"."now"
    FROM "cleanupClock"
    WHERE "object"."id" = (SELECT "id" FROM "candidate")
      AND EXISTS (
        SELECT 1 FROM "WorkerLease"
        WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId}
          AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > "cleanupClock"."now"
      )
    RETURNING "object"."id", "object"."provider", "object"."objectKey", "object"."attemptCount",
      "object"."claimId"::text AS "claimId", "object"."claimFencingToken"
  `);
  const row = rows[0];
  if (!row) return null;
  if (typeof row.id !== "string" || typeof row.provider !== "string" || typeof row.objectKey !== "string"
    || !Number.isSafeInteger(row.attemptCount) || typeof row.claimId !== "string" || typeof row.claimFencingToken !== "bigint") {
    throw new Error("PostgreSQL returned an invalid storage cleanup claim");
  }
  return Object.freeze(row);
}

export async function finalizeStorageObjectCleanup(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  claim: ClaimedStorageObject,
): Promise<boolean> {
  const rows = await database.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH "cleanupClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
    DELETE FROM "StorageObject" AS "object"
    USING "cleanupClock"
    WHERE "object"."id" = ${claim.id}
      AND "object"."status" = 'DELETE_IN_PROGRESS'
      AND "object"."claimId" = ${claim.claimId}::uuid
      AND "object"."claimFencingToken" = ${claim.claimFencingToken}
      AND "object"."claimExpiresAt" > "cleanupClock"."now"
      AND NOT EXISTS (SELECT 1 FROM "Profile" WHERE "avatarStorageObjectId" = "object"."id")
      AND NOT EXISTS (SELECT 1 FROM "MessageAttachment" WHERE "storageObjectId" = "object"."id")
      AND NOT EXISTS (SELECT 1 FROM "PostImage" WHERE "storageObjectId" = "object"."id")
      AND EXISTS (
        SELECT 1 FROM "WorkerLease"
        WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId}
          AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > "cleanupClock"."now"
      )
    RETURNING "object"."id"
  `);
  return rows.length === 1;
}

async function recordStorageCleanupFailure(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  claim: ClaimedStorageObject,
  errorCode: string,
): Promise<"RETRY" | "DEAD_LETTER"> {
  const disposition = storageCleanupFailureDisposition(claim.attemptCount);
  const retryDelayMs = storageCleanupRetryDelayMs(claim.id, claim.attemptCount);
  const rows = await database.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH "cleanupClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
    UPDATE "StorageObject" AS "object"
    SET
      "status" = ${disposition === "DEAD_LETTER" ? "DELETE_FAILED" : "DELETE_PENDING"}::"StorageLifecycleStatus",
      "deleteRequestedAt" = COALESCE("object"."deleteRequestedAt", "cleanupClock"."now"),
      "nextAttemptAt" = ${disposition === "DEAD_LETTER" ? null : Prisma.sql`"cleanupClock"."now" + (${retryDelayMs} * INTERVAL '1 millisecond')`},
      "claimId" = NULL,
      "claimFencingToken" = NULL,
      "claimExpiresAt" = NULL,
      "expiresAt" = NULL,
      "lastErrorCode" = ${errorCode},
      "updatedAt" = "cleanupClock"."now"
    FROM "cleanupClock"
    WHERE "object"."id" = ${claim.id}
      AND "object"."status" = 'DELETE_IN_PROGRESS'
      AND "object"."claimId" = ${claim.claimId}::uuid
      AND "object"."claimFencingToken" = ${claim.claimFencingToken}
      AND EXISTS (
        SELECT 1 FROM "WorkerLease"
        WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId}
          AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > "cleanupClock"."now"
      )
    RETURNING "object"."id"
  `);
  if (rows.length !== 1) throw new LostStorageCleanupClaimError("Storage cleanup claim was lost");
  return disposition;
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
      SELECT 1 FROM "WorkerLease" WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId}
        AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > clock_timestamp()
    )
    ON CONFLICT ("name") DO UPDATE SET
      "lastRunId" = EXCLUDED."lastRunId", "lastHolderId" = EXCLUDED."lastHolderId",
      "lastFencingToken" = EXCLUDED."lastFencingToken", "state" = EXCLUDED."state",
      "lastStartedAt" = EXCLUDED."lastStartedAt", "lastCompletedAt" = NULL,
      "lastHealthyCheckAt" = EXCLUDED."lastHealthyCheckAt", "lastErrorCode" = NULL,
      "lastSummary" = NULL, "updatedAt" = EXCLUDED."updatedAt"
  `);
  return changed === 1;
}

function jsonSummary(summary: StorageCleanupWorkerSummary): Prisma.InputJsonObject {
  return {
    claimed: summary.claimed,
    removed: summary.removed,
    retried: summary.retried,
    deadLettered: summary.deadLettered,
    continuationRequired: summary.continuationRequired,
    errors: Object.fromEntries([...summary.errors].sort(([left], [right]) => left.localeCompare(right))),
  };
}

async function finishWorkerRun(database: PrismaClient, lease: WorkerLeaseGrant, runId: string, summary: StorageCleanupWorkerSummary): Promise<void> {
  const errorCode = summary.errors.keys().next().value ?? null;
  await database.$executeRaw(Prisma.sql`
    UPDATE "WorkerRun" AS "run"
    SET "state" = ${summary.state}::"WorkerRunState", "lastCompletedAt" = clock_timestamp(),
      "lastHealthyApplyAt" = CASE WHEN ${summary.state} = 'SUCCEEDED' THEN clock_timestamp() ELSE "run"."lastHealthyApplyAt" END,
      "lastInterruptedAt" = CASE WHEN ${summary.state} = 'INTERRUPTED' THEN clock_timestamp() ELSE "run"."lastInterruptedAt" END,
      "lastErrorCode" = ${errorCode}, "lastSummary" = ${jsonSummary(summary)}, "updatedAt" = clock_timestamp()
    WHERE "run"."name" = ${lease.name} AND "run"."lastRunId" = ${runId}::uuid
      AND "run"."lastHolderId" = ${lease.holderId} AND "run"."lastFencingToken" = ${lease.fencingToken}
  `);
}

function addError(errors: Map<string, number>, code: string): void {
  errors.set(code, (errors.get(code) ?? 0) + 1);
}

async function executeStorageCleanupWorker(options: StorageCleanupWorkerOptions): Promise<StorageCleanupWorkerSummary> {
  const database = options.database ?? prisma;
  const providerFor = options.providerFor ?? getStorageProvider;
  const maxObjects = boundedLimit(options.maxObjects, 50);
  if (options.onlyObjectId !== undefined && !/^[A-Za-z0-9_-]{1,191}$/.test(options.onlyObjectId)) throw new TypeError("Storage object ID is invalid");
  const errors = new Map<string, number>();
  let claimed = 0;
  let removed = 0;
  let retried = 0;
  let deadLettered = 0;
  let continuationRequired = false;
  let state: StorageCleanupWorkerSummary["state"] = "SUCCEEDED";
  const holderId = createWorkerHolderId();
  const runId = randomUUID();
  let lease = await acquireWorkerLease(WORKER_NAME, holderId, LEASE_TTL_MS, database);
  if (!lease) return { state: "OVERLAP", leaseAcquired: false, claimed, removed, retried, deadLettered, continuationRequired, errors };
  if (!(await startWorkerRun(database, lease, runId))) {
    await releaseWorkerLease(lease, database).catch(() => false);
    return { state: "INTERRUPTED", leaseAcquired: true, fencingToken: lease.fencingToken, claimed, removed, retried, deadLettered, continuationRequired: true, errors };
  }
  try {
    while (claimed < maxObjects) {
      if (options.signal?.aborted) { state = "INTERRUPTED"; continuationRequired = true; break; }
      const renewed = await renewWorkerLease(lease, LEASE_TTL_MS, database);
      if (!renewed) throw new LostStorageCleanupClaimError("Storage cleanup lease was lost");
      lease = renewed;
      const work = await claimNextStorageObjectForCleanup(database, lease, options.onlyObjectId);
      if (!work) break;
      claimed += 1;
      try {
        const current = await renewWorkerLease(lease, LEASE_TTL_MS, database);
        if (!current) throw new LostStorageCleanupClaimError("Storage cleanup lease was lost");
        lease = current;
        // Provider I/O is deliberately outside all database transactions.
        await providerFor(work.provider).remove(work.objectKey);
        if (!(await finalizeStorageObjectCleanup(database, lease, work))) throw new LostStorageCleanupClaimError("Storage cleanup claim was lost");
        removed += 1;
      } catch (error) {
        if (error instanceof LostStorageCleanupClaimError) throw error;
        const code = classifyStorageCleanupFailure(error);
        const disposition = await recordStorageCleanupFailure(database, lease, work, code);
        addError(errors, code);
        state = "FAILED";
        continuationRequired = true;
        if (disposition === "DEAD_LETTER") deadLettered += 1;
        else retried += 1;
      }
      if (options.onlyObjectId) break;
    }
    if (claimed === maxObjects) continuationRequired = true;
  } catch (error) {
    state = error instanceof LostStorageCleanupClaimError ? "INTERRUPTED" : "FAILED";
    continuationRequired = true;
    addError(errors, error instanceof LostStorageCleanupClaimError ? "CLAIM_LOST" : "WORKER_FAILURE");
  } finally {
    const summary = { state, leaseAcquired: true as const, fencingToken: lease.fencingToken, claimed, removed, retried, deadLettered, continuationRequired, errors };
    await finishWorkerRun(database, lease, runId, summary).catch(() => undefined);
    await releaseWorkerLease(lease, database).catch(() => false);
  }
  return { state, leaseAcquired: true, fencingToken: lease.fencingToken, claimed, removed, retried, deadLettered, continuationRequired, errors };
}

export async function runStorageCleanupWorker(options: StorageCleanupWorkerOptions = {}): Promise<StorageCleanupWorkerSummary> {
  return measureWorkerRun(WORKER_NAME, () => executeStorageCleanupWorker(options));
}
