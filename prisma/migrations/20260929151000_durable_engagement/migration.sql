BEGIN;

CREATE TYPE "NotificationCategory" AS ENUM (
    'CONNECTIONS',
    'MESSAGES',
    'OPPORTUNITIES',
    'CIRCLES',
    'EVENTS',
    'CONSTELLATIONS',
    'RECOMMENDATIONS',
    'SECURITY',
    'LEGAL'
);

CREATE TYPE "NotificationDeliveryMode" AS ENUM ('IMMEDIATE', 'DAILY', 'WEEKLY', 'OFF');

CREATE TYPE "EmailJobStatus" AS ENUM (
    'QUEUED',
    'DISPATCHED',
    'SENT',
    'SUPPRESSED',
    'SUPERSEDED',
    'DEAD_LETTER'
);

CREATE TYPE "EmailDispatchStatus" AS ENUM (
    'PENDING',
    'SENT',
    'SUPPRESSED',
    'SUPERSEDED',
    'DEAD_LETTER'
);

-- Nullable columns preserve all legacy rows while new producers roll out with
-- client-generated idempotency keys.
ALTER TABLE "Notification"
ADD COLUMN "idempotencyKey" TEXT;

ALTER TABLE "Message"
ADD COLUMN "clientMutationId" UUID;

ALTER TABLE "ConstellationMessage"
ADD COLUMN "clientMutationId" UUID;

ALTER TABLE "Referral"
ADD COLUMN "inviteRevision" INTEGER NOT NULL DEFAULT 1,
ADD CONSTRAINT "Referral_inviteRevision_positive_check"
    CHECK ("inviteRevision" > 0);

ALTER TABLE "Notification"
ADD CONSTRAINT "Notification_idempotencyKey_nonempty_check"
    CHECK (
        "idempotencyKey" IS NULL
        OR char_length(btrim("idempotencyKey")) BETWEEN 1 AND 255
    );

CREATE TABLE "NotificationPreferenceState" (
    "userId" TEXT NOT NULL,
    "revision" BIGINT NOT NULL DEFAULT 1,
    "globalEmailUnsubscribedAt" TIMESTAMP(3),
    "migrationVersion" INTEGER NOT NULL DEFAULT 0,
    "migratedAt" TIMESTAMP(3),
    "quietHoursStartMinute" INTEGER,
    "quietHoursEndMinute" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationPreferenceState_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "NotificationPreferenceState_revision_positive_check"
        CHECK ("revision" > 0),
    CONSTRAINT "NotificationPreferenceState_migration_check"
        CHECK (
            ("migrationVersion" = 0 AND "migratedAt" IS NULL)
            OR ("migrationVersion" > 0 AND "migratedAt" IS NOT NULL)
        ),
    CONSTRAINT "NotificationPreferenceState_quiet_hours_check"
        CHECK (
            ("quietHoursStartMinute" IS NULL AND "quietHoursEndMinute" IS NULL)
            OR (
                "quietHoursStartMinute" BETWEEN 0 AND 1439
                AND "quietHoursEndMinute" BETWEEN 0 AND 1439
                AND "quietHoursStartMinute" <> "quietHoursEndMinute"
            )
        )
);

CREATE TABLE "NotificationPreference" (
    "userId" TEXT NOT NULL,
    "category" "NotificationCategory" NOT NULL,
    "mode" "NotificationDeliveryMode" NOT NULL DEFAULT 'IMMEDIATE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("userId", "category"),
    CONSTRAINT "NotificationPreference_essential_immediate_check"
        CHECK (
            "category" NOT IN ('SECURITY', 'LEGAL')
            OR "mode" = 'IMMEDIATE'
        )
);

CREATE TABLE "EngagementEvent" (
    "sequence" BIGSERIAL NOT NULL,
    "id" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "actorId" TEXT,
    "eventType" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EngagementEvent_pkey" PRIMARY KEY ("sequence"),
    CONSTRAINT "EngagementEvent_eventType_nonempty_check"
        CHECK (char_length(btrim("eventType")) BETWEEN 1 AND 100),
    CONSTRAINT "EngagementEvent_sourceType_nonempty_check"
        CHECK (char_length(btrim("sourceType")) BETWEEN 1 AND 100),
    CONSTRAINT "EngagementEvent_sourceId_nonempty_check"
        CHECK (char_length(btrim("sourceId")) BETWEEN 1 AND 255),
    CONSTRAINT "EngagementEvent_idempotencyKey_nonempty_check"
        CHECK (char_length(btrim("idempotencyKey")) BETWEEN 1 AND 255),
    CONSTRAINT "EngagementEvent_payload_object_check"
        CHECK (jsonb_typeof("payload") = 'object'),
    CONSTRAINT "EngagementEvent_expiresAt_check"
        CHECK ("expiresAt" > "occurredAt")
);

CREATE TABLE "EmailJob" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "inputDigest" TEXT NOT NULL,
    "recipientUserId" TEXT,
    "requestedByUserId" TEXT,
    "category" "NotificationCategory" NOT NULL,
    "templateKey" TEXT NOT NULL,
    "templateVersion" INTEGER NOT NULL,
    "authorizationType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "cryptoVersion" INTEGER NOT NULL,
    "encryptionKeyId" TEXT NOT NULL,
    "encryptedPayload" BYTEA,
    "nonce" BYTEA,
    "authTag" BYTEA,
    "status" "EmailJobStatus" NOT NULL DEFAULT 'QUEUED',
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "terminalAt" TIMESTAMP(3),
    "sensitiveDataExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailJob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EmailJob_idempotencyKey_nonempty_check"
        CHECK (char_length(btrim("idempotencyKey")) BETWEEN 1 AND 255),
    CONSTRAINT "EmailJob_inputDigest_format_check"
        CHECK (char_length("inputDigest") = 64 AND "inputDigest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "EmailJob_templateKey_nonempty_check"
        CHECK (char_length(btrim("templateKey")) BETWEEN 1 AND 100),
    CONSTRAINT "EmailJob_templateVersion_positive_check"
        CHECK ("templateVersion" > 0),
    CONSTRAINT "EmailJob_authorizationType_nonempty_check"
        CHECK (char_length(btrim("authorizationType")) BETWEEN 1 AND 100),
    CONSTRAINT "EmailJob_sourceId_nonempty_check"
        CHECK (char_length(btrim("sourceId")) BETWEEN 1 AND 255),
    CONSTRAINT "EmailJob_cryptoVersion_positive_check"
        CHECK ("cryptoVersion" > 0),
    CONSTRAINT "EmailJob_encryptionKeyId_nonempty_check"
        CHECK (char_length(btrim("encryptionKeyId")) BETWEEN 1 AND 100),
    CONSTRAINT "EmailJob_encryption_columns_check"
        CHECK (
            ("encryptedPayload" IS NULL AND "nonce" IS NULL AND "authTag" IS NULL)
            OR ("encryptedPayload" IS NOT NULL AND "nonce" IS NOT NULL AND "authTag" IS NOT NULL)
        ),
    CONSTRAINT "EmailJob_nonce_length_check"
        CHECK ("nonce" IS NULL OR octet_length("nonce") = 12),
    CONSTRAINT "EmailJob_authTag_length_check"
        CHECK ("authTag" IS NULL OR octet_length("authTag") = 16),
    CONSTRAINT "EmailJob_terminal_status_check"
        CHECK (
            ("status" IN ('QUEUED', 'DISPATCHED') AND "terminalAt" IS NULL)
            OR ("status" IN ('SENT', 'SUPPRESSED', 'SUPERSEDED', 'DEAD_LETTER') AND "terminalAt" IS NOT NULL)
        ),
    CONSTRAINT "EmailJob_terminal_ciphertext_check"
        CHECK (
            ("status" IN ('QUEUED', 'DISPATCHED') AND "encryptedPayload" IS NOT NULL)
            OR ("status" IN ('SENT', 'SUPPRESSED', 'SUPERSEDED') AND "encryptedPayload" IS NULL)
            OR "status" = 'DEAD_LETTER'
        ),
    CONSTRAINT "EmailJob_sensitive_expiry_check"
        CHECK (
            "sensitiveDataExpiresAt" IS NULL
            OR "sensitiveDataExpiresAt" > "createdAt"
        ),
    CONSTRAINT "EmailJob_dead_letter_retention_check"
        CHECK (
            "status" <> 'DEAD_LETTER'
            OR "encryptedPayload" IS NULL
            OR "sensitiveDataExpiresAt" IS NOT NULL
        )
);

CREATE TABLE "EmailDispatch" (
    "id" TEXT NOT NULL,
    "recipientUserId" TEXT,
    "category" "NotificationCategory" NOT NULL,
    "deliveryMode" "NotificationDeliveryMode" NOT NULL,
    "templateKey" TEXT NOT NULL,
    "templateVersion" INTEGER NOT NULL,
    "providerIdempotencyKey" TEXT NOT NULL,
    "membershipDigest" TEXT NOT NULL,
    "memberCount" INTEGER NOT NULL,
    "cryptoVersion" INTEGER NOT NULL,
    "encryptionKeyId" TEXT NOT NULL,
    "encryptedMessage" BYTEA,
    "nonce" BYTEA,
    "authTag" BYTEA,
    "status" "EmailDispatchStatus" NOT NULL DEFAULT 'PENDING',
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMP(3),
    "claimId" UUID,
    "claimHolderId" TEXT,
    "claimFencingToken" BIGINT,
    "claimedAt" TIMESTAMP(3),
    "claimExpiresAt" TIMESTAMP(3),
    "providerAcceptedAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "lastErrorCode" TEXT,
    "terminalAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "suppressedAt" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),
    "deadLetteredAt" TIMESTAMP(3),
    "sensitiveDataExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailDispatch_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EmailDispatch_providerIdempotencyKey_nonempty_check"
        CHECK (char_length(btrim("providerIdempotencyKey")) BETWEEN 1 AND 255),
    CONSTRAINT "EmailDispatch_membershipDigest_format_check"
        CHECK (char_length("membershipDigest") = 64 AND "membershipDigest" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "EmailDispatch_memberCount_positive_check"
        CHECK ("memberCount" > 0),
    CONSTRAINT "EmailDispatch_templateKey_nonempty_check"
        CHECK (char_length(btrim("templateKey")) BETWEEN 1 AND 100),
    CONSTRAINT "EmailDispatch_templateVersion_positive_check"
        CHECK ("templateVersion" > 0),
    CONSTRAINT "EmailDispatch_cryptoVersion_positive_check"
        CHECK ("cryptoVersion" > 0),
    CONSTRAINT "EmailDispatch_encryptionKeyId_nonempty_check"
        CHECK (char_length(btrim("encryptionKeyId")) BETWEEN 1 AND 100),
    CONSTRAINT "EmailDispatch_encryption_columns_check"
        CHECK (
            ("encryptedMessage" IS NULL AND "nonce" IS NULL AND "authTag" IS NULL)
            OR ("encryptedMessage" IS NOT NULL AND "nonce" IS NOT NULL AND "authTag" IS NOT NULL)
        ),
    CONSTRAINT "EmailDispatch_nonce_length_check"
        CHECK ("nonce" IS NULL OR octet_length("nonce") = 12),
    CONSTRAINT "EmailDispatch_authTag_length_check"
        CHECK ("authTag" IS NULL OR octet_length("authTag") = 16),
    CONSTRAINT "EmailDispatch_attemptCount_nonnegative_check"
        CHECK ("attemptCount" >= 0 AND "attemptCount" <= 8),
    CONSTRAINT "EmailDispatch_claim_columns_check"
        CHECK (
            (
                "claimId" IS NULL
                AND "claimHolderId" IS NULL
                AND "claimFencingToken" IS NULL
                AND "claimedAt" IS NULL
                AND "claimExpiresAt" IS NULL
            )
            OR (
                "claimId" IS NOT NULL
                AND char_length(btrim("claimHolderId")) BETWEEN 1 AND 200
                AND "claimFencingToken" > 0
                AND "claimedAt" IS NOT NULL
                AND "claimExpiresAt" > "claimedAt"
            )
        ),
    CONSTRAINT "EmailDispatch_terminal_claim_check"
        CHECK (
            "status" = 'PENDING'
            OR (
                "claimId" IS NULL
                AND "claimHolderId" IS NULL
                AND "claimFencingToken" IS NULL
                AND "claimedAt" IS NULL
                AND "claimExpiresAt" IS NULL
            )
        ),
    CONSTRAINT "EmailDispatch_provider_acceptance_check"
        CHECK (
            ("providerAcceptedAt" IS NULL AND "providerMessageId" IS NULL)
            OR (
                "providerAcceptedAt" IS NOT NULL
                AND char_length(btrim("providerMessageId")) BETWEEN 1 AND 500
            )
        ),
    CONSTRAINT "EmailDispatch_errorCode_nonempty_check"
        CHECK (
            "lastErrorCode" IS NULL
            OR char_length(btrim("lastErrorCode")) BETWEEN 1 AND 100
        ),
    CONSTRAINT "EmailDispatch_terminal_state_check"
        CHECK (
            (
                "status" = 'PENDING'
                AND "terminalAt" IS NULL
                AND "sentAt" IS NULL
                AND "suppressedAt" IS NULL
                AND "supersededAt" IS NULL
                AND "deadLetteredAt" IS NULL
                AND "providerAcceptedAt" IS NULL
                AND "providerMessageId" IS NULL
            )
            OR (
                "status" = 'SENT'
                AND "terminalAt" IS NOT NULL
                AND "sentAt" IS NOT NULL
                AND "providerAcceptedAt" IS NOT NULL
                AND "providerMessageId" IS NOT NULL
                AND "suppressedAt" IS NULL
                AND "supersededAt" IS NULL
                AND "deadLetteredAt" IS NULL
            )
            OR (
                "status" = 'SUPPRESSED'
                AND "terminalAt" IS NOT NULL
                AND "suppressedAt" IS NOT NULL
                AND "sentAt" IS NULL
                AND "supersededAt" IS NULL
                AND "deadLetteredAt" IS NULL
                AND "providerAcceptedAt" IS NULL
                AND "providerMessageId" IS NULL
            )
            OR (
                "status" = 'SUPERSEDED'
                AND "terminalAt" IS NOT NULL
                AND "supersededAt" IS NOT NULL
                AND "sentAt" IS NULL
                AND "suppressedAt" IS NULL
                AND "deadLetteredAt" IS NULL
                AND "providerAcceptedAt" IS NULL
                AND "providerMessageId" IS NULL
            )
            OR (
                "status" = 'DEAD_LETTER'
                AND "terminalAt" IS NOT NULL
                AND "deadLetteredAt" IS NOT NULL
                AND "lastErrorCode" IS NOT NULL
                AND "sentAt" IS NULL
                AND "suppressedAt" IS NULL
                AND "supersededAt" IS NULL
                AND "providerAcceptedAt" IS NULL
                AND "providerMessageId" IS NULL
            )
        ),
    CONSTRAINT "EmailDispatch_terminal_ciphertext_check"
        CHECK (
            ("status" = 'PENDING' AND "encryptedMessage" IS NOT NULL)
            OR ("status" IN ('SENT', 'SUPPRESSED', 'SUPERSEDED') AND "encryptedMessage" IS NULL)
            OR "status" = 'DEAD_LETTER'
        ),
    CONSTRAINT "EmailDispatch_sensitive_expiry_check"
        CHECK (
            "sensitiveDataExpiresAt" IS NULL
            OR "sensitiveDataExpiresAt" > "createdAt"
        ),
    CONSTRAINT "EmailDispatch_dead_letter_retention_check"
        CHECK (
            "status" <> 'DEAD_LETTER'
            OR "encryptedMessage" IS NULL
            OR "sensitiveDataExpiresAt" IS NOT NULL
        )
);

CREATE TABLE "EmailDispatchItem" (
    "dispatchId" TEXT NOT NULL,
    "emailJobId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailDispatchItem_pkey" PRIMARY KEY ("dispatchId", "emailJobId"),
    CONSTRAINT "EmailDispatchItem_ordinal_positive_check"
        CHECK ("ordinal" > 0)
);

CREATE TABLE "WorkerLease" (
    "name" TEXT NOT NULL,
    "holderId" TEXT,
    "fencingToken" BIGINT NOT NULL DEFAULT 0,
    "heartbeatAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkerLease_pkey" PRIMARY KEY ("name"),
    CONSTRAINT "WorkerLease_name_nonempty_check"
        CHECK (char_length(btrim("name")) BETWEEN 1 AND 100),
    CONSTRAINT "WorkerLease_fencingToken_nonnegative_check"
        CHECK ("fencingToken" >= 0),
    CONSTRAINT "WorkerLease_holder_columns_check"
        CHECK (
            ("holderId" IS NULL AND "heartbeatAt" IS NULL AND "expiresAt" IS NULL)
            OR (
                char_length(btrim("holderId")) BETWEEN 1 AND 200
                AND "heartbeatAt" IS NOT NULL
                AND "expiresAt" > "heartbeatAt"
            )
        )
);

CREATE UNIQUE INDEX "Notification_idempotencyKey_key"
ON "Notification"("idempotencyKey");

CREATE UNIQUE INDEX "Message_scope_clientMutationId_key"
ON "Message"("conversationId", "senderId", "clientMutationId");

CREATE UNIQUE INDEX "ConstellationMessage_scope_clientMutationId_key"
ON "ConstellationMessage"("constellationId", "senderId", "clientMutationId");

CREATE INDEX "NotificationPreference_category_mode_idx"
ON "NotificationPreference"("category", "mode");

CREATE UNIQUE INDEX "EngagementEvent_id_key"
ON "EngagementEvent"("id");

CREATE UNIQUE INDEX "EngagementEvent_idempotencyKey_key"
ON "EngagementEvent"("idempotencyKey");

CREATE INDEX "EngagementEvent_recipientId_sequence_idx"
ON "EngagementEvent"("recipientId", "sequence");

CREATE INDEX "EngagementEvent_sourceType_sourceId_sequence_idx"
ON "EngagementEvent"("sourceType", "sourceId", "sequence");

CREATE INDEX "EngagementEvent_expiresAt_sequence_idx"
ON "EngagementEvent"("expiresAt", "sequence");

CREATE UNIQUE INDEX "EmailJob_idempotencyKey_key"
ON "EmailJob"("idempotencyKey");

CREATE INDEX "EmailJob_status_availableAt_id_idx"
ON "EmailJob"("status", "availableAt", "id");

CREATE INDEX "EmailJob_recipientUserId_status_availableAt_idx"
ON "EmailJob"("recipientUserId", "status", "availableAt");

CREATE INDEX "EmailJob_requestedByUserId_status_idx"
ON "EmailJob"("requestedByUserId", "status");

CREATE INDEX "EmailJob_authorizationType_sourceId_status_idx"
ON "EmailJob"("authorizationType", "sourceId", "status");

CREATE INDEX "EmailJob_sensitiveDataExpiresAt_idx"
ON "EmailJob"("sensitiveDataExpiresAt");

CREATE INDEX "EmailJob_encryptionKeyId_status_idx"
ON "EmailJob"("encryptionKeyId", "status");

CREATE UNIQUE INDEX "EmailDispatch_providerIdempotencyKey_key"
ON "EmailDispatch"("providerIdempotencyKey");

CREATE INDEX "EmailDispatch_status_nextAttemptAt_id_idx"
ON "EmailDispatch"("status", "nextAttemptAt", "id");

CREATE INDEX "EmailDispatch_claimExpiresAt_idx"
ON "EmailDispatch"("claimExpiresAt");

CREATE INDEX "EmailDispatch_recipientUserId_status_nextAttemptAt_idx"
ON "EmailDispatch"("recipientUserId", "status", "nextAttemptAt");

CREATE INDEX "EmailDispatch_sensitiveDataExpiresAt_idx"
ON "EmailDispatch"("sensitiveDataExpiresAt");

CREATE INDEX "EmailDispatch_encryptionKeyId_status_idx"
ON "EmailDispatch"("encryptionKeyId", "status");

CREATE UNIQUE INDEX "EmailDispatchItem_dispatchId_ordinal_key"
ON "EmailDispatchItem"("dispatchId", "ordinal");

CREATE INDEX "EmailDispatchItem_emailJobId_idx"
ON "EmailDispatchItem"("emailJobId");

CREATE INDEX "WorkerLease_expiresAt_idx"
ON "WorkerLease"("expiresAt");

ALTER TABLE "NotificationPreferenceState"
ADD CONSTRAINT "NotificationPreferenceState_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "NotificationPreference"
ADD CONSTRAINT "NotificationPreference_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "NotificationPreferenceState"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EngagementEvent"
ADD CONSTRAINT "EngagementEvent_recipientId_fkey"
FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EngagementEvent"
ADD CONSTRAINT "EngagementEvent_actorId_fkey"
FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailJob"
ADD CONSTRAINT "EmailJob_recipientUserId_fkey"
FOREIGN KEY ("recipientUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailJob"
ADD CONSTRAINT "EmailJob_requestedByUserId_fkey"
FOREIGN KEY ("requestedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailDispatch"
ADD CONSTRAINT "EmailDispatch_recipientUserId_fkey"
FOREIGN KEY ("recipientUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "EmailDispatchItem"
ADD CONSTRAINT "EmailDispatchItem_dispatchId_fkey"
FOREIGN KEY ("dispatchId") REFERENCES "EmailDispatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailDispatchItem"
ADD CONSTRAINT "EmailDispatchItem_emailJobId_fkey"
FOREIGN KEY ("emailJobId") REFERENCES "EmailJob"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "nexion_protect_engagement_event"()
RETURNS TRIGGER AS $$
BEGIN
    -- The only permitted update is FK-driven actor anonymization after the
    -- actor account no longer exists. Recipient deletion removes the event.
    IF OLD."actorId" IS NOT NULL
       AND NEW."actorId" IS NULL
       AND (to_jsonb(NEW) - 'actorId') = (to_jsonb(OLD) - 'actorId')
       AND NOT EXISTS (
           SELECT 1 FROM "User" WHERE "id" = OLD."actorId"
       ) THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'EngagementEvent rows are immutable'
        USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "EngagementEvent_immutable"
BEFORE UPDATE ON "EngagementEvent"
FOR EACH ROW EXECUTE FUNCTION "nexion_protect_engagement_event"();

CREATE FUNCTION "nexion_protect_email_dispatch_item"()
RETURNS TRIGGER AS $$
BEGIN
    -- A cascading parent deletion runs this trigger at nested trigger depth;
    -- direct membership mutation remains forbidden.
    IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
    END IF;

    RAISE EXCEPTION 'EmailDispatchItem rows are immutable'
        USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "EmailDispatchItem_immutable"
BEFORE UPDATE OR DELETE ON "EmailDispatchItem"
FOR EACH ROW EXECUTE FUNCTION "nexion_protect_email_dispatch_item"();

CREATE FUNCTION "nexion_worker_lease_fencing_monotonic"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."fencingToken" < OLD."fencingToken" THEN
        RAISE EXCEPTION 'WorkerLease fencing tokens cannot decrease'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "WorkerLease_fencing_monotonic"
BEFORE UPDATE ON "WorkerLease"
FOR EACH ROW EXECUTE FUNCTION "nexion_worker_lease_fencing_monotonic"();

CREATE FUNCTION "nexion_notification_preference_revision_monotonic"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."revision" < OLD."revision" THEN
        RAISE EXCEPTION 'Notification preference revisions cannot decrease'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "NotificationPreferenceState_revision_monotonic"
BEFORE UPDATE ON "NotificationPreferenceState"
FOR EACH ROW EXECUTE FUNCTION "nexion_notification_preference_revision_monotonic"();

CREATE FUNCTION "nexion_referral_invite_revision_monotonic"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."inviteRevision" < OLD."inviteRevision" THEN
        RAISE EXCEPTION 'Referral invitation revisions cannot decrease'
            USING ERRCODE = '55000';
    END IF;

    IF OLD."status" = 'CANCELLED' AND NEW."status" = 'INVITED' THEN
        IF NEW."inviteRevision" <> OLD."inviteRevision" + 1 THEN
            RAISE EXCEPTION 'A renewed referral invitation requires the next revision'
                USING ERRCODE = '55000';
        END IF;
    ELSIF NEW."inviteRevision" <> OLD."inviteRevision" THEN
        RAISE EXCEPTION 'Referral invitation revisions change only when a cancelled invitation is renewed'
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Referral_inviteRevision_monotonic"
BEFORE UPDATE ON "Referral"
FOR EACH ROW EXECUTE FUNCTION "nexion_referral_invite_revision_monotonic"();

COMMIT;
