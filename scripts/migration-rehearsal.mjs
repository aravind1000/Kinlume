import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { devNull } from "node:os";
import {
  isAbsolute,
  join,
  resolve,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const applicationRoot = fileURLToPath(new URL("..", import.meta.url));
const unsafeTargetMessage = "Migration rehearsal requires a loopback PostgreSQL database named nexus_test.";

export const SOURCE_DATABASE = "nexus_test";
export const REHEARSAL_SCHEMA_PREFIX = "nexion_rehearsal_";
export const REHEARSAL_CHILD_TIMEOUT_MS = 5 * 60_000;

const inheritedChildKeys = Object.freeze([
  "PATH",
  "Path",
  "PATHEXT",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "ComSpec",
  "TEMP",
  "TMP",
  "TMPDIR",
  "CI",
]);

export const EXPECTED_MIGRATION_NAMES = Object.freeze([
  "0001_init",
  "0003_shared_rate_limits",
  "0004_plan_catalog",
  "20260910121000_circle_invitation_consent",
  "20260929130000_referral_cancelled_status",
  "20260929130100_referral_lifecycle",
  "20260929140000_anonymous_introduction_lifecycle",
  "20260929150000_launch_access_and_legal",
  "20260929150100_launch_ledger_hardening",
  "20260929151000_durable_engagement",
  "20260929151500_billing_worker_operations",
  "20260929151600_durable_engagement_membership_hardening",
  "20260929151700_email_dispatch_membership_seal",
  "20260929151750_email_dispatch_contract_seal",
  "20260929151800_message_creation_digest",
  "20260929151900_launch_ledger_final_hardening",
  "20260929151950_account_deletion_cleanup",
  "20260929151951_account_deletion_state_guards",
  "20260929152000_stream_presence",
  "20260929153000_moderation_operations",
  "20260929154000_sanitized_message_attachments",
  "20260930100000_release_schema_alignment",
  "20260930110000_conversation_inbox",
  "20260930120000_conversation_history_clear",
  "20260930130000_circle_discussion_workflows",
  "20261001180000_gemini_provider",
  "20261002170000_kinlume_legal_brand",
  "20261003100000_message_file_purpose",
  "20261003110000_message_file_attachments",
  "20261003120000_message_delivery_receipts",
  "20261003130000_message_file_validation_required",
  "20261003140000_passkey_authentication",
  "20261003150000_signals_feed",
  "20261003151000_feed_image_purpose",
  "20261003152000_feed_images",
]);

const migrationNames = EXPECTED_MIGRATION_NAMES;

const preReferralMigrationNames = migrationNames.slice(0, 5);

const writerDrainSql = `
SELECT count(*)
FROM pg_catalog.pg_stat_activity
WHERE datname = current_database()
  AND backend_type = 'client backend'
  AND pid <> pg_backend_pid();
`;

const inviterConflictFixtureSql = `
INSERT INTO "User" ("id", "email", "referralCode", "updatedAt") VALUES
  ('rehearsal_inviter_a', 'rehearsal-inviter-a@example.test', 'REHEARSAL_INVITER_A', TIMESTAMP '2025-01-01 00:00:00'),
  ('rehearsal_inviter_b', 'rehearsal-inviter-b@example.test', 'REHEARSAL_INVITER_B', TIMESTAMP '2025-01-01 00:00:00'),
  ('rehearsal_conflict_recipient', 'rehearsal-conflict-recipient@example.test', 'REHEARSAL_CONFLICT_RECIPIENT', TIMESTAMP '2025-01-01 00:00:00');

INSERT INTO "Referral" (
  "id", "inviterId", "recipientId", "code", "status", "registeredAt", "createdAt", "updatedAt"
) VALUES
  ('rehearsal_inviter_conflict_a', 'rehearsal_inviter_a', 'rehearsal_conflict_recipient', 'REHEARSAL_INVITER_A', 'REGISTERED', TIMESTAMP '2025-01-02 00:00:00', TIMESTAMP '2025-01-02 00:00:00', TIMESTAMP '2025-01-02 00:00:00'),
  ('rehearsal_inviter_conflict_b', 'rehearsal_inviter_b', 'rehearsal_conflict_recipient', 'REHEARSAL_INVITER_B', 'ONBOARDED', TIMESTAMP '2025-01-02 00:00:00', TIMESTAMP '2025-01-03 00:00:00', TIMESTAMP '2025-01-03 00:00:00');
`;

const inviterConflictCleanupSql = `
DELETE FROM "Referral" WHERE "id" IN ('rehearsal_inviter_conflict_a', 'rehearsal_inviter_conflict_b');
DELETE FROM "User" WHERE "id" IN ('rehearsal_inviter_a', 'rehearsal_inviter_b', 'rehearsal_conflict_recipient');
`;

const rewardConflictFixtureSql = `
INSERT INTO "User" ("id", "email", "referralCode", "updatedAt") VALUES
  ('rehearsal_reward_inviter', 'rehearsal-reward-inviter@example.test', 'REHEARSAL_REWARD_INVITER', TIMESTAMP '2025-02-01 00:00:00'),
  ('rehearsal_reward_recipient', 'rehearsal-reward-recipient@example.test', 'REHEARSAL_REWARD_RECIPIENT', TIMESTAMP '2025-02-01 00:00:00');

INSERT INTO "Referral" (
  "id", "inviterId", "recipientId", "code", "status", "rewardType", "registeredAt", "rewardedAt", "createdAt", "updatedAt"
) VALUES
  ('rehearsal_reward_conflict_a', 'rehearsal_reward_inviter', 'rehearsal_reward_recipient', 'REHEARSAL_REWARD_INVITER', 'REWARDED', 'EXTRA_DISCOVERIES', TIMESTAMP '2025-02-02 00:00:00', TIMESTAMP '2025-02-03 00:00:00', TIMESTAMP '2025-02-02 00:00:00', TIMESTAMP '2025-02-02 00:00:00'),
  ('rehearsal_reward_conflict_b', 'rehearsal_reward_inviter', 'rehearsal_reward_recipient', 'REHEARSAL_REWARD_INVITER', 'REWARDED', 'PRO_TRIAL', TIMESTAMP '2025-02-02 00:00:00', TIMESTAMP '2025-02-04 00:00:00', TIMESTAMP '2025-02-03 00:00:00', TIMESTAMP '2025-02-03 00:00:00');
`;

const rewardConflictCleanupSql = `
DELETE FROM "Referral" WHERE "id" IN ('rehearsal_reward_conflict_a', 'rehearsal_reward_conflict_b');
DELETE FROM "User" WHERE "id" IN ('rehearsal_reward_inviter', 'rehearsal_reward_recipient');
`;

const successFixtureSql = `
INSERT INTO "User" ("id", "email", "referralCode", "updatedAt") VALUES
  ('rehearsal_merge_inviter', 'rehearsal-merge-inviter@example.test', 'REHEARSAL_MERGE_INVITER', TIMESTAMP '2025-03-01 00:00:00'),
  ('rehearsal_merge_recipient', 'rehearsal-merge-recipient@example.test', 'REHEARSAL_MERGE_RECIPIENT', TIMESTAMP '2025-03-01 00:00:00');

INSERT INTO "Referral" (
  "id", "inviterId", "recipientId", "code", "invitedEmailHash", "status",
  "registeredAt", "onboardedAt", "activatedAt", "createdAt", "updatedAt"
) VALUES
  ('rehearsal_merge_low', 'rehearsal_merge_inviter', 'rehearsal_merge_recipient', 'REHEARSAL_MERGE_INVITER', NULL, 'REGISTERED',
   TIMESTAMP '2025-01-02 00:00:00', NULL, NULL, TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-01-01 00:00:00'),
  ('rehearsal_merge_expected', 'rehearsal_merge_inviter', 'rehearsal_merge_recipient', 'REHEARSAL_MERGE_INVITER', NULL, 'ACTIVE',
   TIMESTAMP '2025-01-03 00:00:00', TIMESTAMP '2025-01-04 00:00:00', TIMESTAMP '2025-01-05 00:00:00', TIMESTAMP '2025-02-01 00:00:00', TIMESTAMP '2025-02-01 00:00:00'),
  ('rehearsal_merge_tie_later', 'rehearsal_merge_inviter', 'rehearsal_merge_recipient', 'REHEARSAL_MERGE_INVITER', NULL, 'ACTIVE',
   TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-01-06 00:00:00', TIMESTAMP '2025-01-07 00:00:00', TIMESTAMP '2025-03-01 00:00:00', TIMESTAMP '2025-03-01 00:00:00'),
  ('rehearsal_pending_oldest', 'rehearsal_merge_inviter', NULL, 'REHEARSAL_MERGE_INVITER', 'rehearsal_pending_hash', 'INVITED',
   NULL, NULL, NULL, TIMESTAMP '2025-01-01 00:00:00', TIMESTAMP '2025-01-01 00:00:00'),
  ('rehearsal_pending_later', 'rehearsal_merge_inviter', NULL, 'REHEARSAL_MERGE_INVITER', 'rehearsal_pending_hash', 'INVITED',
   NULL, NULL, NULL, TIMESTAMP '2025-01-02 00:00:00', TIMESTAMP '2025-01-02 00:00:00');
`;

const mergeInvariantsSql = `
SELECT CASE WHEN
  EXISTS (
    SELECT 1 FROM "Referral"
    WHERE "id" = 'rehearsal_merge_expected'
      AND "recipientId" = 'rehearsal_merge_recipient'
      AND "status" = 'ACTIVE'
      AND "registeredAt" = TIMESTAMP '2025-01-01 00:00:00'
      AND "onboardedAt" = TIMESTAMP '2025-01-04 00:00:00'
      AND "activatedAt" = TIMESTAMP '2025-01-05 00:00:00'
  )
  AND (SELECT count(*) FROM "Referral" WHERE "recipientId" = 'rehearsal_merge_recipient') = 1
  AND (SELECT count(*) FROM "Referral" WHERE "id" IN ('rehearsal_merge_low', 'rehearsal_merge_tie_later') AND "recipientId" IS NULL AND "status" = 'CANCELLED') = 2
  AND EXISTS (SELECT 1 FROM "User" WHERE "id" = 'rehearsal_merge_recipient' AND "referredById" = 'rehearsal_merge_inviter')
  AND EXISTS (SELECT 1 FROM "Referral" WHERE "id" = 'rehearsal_pending_oldest' AND "status" = 'INVITED')
  AND EXISTS (SELECT 1 FROM "Referral" WHERE "id" = 'rehearsal_pending_later' AND "status" = 'CANCELLED')
  AND to_regclass('public."Referral_recipientId_key"') IS NOT NULL
  AND to_regclass('public."Referral_inviterId_invitedEmailHash_pending_key"') IS NOT NULL
THEN 'ok' ELSE 'fail' END;
`;

const legacyAnonymousFixtureSql = `
INSERT INTO "Match" (
  "id", "userId", "candidateId", "score", "breakdown", "explanation",
  "algorithmVersion", "recommendationDate", "createdAt", "updatedAt"
) VALUES (
  'rehearsal_anonymous_match', 'rehearsal_merge_inviter', 'rehearsal_merge_recipient', 91,
  '{"goalCompatibility":91}'::jsonb, 'Representative pre-anonymous match',
  'rehearsal-v1', DATE '2025-03-02', TIMESTAMP '2025-03-02 00:00:00', TIMESTAMP '2025-03-02 00:00:00'
);
`;

const validAnonymousFixtureSql = `
INSERT INTO "AnonymousIntroduction" (
  "id", "matchId", "pairKey", "initiatorId", "recipientId", "relationshipType",
  "sharedContext", "durationMinutes", "status", "requestExpiresAt", "createdAt", "updatedAt"
) VALUES (
  'rehearsal_anonymous_valid', 'rehearsal_anonymous_match',
  LEAST('rehearsal_merge_inviter', 'rehearsal_merge_recipient') || ':' || GREATEST('rehearsal_merge_inviter', 'rehearsal_merge_recipient'),
  'rehearsal_merge_inviter', 'rehearsal_merge_recipient', 'COLLABORATION',
  'Representative shared context', 5, 'PENDING', TIMESTAMP '2025-03-02 00:05:00',
  TIMESTAMP '2025-03-02 00:00:00', TIMESTAMP '2025-03-02 00:00:00'
);
`;

const invalidAnonymousFixtureSql = `
INSERT INTO "AnonymousIntroduction" (
  "id", "matchId", "pairKey", "initiatorId", "recipientId", "relationshipType",
  "sharedContext", "durationMinutes", "status", "requestExpiresAt", "createdAt", "updatedAt"
) VALUES (
  'rehearsal_anonymous_invalid', 'rehearsal_anonymous_match',
  LEAST('rehearsal_merge_inviter', 'rehearsal_merge_recipient') || ':' || GREATEST('rehearsal_merge_inviter', 'rehearsal_merge_recipient'),
  'rehearsal_merge_inviter', 'rehearsal_merge_recipient', 'COLLABORATION',
  'Invalid duration must roll back', 4, 'PENDING', TIMESTAMP '2025-03-02 00:05:00',
  TIMESTAMP '2025-03-02 00:00:00', TIMESTAMP '2025-03-02 00:00:00'
);
`;

const anonymousInvariantsSql = `
SELECT CASE WHEN
  EXISTS (SELECT 1 FROM "Match" WHERE "id" = 'rehearsal_anonymous_match')
  AND EXISTS (SELECT 1 FROM "AnonymousIntroduction" WHERE "id" = 'rehearsal_anonymous_valid' AND "durationMinutes" = 5)
  AND NOT EXISTS (SELECT 1 FROM "AnonymousIntroduction" WHERE "id" = 'rehearsal_anonymous_invalid')
  AND (SELECT count(*) FROM pg_catalog.pg_constraint WHERE conrelid = 'public."AnonymousIntroduction"'::regclass
       AND conname IN ('AnonymousIntroduction_pair_sorted_check', 'AnonymousIntroduction_distinct_users_check', 'AnonymousIntroduction_duration_check')) = 3
  AND (SELECT count(*) FROM pg_catalog.pg_enum e JOIN pg_catalog.pg_type t ON t.oid = e.enumtypid
       WHERE t.typname = 'ReportTargetType'
         AND t.typnamespace = (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname = current_schema())
         AND e.enumlabel IN ('ANONYMOUS_INTRODUCTION', 'CONVERSATION')) = 2
THEN 'ok' ELSE 'fail' END;
`;

const launchLedgerFixtureSql = `
INSERT INTO "User" ("id", "email", "referralCode", "updatedAt") VALUES
  ('rehearsal_launch_user', 'rehearsal-launch-user@example.test', 'REHEARSAL_LAUNCH_USER', TIMESTAMP '2026-09-29 00:00:00');

INSERT INTO "LaunchCohort" (
  "id", "name", "capacity", "usedCount", "startsAt", "createdAt", "updatedAt"
) VALUES
  ('rehearsal_launch_cohort_a', 'Rehearsal cohort A', 4, 1, TIMESTAMP '2026-09-29 00:00:00', TIMESTAMP '2026-09-29 00:00:00', TIMESTAMP '2026-09-29 00:00:00'),
  ('rehearsal_launch_cohort_b', 'Rehearsal cohort B', 4, 0, TIMESTAMP '2026-09-29 00:00:00', TIMESTAMP '2026-09-29 00:00:00', TIMESTAMP '2026-09-29 00:00:00');

INSERT INTO "LaunchInvitation" (
  "id", "cohortId", "codeHash", "maxUses", "usedCount", "createdAt", "updatedAt"
) VALUES
  ('rehearsal_redeemed_invitation', 'rehearsal_launch_cohort_a', repeat('a', 64), 1, 1, TIMESTAMP '2026-09-29 00:00:00', TIMESTAMP '2026-09-29 00:00:00'),
  ('rehearsal_unused_invitation', 'rehearsal_launch_cohort_a', repeat('b', 64), 1, 0, TIMESTAMP '2026-09-29 00:00:00', TIMESTAMP '2026-09-29 00:00:00');

INSERT INTO "LegalAcceptance" (
  "id", "userId", "documentVersionId", "acceptedAt", "evidenceFormatVersion", "evidenceKeyVersion"
) VALUES (
  'rehearsal_legal_acceptance', 'rehearsal_launch_user', 'legal-terms-2026-09-29',
  TIMESTAMP '2026-09-29 00:00:00', 1, 1
);

INSERT INTO "LaunchInvitationRedemption" (
  "id", "invitationId", "cohortId", "userId", "consumedAt"
) VALUES (
  'rehearsal_launch_redemption', 'rehearsal_redeemed_invitation',
  'rehearsal_launch_cohort_a', 'rehearsal_launch_user', TIMESTAMP '2026-09-29 00:00:00'
);
`;

const launchLedgerInvariantsSql = `
SELECT CASE WHEN
  NOT EXISTS (SELECT 1 FROM "User" WHERE "id" = 'rehearsal_launch_user')
  AND EXISTS (
    SELECT 1 FROM "LegalAcceptance"
    WHERE "id" = 'rehearsal_legal_acceptance' AND "userId" IS NULL
  )
  AND EXISTS (
    SELECT 1 FROM "LaunchInvitationRedemption"
    WHERE "id" = 'rehearsal_launch_redemption'
      AND "userId" IS NULL
      AND "cohortId" = 'rehearsal_launch_cohort_a'
  )
  AND EXISTS (
    SELECT 1 FROM "LaunchInvitation"
    WHERE "id" = 'rehearsal_redeemed_invitation' AND "cohortId" = 'rehearsal_launch_cohort_a'
  )
  AND EXISTS (
    SELECT 1 FROM "LaunchInvitation"
    WHERE "id" = 'rehearsal_unused_invitation' AND "cohortId" = 'rehearsal_launch_cohort_b'
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public."LaunchInvitationRedemption"'::regclass
      AND conname = 'LaunchInvitationRedemption_invitation_cohort_fkey'
      AND contype = 'f'
  )
THEN 'ok' ELSE 'fail' END;
`;

const launchUpgradeInvariantsSql = `
SELECT CASE WHEN
  to_regclass('public."LegalDocumentVersion"') IS NOT NULL
  AND to_regclass('public."LegalAcceptance"') IS NOT NULL
  AND to_regclass('public."LaunchCohort"') IS NOT NULL
  AND to_regclass('public."LaunchInvitation"') IS NOT NULL
  AND to_regclass('public."LaunchInvitationRedemption"') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'User'
      AND column_name = 'adultEligibilityConfirmedAt' AND is_nullable = 'YES'
  )
  AND NOT EXISTS (SELECT 1 FROM "User" WHERE "adultEligibilityConfirmedAt" IS NOT NULL)
  AND (SELECT count(*) FROM "LegalAcceptance") = 0
  AND (SELECT count(*) FROM "LegalDocumentVersion") = 2
  AND EXISTS (
    SELECT 1 FROM "LegalDocumentVersion"
    WHERE "kind" = 'TERMS' AND "version" = '2026-09-29'
      AND "contentHash" = '12fb93a25302c7b56cff69ec0cf9f71d9d399e0a8d34f8fe23bffe48a215c552'
      AND "effectiveAt" = TIMESTAMP '2026-09-29 00:00:00'
  )
  AND EXISTS (
    SELECT 1 FROM "LegalDocumentVersion"
    WHERE "kind" = 'PRIVACY' AND "version" = '2026-09-29'
      AND "contentHash" = '02fb911cb8699f6e5b52cc4f82df9e4745432f0174a8c432120a18c2723a3317'
      AND "effectiveAt" = TIMESTAMP '2026-09-29 00:00:00'
  )
  AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'LaunchInvitation' AND lower(column_name) = 'code'
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public."LaunchInvitation"'::regclass
      AND conname = 'LaunchInvitation_id_cohortId_key'
      AND contype = 'u'
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public."LaunchInvitationRedemption"'::regclass
      AND conname = 'LaunchInvitationRedemption_invitation_cohort_fkey'
      AND contype = 'f'
  )
  AND (SELECT count(*) FROM pg_catalog.pg_trigger
       WHERE tgrelid IN (
         'public."LegalDocumentVersion"'::regclass,
         'public."LegalAcceptance"'::regclass,
         'public."LaunchInvitation"'::regclass,
         'public."LaunchInvitationRedemption"'::regclass
       ) AND NOT tgisinternal
       AND tgname IN (
         'LegalDocumentVersion_immutable',
         'LegalAcceptance_immutable',
         'LegalAcceptance_require_user',
         'LaunchInvitation_no_reopen',
         'LaunchInvitationRedemption_immutable',
         'LaunchInvitationRedemption_require_user',
         'LaunchInvitationRedemption_cohort_match'
       )) = 7
THEN 'ok' ELSE 'fail' END;
`;

const durableEngagementUpgradeInvariantsSql = `
SELECT CASE WHEN
  to_regclass('public."EngagementEvent"') IS NOT NULL
  AND to_regclass('public."EmailJob"') IS NOT NULL
  AND to_regclass('public."EmailDispatch"') IS NOT NULL
  AND to_regclass('public."EmailDispatchItem"') IS NOT NULL
  AND to_regclass('public."WorkerLease"') IS NOT NULL
  AND to_regclass('public."NotificationPreferenceState"') IS NOT NULL
  AND to_regclass('public."NotificationPreference"') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Notification'
      AND column_name = 'idempotencyKey' AND is_nullable = 'YES'
  )
  AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Message'
      AND column_name = 'clientMutationId' AND is_nullable = 'YES' AND udt_name = 'uuid'
  )
  AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ConstellationMessage'
      AND column_name = 'clientMutationId' AND is_nullable = 'YES' AND udt_name = 'uuid'
  )
  AND NOT EXISTS (SELECT 1 FROM "Notification" WHERE "idempotencyKey" IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "Message" WHERE "clientMutationId" IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "ConstellationMessage" WHERE "clientMutationId" IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "Referral" WHERE "inviteRevision" <> 1)
  AND to_regclass('public."EngagementEvent_recipientId_sequence_idx"') IS NOT NULL
  AND to_regclass('public."EmailJob_status_availableAt_id_idx"') IS NOT NULL
  AND to_regclass('public."EmailDispatch_status_nextAttemptAt_id_idx"') IS NOT NULL
  AND to_regclass('public."Message_scope_clientMutationId_key"') IS NOT NULL
  AND to_regclass('public."ConstellationMessage_scope_clientMutationId_key"') IS NOT NULL
THEN 'ok' ELSE 'fail' END;
`;

const billingWorkerOperationsUpgradeInvariantsSql = `
SELECT CASE WHEN
  to_regclass('public."WorkerRun"') IS NOT NULL
  AND to_regclass('public."BillingCheckoutAttempt"') IS NOT NULL
  AND to_regclass('public."PaymentWebhookReceipt"') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "WorkerRun")
  AND NOT EXISTS (SELECT 1 FROM "BillingCheckoutAttempt")
  AND NOT EXISTS (SELECT 1 FROM "PaymentWebhookReceipt")
  AND NOT EXISTS (
    SELECT 1 FROM "Subscription"
    WHERE "reconciliationRevision" <> 1
      OR "lastObservedProviderEventAt" IS NOT NULL
      OR "lastObservedProviderEventId" IS NOT NULL
      OR "lastObservedAt" IS NOT NULL
      OR "lastReconciledAt" IS NOT NULL
      OR "reconciliationErrorCode" IS NOT NULL
      OR "claimId" IS NOT NULL
      OR "claimHolderId" IS NOT NULL
      OR "claimFencingToken" IS NOT NULL
      OR "claimedAt" IS NOT NULL
      OR "claimExpiresAt" IS NOT NULL
  )
  AND to_regclass('public."EmailJob_due_idx"') IS NOT NULL
  AND to_regclass('public."EmailDispatch_due_idx"') IS NOT NULL
  AND to_regclass('public."BillingCheckoutAttempt_due_idx"') IS NOT NULL
  AND to_regclass('public."PaymentWebhookReceipt_due_idx"') IS NOT NULL
  AND to_regclass('public."Subscription_nextReconcileAt_id_idx"') IS NOT NULL
  AND to_regclass('public."Subscription_claimExpiresAt_idx"') IS NOT NULL
THEN 'ok' ELSE 'fail' END;
`;

const streamPresenceUpgradeInvariantsSql = `
SELECT CASE WHEN
  to_regclass('public."EngagementStreamState"') IS NOT NULL
  AND to_regclass('public."StreamLease"') IS NOT NULL
  AND to_regclass('public."PresenceState"') IS NOT NULL
  AND to_regclass('public."EphemeralSignal"') IS NOT NULL
  AND to_regclass('public."StreamLease_userId_expiresAt_idx"') IS NOT NULL
  AND to_regclass('public."StreamLease_ipKey_expiresAt_idx"') IS NOT NULL
  AND to_regclass('public."EphemeralSignal_conversationId_sequence_idx"') IS NOT NULL
  AND to_regclass('public."EphemeralSignal_expiresAt_sequence_idx"') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public."EngagementEvent"'::regclass
      AND tgname = 'EngagementEvent_track_deletion'
      AND NOT tgisinternal
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public."EngagementStreamState"'::regclass
      AND tgname = 'EngagementStreamState_watermark_monotonic'
      AND NOT tgisinternal
  )
  AND NOT EXISTS (SELECT 1 FROM "EngagementStreamState")
  AND NOT EXISTS (SELECT 1 FROM "StreamLease")
  AND NOT EXISTS (SELECT 1 FROM "PresenceState")
  AND NOT EXISTS (SELECT 1 FROM "EphemeralSignal")
THEN 'ok' ELSE 'fail' END;
`;

const legacyPrivateMediaFixtureSql = `
INSERT INTO "Profile" (
  "id", "userId", "firstName", "lastName", "avatarUrl", "updatedAt"
) VALUES (
  'rehearsal_media_profile', 'rehearsal_merge_inviter', 'Legacy', 'Media',
  '/api/uploads/legacy/rehearsal-avatar.webp', TIMESTAMP '2025-01-10 00:00:00'
);

INSERT INTO "Conversation" ("id", "kind", "status", "updatedAt") VALUES
  ('rehearsal_media_conversation', 'DIRECT', 'ACTIVE', TIMESTAMP '2025-01-10 00:00:00');

INSERT INTO "ConversationParticipant" ("id", "conversationId", "userId", "status") VALUES
  ('rehearsal_media_participant', 'rehearsal_media_conversation', 'rehearsal_merge_inviter', 'ACTIVE');

INSERT INTO "Message" (
  "id", "conversationId", "senderId", "body", "sanitizedBody", "createdAt"
) VALUES (
  'rehearsal_media_message', 'rehearsal_media_conversation', 'rehearsal_merge_inviter',
  'legacy image', 'legacy image', TIMESTAMP '2025-01-10 00:00:00'
);

INSERT INTO "StorageObject" (
  "id", "ownerId", "provider", "objectKey", "fileName", "mimeType", "sizeBytes", "checksum", "createdAt"
) VALUES
  ('rehearsal_storage_avatar', 'rehearsal_merge_inviter', 'local', 'legacy/rehearsal-avatar.webp', 'avatar.webp', 'image/webp', 128, NULL, TIMESTAMP '2025-01-10 00:00:00'),
  ('rehearsal_storage_attachment', 'rehearsal_merge_inviter', 'local', 'legacy/rehearsal-attachment.webp', 'shared.webp', 'image/webp', 256, NULL, TIMESTAMP '2025-01-10 00:01:00'),
  ('rehearsal_storage_attachment_2', 'rehearsal_merge_inviter', 'local', 'legacy/rehearsal-attachment-2.webp', 'shared-2.webp', 'image/webp', 256, NULL, TIMESTAMP '2025-01-10 00:01:01'),
  ('rehearsal_storage_attachment_3', 'rehearsal_merge_inviter', 'local', 'legacy/rehearsal-attachment-3.webp', 'shared-3.webp', 'image/webp', 256, NULL, TIMESTAMP '2025-01-10 00:01:02'),
  ('rehearsal_storage_attachment_4', 'rehearsal_merge_inviter', 'local', 'legacy/rehearsal-attachment-4.webp', 'shared-4.webp', 'image/webp', 256, NULL, TIMESTAMP '2025-01-10 00:01:03'),
  ('rehearsal_storage_attachment_5', 'rehearsal_merge_inviter', 'local', 'legacy/rehearsal-attachment-5.webp', 'shared-5.webp', 'image/webp', 256, NULL, TIMESTAMP '2025-01-10 00:01:04'),
  ('rehearsal_storage_orphan', 'rehearsal_merge_inviter', 'local', 'legacy/rehearsal-orphan.webp', 'orphan.webp', 'image/webp', 64, NULL, TIMESTAMP '2025-01-10 00:02:00');

INSERT INTO "MessageAttachment" (
  "id", "messageId", "objectKey", "fileName", "mimeType", "sizeBytes", "createdAt"
) VALUES (
  'rehearsal_attachment', 'rehearsal_media_message', 'legacy/rehearsal-attachment.webp',
  'shared.webp', 'image/webp', 256, TIMESTAMP '2025-01-10 00:01:00'
),
  ('rehearsal_attachment_2', 'rehearsal_media_message', 'legacy/rehearsal-attachment-2.webp', 'shared-2.webp', 'image/webp', 256, TIMESTAMP '2025-01-10 00:01:01'),
  ('rehearsal_attachment_3', 'rehearsal_media_message', 'legacy/rehearsal-attachment-3.webp', 'shared-3.webp', 'image/webp', 256, TIMESTAMP '2025-01-10 00:01:02'),
  ('rehearsal_attachment_4', 'rehearsal_media_message', 'legacy/rehearsal-attachment-4.webp', 'shared-4.webp', 'image/webp', 256, TIMESTAMP '2025-01-10 00:01:03'),
  ('rehearsal_attachment_5', 'rehearsal_media_message', 'legacy/rehearsal-attachment-5.webp', 'shared-5.webp', 'image/webp', 256, TIMESTAMP '2025-01-10 00:01:04');
`;

const privateMediaPreflightRollbackInvariantsSql = `
SELECT CASE WHEN
  to_regtype('"StoragePurpose"') IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'StorageObject' AND column_name = 'purpose'
  )
  AND (SELECT count(*) FROM "MessageAttachment" WHERE "messageId" = 'rehearsal_media_message') = 5
THEN 'ok' ELSE 'fail' END;
`;

const privateMediaInvalidFixtureCleanupSql = `
DELETE FROM "MessageAttachment" WHERE "id" IN (
  'rehearsal_attachment_2', 'rehearsal_attachment_3', 'rehearsal_attachment_4', 'rehearsal_attachment_5'
);
DELETE FROM "StorageObject" WHERE "id" IN (
  'rehearsal_storage_attachment_2', 'rehearsal_storage_attachment_3',
  'rehearsal_storage_attachment_4', 'rehearsal_storage_attachment_5'
);
`;

const admitRehearsedMessageMediaSql = `
UPDATE "StorageObject"
SET "sanitizerVersion" = 'rehearsal-sanitizer-v1', "width" = 640, "height" = 480
WHERE "id" = 'rehearsal_storage_attachment'
  AND "purpose" = 'MESSAGE_IMAGE'
  AND "status" = 'ATTACHED'
  AND "conversationId" = 'rehearsal_media_conversation';
`;

const legacyMediaAuthorizedReadShapeSql = `
SELECT CASE WHEN EXISTS (
  SELECT 1
  FROM "MessageAttachment" attachment
  JOIN "Message" message ON message."id" = attachment."messageId" AND message."deletedAt" IS NULL
  JOIN "ConversationParticipant" participant
    ON participant."conversationId" = message."conversationId"
   AND participant."userId" = 'rehearsal_merge_inviter'
   AND participant."status" = 'ACTIVE'
  JOIN "StorageObject" object
    ON object."id" = attachment."storageObjectId"
   AND object."conversationId" = message."conversationId"
  WHERE attachment."id" = 'rehearsal_attachment'
    AND object."purpose" = 'MESSAGE_IMAGE'
    AND object."status" = 'ATTACHED'
    AND object."sanitizerVersion" IS NOT NULL
    AND object."checksum" ~ '^[0-9a-f]{64}$'
    AND object."width" > 0
    AND object."height" > 0
) THEN 'ok' ELSE 'fail' END;
`;

const sanitizedMessageAttachmentsUpgradeInvariantsSql = `
SELECT CASE WHEN
  to_regclass('public."StorageObject_ownerId_purpose_status_createdAt_idx"') IS NOT NULL
  AND to_regclass('public."StorageObject_conversationId_status_expiresAt_idx"') IS NOT NULL
  AND to_regclass('public."StorageObject_status_nextAttemptAt_id_idx"') IS NOT NULL
  AND to_regclass('public."MessageAttachment_messageId_position_key"') IS NOT NULL
  AND to_regclass('public."MessageAttachment_storageObjectId_key"') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public."StorageObject"'::regclass
      AND conname = 'StorageObject_lifecycle_check'
      AND contype = 'c'
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public."StorageObject"'::regclass
      AND conname = 'StorageObject_bytes_checksum_check'
      AND contype = 'c'
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public."StorageObject"'::regclass
      AND tgname = 'StorageObject_exact_reference_delete_guard'
      AND NOT tgisinternal
  )
  AND EXISTS (
    SELECT 1
    FROM "Profile" p
    JOIN "StorageObject" o ON o."id" = p."avatarStorageObjectId"
    WHERE p."id" = 'rehearsal_media_profile'
      AND o."id" = 'rehearsal_storage_avatar'
      AND o."purpose" = 'PROFILE_AVATAR'
      AND o."status" = 'ATTACHED'
      AND o."sanitizerVersion" IS NULL
      AND o."checksum" = repeat('0', 64)
      AND o."attachedAt" = o."createdAt"
  )
  AND EXISTS (
    SELECT 1
    FROM "MessageAttachment" a
    JOIN "StorageObject" o ON o."id" = a."storageObjectId"
    WHERE a."id" = 'rehearsal_attachment'
      AND a."position" = 0
      AND a."altText" = ''
      AND o."id" = 'rehearsal_storage_attachment'
      AND o."purpose" = 'MESSAGE_IMAGE'
      AND o."status" = 'ATTACHED'
      AND o."sanitizerVersion" IS NULL
      AND o."conversationId" = 'rehearsal_media_conversation'
  )
  AND EXISTS (
    SELECT 1 FROM "StorageObject"
    WHERE "id" = 'rehearsal_storage_orphan'
      AND "status" = 'DELETE_PENDING'
      AND "deleteRequestedAt" IS NOT NULL
      AND "nextAttemptAt" IS NOT NULL
      AND "attachedAt" IS NULL
  )
THEN 'ok' ELSE 'fail' END;
`;

const releaseSchemaAlignmentInvariantsSql = `
SELECT CASE WHEN
  NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public."LaunchInvitationRedemption"'::regclass
      AND conname = 'LaunchInvitationRedemption_invitationId_fkey'
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public."LaunchInvitationRedemption"'::regclass
      AND conname = 'LaunchInvitationRedemption_invitation_cohort_fkey'
      AND contype = 'f'
  )
  AND to_regclass('public."ModerationAction_targetUserId_createdAt_idx"') IS NULL
  AND to_regclass('public."StorageObject_ownerId_createdAt_idx"') IS NULL
  AND (
    SELECT count(*)
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE (a.attrelid, a.attname) IN (
      ('public."EngagementStreamState"'::regclass, 'updatedAt'),
      ('public."PresenceState"'::regclass, 'updatedAt'),
      ('public."MessageAttachment"'::regclass, 'altText'),
      ('public."StorageObject"'::regclass, 'purpose'),
      ('public."StorageObject"'::regclass, 'status'),
      ('public."StorageObject"'::regclass, 'updatedAt')
    )
  ) = 6
THEN 'ok' ELSE 'fail' END;
`;

const conversationInboxInvariantsSql = `
SELECT CASE WHEN
  NOT EXISTS (SELECT 1 FROM "ConversationParticipant"
    WHERE "inboxFolder" <> 'FOCUSED' OR "starredAt" IS NOT NULL
      OR "archivedAt" IS NOT NULL OR "markedUnreadAt" IS NOT NULL)
  AND to_regclass('public."ConversationParticipant_userId_archivedAt_inboxFolder_idx"') IS NOT NULL
  AND (SELECT count(*) FROM pg_catalog.pg_enum e JOIN pg_catalog.pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'ConversationInboxFolder' AND t.typnamespace = current_schema()::regnamespace
      AND e.enumlabel IN ('FOCUSED', 'OTHER')) = 2
THEN 'ok' ELSE 'fail' END;
`;

const finalSchemaInvariantsSql = `
SELECT CASE WHEN
  EXISTS (SELECT 1 FROM pg_catalog.pg_enum e JOIN pg_catalog.pg_type t ON t.oid = e.enumtypid
          WHERE t.typname = 'ReferralStatus'
            AND t.typnamespace = (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname = current_schema())
            AND e.enumlabel = 'CANCELLED')
  AND to_regclass('public."Referral_recipientId_key"') IS NOT NULL
  AND to_regclass('public."Referral_inviterId_invitedEmailHash_pending_key"') IS NOT NULL
  AND to_regclass('public."AnonymousIntroduction"') IS NOT NULL
  AND to_regclass('public."RateLimitBucket"') IS NOT NULL
  AND to_regclass('public."LegalDocumentVersion"') IS NOT NULL
  AND to_regclass('public."LegalAcceptance"') IS NOT NULL
  AND to_regclass('public."LaunchCohort"') IS NOT NULL
  AND to_regclass('public."LaunchInvitation"') IS NOT NULL
  AND to_regclass('public."LaunchInvitationRedemption"') IS NOT NULL
  AND to_regclass('public."EngagementEvent"') IS NOT NULL
  AND to_regclass('public."EmailJob"') IS NOT NULL
  AND to_regclass('public."EmailDispatch"') IS NOT NULL
  AND to_regclass('public."EmailDispatchItem"') IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'EmailDispatch'
      AND column_name = 'membershipSealedAt' AND is_nullable = 'YES'
  )
  AND (SELECT count(*) FROM pg_catalog.pg_trigger
       WHERE tgrelid IN ('public."EmailDispatch"'::regclass, 'public."EmailDispatchItem"'::regclass)
         AND tgname IN ('EmailDispatch_membership_seal_immutable', 'EmailDispatch_membership_seal_required', 'EmailDispatchItem_immutable')
         AND NOT tgisinternal) = 3
  AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Message'
      AND column_name = 'creationInputDigest' AND is_nullable = 'YES'
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public."Message"'::regclass
      AND conname = 'Message_creationInputDigest_format_check'
      AND contype = 'c'
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public."Message"'::regclass
      AND tgname = 'Message_creation_identity_immutable'
      AND NOT tgisinternal
  )
  AND to_regclass('public."WorkerLease"') IS NOT NULL
  AND to_regclass('public."NotificationPreferenceState"') IS NOT NULL
  AND to_regclass('public."NotificationPreference"') IS NOT NULL
  AND to_regclass('public."WorkerRun"') IS NOT NULL
  AND to_regclass('public."BillingCheckoutAttempt"') IS NOT NULL
  AND to_regclass('public."PaymentWebhookReceipt"') IS NOT NULL
  AND to_regclass('public."BillingCheckoutAttempt_due_idx"') IS NOT NULL
  AND to_regclass('public."PaymentWebhookReceipt_due_idx"') IS NOT NULL
  AND to_regclass('public."Subscription_nextReconcileAt_id_idx"') IS NOT NULL
  AND to_regclass('public."AccountDeletionCleanup"') IS NOT NULL
  AND to_regclass('public."AccountDeletionStorageObject"') IS NOT NULL
  AND to_regclass('public."AccountDeletionCleanup_due_idx"') IS NOT NULL
  AND to_regclass('public."EngagementStreamState"') IS NOT NULL
  AND to_regclass('public."StreamLease"') IS NOT NULL
  AND to_regclass('public."PresenceState"') IS NOT NULL
  AND to_regclass('public."EphemeralSignal"') IS NOT NULL
  AND to_regclass('public."StreamLease_userId_expiresAt_idx"') IS NOT NULL
  AND to_regclass('public."EphemeralSignal_expiresAt_sequence_idx"') IS NOT NULL
  AND to_regclass('public."StorageObject_ownerId_purpose_status_createdAt_idx"') IS NOT NULL
  AND to_regclass('public."StorageObject_status_nextAttemptAt_id_idx"') IS NOT NULL
  AND to_regclass('public."MessageAttachment_messageId_position_key"') IS NOT NULL
  AND to_regclass('public."MessageAttachment_storageObjectId_key"') IS NOT NULL
  AND EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'Profile' AND column_name = 'avatarStorageObjectId')
  AND (SELECT count(*) FROM pg_catalog.pg_trigger
       WHERE tgrelid = 'public."User"'::regclass
         AND tgname IN ('User_account_deletion_cleanup_required', 'User_pending_storage_deletion_guard')
         AND NOT tgisinternal) = 2
  AND to_regclass('public."Notification_idempotencyKey_key"') IS NOT NULL
  AND to_regclass('public."Message_scope_clientMutationId_key"') IS NOT NULL
  AND to_regclass('public."ConstellationMessage_scope_clientMutationId_key"') IS NOT NULL
  AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'CircleMember' AND column_name = 'invitedAt')
  AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'User' AND column_name = 'adultEligibilityConfirmedAt' AND is_nullable = 'YES')
  AND (SELECT count(*) FROM "Plan" WHERE "code" IN ('FREE', 'PRO', 'ELITE', 'BUSINESS')) = 4
  AND (SELECT count(*) FROM "LegalDocumentVersion" WHERE "version" = '2026-09-29' AND (
       ("kind" = 'TERMS' AND "contentHash" = '12fb93a25302c7b56cff69ec0cf9f71d9d399e0a8d34f8fe23bffe48a215c552')
       OR ("kind" = 'PRIVACY' AND "contentHash" = '02fb911cb8699f6e5b52cc4f82df9e4745432f0174a8c432120a18c2723a3317')
  )) = 2
  AND (SELECT count(*) FROM "LegalDocumentVersion" WHERE "version" = '2026-10-02'
       AND "effectiveAt" = TIMESTAMP '2026-10-02 00:00:00' AND (
       ("kind" = 'TERMS' AND "contentHash" = 'ce17396a42fe37a1d6b52e9c815dc2b0d699874407b494767ccb664856bfcf53')
       OR ("kind" = 'PRIVACY' AND "contentHash" = 'f14419fe6c39c04a998114b40a7288874161f319e9cfd5565d82ec4d2546904b')
  )) = 2
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public."LaunchInvitationRedemption"'::regclass
      AND conname = 'LaunchInvitationRedemption_invitation_cohort_fkey'
      AND contype = 'f'
  )
  AND (SELECT count(*) FROM pg_catalog.pg_constraint WHERE conrelid = 'public."AnonymousIntroduction"'::regclass
       AND conname IN ('AnonymousIntroduction_pair_sorted_check', 'AnonymousIntroduction_distinct_users_check', 'AnonymousIntroduction_duration_check')) = 3
THEN 'ok' ELSE 'fail' END;
`;

const criticalCustomDefinitionsSql = `
SELECT CASE WHEN
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint constraint_record
    WHERE constraint_record.conrelid = 'public."LaunchInvitationRedemption"'::regclass
      AND constraint_record.confrelid = 'public."LaunchInvitation"'::regclass
      AND constraint_record.conname = 'LaunchInvitationRedemption_invitation_cohort_fkey'
      AND constraint_record.contype = 'f'
      AND constraint_record.conkey = ARRAY[
        (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = 'public."LaunchInvitationRedemption"'::regclass AND attname = 'invitationId'),
        (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = 'public."LaunchInvitationRedemption"'::regclass AND attname = 'cohortId')
      ]::smallint[]
      AND constraint_record.confkey = ARRAY[
        (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = 'public."LaunchInvitation"'::regclass AND attname = 'id'),
        (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = 'public."LaunchInvitation"'::regclass AND attname = 'cohortId')
      ]::smallint[]
      AND constraint_record.confdeltype = 'r'
      AND constraint_record.confupdtype = 'r'
      AND constraint_record.convalidated
  )
  AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger trigger_record
    JOIN pg_catalog.pg_proc function_record ON function_record.oid = trigger_record.tgfoid
    WHERE trigger_record.tgrelid = 'public."StorageObject"'::regclass
      AND trigger_record.tgname = 'StorageObject_exact_reference_delete_guard'
      AND trigger_record.tgtype = 11
      AND trigger_record.tgenabled = 'O'
      AND NOT trigger_record.tgisinternal
      AND function_record.proname = 'guard_referenced_storage_object_delete'
      AND btrim(function_record.prosrc) = btrim($storage_definition$
BEGIN
  IF EXISTS (SELECT 1 FROM "Profile" WHERE "avatarStorageObjectId" = OLD."id")
     OR EXISTS (SELECT 1 FROM "MessageAttachment" WHERE "storageObjectId" = OLD."id")
     OR EXISTS (SELECT 1 FROM "PostImage" WHERE "storageObjectId" = OLD."id") THEN
    RAISE EXCEPTION 'referenced storage object cannot be deleted' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
$storage_definition$)
  )
  AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger trigger_record
    JOIN pg_catalog.pg_proc function_record ON function_record.oid = trigger_record.tgfoid
    WHERE trigger_record.tgrelid = 'public."Message"'::regclass
      AND trigger_record.tgname = 'Message_creation_identity_immutable'
      AND trigger_record.tgtype = 23
      AND trigger_record.tgenabled = 'O'
      AND NOT trigger_record.tgisinternal
      AND function_record.proname = 'nexion_protect_message_creation_identity'
      AND btrim(function_record.prosrc) = btrim($message_definition$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."clientMutationId" IS NOT NULL
           AND NEW."creationInputDigest" IS NULL THEN
            RAISE EXCEPTION 'Message creation digest is required for idempotent creates'
                USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW."creationInputDigest" IS DISTINCT FROM OLD."creationInputDigest"
       OR NEW."clientMutationId" IS DISTINCT FROM OLD."clientMutationId" THEN
        RAISE EXCEPTION 'Message creation identity is immutable'
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$message_definition$)
  )
THEN 'ok' ELSE 'fail' END;
`;

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new Error(unsafeTargetMessage);
  }
}

export function validateSourceDatabaseUrl(value) {
  let sourceUrl;
  try {
    sourceUrl = new URL(value);
  } catch {
    throw new Error(unsafeTargetMessage);
  }
  if (
    !["postgres:", "postgresql:"].includes(sourceUrl.protocol)
    || !["localhost", "127.0.0.1", "[::1]"].includes(sourceUrl.hostname)
    || sourceUrl.pathname !== `/${SOURCE_DATABASE}`
    || sourceUrl.hash
    || !["", "?schema=public"].includes(sourceUrl.search)
  ) {
    throw new Error(unsafeTargetMessage);
  }
  return {
    sourceUrl,
    sourceDatabase: SOURCE_DATABASE,
  };
}

function executableNames(platform) {
  const suffix = platform === "win32" ? ".exe" : "";
  return {
    psql: `psql${suffix}`,
    pgDump: `pg_dump${suffix}`,
    pgRestore: `pg_restore${suffix}`,
  };
}

export function resolvePostgresTools({
  env = process.env,
  platform = process.platform,
  serverMajor,
  fileExists = existsSync,
  listDirectory = readdirSync,
} = {}) {
  const names = executableNames(platform);
  const candidates = [];
  if (env.NEXUS_PG_BIN) {
    if (!isAbsolute(env.NEXUS_PG_BIN)) throw new Error("NEXUS_PG_BIN must be an absolute PostgreSQL bin directory.");
    candidates.push({ directory: resolve(env.NEXUS_PG_BIN), major: null, explicit: true });
  }
  if (platform === "win32" && (env.ProgramFiles || env.PROGRAMFILES)) {
    const root = join(env.ProgramFiles || env.PROGRAMFILES, "PostgreSQL");
    if (fileExists(root)) {
      const versions = listDirectory(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^\d+(?:\.\d+)?$/.test(entry.name))
        .sort((left, right) => Number(right.name) - Number(left.name));
      for (const version of versions) {
        candidates.push({
          directory: join(root, version.name, "bin"),
          major: Number.parseInt(version.name, 10),
          explicit: false,
        });
      }
    }
  }
  const uniqueCandidates = candidates.filter((candidate, index) => (
    candidates.findIndex(({ directory }) => directory === candidate.directory) === index
  ));
  const orderedCandidates = Number.isInteger(serverMajor) && !env.NEXUS_PG_BIN
    ? [
        ...uniqueCandidates.filter(({ major }) => major === serverMajor),
        ...uniqueCandidates.filter(({ major }) => major !== serverMajor),
      ]
    : uniqueCandidates;
  for (const { directory } of orderedCandidates) {
    const tools = {
      psql: join(directory, names.psql),
      pgDump: join(directory, names.pgDump),
      pgRestore: join(directory, names.pgRestore),
    };
    if (Object.values(tools).every((path) => fileExists(path))) return tools;
  }
  if (env.NEXUS_PG_BIN) throw new Error("NEXUS_PG_BIN does not contain psql, pg_dump, and pg_restore.");
  return names;
}

export function postgresMajorFromServerVersionNumber(value) {
  const normalized = String(value).trim();
  if (!/^\d{5,6}$/.test(normalized)) throw new Error("PostgreSQL server version could not be verified safely.");
  const major = Math.trunc(Number(normalized) / 10_000);
  if (!Number.isSafeInteger(major) || major < 10) throw new Error("PostgreSQL server version could not be verified safely.");
  return major;
}

export function postgresMajorFromToolVersion(value) {
  const match = String(value).trim().match(/PostgreSQL\)?\s+(\d+)(?:\.\d+)+/i);
  if (!match) throw new Error("PostgreSQL client version could not be verified safely.");
  const major = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(major) || major < 10) throw new Error("PostgreSQL client version could not be verified safely.");
  return major;
}

function minimalChildEnvironment(baseEnv) {
  const env = {};
  for (const key of inheritedChildKeys) {
    if (typeof baseEnv[key] === "string") env[key] = baseEnv[key];
  }
  return env;
}

function connectionEnvironment(baseEnv, url, database, schema) {
  const env = minimalChildEnvironment(baseEnv);
  env.PGHOST = url.hostname === "[::1]" ? "::1" : url.hostname;
  env.PGPORT = url.port || "5432";
  env.PGDATABASE = database;
  env.PGAPPNAME = "nexion-migration-rehearsal";
  env.PGCONNECT_TIMEOUT = "5";
  env.PGOPTIONS = schema
    ? `-c search_path=${schema},pg_catalog -c statement_timeout=120000 -c lock_timeout=10000`
    : "-c statement_timeout=120000 -c lock_timeout=10000";
  const username = safeDecode(url.username);
  const password = safeDecode(url.password);
  if (username) env.PGUSER = username;
  else delete env.PGUSER;
  if (password) env.PGPASSWORD = password;
  else delete env.PGPASSWORD;
  return env;
}

function commonStep(name, file, args, env, root, database, extra = {}) {
  return {
    name,
    file,
    args,
    env,
    database,
    options: { cwd: root, shell: false, windowsHide: true, timeout: REHEARSAL_CHILD_TIMEOUT_MS },
    ...extra,
  };
}

function toolVersionStep(context, name, file) {
  const env = minimalChildEnvironment(context.env);
  return commonStep(name, file, ["--version"], env, context.root, "tooling");
}

function psqlStep(context, name, database, input, extra = {}) {
  const isTarget = database === "target";
  const url = isTarget ? context.targetUrl : context.selected.sourceUrl;
  const schema = isTarget ? context.targetSchema : undefined;
  return commonStep(
    name,
    context.tools.psql,
    ["-X", "--no-psqlrc", "--set", "ON_ERROR_STOP=1", "--tuples-only", "--no-align", "--quiet"],
    connectionEnvironment(context.env, url, SOURCE_DATABASE, schema),
    context.root,
    database,
    { input: isTarget && input ? scopeRehearsalSql(input, context.targetSchema) : input, ...extra },
  );
}

function migrationStep(context, name, migrationName, extra = {}) {
  const migrationPath = resolve(context.root, "prisma", "migrations", migrationName, "migration.sql");
  if (!existsSync(migrationPath)) throw new Error(`Required migration file is missing: ${migrationName}.`);
  const step = psqlStep(context, name, "target", undefined, extra);
  return { ...step, args: [...step.args, "--file", migrationPath] };
}

function prismaEnvironment(context) {
  return {
    ...connectionEnvironment(context.env, context.targetUrl, SOURCE_DATABASE, context.targetSchema),
    DATABASE_URL: context.targetUrl.href,
    NEXUS_TEST_DATABASE_URL: context.targetUrl.href,
    // Keep Prisma's dotenv loader away from application/provider credentials.
    DOTENV_CONFIG_PATH: devNull,
  };
}

function prismaStep(context, name, action, migrationName) {
  const prismaCli = resolve(context.root, "node_modules", "prisma", "build", "index.js");
  const schema = resolve(context.root, "prisma", "schema.prisma");
  if (!existsSync(prismaCli) || !existsSync(schema)) throw new Error("Prisma CLI or schema is missing from the workspace.");
  return commonStep(
    name,
    process.execPath,
    [
      prismaCli,
      "migrate",
      action,
      ...(action === "resolve" ? ["--applied", migrationName] : []),
      "--schema",
      schema,
    ],
    prismaEnvironment(context),
    context.root,
    "target",
  );
}

function prismaSchemaDriftStep(context, name) {
  const prismaCli = resolve(context.root, "node_modules", "prisma", "build", "index.js");
  const schema = resolve(context.root, "prisma", "schema.prisma");
  if (!existsSync(prismaCli) || !existsSync(schema)) throw new Error("Prisma CLI or schema is missing from the workspace.");
  return commonStep(
    name,
    process.execPath,
    [
      prismaCli,
      "migrate",
      "diff",
      "--from-schema-datasource",
      schema,
      "--to-schema-datamodel",
      schema,
      "--exit-code",
    ],
    prismaEnvironment(context),
    context.root,
    "target",
  );
}

export function executeRehearsalStep(step, { spawn = spawnSync } = {}) {
  const result = spawn(step.file, step.args, {
    ...step.options,
    shell: false,
    windowsHide: true,
    timeout: REHEARSAL_CHILD_TIMEOUT_MS,
    env: step.env,
    input: step.input,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error?.code === "ETIMEDOUT") {
    throw new Error(`Migration rehearsal step timed out: ${step.name}.`);
  }
  if (result.error || !Number.isInteger(result.status)) {
    throw new Error(`Migration rehearsal step could not start: ${step.name}.`);
  }
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (step.expectedFailure) {
    if (result.status === 0) throw new Error(`Migration rehearsal step unexpectedly succeeded: ${step.name}.`);
    if (!step.expectedError || !output.includes(step.expectedError)) {
      throw new Error(`Migration rehearsal step failed for an unexpected reason: ${step.name}.`);
    }
    return "";
  }
  if (result.status !== 0) throw new Error(`Migration rehearsal step failed: ${step.name}.`);
  return String(result.stdout ?? "").trim();
}

function expectScalar(actual, expected, message) {
  if (actual.trim() !== expected) throw new Error(message);
}

function fixtureSnapshotSql(ids) {
  return `
SELECT md5(COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r."id")::text, '[]'))
FROM "Referral" r
WHERE r."id" IN (${ids.map((id) => `'${id}'`).join(", ")});
`;
}

function assertRehearsalSchemaName(value) {
  if (!new RegExp(`^${REHEARSAL_SCHEMA_PREFIX}[0-9a-f]{32}$`, "u").test(value)) {
    throw new Error("Generated migration rehearsal schema name is invalid.");
  }
  return value;
}

function defaultGenerateSchemaName() {
  return `${REHEARSAL_SCHEMA_PREFIX}${randomBytes(16).toString("hex")}`;
}

function targetSchemaPreexistenceSql(schema) {
  return `SELECT count(*) FROM pg_catalog.pg_namespace WHERE nspname = '${schema}';`;
}

function createSchemaSql(schema) {
  return `CREATE SCHEMA "${schema}";`;
}

function dropSchemaSql(schema) {
  return `DROP SCHEMA "${schema}" CASCADE;`;
}

function scopeRehearsalSql(input, schema) {
  return input
    .replaceAll("public.\"", `${schema}.\"`)
    .replaceAll("'public'", `'${schema}'`);
}

function targetDatabaseUrl(sourceUrl, schema) {
  const url = new URL(sourceUrl);
  url.search = "";
  url.searchParams.set("schema", schema);
  url.hash = "";
  return url;
}

function loadAndVerifyManifest(root) {
  const manifestPath = resolve(root, "prisma", "migrations", "release-manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (
    manifest.provider !== "postgresql"
    || !Array.isArray(manifest.migrations)
    || manifest.migrations.length !== migrationNames.length
    || manifest.migrations.some((entry, index) => (
      entry.name !== migrationNames[index]
      || !/^[0-9a-f]{64}$/u.test(entry.sha256)
    ))
  ) {
    throw new Error("The release migration manifest is invalid or out of order.");
  }
  for (const entry of manifest.migrations) {
    const migrationPath = resolve(root, "prisma", "migrations", entry.name, "migration.sql");
    const checksum = createHash("sha256").update(readFileSync(migrationPath)).digest("hex");
    if (checksum !== entry.sha256) {
      throw new Error(`The release migration manifest checksum is stale for ${entry.name}.`);
    }
  }
  return manifest;
}

function migrationHistorySql(manifest) {
  const expectedRows = manifest.migrations
    .map(({ name, sha256 }) => `('${name}', '${sha256}')`)
    .join(",\n    ");
  return `
WITH expected(migration_name, checksum) AS (
  VALUES ${expectedRows}
), successful AS (
  SELECT migration_name, checksum
  FROM "_prisma_migrations"
  -- Prisma migrate resolve --applied truthfully records manually executed
  -- populated migrations with zero engine-applied steps. Completion state and
  -- the literal file checksum are therefore the success contract here.
  WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
)
SELECT CASE WHEN
  (SELECT count(*) FROM successful) = ${manifest.migrations.length}
  AND NOT EXISTS (
    SELECT 1 FROM expected
    FULL JOIN successful USING (migration_name, checksum)
    WHERE expected.migration_name IS NULL OR successful.migration_name IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM "_prisma_migrations"
    WHERE migration_name NOT IN (SELECT migration_name FROM expected)
       OR (finished_at IS NULL AND rolled_back_at IS NULL)
       OR (finished_at IS NOT NULL AND rolled_back_at IS NOT NULL)
  )
THEN 'ok' ELSE 'fail' END;
`;
}

export function runMigrationRehearsal({
  env = process.env,
  root = applicationRoot,
  tools,
  execute = executeRehearsalStep,
  generateSchemaName = defaultGenerateSchemaName,
  onProgress = console.log,
} = {}) {
  if (env.NEXUS_MIGRATION_WRITERS_DRAINED !== "1") {
    throw new Error("Confirm the application writer drain with NEXUS_MIGRATION_WRITERS_DRAINED=1 before rehearsal.");
  }
  const selected = validateSourceDatabaseUrl(env.NEXUS_TEST_DATABASE_URL ?? "");
  const resolvedRoot = resolve(root);
  const manifest = loadAndVerifyManifest(resolvedRoot);
  const targetSchema = assertRehearsalSchemaName(generateSchemaName());
  const context = {
    env,
    root: resolvedRoot,
    tools: tools ?? resolvePostgresTools({ env }),
    selected,
    targetSchema,
    targetUrl: targetDatabaseUrl(selected.sourceUrl, targetSchema),
    manifest,
  };
  const run = (step) => execute(step);
  if (!tools) {
    const serverMajor = postgresMajorFromServerVersionNumber(run(psqlStep(
      context,
      "detect-source-server-version",
      "source",
      "SHOW server_version_num;",
    )));
    context.tools = resolvePostgresTools({ env, serverMajor });
    for (const [name, file] of Object.entries(context.tools)) {
      const clientMajor = postgresMajorFromToolVersion(run(toolVersionStep(context, `verify-${name}-version`, file)));
      if (clientMajor !== serverMajor) {
        throw new Error("PostgreSQL client tools must match the source server major version; set NEXUS_PG_BIN to the matching bin directory.");
      }
    }
    onProgress(`Migration rehearsal: PostgreSQL ${serverMajor} client/server compatibility verified.`);
  }
  const targetExists = run(psqlStep(context, "target-schema-preexistence", "target", targetSchemaPreexistenceSql(targetSchema)));
  expectScalar(targetExists, "0", "The generated migration rehearsal schema already exists; refusing to adopt or remove it.");
  const initialWriters = run(psqlStep(context, "writer-drain-before-rehearsal", "source", writerDrainSql));
  expectScalar(initialWriters, "0", "Writer drain is not established on nexus_test; stop application and test writers before rehearsal.");

  let ownsTarget = false;
  let primaryError;
  let cleanupError;
  let completed = false;
  try {
    run(psqlStep(context, "create-rehearsal-schema-fresh", "target", createSchemaSql(targetSchema)));
    ownsTarget = true;
    run(prismaStep(context, "prisma-migrate-deploy-fresh-target", "deploy"));
    run(prismaStep(context, "prisma-migrate-status-fresh-target", "status"));
    expectScalar(
      run(psqlStep(context, "fresh-migration-history", "target", migrationHistorySql(manifest))),
      "ok",
      "The fresh deploy does not have the exact release migration names and checksums.",
    );
    expectScalar(
      run(psqlStep(context, "fresh-custom-definitions", "target", criticalCustomDefinitionsSql)),
      "ok",
      "The fresh deploy is missing an exact critical constraint, trigger, or function definition.",
    );
    run(prismaSchemaDriftStep(context, "prisma-schema-drift-fresh-target"));
    run(psqlStep(context, "drop-rehearsal-schema-after-fresh", "target", dropSchemaSql(targetSchema)));
    ownsTarget = false;
    onProgress("Migration rehearsal: fresh deploy, exact manifest ledger, custom definitions, and Prisma drift verified.");

    run(psqlStep(context, "create-rehearsal-schema-populated", "target", createSchemaSql(targetSchema)));
    ownsTarget = true;
    const applyAndResolve = (stepName, migrationName) => {
      run(migrationStep(context, stepName, migrationName));
      run(prismaStep(context, `resolve-${migrationName}`, "resolve", migrationName));
    };
    for (const migrationName of preReferralMigrationNames) {
      applyAndResolve(`apply-${migrationName}`, migrationName);
    }

    run(psqlStep(context, "insert-inviter-conflict-fixture", "target", inviterConflictFixtureSql));
    expectScalar(
      run(psqlStep(context, "target-writer-drain-before-referral-migration", "target", writerDrainSql)),
      "0",
      "The rehearsal database has another client session; referral migration lock safety cannot be established.",
    );
    const inviterBefore = run(psqlStep(
      context,
      "inviter-conflict-snapshot-before",
      "target",
      fixtureSnapshotSql(["rehearsal_inviter_conflict_a", "rehearsal_inviter_conflict_b"]),
    ));
    run(migrationStep(context, "apply-referral-lifecycle-after-inviter-conflict", "20260929130100_referral_lifecycle", {
      expectedFailure: true,
      expectedError: "Ambiguous referral attribution or reward",
    }));
    const inviterAfter = run(psqlStep(
      context,
      "inviter-conflict-snapshot-after",
      "target",
      fixtureSnapshotSql(["rehearsal_inviter_conflict_a", "rehearsal_inviter_conflict_b"]),
    ));
    expectScalar(inviterAfter, inviterBefore, "The aborted referral migration changed its fixture after inviter conflict.");
    expectScalar(
      run(psqlStep(context, "conflict-index-rollback", "target", `
        SELECT CASE WHEN to_regclass('public."Referral_recipientId_key"') IS NULL
          AND to_regclass('public."Referral_inviterId_invitedEmailHash_pending_key"') IS NULL
        THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "The failed referral migration left an index behind.",
    );
    run(psqlStep(context, "cleanup-inviter-conflict-fixture", "target", inviterConflictCleanupSql));

    run(psqlStep(context, "insert-reward-conflict-fixture", "target", rewardConflictFixtureSql));
    const rewardBefore = run(psqlStep(
      context,
      "reward-conflict-snapshot-before",
      "target",
      fixtureSnapshotSql(["rehearsal_reward_conflict_a", "rehearsal_reward_conflict_b"]),
    ));
    run(migrationStep(context, "apply-referral-lifecycle-after-reward-conflict", "20260929130100_referral_lifecycle", {
      expectedFailure: true,
      expectedError: "Ambiguous referral attribution or reward",
    }));
    const rewardAfter = run(psqlStep(
      context,
      "reward-conflict-snapshot-after",
      "target",
      fixtureSnapshotSql(["rehearsal_reward_conflict_a", "rehearsal_reward_conflict_b"]),
    ));
    expectScalar(rewardAfter, rewardBefore, "The aborted referral migration changed its fixture after reward conflict.");
    run(psqlStep(context, "cleanup-reward-conflict-fixture", "target", rewardConflictCleanupSql));
    onProgress("Migration rehearsal: both ambiguous-referral rollback paths verified.");

    run(psqlStep(context, "insert-mergeable-referral-fixture", "target", successFixtureSql));
    applyAndResolve("apply-referral-lifecycle-success", "20260929130100_referral_lifecycle");
    expectScalar(
      run(psqlStep(context, "merge-invariants", "target", mergeInvariantsSql)),
      "ok",
      "The deterministic referral merge did not produce the expected winner and milestones.",
    );
    onProgress("Migration rehearsal: deterministic referral merge verified.");

    run(psqlStep(context, "insert-pre-anonymous-fixture", "target", legacyAnonymousFixtureSql));
    applyAndResolve("apply-anonymous-introduction-lifecycle", "20260929140000_anonymous_introduction_lifecycle");
    run(psqlStep(context, "reject-invalid-anonymous-duration", "target", invalidAnonymousFixtureSql, {
      expectedFailure: true,
      expectedError: "AnonymousIntroduction_duration_check",
    }));
    run(psqlStep(context, "insert-valid-anonymous-fixture", "target", validAnonymousFixtureSql));
    expectScalar(
      run(psqlStep(context, "anonymous-upgrade-invariants", "target", anonymousInvariantsSql)),
      "ok",
      "The populated anonymous-introduction upgrade invariants failed.",
    );
    onProgress("Migration rehearsal: populated anonymous-introduction upgrade verified.");

    applyAndResolve("apply-launch-access-and-legal", "20260929150000_launch_access_and_legal");
    applyAndResolve("apply-launch-ledger-hardening", "20260929150100_launch_ledger_hardening");
    run(psqlStep(context, "reject-current-legal-document-mutation", "target", `
      UPDATE "LegalDocumentVersion"
      SET "contentHash" = repeat('0', 64)
      WHERE "id" = 'legal-terms-2026-09-29';
    `, {
      expectedFailure: true,
      expectedError: "LegalDocumentVersion rows are immutable",
    }));
    expectScalar(
      run(psqlStep(context, "launch-upgrade-invariants", "target", launchUpgradeInvariantsSql)),
      "ok",
      "The populated launch-access upgrade changed legacy users or failed legal and invitation invariants.",
    );
    run(psqlStep(context, "insert-launch-ledger-fixture", "target", launchLedgerFixtureSql));
    run(psqlStep(context, "reject-direct-legal-acceptance-anonymization", "target", `
      UPDATE "LegalAcceptance"
      SET "userId" = NULL
      WHERE "id" = 'rehearsal_legal_acceptance';
    `, {
      expectedFailure: true,
      expectedError: "LegalAcceptance rows are immutable",
    }));
    run(psqlStep(context, "reject-direct-redemption-anonymization", "target", `
      UPDATE "LaunchInvitationRedemption"
      SET "userId" = NULL
      WHERE "id" = 'rehearsal_launch_redemption';
    `, {
      expectedFailure: true,
      expectedError: "LaunchInvitationRedemption rows are immutable",
    }));
    run(psqlStep(context, "reject-redeemed-invitation-cohort-move", "target", `
      UPDATE "LaunchInvitation"
      SET "cohortId" = 'rehearsal_launch_cohort_b', "updatedAt" = TIMESTAMP '2026-09-29 01:00:00'
      WHERE "id" = 'rehearsal_redeemed_invitation';
    `, {
      expectedFailure: true,
      expectedError: "LaunchInvitationRedemption_invitation_cohort_fkey",
    }));
    run(psqlStep(context, "move-unused-invitation-cohort", "target", `
      UPDATE "LaunchInvitation"
      SET "cohortId" = 'rehearsal_launch_cohort_b', "updatedAt" = TIMESTAMP '2026-09-29 01:00:00'
      WHERE "id" = 'rehearsal_unused_invitation';
    `));
    run(psqlStep(context, "delete-launch-ledger-user", "target", `
      DELETE FROM "User" WHERE "id" = 'rehearsal_launch_user';
    `));
    expectScalar(
      run(psqlStep(context, "launch-ledger-invariants", "target", launchLedgerInvariantsSql)),
      "ok",
      "Launch legal and invitation ledger immutability or deletion-time anonymization failed.",
    );
    onProgress("Migration rehearsal: legal and invitation ledgers reject direct anonymization, retain deletion-time anonymization, and pin redeemed invitations to their cohort.");

    applyAndResolve("apply-durable-engagement", "20260929151000_durable_engagement");
    expectScalar(
      run(psqlStep(context, "durable-engagement-upgrade-invariants", "target", durableEngagementUpgradeInvariantsSql)),
      "ok",
      "The populated durable-engagement upgrade changed legacy rows or omitted required queue invariants.",
    );
    onProgress("Migration rehearsal: populated durable-engagement upgrade preserved legacy rows and installed queue, preference, and idempotency contracts.");

    applyAndResolve("apply-billing-worker-operations", "20260929151500_billing_worker_operations");
    expectScalar(
      run(psqlStep(context, "billing-worker-operations-upgrade-invariants", "target", billingWorkerOperationsUpgradeInvariantsSql)),
      "ok",
      "The populated billing-worker upgrade changed legacy rows or omitted fencing and due-work invariants.",
    );
    onProgress("Migration rehearsal: billing and worker operation tables, revisions, fences, and due-work indexes verified.");

    applyAndResolve("apply-durable-engagement-membership-hardening", "20260929151600_durable_engagement_membership_hardening");
    expectScalar(
      run(psqlStep(context, "durable-engagement-membership-hardening-invariants", "target", `
        SELECT CASE WHEN EXISTS (
          SELECT 1
          FROM pg_catalog.pg_trigger
          WHERE tgname = 'EmailDispatchItem_immutable'
            AND tgrelid = '"EmailDispatchItem"'::regclass
            AND (tgtype & 4) = 4
            AND NOT tgisinternal
        ) THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "Email dispatch membership inserts were not closed after the creating transaction.",
    );
    onProgress("Migration rehearsal: email dispatch membership is immutable after its creating transaction.");

    applyAndResolve("apply-email-dispatch-membership-seal", "20260929151700_email_dispatch_membership_seal");
    expectScalar(
      run(psqlStep(context, "email-dispatch-membership-seal-invariants", "target", `
        SELECT CASE WHEN EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'EmailDispatch'
            AND column_name = 'membershipSealedAt' AND is_nullable = 'YES'
        ) AND (SELECT count(*) FROM pg_catalog.pg_trigger
               WHERE tgrelid IN ('public."EmailDispatch"'::regclass, 'public."EmailDispatchItem"'::regclass)
                 AND tgname IN ('EmailDispatch_membership_seal_immutable', 'EmailDispatch_membership_seal_required', 'EmailDispatchItem_immutable')
                 AND NOT tgisinternal) = 3
        THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "Email dispatch membership was not protected by an explicit immutable seal.",
    );
    onProgress("Migration rehearsal: explicit email dispatch membership seals supersede tuple-version checks.");

    applyAndResolve("apply-email-dispatch-contract-seal", "20260929151750_email_dispatch_contract_seal");
    expectScalar(
      run(psqlStep(context, "email-dispatch-contract-seal-invariants", "target", `
        SELECT CASE WHEN pg_get_functiondef('nexion_protect_email_dispatch_seal()'::regprocedure)
          LIKE '%membershipDigest%'
          AND pg_get_functiondef('nexion_protect_email_dispatch_seal()'::regprocedure)
          LIKE '%providerIdempotencyKey%'
        THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "Sealed email dispatch membership descriptors remained mutable.",
    );
    onProgress("Migration rehearsal: sealed dispatch membership descriptors and replay identity are immutable.");

    applyAndResolve("apply-message-creation-digest", "20260929151800_message_creation_digest");
    expectScalar(
      run(psqlStep(context, "message-creation-digest-invariants", "target", `
        SELECT CASE WHEN EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'Message'
            AND column_name = 'creationInputDigest' AND is_nullable = 'YES'
        ) AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_constraint
          WHERE conrelid = 'public."Message"'::regclass
            AND conname = 'Message_creationInputDigest_format_check'
            AND contype = 'c'
        ) AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_trigger
          WHERE tgrelid = 'public."Message"'::regclass
            AND tgname = 'Message_creation_identity_immutable'
            AND NOT tgisinternal
        ) THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "Message creation identity was not protected independently of mutable message content.",
    );
    onProgress("Migration rehearsal: immutable message creation digests preserve safe retries after edit or deletion.");

    applyAndResolve("apply-launch-ledger-final-hardening", "20260929151900_launch_ledger_final_hardening");
    expectScalar(
      run(psqlStep(context, "launch-ledger-final-hardening-invariants", "target", `
        SELECT CASE WHEN
          position(
            'pg_trigger_depth() > 1'
            IN pg_get_functiondef('public.nexion_allow_user_anonymization_only()'::regprocedure)
          ) > 0
          AND EXISTS (
            SELECT 1
            FROM pg_catalog.pg_trigger
            WHERE tgrelid = 'public."LaunchInvitation"'::regclass
              AND tgname = 'LaunchInvitation_used_cohort_immutable'
              AND NOT tgisinternal
          )
          AND EXISTS (
            SELECT 1
            FROM pg_catalog.pg_constraint
            WHERE conrelid = 'public."LaunchInvitationRedemption"'::regclass
              AND conname = 'LaunchInvitationRedemption_invitation_cohort_fkey'
              AND contype = 'f'
          )
        THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "Launch ledger attribution or used-invitation cohort assignment was not fully hardened.",
    );
    onProgress("Migration rehearsal: FK-only ledger anonymization and used-invitation cohort assignment verified.");

    applyAndResolve("apply-account-deletion-cleanup", "20260929151950_account_deletion_cleanup");
    expectScalar(
      run(psqlStep(context, "account-deletion-cleanup-invariants", "target", `
        SELECT CASE WHEN
          to_regclass('public."AccountDeletionCleanup"') IS NOT NULL
          AND to_regclass('public."AccountDeletionStorageObject"') IS NOT NULL
          AND to_regclass('public."AccountDeletionCleanup_due_idx"') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_constraint
            WHERE conrelid = 'public."AccountDeletionCleanup"'::regclass
              AND conname = 'AccountDeletionCleanup_claim_columns_check'
              AND contype = 'c'
          )
          AND (SELECT count(*) FROM "AccountDeletionCleanup") = 0
          AND (SELECT count(*) FROM "AccountDeletionStorageObject") = 0
        THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "Durable account deletion cleanup inventory, claims, or due-work index is missing.",
    );
    onProgress("Migration rehearsal: durable sealed account-deletion cleanup inventory and fenced retry scheduling verified.");

    applyAndResolve("apply-account-deletion-state-guards", "20260929151951_account_deletion_state_guards");
    expectScalar(
      run(psqlStep(context, "account-deletion-state-guard-invariants", "target", `
        SELECT CASE WHEN (SELECT count(*) FROM pg_catalog.pg_trigger
          WHERE tgrelid = 'public."User"'::regclass
            AND tgname IN ('User_account_deletion_cleanup_required', 'User_pending_storage_deletion_guard')
            AND NOT tgisinternal) = 2
        THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "Deleted-account state or pending-storage finalization guards are missing.",
    );
    onProgress("Migration rehearsal: DELETED state requires sealed inventory and pending storage blocks physical user deletion.");

    applyAndResolve("apply-stream-presence", "20260929152000_stream_presence");
    expectScalar(
      run(psqlStep(context, "stream-presence-upgrade-invariants", "target", streamPresenceUpgradeInvariantsSql)),
      "ok",
      "Stream leases, retention watermarks, presence, or ephemeral signal contracts are missing.",
    );
    onProgress("Migration rehearsal: event-stream leases, retention watermarks, and content-free ephemeral primitives verified.");

    applyAndResolve("apply-moderation-operations", "20260929153000_moderation_operations");
    expectScalar(
      run(psqlStep(context, "moderation-operations-upgrade-invariants", "target", `
        SELECT CASE WHEN
          to_regclass('public."ModerationCheck"') IS NOT NULL
          AND to_regclass('public."ModerationReview"') IS NOT NULL
          AND to_regclass('public."ModerationEvidence"') IS NOT NULL
          AND to_regclass('public."ContentRestriction"') IS NOT NULL
          AND to_regclass('public."ModerationAppeal"') IS NOT NULL
          AND to_regclass('public."ModerationAppealToken"') IS NOT NULL
          AND to_regclass('public."AdminElevation"') IS NOT NULL
          AND to_regclass('public."moderation_open_appeal_once"') IS NOT NULL
          AND to_regclass('public."moderation_active_restriction_once"') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_constraint
            WHERE conrelid = 'public."ModerationEvidence"'::regclass
              AND conname = 'moderation_evidence_crypto'
              AND contype = 'c'
          )
        THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "Moderation evidence, restriction, appeal, or elevation contracts are missing.",
    );
    onProgress("Migration rehearsal: moderation evidence, restrictions, appeals, and scoped elevation verified.");

    run(psqlStep(context, "insert-legacy-private-media-fixtures", "target", legacyPrivateMediaFixtureSql));
    run(migrationStep(context, "apply-private-media-invalid-preflight", "20260929154000_sanitized_message_attachments", {
      expectedFailure: true,
      expectedError: "more than four attachments",
    }));
    expectScalar(
      run(psqlStep(context, "private-media-preflight-rollback-invariants", "target", privateMediaPreflightRollbackInvariantsSql)),
      "ok",
      "The rejected private-media preflight left DDL or changed legacy fixtures.",
    );
    run(psqlStep(context, "remove-invalid-private-media-fixtures", "target", privateMediaInvalidFixtureCleanupSql));
    applyAndResolve("apply-sanitized-message-attachments", "20260929154000_sanitized_message_attachments");
    expectScalar(
      run(psqlStep(
        context,
        "sanitized-message-attachments-upgrade-invariants",
        "target",
        sanitizedMessageAttachmentsUpgradeInvariantsSql,
      )),
      "ok",
      "Private media inventory, legacy backfill, attachment ordering, or cleanup contracts are missing.",
    );
    run(psqlStep(context, "admit-rehearsed-message-media", "target", admitRehearsedMessageMediaSql));
    expectScalar(
      run(psqlStep(context, "legacy-media-authorized-read-shape", "target", legacyMediaAuthorizedReadShapeSql)),
      "ok",
      "Legacy message media was not scoped to an active participant and its exact conversation after admission.",
    );
    onProgress("Migration rehearsal: private media legacy backfill, lifecycle constraints, and cleanup admission verified.");

    applyAndResolve("apply-release-schema-alignment", "20260930100000_release_schema_alignment");
    expectScalar(
      run(psqlStep(context, "release-schema-alignment-invariants", "target", releaseSchemaAlignmentInvariantsSql)),
      "ok",
      "The release schema still contains superseded relations, indexes, or backfill-only defaults.",
    );
    onProgress("Migration rehearsal: release datamodel alignment and synchronized compatibility defaults verified.");

    applyAndResolve("apply-conversation-inbox", "20260930110000_conversation_inbox");
    expectScalar(
      run(psqlStep(context, "conversation-inbox-invariants", "target", conversationInboxInvariantsSql)),
      "ok",
      "Conversation inbox defaults or participant index are missing after the populated upgrade.",
    );

    applyAndResolve("apply-conversation-history-clear", "20260930120000_conversation_history_clear");
    expectScalar(
      run(psqlStep(context, "conversation-history-clear-invariants", "target", `
        SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM "ConversationParticipant" WHERE "historyClearedAt" IS NOT NULL)
          AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
            AND table_name = 'ConversationParticipant' AND column_name = 'historyClearedAt' AND is_nullable = 'YES')
        THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "Conversation history deletion must be opt-in and preserve all existing history after upgrade.",
    );

    applyAndResolve("apply-circle-discussion-workflows", "20260930130000_circle_discussion_workflows");
    expectScalar(
      run(psqlStep(context, "circle-discussion-workflow-invariants", "target", `
        SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM "CirclePost" WHERE "isPinned" OR "isLocked" OR "editedAt" IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM "CircleComment" WHERE "parentId" IS NOT NULL OR "editedAt" IS NOT NULL)
          AND to_regclass('"CirclePostReaction"') IS NOT NULL
          AND to_regclass('"CircleCommentReaction"') IS NOT NULL
          AND to_regclass('"CirclePostSave"') IS NOT NULL
        THEN 'ok' ELSE 'fail' END;
      `)),
      "ok",
      "Discussion upgrade must preserve content and default all new interactions safely.",
    );
    run(prismaStep(context, "prisma-migrate-deploy-populated-target", "deploy"));
    run(prismaStep(context, "prisma-migrate-status-populated-target", "status"));
    expectScalar(
      run(psqlStep(context, "populated-migration-history", "target", migrationHistorySql(manifest))),
      "ok",
      "The populated upgrade does not have the exact release migration names and checksums.",
    );
    expectScalar(
      run(psqlStep(context, "populated-custom-definitions", "target", criticalCustomDefinitionsSql)),
      "ok",
      "The populated upgrade is missing an exact critical constraint, trigger, or function definition.",
    );
    expectScalar(
      run(psqlStep(context, "final-schema-invariants", "target", finalSchemaInvariantsSql)),
      "ok",
      "The populated upgrade failed final schema invariants.",
    );
    run(prismaSchemaDriftStep(context, "prisma-schema-drift-populated-target"));
    onProgress("Migration rehearsal: populated upgrade, exact manifest ledger, custom definitions, final schema, and Prisma drift verified.");
    completed = true;
  } catch (error) {
    primaryError = error;
  }

  if (ownsTarget) {
    try {
      run(psqlStep(context, "drop-rehearsal-schema-final", "target", dropSchemaSql(targetSchema)));
      ownsTarget = false;
    } catch {
      cleanupError = new Error("Cleanup blocked for the owned rehearsal schema; manual operator action is required.");
    }
  }
  if (cleanupError) {
    if (primaryError) throw new Error(`${primaryError.message} ${cleanupError.message}`);
    throw cleanupError;
  }
  if (primaryError) throw primaryError;
  if (!completed) throw new Error("Migration rehearsal did not reach final verification.");

  return {
    sourceDatabase: SOURCE_DATABASE,
    targetSchema,
    rollbackPolicy: "forward-fix-only",
    oldImageRollbackVerified: false,
    freshDeployVerified: true,
    populatedUpgradeVerified: true,
    deterministicMergeVerified: true,
    anonymousUpgradeVerified: true,
    launchUpgradeVerified: true,
    durableEngagementUpgradeVerified: true,
    billingWorkerOperationsUpgradeVerified: true,
    accountDeletionCleanupUpgradeVerified: true,
    streamPresenceUpgradeVerified: true,
    moderationOperationsUpgradeVerified: true,
    sanitizedMessageAttachmentsUpgradeVerified: true,
    releaseSchemaAlignmentVerified: true,
    finalSchemaVerified: true,
    prismaSchemaDriftVerified: true,
    cleaned: true,
  };
}

function main() {
  if (process.argv.length !== 2) throw new Error("The migration rehearsal command accepts no arguments.");
  runMigrationRehearsal();
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Migration rehearsal failed.";
    console.error(message);
    process.exitCode = 1;
  }
}
