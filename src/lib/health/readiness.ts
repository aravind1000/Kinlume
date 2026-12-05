import type { Prisma } from "@prisma/client";

import { getEnv, type ServerEnv } from "@/lib/config/env";
import { RELEASE_SCHEMA_VERSION } from "@/lib/db/migration-manifest";
import { assertReleaseDatabaseObjects, readReleaseDatabaseObjects } from "@/lib/db/release-constraints";
import { prisma } from "@/lib/db/prisma";
import {
  assertReleaseMigrationLedger,
  assertReleasePlanCatalog,
  type AppliedMigrationLedgerRow,
  type ReleasePlanCatalogRow,
} from "@/lib/db/release-schema";
import { CURRENT_LEGAL_DOCUMENTS, hasCurrentLegalDocumentIdentity } from "@/lib/legal";

export type ReadinessStatus = Readonly<{
  ready: boolean;
  releaseVersion: typeof RELEASE_SCHEMA_VERSION;
  checks: Readonly<{
    database: "up" | "down";
    migrations: "current" | "unavailable";
    schema: "current" | "unavailable";
    catalogs: "current" | "unavailable";
    configuration: "valid" | "invalid";
  }>;
}>;

const READINESS_POOL_WAIT_MS = 500;
const READINESS_TRANSACTION_TIMEOUT_MS = 3_000;

export { assertReleaseMigrationLedger, type AppliedMigrationLedgerRow } from "@/lib/db/release-schema";

type MutableChecks = {
  -readonly [Key in keyof ReadinessStatus["checks"]]: ReadinessStatus["checks"][Key];
};

type LegalCatalogRow = Readonly<{
  kind: string;
  version: string;
  contentHash: string;
  effectiveAt: Date;
}>;

function unavailableChecks(configuration: "valid" | "invalid"): MutableChecks {
  return {
    database: "down",
    migrations: "unavailable",
    schema: "unavailable",
    catalogs: "unavailable",
    configuration,
  };
}

function status(ready: boolean, checks: MutableChecks): ReadinessStatus {
  return {
    ready,
    releaseVersion: RELEASE_SCHEMA_VERSION,
    checks: { ...checks },
  };
}

function readValidatedConfiguration(): ServerEnv {
  const env = getEnv();
  if (!(new Set(["open", "invitation-only", "closed"])).has(env.REGISTRATION_MODE)) {
    throw new Error("Registration configuration is invalid");
  }
  return env;
}

function assertPrivateMediaAdmission(rows: readonly { valid: boolean }[]): void {
  if (rows.length !== 1 || rows[0]?.valid !== true) {
    throw new Error("Private media has not passed release admission");
  }
}

function assertCurrentLegalCatalog(rows: readonly LegalCatalogRow[]): void {
  if (!Object.values(CURRENT_LEGAL_DOCUMENTS).every((document) => rows.some((record) => (
    record.kind === document.kind && hasCurrentLegalDocumentIdentity(record)
  )))) {
    throw new Error("Database legal catalog does not match the release catalog");
  }
}

function allowsLoopbackDemoMediaAdmissionBypass(env: ServerEnv): boolean {
  if (!env.ALLOW_INSECURE_PRODUCTION_PROVIDERS) return false;
  const hostname = new URL(env.NEXT_PUBLIC_APP_URL).hostname.toLowerCase();
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

async function verifyReleaseDatabase(
  tx: Prisma.TransactionClient,
  env: ServerEnv,
  checks: MutableChecks,
): Promise<void> {
  // This executes inside Prisma's bounded interactive transaction. PostgreSQL
  // therefore cancels an individual statement before Prisma's transaction
  // timeout, without leaving background work behind a JavaScript timer race.
  await tx.$executeRaw`SET LOCAL statement_timeout = '2500ms'`;
  await tx.$queryRaw`SELECT 1 AS "connected"`;
  checks.database = "up";

  const migrationRows = await tx.$queryRaw<AppliedMigrationLedgerRow[]>`
    SELECT
      "id",
      "migration_name" AS "migrationName",
      "checksum",
      "started_at" AS "startedAt",
      "finished_at" AS "finishedAt",
      "rolled_back_at" AS "rolledBackAt",
      "applied_steps_count" AS "appliedStepsCount"
    FROM "_prisma_migrations"
  `;
  assertReleaseMigrationLedger(migrationRows);
  checks.migrations = "current";

  assertReleaseDatabaseObjects(await readReleaseDatabaseObjects(tx));

  // The production-mode browser harness deliberately runs seeded demo data on
  // loopback with mock/local providers. That non-public path may bypass media
  // admission, but a public origin remains fail-closed even if the general
  // insecure-provider escape hatch was mistakenly enabled.
  if (env.NODE_ENV === "production" && !allowsLoopbackDemoMediaAdmissionBypass(env)) {
    const privateMediaAdmission = await tx.$queryRaw<Array<{ valid: boolean }>>`
      SELECT (
        EXISTS (
          SELECT 1
          FROM "WorkerRun"
          WHERE "name" = 'private-media-reconciliation'
            AND "state" = 'SUCCEEDED'
            AND "lastErrorCode" IS NULL
            AND "lastHealthyCheckAt" >= clock_timestamp() - INTERVAL '24 hours'
            AND "lastHealthyApplyAt" >= clock_timestamp() - INTERVAL '24 hours'
            AND ("lastSummary" ->> 'unmanagedAvatarCount')::integer = 0
            AND ("lastSummary" ->> 'unmanagedAttachmentCount')::integer = 0
          LIMIT 1
        )
        AND EXISTS (
          SELECT 1
          FROM "WorkerRun"
          WHERE "name" = 'storage-object-cleanup'
            AND "state" = 'SUCCEEDED'
            AND "lastErrorCode" IS NULL
            AND "lastHealthyCheckAt" >= clock_timestamp() - INTERVAL '24 hours'
            AND "lastHealthyApplyAt" >= clock_timestamp() - INTERVAL '24 hours'
            AND ("lastSummary" ->> 'continuationRequired')::boolean = false
            AND COALESCE(("lastSummary" ->> 'deadLettered')::integer, 0) = 0
            AND COALESCE("lastSummary" -> 'errors', '{}'::jsonb) = '{}'::jsonb
          LIMIT 1
        )
        AND NOT EXISTS (
          SELECT 1
          FROM "Profile" profile
          JOIN "User" member ON member."id" = profile."userId"
          LEFT JOIN "StorageObject" object ON object."id" = profile."avatarStorageObjectId"
          WHERE member."status" = 'ACTIVE'
            AND (profile."avatarUrl" IS NOT NULL OR profile."avatarStorageObjectId" IS NOT NULL)
            AND (
              profile."avatarStorageObjectId" IS NULL
              OR object."id" IS NULL
              OR object."purpose" <> 'PROFILE_AVATAR'
              OR object."status" <> 'ATTACHED'
              OR object."sanitizerVersion" IS NULL
              OR object."checksum" IS NULL
              OR object."checksum" !~ '^[0-9a-f]{64}$'
              OR object."width" IS NULL OR object."width" <= 0
              OR object."height" IS NULL OR object."height" <= 0
              OR profile."avatarUrl" IS DISTINCT FROM '/api/media/' || object."id"
            )
          LIMIT 1
        )
        AND NOT EXISTS (
          SELECT 1
          FROM "MessageAttachment" attachment
          JOIN "Message" message ON message."id" = attachment."messageId"
          JOIN "Conversation" conversation ON conversation."id" = message."conversationId"
          LEFT JOIN "StorageObject" object ON object."id" = attachment."storageObjectId"
          WHERE message."deletedAt" IS NULL
            AND conversation."status" = 'ACTIVE'
            AND (
              attachment."storageObjectId" IS NULL
              OR object."id" IS NULL
              OR object."purpose" NOT IN ('MESSAGE_IMAGE', 'MESSAGE_FILE')
              OR object."status" <> 'ATTACHED'
              OR object."sanitizerVersion" IS NULL
              OR object."checksum" IS NULL
              OR object."checksum" !~ '^[0-9a-f]{64}$'
              OR (object."purpose" = 'MESSAGE_IMAGE' AND (object."width" IS NULL OR object."width" <= 0 OR object."height" IS NULL OR object."height" <= 0))
              OR (object."purpose" = 'MESSAGE_FILE' AND object."sanitizerVersion" <> 'kinlume-file-signature-v1')
              OR object."conversationId" IS DISTINCT FROM message."conversationId"
            )
          LIMIT 1
        )
        AND NOT EXISTS (
          SELECT 1
          FROM "StorageObject"
          WHERE "status" = 'DELETE_FAILED'
             OR ("status" IN ('PENDING_UPLOAD', 'STAGED') AND "expiresAt" <= clock_timestamp())
             OR ("status" = 'DELETE_PENDING' AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= clock_timestamp()))
             OR ("status" = 'DELETE_IN_PROGRESS' AND ("claimExpiresAt" IS NULL OR "claimExpiresAt" <= clock_timestamp()))
          LIMIT 1
        )
      ) AS "valid"
    `;
    assertPrivateMediaAdmission(privateMediaAdmission);
  }
  checks.schema = "current";

  const legalDocuments = await tx.$queryRaw<LegalCatalogRow[]>`
    SELECT "kind"::text AS "kind", "version", "contentHash", "effectiveAt"
    FROM "LegalDocumentVersion"
  `;
  assertCurrentLegalCatalog(legalDocuments);

  const plans = await tx.$queryRaw<ReleasePlanCatalogRow[]>`
    SELECT
      "code"::text AS "code",
      "name",
      "dailyDiscoveryLimit",
      "monthlyAIQueryLimit",
      "monthlyAdvancedSearchLimit",
      "monthlyCompilerLimit",
      "monthlyOpportunityLimit",
      "active"
    FROM "Plan"
  `;
  assertReleasePlanCatalog(plans);
  checks.catalogs = "current";

  if (env.RATE_LIMIT_PROVIDER === "database") {
    await tx.$queryRaw`SELECT "key", "count", "resetAt" FROM "RateLimitBucket" LIMIT 1`;
  }
}

async function runReadinessProbe(): Promise<ReadinessStatus> {
  const checks = unavailableChecks("invalid");
  let env: ServerEnv;
  try {
    env = readValidatedConfiguration();
    checks.configuration = "valid";
  } catch {
    return status(false, checks);
  }

  try {
    await prisma.$transaction(
      (tx) => verifyReleaseDatabase(tx, env, checks),
      { maxWait: READINESS_POOL_WAIT_MS, timeout: READINESS_TRANSACTION_TIMEOUT_MS },
    );
    return status(true, checks);
  } catch {
    return status(false, checks);
  }
}

let inFlightProbe: Promise<ReadinessStatus> | undefined;

export function checkReadiness(): Promise<ReadinessStatus> {
  if (!inFlightProbe) {
    const probe = runReadinessProbe();
    inFlightProbe = probe.finally(() => {
      inFlightProbe = undefined;
    });
  }
  return inFlightProbe;
}
