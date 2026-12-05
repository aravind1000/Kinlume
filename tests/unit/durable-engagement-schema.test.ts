import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REQUIRED_DATABASE_MIGRATIONS } from "@/lib/db/migration-manifest";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const migrationPath = "prisma/migrations/20260929151000_durable_engagement/migration.sql";
const migration = existsSync(migrationPath) ? readFileSync(migrationPath, "utf8") : "";
const hardeningMigrationPath = "prisma/migrations/20260929151600_durable_engagement_membership_hardening/migration.sql";
const hardeningMigration = existsSync(hardeningMigrationPath) ? readFileSync(hardeningMigrationPath, "utf8") : "";
const sealMigrationPath = "prisma/migrations/20260929151700_email_dispatch_membership_seal/migration.sql";
const sealMigration = existsSync(sealMigrationPath) ? readFileSync(sealMigrationPath, "utf8") : "";
const contractSealMigrationPath = "prisma/migrations/20260929151750_email_dispatch_contract_seal/migration.sql";
const contractSealMigration = existsSync(contractSealMigrationPath) ? readFileSync(contractSealMigrationPath, "utf8") : "";
const messageDigestMigrationPath = "prisma/migrations/20260929151800_message_creation_digest/migration.sql";
const messageDigestMigration = existsSync(messageDigestMigrationPath) ? readFileSync(messageDigestMigrationPath, "utf8") : "";
const rehearsal = readFileSync("scripts/migration-rehearsal.mjs", "utf8");

function block(kind: "model" | "enum", name: string): string {
  const match = schema.match(new RegExp(`${kind} ${name} \\{([\\s\\S]*?)\\n\\}`, "m"));
  return match?.[1] ?? "";
}

function enumValues(name: string): string[] {
  return block("enum", name)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

describe("durable engagement Prisma contract", () => {
  it("uses exact notification categories and delivery modes without replacing legacy delivery types", () => {
    expect(enumValues("NotificationCategory")).toEqual([
      "CONNECTIONS", "MESSAGES", "OPPORTUNITIES", "CIRCLES", "EVENTS",
      "CONSTELLATIONS", "RECOMMENDATIONS", "SECURITY", "LEGAL",
    ]);
    expect(enumValues("NotificationDeliveryMode")).toEqual(["IMMEDIATE", "DAILY", "WEEKLY", "OFF"]);
    expect(enumValues("EmailJobStatus")).toEqual(["QUEUED", "DISPATCHED", "SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"]);
    expect(enumValues("EmailDispatchStatus")).toEqual(["PENDING", "SENT", "SUPPRESSED", "SUPERSEDED", "DEAD_LETTER"]);
    expect(block("model", "NotificationSetting")).not.toBe("");
    expect(block("model", "EmailDelivery")).not.toBe("");
    expect(block("enum", "DeliveryStatus")).not.toBe("");
  });

  it("models an append-only recipient event cursor with bounded retention indexes", () => {
    const event = block("model", "EngagementEvent");
    expect(event).toMatch(/sequence\s+BigInt\s+@id\s+@default\(autoincrement\(\)\)/);
    expect(event).toMatch(/id\s+String\s+@unique\s+@default\(cuid\(\)\)/);
    expect(event).toMatch(/recipientId\s+String/);
    expect(event).toMatch(/actorId\s+String\?/);
    expect(event).toMatch(/eventType\s+String/);
    expect(event).toMatch(/sourceType\s+String/);
    expect(event).toMatch(/sourceId\s+String/);
    expect(event).toMatch(/payload\s+Json/);
    expect(event).toMatch(/idempotencyKey\s+String\s+@unique/);
    expect(event).toMatch(/occurredAt\s+DateTime\s+@default\(now\(\)\)/);
    expect(event).toMatch(/expiresAt\s+DateTime/);
    expect(event).toMatch(/recipient[\s\S]*onDelete:\s*Cascade/);
    expect(event).toMatch(/actor[\s\S]*onDelete:\s*SetNull/);
    expect(event).toMatch(/@@index\(\[recipientId, sequence\]/);
    expect(event).toMatch(/@@index\(\[sourceType, sourceId, sequence\]/);
    expect(event).toMatch(/@@index\(\[expiresAt, sequence\]/);
  });

  it("adds revisioned email preferences while retaining rolling compatibility", () => {
    const state = block("model", "NotificationPreferenceState");
    const preference = block("model", "NotificationPreference");
    expect(state).toMatch(/userId\s+String\s+@id/);
    expect(state).toMatch(/revision\s+BigInt\s+@default\(1\)/);
    expect(state).toMatch(/globalEmailUnsubscribedAt\s+DateTime\?/);
    expect(state).toMatch(/migrationVersion\s+Int\s+@default\(0\)/);
    expect(state).toMatch(/migratedAt\s+DateTime\?/);
    expect(state).toMatch(/quietHoursStartMinute\s+Int\?/);
    expect(state).toMatch(/quietHoursEndMinute\s+Int\?/);
    expect(state).toMatch(/onDelete:\s*Cascade/);
    expect(preference).toMatch(/userId\s+String/);
    expect(preference).toMatch(/category\s+NotificationCategory/);
    expect(preference).toMatch(/mode\s+NotificationDeliveryMode\s+@default\(IMMEDIATE\)/);
    expect(preference).toMatch(/@@id\(\[userId, category\]/);
    expect(preference).toMatch(/onDelete:\s*Cascade/);
  });

  it("stores only encrypted email-job inputs and an immutable frozen dispatch", () => {
    const job = block("model", "EmailJob");
    const dispatch = block("model", "EmailDispatch");
    const item = block("model", "EmailDispatchItem");
    const lease = block("model", "WorkerLease");

    expect(job).toMatch(/idempotencyKey\s+String\s+@unique/);
    expect(job).toMatch(/inputDigest\s+String/);
    expect(job).toMatch(/recipientUserId\s+String\?/);
    expect(job).toMatch(/requestedByUserId\s+String\?/);
    expect(job).toMatch(/category\s+NotificationCategory/);
    expect(job).toMatch(/templateKey\s+String/);
    expect(job).toMatch(/templateVersion\s+Int/);
    expect(job).toMatch(/authorizationType\s+String/);
    expect(job).toMatch(/sourceId\s+String/);
    expect(job).toMatch(/cryptoVersion\s+Int/);
    expect(job).toMatch(/encryptionKeyId\s+String/);
    expect(job).toMatch(/encryptedPayload\s+Bytes\?/);
    expect(job).toMatch(/nonce\s+Bytes\?/);
    expect(job).toMatch(/authTag\s+Bytes\?/);
    expect(job).toMatch(/status\s+EmailJobStatus\s+@default\(QUEUED\)/);
    expect(job).toMatch(/@@index\(\[status, availableAt, id\]/);
    expect(job).toMatch(/@@index\(\[authorizationType, sourceId, status\]/);
    expect(job).not.toMatch(/^\s*(recipientEmail|email|token|subject|html|text|body|templateData)\s+/m);

    expect(dispatch).toMatch(/providerIdempotencyKey\s+String\s+@unique/);
    expect(dispatch).toMatch(/membershipDigest\s+String/);
    expect(dispatch).toMatch(/memberCount\s+Int/);
    expect(dispatch).toMatch(/encryptedMessage\s+Bytes\?/);
    expect(dispatch).toMatch(/attemptCount\s+Int\s+@default\(0\)/);
    expect(dispatch).toMatch(/claimFencingToken\s+BigInt\?/);
    expect(dispatch).toMatch(/providerAcceptedAt\s+DateTime\?/);
    expect(dispatch).toMatch(/providerMessageId\s+String\?/);
    expect(dispatch).toMatch(/@@index\(\[status, nextAttemptAt, id\]/);
    expect(dispatch).toMatch(/@@index\(\[claimExpiresAt\]/);
    expect(dispatch).not.toMatch(/^\s*(recipientEmail|email|token|subject|html|text|body)\s+/m);

    expect(item).toMatch(/dispatchId\s+String/);
    expect(item).toMatch(/emailJobId\s+String/);
    expect(item).toMatch(/ordinal\s+Int/);
    expect(item).toMatch(/@@id\(\[dispatchId, emailJobId\]/);
    expect(item).toMatch(/@@unique\(\[dispatchId, ordinal\]/);
    expect(item).toMatch(/dispatch[\s\S]*onDelete:\s*Cascade/);
    expect(item).toMatch(/emailJob[\s\S]*onDelete:\s*Restrict/);

    expect(lease).toMatch(/name\s+String\s+@id/);
    expect(lease).toMatch(/holderId\s+String\?/);
    expect(lease).toMatch(/fencingToken\s+BigInt\s+@default\(0\)/);
    expect(lease).toMatch(/heartbeatAt\s+DateTime\?/);
    expect(lease).toMatch(/expiresAt\s+DateTime\?/);
  });

  it("adds nullable rolling idempotency fields and a referral invitation revision", () => {
    expect(block("model", "Notification")).toMatch(/idempotencyKey\s+String\?\s+@unique/);
    expect(block("model", "Message")).toMatch(/clientMutationId\s+String\?\s+@db\.Uuid/);
    expect(block("model", "Message")).toMatch(/@@unique\(\[conversationId, senderId, clientMutationId\], map: "Message_scope_clientMutationId_key"\)/);
    expect(block("model", "ConstellationMessage")).toMatch(/clientMutationId\s+String\?\s+@db\.Uuid/);
    expect(block("model", "ConstellationMessage")).toMatch(/@@unique\(\[constellationId, senderId, clientMutationId\], map: "ConstellationMessage_scope_clientMutationId_key"\)/);
    expect(block("model", "Referral")).toMatch(/inviteRevision\s+Int\s+@default\(1\)/);
  });
});

describe("durable engagement migration contract", () => {
  it("is an additive ordered migration included in readiness and rehearsal", () => {
    expect(migration).not.toBe("");
    expect(migration).toMatch(/^BEGIN;[\s\S]*COMMIT;\s*$/);
    expect(migration).not.toMatch(/\bDROP\s+(TABLE|COLUMN|TYPE)\b/i);
    expect(REQUIRED_DATABASE_MIGRATIONS).toContain("20260929151000_durable_engagement");
    expect(rehearsal).toContain('"20260929151000_durable_engagement"');
  });

  it("enforces encryption, terminal, claim, preference, and expiry invariants in PostgreSQL", () => {
    for (const constraint of [
      "EngagementEvent_expiresAt_check",
      "EngagementEvent_payload_object_check",
      "EmailJob_encryption_columns_check",
      "EmailJob_inputDigest_format_check",
      "EmailJob_nonce_length_check",
      "EmailJob_authTag_length_check",
      "EmailJob_templateVersion_positive_check",
      "EmailJob_cryptoVersion_positive_check",
      "EmailDispatch_encryption_columns_check",
      "EmailDispatch_nonce_length_check",
      "EmailDispatch_authTag_length_check",
      "EmailDispatch_attemptCount_nonnegative_check",
      "EmailDispatch_claim_columns_check",
      "EmailDispatch_membershipDigest_format_check",
      "NotificationPreference_essential_immediate_check",
      "NotificationPreferenceState_quiet_hours_check",
      "NotificationPreferenceState_revision_positive_check",
      "WorkerLease_holder_columns_check",
      "WorkerLease_fencingToken_nonnegative_check",
      "Referral_inviteRevision_positive_check",
    ]) expect(migration).toContain(`CONSTRAINT "${constraint}"`);
    expect(migration).toMatch(/octet_length\("nonce"\)\s*=\s*12/);
    expect(migration).toMatch(/octet_length\("authTag"\)\s*=\s*16/);
    expect(migration).toMatch(/"expiresAt"\s*>\s*"occurredAt"/);
    expect(migration).toMatch(/"category"\s+NOT\s+IN\s*\('SECURITY',\s*'LEGAL'\)[\s\S]*"mode"\s*=\s*'IMMEDIATE'/);
  });

  it("installs uniqueness, scan indexes, and immutability guards", () => {
    for (const artifact of [
      "EngagementEvent_recipientId_sequence_idx",
      "EngagementEvent_expiresAt_sequence_idx",
      "EmailJob_status_availableAt_id_idx",
      "EmailDispatch_status_nextAttemptAt_id_idx",
      "EmailDispatch_claimExpiresAt_idx",
      "Notification_idempotencyKey_key",
      "Message_scope_clientMutationId_key",
      "ConstellationMessage_scope_clientMutationId_key",
      "EngagementEvent_immutable",
      "EmailDispatchItem_immutable",
      "WorkerLease_fencing_monotonic",
      "NotificationPreferenceState_revision_monotonic",
      "Referral_inviteRevision_monotonic",
    ]) expect(migration).toContain(`"${artifact}"`);
  });

  it("closes dispatch membership after its creating transaction", () => {
    expect(hardeningMigration).toMatch(/^BEGIN;[\s\S]*COMMIT;\s*$/);
    expect(hardeningMigration).toContain('BEFORE INSERT OR UPDATE OR DELETE ON "EmailDispatchItem"');
    expect(hardeningMigration).toMatch(/TG_OP\s*=\s*'INSERT'[\s\S]*xmin[\s\S]*txid_current\(\)/);
    expect(hardeningMigration).toContain("EmailDispatchItem rows are immutable");
    expect(REQUIRED_DATABASE_MIGRATIONS).toContain("20260929151600_durable_engagement_membership_hardening");
    expect(rehearsal).toContain('"20260929151600_durable_engagement_membership_hardening"');
  });

  it("supersedes tuple-version membership checks with an explicit immutable seal", () => {
    expect(sealMigration).toMatch(/^BEGIN;[\s\S]*COMMIT;\s*$/);
    expect(sealMigration).toContain('ADD COLUMN "membershipSealedAt" TIMESTAMP(3)');
    expect(sealMigration).toContain('"EmailDispatch_membership_seal_immutable"');
    expect(sealMigration).toContain('"EmailDispatch_membership_seal_required"');
    expect(sealMigration).toMatch(/dispatch\."membershipSealedAt"\s+IS\s+NULL/);
    expect(sealMigration).not.toMatch(/xmin[\s\S]*txid_current\(\)/);
    expect(block("model", "EmailDispatch")).toMatch(/membershipSealedAt\s+DateTime\?/);
    expect(REQUIRED_DATABASE_MIGRATIONS).toContain("20260929151700_email_dispatch_membership_seal");
    expect(rehearsal).toContain('"20260929151700_email_dispatch_membership_seal"');
  });

  it("freezes sealed membership descriptors and provider replay identity", () => {
    expect(contractSealMigration).toMatch(/^BEGIN;[\s\S]*COMMIT;\s*$/);
    for (const column of ["membershipDigest", "memberCount", "providerIdempotencyKey", "templateKey", "templateVersion"]) {
      expect(contractSealMigration).toContain(`NEW."${column}" IS DISTINCT FROM OLD."${column}"`);
    }
    expect(contractSealMigration).toContain('BEFORE UPDATE ON "EmailDispatch"');
    expect(REQUIRED_DATABASE_MIGRATIONS).toContain("20260929151750_email_dispatch_contract_seal");
    expect(rehearsal).toContain('"20260929151750_email_dispatch_contract_seal"');
  });

  it("preserves message-create replay identity independently of mutable or erased message bodies", () => {
    expect(messageDigestMigration).toMatch(/^BEGIN;[\s\S]*COMMIT;\s*$/);
    expect(messageDigestMigration).toContain('ADD COLUMN "creationInputDigest" TEXT');
    expect(messageDigestMigration).toContain('CONSTRAINT "Message_creationInputDigest_format_check"');
    expect(messageDigestMigration).toContain('"Message_creation_identity_immutable"');
    expect(messageDigestMigration).toMatch(/TG_OP\s*=\s*'INSERT'[\s\S]*"clientMutationId"\s+IS\s+NOT\s+NULL[\s\S]*"creationInputDigest"\s+IS\s+NULL/);
    expect(block("model", "Message")).toMatch(/creationInputDigest\s+String\?/);
    expect(REQUIRED_DATABASE_MIGRATIONS).toContain("20260929151800_message_creation_digest");
    expect(rehearsal).toContain('"20260929151800_message_creation_digest"');
  });

  it("preserves legacy rows and contains no plaintext queue columns", () => {
    expect(migration).toContain('ADD COLUMN "idempotencyKey" TEXT');
    expect(migration).toContain('ADD COLUMN "clientMutationId" UUID');
    expect(migration).toContain('ADD COLUMN "inviteRevision" INTEGER NOT NULL DEFAULT 1');
    expect(migration).not.toMatch(/UPDATE\s+"(Notification|Message|ConstellationMessage|EmailDelivery)"/i);
    expect(migration).not.toMatch(/INSERT\s+INTO\s+"EmailDelivery"/i);
    expect(migration).not.toMatch(/"(recipientEmail|email|token|subject|html|textBody|htmlBody|templateData)"\s+(TEXT|JSONB?)/i);
  });
});
