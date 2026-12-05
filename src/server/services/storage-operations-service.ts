import {
  Prisma,
  type PrismaClient,
  type StorageLifecycleStatus,
  type StoragePurpose,
} from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { conflict, notFound } from "@/lib/http/errors";
import {
  lockAndRequireAdminElevation,
  type AdminElevationCredential,
} from "@/server/services/admin-elevation-service";

const deadLetterSelect = {
  id: true,
  purpose: true,
  attemptCount: true,
  lastErrorCode: true,
  updatedAt: true,
} as const;

type DeadLetterRow = Readonly<{
  id: string;
  purpose: StoragePurpose;
  attemptCount: number;
  lastErrorCode: string | null;
  updatedAt: Date;
}>;

type LockedStorageObject = Readonly<{
  id: string;
  purpose: StoragePurpose;
  status: StorageLifecycleStatus;
  attemptCount: number;
  deleteRequestedAt: Date | null;
  databaseNow: Date;
}>;

function boundedLimit(limit: number): number {
  if (!Number.isSafeInteger(limit)) return 50;
  return Math.min(100, Math.max(1, limit));
}

function projectDeadLetter(row: DeadLetterRow): DeadLetterRow {
  return {
    id: row.id,
    purpose: row.purpose,
    attemptCount: row.attemptCount,
    lastErrorCode: row.lastErrorCode,
    updatedAt: row.updatedAt,
  };
}

export async function listStorageDeadLetters(limit = 50, database: PrismaClient = prisma): Promise<DeadLetterRow[]> {
  const rows = await database.storageObject.findMany({
    where: { status: "DELETE_FAILED" },
    select: deadLetterSelect,
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: boundedLimit(limit),
  });
  return rows.map(projectDeadLetter);
}

export async function retryFailedStorageObject(
  credential: AdminElevationCredential,
  objectId: string,
  database: PrismaClient = prisma,
): Promise<DeadLetterRow> {
  return database.$transaction(async (tx) => {
    await lockAndRequireAdminElevation(tx, credential);
    const rows = await tx.$queryRaw<LockedStorageObject[]>(Prisma.sql`
      WITH "storageClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
      SELECT "object"."id", "object"."purpose", "object"."status", "object"."attemptCount",
        "object"."deleteRequestedAt", "storageClock"."now" AS "databaseNow"
      FROM "StorageObject" AS "object", "storageClock"
      WHERE "object"."id" = ${objectId}
      FOR UPDATE OF "object"
    `);
    const existing = rows[0];
    if (!existing) throw notFound("Storage cleanup item");
    if (existing.status !== "DELETE_FAILED") throw conflict("Storage cleanup item is not awaiting operator retry");

    const updated = await tx.storageObject.update({
      where: { id: existing.id },
      data: {
        status: "DELETE_PENDING",
        attemptCount: 0,
        nextAttemptAt: existing.databaseNow,
        deleteRequestedAt: existing.deleteRequestedAt ?? existing.databaseNow,
        expiresAt: null,
        claimId: null,
        claimFencingToken: null,
        claimExpiresAt: null,
        lastErrorCode: null,
      },
      select: deadLetterSelect,
    });
    await tx.auditLog.create({
      data: {
        actorId: credential.userId,
        action: "ADMIN_RETRY_STORAGE_CLEANUP",
        entityType: "StorageObject",
        entityId: existing.id,
        metadata: {
          purpose: existing.purpose,
          previousAttemptCount: existing.attemptCount,
        },
      },
    });
    return projectDeadLetter(updated);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}
