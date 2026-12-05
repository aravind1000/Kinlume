import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";

const workerNamePattern = /^[a-z0-9](?:[a-z0-9:-]{0,98}[a-z0-9])?$/;
const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maximumLeaseTtlMs = 86_400_000;

export type WorkerLeaseGrant = Readonly<{
  name: string;
  holderId: string;
  fencingToken: bigint;
  heartbeatAt: Date;
  expiresAt: Date;
}>;

export type WorkerClaimIdentity = Readonly<{
  claimId: string;
  claimHolderId: string;
  claimFencingToken: bigint;
}>;

export type WorkerLeaseDatabase = {
  $queryRaw(query: Prisma.Sql): Promise<unknown>;
};

type LeaseRow = {
  name: string;
  holderId: string;
  fencingToken: bigint;
  heartbeatAt: Date;
  expiresAt: Date;
};

function validateWorkerName(name: string): void {
  if (!workerNamePattern.test(name)) {
    throw new TypeError("Worker lease name must be a lowercase operation key");
  }
}

function validateHolderId(holderId: string): void {
  if (!uuidV4Pattern.test(holderId)) {
    throw new TypeError("Worker lease holder must be a per-run UUID nonce");
  }
}

function validateTtl(ttlMs: number): void {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > maximumLeaseTtlMs) {
    throw new RangeError("Worker lease TTL must be an integer from 1 to 86400000 milliseconds");
  }
}

function validateFence(fencingToken: bigint): void {
  if (fencingToken <= 0n) throw new RangeError("Worker lease fencing token must be positive");
}

function validateIdentity(lease: Pick<WorkerLeaseGrant, "name" | "holderId" | "fencingToken">): void {
  validateWorkerName(lease.name);
  validateHolderId(lease.holderId);
  validateFence(lease.fencingToken);
}

function leaseRow(value: unknown): WorkerLeaseGrant | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const row = value[0] as Partial<LeaseRow>;
  if (
    typeof row.name !== "string"
    || typeof row.holderId !== "string"
    || typeof row.fencingToken !== "bigint"
    || !(row.heartbeatAt instanceof Date)
    || Number.isNaN(row.heartbeatAt.getTime())
    || !(row.expiresAt instanceof Date)
    || Number.isNaN(row.expiresAt.getTime())
  ) {
    throw new Error("PostgreSQL returned an invalid worker lease row");
  }
  return Object.freeze({
    name: row.name,
    holderId: row.holderId,
    fencingToken: row.fencingToken,
    heartbeatAt: row.heartbeatAt,
    expiresAt: row.expiresAt,
  });
}

export function createWorkerHolderId(): string {
  return randomUUID();
}

export function createWorkerClaimIdentity(lease: WorkerLeaseGrant): WorkerClaimIdentity {
  validateIdentity(lease);
  return Object.freeze({
    claimId: randomUUID(),
    claimHolderId: lease.holderId,
    claimFencingToken: lease.fencingToken,
  });
}

/**
 * Acquires an unheld or expired lease in one PostgreSQL statement. The
 * database clock controls both eligibility and expiry, and the fencing token
 * advances only when this statement acquires the lease.
 */
export async function acquireWorkerLease(
  name: string,
  holderId: string,
  ttlMs: number,
  database: WorkerLeaseDatabase = prisma,
): Promise<WorkerLeaseGrant | null> {
  validateWorkerName(name);
  validateHolderId(holderId);
  validateTtl(ttlMs);

  const rows = await database.$queryRaw(Prisma.sql`
    WITH "leaseClock" AS MATERIALIZED (
      SELECT clock_timestamp() AS "now"
    ), "acquired" AS (
      INSERT INTO "WorkerLease" (
        "name", "holderId", "fencingToken", "heartbeatAt", "expiresAt", "createdAt", "updatedAt"
      )
      SELECT
        ${name},
        ${holderId},
        1,
        "leaseClock"."now",
        "leaseClock"."now" + (${ttlMs} * INTERVAL '1 millisecond'),
        "leaseClock"."now",
        "leaseClock"."now"
      FROM "leaseClock"
      ON CONFLICT ("name") DO UPDATE SET
        "holderId" = EXCLUDED."holderId",
        "fencingToken" = "WorkerLease"."fencingToken" + 1,
        "heartbeatAt" = (SELECT "now" FROM "leaseClock"),
        "expiresAt" = (SELECT "now" FROM "leaseClock") + (${ttlMs} * INTERVAL '1 millisecond'),
        "updatedAt" = (SELECT "now" FROM "leaseClock")
      WHERE
        "WorkerLease"."holderId" IS NULL
        OR "WorkerLease"."expiresAt" <= (SELECT "now" FROM "leaseClock")
      RETURNING "name", "holderId", "fencingToken", "heartbeatAt", "expiresAt"
    )
    SELECT "name", "holderId", "fencingToken", "heartbeatAt", "expiresAt"
    FROM "acquired"
  `);
  return leaseRow(rows);
}

/** Renews only the exact, still-unexpired fenced lease. */
export async function renewWorkerLease(
  lease: WorkerLeaseGrant,
  ttlMs: number,
  database: WorkerLeaseDatabase = prisma,
): Promise<WorkerLeaseGrant | null> {
  validateIdentity(lease);
  validateTtl(ttlMs);
  const rows = await database.$queryRaw(Prisma.sql`
    WITH "leaseClock" AS MATERIALIZED (
      SELECT clock_timestamp() AS "now"
    )
    UPDATE "WorkerLease" AS "lease"
    SET
      "heartbeatAt" = "leaseClock"."now",
      "expiresAt" = "leaseClock"."now" + (${ttlMs} * INTERVAL '1 millisecond'),
      "updatedAt" = "leaseClock"."now"
    FROM "leaseClock"
    WHERE
      "lease"."name" = ${lease.name}
      AND "lease"."holderId" = ${lease.holderId}
      AND "lease"."fencingToken" = ${lease.fencingToken}
      AND "lease"."expiresAt" > "leaseClock"."now"
    RETURNING "lease"."name", "lease"."holderId", "lease"."fencingToken", "lease"."heartbeatAt", "lease"."expiresAt"
  `);
  return leaseRow(rows);
}

/**
 * Releases only the exact lease identity. Expiry is deliberately not a
 * predicate: a holder may clean up after expiry until a takeover advances the
 * token. Release clears ownership but never resets the monotonic token.
 */
export async function releaseWorkerLease(
  lease: WorkerLeaseGrant,
  database: WorkerLeaseDatabase = prisma,
): Promise<boolean> {
  validateIdentity(lease);
  const rows = await database.$queryRaw(Prisma.sql`
    WITH "leaseClock" AS MATERIALIZED (
      SELECT clock_timestamp() AS "now"
    )
    UPDATE "WorkerLease" AS "lease"
    SET
      "holderId" = NULL,
      "heartbeatAt" = NULL,
      "expiresAt" = NULL,
      "updatedAt" = "leaseClock"."now"
    FROM "leaseClock"
    WHERE
      "lease"."name" = ${lease.name}
      AND "lease"."holderId" = ${lease.holderId}
      AND "lease"."fencingToken" = ${lease.fencingToken}
    RETURNING "lease"."name"
  `);
  return Array.isArray(rows) && rows.length === 1;
}

/** Read-only current-fence check for preflight and health code. */
export async function isWorkerLeaseCurrent(
  lease: WorkerLeaseGrant,
  database: WorkerLeaseDatabase = prisma,
): Promise<boolean> {
  validateIdentity(lease);
  const rows = await database.$queryRaw(Prisma.sql`
    SELECT "name"
    FROM "WorkerLease"
    WHERE
      "name" = ${lease.name}
      AND "holderId" = ${lease.holderId}
      AND "fencingToken" = ${lease.fencingToken}
      AND "expiresAt" > clock_timestamp()
  `);
  return Array.isArray(rows) && rows.length === 1;
}
