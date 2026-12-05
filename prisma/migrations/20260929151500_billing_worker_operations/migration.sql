BEGIN;

CREATE TYPE "WorkerRunState" AS ENUM (
    'IDLE',
    'RUNNING',
    'SUCCEEDED',
    'FAILED',
    'INTERRUPTED'
);

CREATE TYPE "BillingCheckoutStatus" AS ENUM (
    'RESERVED',
    'OPEN',
    'COMPLETED',
    'EXPIRED',
    'RECONCILED',
    'FAILED',
    'QUARANTINED'
);

CREATE TYPE "PaymentWebhookReceiptStatus" AS ENUM (
    'PENDING',
    'APPLIED',
    'IGNORED',
    'QUARANTINED',
    'FAILED'
);

-- Reconciliation state is additive so the old application can continue to
-- read and write subscriptions during the worker cutover.
ALTER TABLE "Subscription"
ADD COLUMN "reconciliationRevision" BIGINT NOT NULL DEFAULT 1,
ADD COLUMN "lastObservedProviderEventAt" TIMESTAMP(3),
ADD COLUMN "lastObservedProviderEventId" TEXT,
ADD COLUMN "lastObservedAt" TIMESTAMP(3),
ADD COLUMN "lastReconciledAt" TIMESTAMP(3),
ADD COLUMN "nextReconcileAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "reconciliationErrorCode" TEXT,
ADD COLUMN "claimId" UUID,
ADD COLUMN "claimHolderId" TEXT,
ADD COLUMN "claimFencingToken" BIGINT,
ADD COLUMN "claimedAt" TIMESTAMP(3),
ADD COLUMN "claimExpiresAt" TIMESTAMP(3),
ADD CONSTRAINT "Subscription_reconciliationRevision_positive_check"
    CHECK ("reconciliationRevision" > 0),
ADD CONSTRAINT "Subscription_reconciliationErrorCode_nonempty_check"
    CHECK (
        "reconciliationErrorCode" IS NULL
        OR char_length(btrim("reconciliationErrorCode")) BETWEEN 1 AND 100
    ),
ADD CONSTRAINT "Subscription_reconciliation_claim_columns_check"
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
    );

CREATE TABLE "WorkerRun" (
    "name" TEXT NOT NULL,
    "lastRunId" UUID,
    "lastHolderId" TEXT,
    "lastFencingToken" BIGINT,
    "state" "WorkerRunState" NOT NULL DEFAULT 'IDLE',
    "lastStartedAt" TIMESTAMP(3),
    "lastCompletedAt" TIMESTAMP(3),
    "lastHealthyCheckAt" TIMESTAMP(3),
    "lastHealthyApplyAt" TIMESTAMP(3),
    "lastInterruptedAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "lastSummary" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkerRun_pkey" PRIMARY KEY ("name"),
    CONSTRAINT "WorkerRun_name_nonempty_check"
        CHECK (char_length(btrim("name")) BETWEEN 1 AND 100),
    CONSTRAINT "WorkerRun_identity_check"
        CHECK (
            (
                "state" = 'IDLE'
                AND "lastRunId" IS NULL
                AND "lastHolderId" IS NULL
                AND "lastFencingToken" IS NULL
                AND "lastStartedAt" IS NULL
            )
            OR (
                "state" <> 'IDLE'
                AND "lastRunId" IS NOT NULL
                AND char_length(btrim("lastHolderId")) BETWEEN 1 AND 200
                AND "lastFencingToken" IS NOT NULL
                AND "lastStartedAt" IS NOT NULL
            )
        ),
    CONSTRAINT "WorkerRun_fencingToken_positive_check"
        CHECK ("lastFencingToken" IS NULL OR "lastFencingToken" > 0),
    CONSTRAINT "WorkerRun_errorCode_nonempty_check"
        CHECK (
            "lastErrorCode" IS NULL
            OR char_length(btrim("lastErrorCode")) BETWEEN 1 AND 100
        ),
    CONSTRAINT "WorkerRun_summary_object_check"
        CHECK ("lastSummary" IS NULL OR jsonb_typeof("lastSummary") = 'object')
);

CREATE TABLE "BillingCheckoutAttempt" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerCheckoutId" TEXT,
    "providerCustomerId" TEXT,
    "providerSubscriptionId" TEXT,
    "status" "BillingCheckoutStatus" NOT NULL DEFAULT 'RESERVED',
    "expiresAt" TIMESTAMP(3),
    "firstCompletedObservedAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "nextCheckAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastErrorCode" TEXT,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "revision" BIGINT NOT NULL DEFAULT 1,
    "reconciledAt" TIMESTAMP(3),
    "claimId" UUID,
    "claimHolderId" TEXT,
    "claimFencingToken" BIGINT,
    "claimedAt" TIMESTAMP(3),
    "claimExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillingCheckoutAttempt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BillingCheckoutAttempt_idempotencyKey_nonempty_check"
        CHECK (char_length(btrim("idempotencyKey")) BETWEEN 1 AND 255),
    CONSTRAINT "BillingCheckoutAttempt_provider_nonempty_check"
        CHECK (char_length(btrim("provider")) BETWEEN 1 AND 100),
    CONSTRAINT "BillingCheckoutAttempt_providerIds_nonempty_check"
        CHECK (
            ("providerCheckoutId" IS NULL OR char_length(btrim("providerCheckoutId")) BETWEEN 1 AND 255)
            AND ("providerCustomerId" IS NULL OR char_length(btrim("providerCustomerId")) BETWEEN 1 AND 255)
            AND ("providerSubscriptionId" IS NULL OR char_length(btrim("providerSubscriptionId")) BETWEEN 1 AND 255)
        ),
    CONSTRAINT "BillingCheckoutAttempt_revision_positive_check"
        CHECK ("revision" > 0),
    CONSTRAINT "BillingCheckoutAttempt_attemptCount_nonnegative_check"
        CHECK ("attemptCount" >= 0),
    CONSTRAINT "BillingCheckoutAttempt_errorCode_nonempty_check"
        CHECK (
            "lastErrorCode" IS NULL
            OR char_length(btrim("lastErrorCode")) BETWEEN 1 AND 100
        ),
    CONSTRAINT "BillingCheckoutAttempt_expiry_check"
        CHECK ("expiresAt" IS NULL OR "expiresAt" > "createdAt"),
    CONSTRAINT "BillingCheckoutAttempt_completion_check"
        CHECK (
            ("status" NOT IN ('COMPLETED', 'RECONCILED') OR "firstCompletedObservedAt" IS NOT NULL)
            AND ("status" <> 'RECONCILED' OR "reconciledAt" IS NOT NULL)
            AND ("reconciledAt" IS NULL OR "firstCompletedObservedAt" IS NOT NULL)
        ),
    CONSTRAINT "BillingCheckoutAttempt_claim_columns_check"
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
        )
);

CREATE TABLE "PaymentWebhookReceipt" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "providerEventCreatedAt" TIMESTAMP(3) NOT NULL,
    "eventType" TEXT NOT NULL,
    "payloadDigest" TEXT NOT NULL,
    "signatureDigest" TEXT NOT NULL,
    "subscriptionExternalId" TEXT,
    "userId" TEXT,
    "subscriptionId" TEXT,
    "status" "PaymentWebhookReceiptStatus" NOT NULL DEFAULT 'PENDING',
    "revision" BIGINT NOT NULL DEFAULT 1,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastErrorCode" TEXT,
    "nextReconcileAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimId" UUID,
    "claimHolderId" TEXT,
    "claimFencingToken" BIGINT,
    "claimedAt" TIMESTAMP(3),
    "claimExpiresAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "quarantinedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentWebhookReceipt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PaymentWebhookReceipt_provider_nonempty_check"
        CHECK (char_length(btrim("provider")) BETWEEN 1 AND 100),
    CONSTRAINT "PaymentWebhookReceipt_identity_nonempty_check"
        CHECK (
            char_length(btrim("providerEventId")) BETWEEN 1 AND 255
            AND char_length(btrim("eventType")) BETWEEN 1 AND 255
            AND ("subscriptionExternalId" IS NULL OR char_length(btrim("subscriptionExternalId")) BETWEEN 1 AND 255)
        ),
    CONSTRAINT "PaymentWebhookReceipt_digest_format_check"
        CHECK (
            "payloadDigest" ~ '^[0-9a-f]{64}$'
            AND "signatureDigest" ~ '^[0-9a-f]{64}$'
        ),
    CONSTRAINT "PaymentWebhookReceipt_revision_positive_check"
        CHECK ("revision" > 0),
    CONSTRAINT "PaymentWebhookReceipt_attemptCount_nonnegative_check"
        CHECK ("attemptCount" >= 0),
    CONSTRAINT "PaymentWebhookReceipt_errorCode_nonempty_check"
        CHECK (
            "lastErrorCode" IS NULL
            OR char_length(btrim("lastErrorCode")) BETWEEN 1 AND 100
        ),
    CONSTRAINT "PaymentWebhookReceipt_terminal_check"
        CHECK (
            ("status" NOT IN ('APPLIED', 'IGNORED') OR "processedAt" IS NOT NULL)
            AND ("status" <> 'QUARANTINED' OR "quarantinedAt" IS NOT NULL)
        ),
    CONSTRAINT "PaymentWebhookReceipt_claim_columns_check"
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
        )
);

CREATE UNIQUE INDEX "BillingCheckoutAttempt_idempotencyKey_key"
ON "BillingCheckoutAttempt"("idempotencyKey");

CREATE UNIQUE INDEX "BillingCheckoutAttempt_provider_providerCheckoutId_key"
ON "BillingCheckoutAttempt"("provider", "providerCheckoutId");

CREATE INDEX "BillingCheckoutAttempt_status_nextCheckAt_id_idx"
ON "BillingCheckoutAttempt"("status", "nextCheckAt", "id");

CREATE INDEX "BillingCheckoutAttempt_claimExpiresAt_idx"
ON "BillingCheckoutAttempt"("claimExpiresAt");

CREATE INDEX "BillingCheckoutAttempt_userId_status_createdAt_idx"
ON "BillingCheckoutAttempt"("userId", "status", "createdAt");

CREATE INDEX "BillingCheckoutAttempt_providerSubscriptionId_idx"
ON "BillingCheckoutAttempt"("providerSubscriptionId");

CREATE UNIQUE INDEX "PaymentWebhookReceipt_provider_providerEventId_key"
ON "PaymentWebhookReceipt"("provider", "providerEventId");

CREATE INDEX "PaymentWebhookReceipt_status_nextReconcileAt_id_idx"
ON "PaymentWebhookReceipt"("status", "nextReconcileAt", "id");

CREATE INDEX "PaymentWebhookReceipt_claimExpiresAt_idx"
ON "PaymentWebhookReceipt"("claimExpiresAt");

CREATE INDEX "PaymentWebhookReceipt_subscriptionExternalId_idx"
ON "PaymentWebhookReceipt"("subscriptionExternalId");

CREATE INDEX "PaymentWebhookReceipt_userId_receivedAt_idx"
ON "PaymentWebhookReceipt"("userId", "receivedAt");

CREATE INDEX "Subscription_nextReconcileAt_id_idx"
ON "Subscription"("nextReconcileAt", "id");

CREATE INDEX "Subscription_claimExpiresAt_idx"
ON "Subscription"("claimExpiresAt");

CREATE INDEX "WorkerRun_state_lastStartedAt_idx"
ON "WorkerRun"("state", "lastStartedAt");

CREATE INDEX "WorkerRun_lastHealthyCheckAt_idx"
ON "WorkerRun"("lastHealthyCheckAt");

CREATE INDEX "WorkerRun_lastHealthyApplyAt_idx"
ON "WorkerRun"("lastHealthyApplyAt");

-- Partial indexes are the hot worker paths. The broader Prisma-declared
-- indexes above remain useful for operator history and schema introspection.
CREATE INDEX "EmailJob_due_idx"
ON "EmailJob"("availableAt", "id")
WHERE "status" = 'QUEUED';

CREATE INDEX "EmailDispatch_due_idx"
ON "EmailDispatch"("nextAttemptAt", "id")
WHERE "status" = 'PENDING';

CREATE INDEX "BillingCheckoutAttempt_due_idx"
ON "BillingCheckoutAttempt"("nextCheckAt", "id")
WHERE "status" IN ('OPEN', 'COMPLETED', 'FAILED');

CREATE INDEX "PaymentWebhookReceipt_due_idx"
ON "PaymentWebhookReceipt"("nextReconcileAt", "id")
WHERE "status" IN ('PENDING', 'FAILED');

ALTER TABLE "BillingCheckoutAttempt"
ADD CONSTRAINT "BillingCheckoutAttempt_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
ADD CONSTRAINT "BillingCheckoutAttempt_planId_fkey"
FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PaymentWebhookReceipt"
ADD CONSTRAINT "PaymentWebhookReceipt_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
ADD CONSTRAINT "PaymentWebhookReceipt_subscriptionId_fkey"
FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE FUNCTION "nexion_subscription_reconciliation_revision_monotonic"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."reconciliationRevision" < OLD."reconciliationRevision" THEN
        RAISE EXCEPTION 'Subscription reconciliation revisions cannot decrease'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Subscription_reconciliationRevision_monotonic"
BEFORE UPDATE ON "Subscription"
FOR EACH ROW EXECUTE FUNCTION "nexion_subscription_reconciliation_revision_monotonic"();

CREATE FUNCTION "nexion_billing_checkout_revision_monotonic"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."revision" < OLD."revision" THEN
        RAISE EXCEPTION 'Billing checkout revisions cannot decrease'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "BillingCheckoutAttempt_revision_monotonic"
BEFORE UPDATE ON "BillingCheckoutAttempt"
FOR EACH ROW EXECUTE FUNCTION "nexion_billing_checkout_revision_monotonic"();

CREATE FUNCTION "nexion_payment_webhook_revision_monotonic"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."revision" < OLD."revision" THEN
        RAISE EXCEPTION 'Payment webhook receipt revisions cannot decrease'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "PaymentWebhookReceipt_revision_monotonic"
BEFORE UPDATE ON "PaymentWebhookReceipt"
FOR EACH ROW EXECUTE FUNCTION "nexion_payment_webhook_revision_monotonic"();

COMMIT;
