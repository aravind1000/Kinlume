BEGIN;

CREATE TABLE "AccountDeletionCleanup" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "inventorySealedAt" TIMESTAMP(3),
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "claimId" UUID,
    "claimHolderId" TEXT,
    "claimFencingToken" BIGINT,
    "claimedAt" TIMESTAMP(3),
    "claimExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountDeletionCleanup_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AccountDeletionCleanup_attemptCount_nonnegative_check"
        CHECK ("attemptCount" >= 0),
    CONSTRAINT "AccountDeletionCleanup_errorCode_nonempty_check"
        CHECK (
            "lastErrorCode" IS NULL
            OR char_length(btrim("lastErrorCode")) BETWEEN 1 AND 100
        ),
    CONSTRAINT "AccountDeletionCleanup_claim_columns_check"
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

CREATE TABLE "AccountDeletionStorageObject" (
    "id" TEXT NOT NULL,
    "cleanupId" TEXT NOT NULL,
    "storageObjectId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "removedAt" TIMESTAMP(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountDeletionStorageObject_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AccountDeletionStorageObject_identity_nonempty_check"
        CHECK (
            char_length(btrim("storageObjectId")) BETWEEN 1 AND 255
            AND char_length(btrim("provider")) BETWEEN 1 AND 100
            AND char_length(btrim("objectKey")) BETWEEN 1 AND 1024
        ),
    CONSTRAINT "AccountDeletionStorageObject_attemptCount_nonnegative_check"
        CHECK ("attemptCount" >= 0),
    CONSTRAINT "AccountDeletionStorageObject_errorCode_nonempty_check"
        CHECK (
            "lastErrorCode" IS NULL
            OR char_length(btrim("lastErrorCode")) BETWEEN 1 AND 100
        )
);

CREATE UNIQUE INDEX "AccountDeletionCleanup_userId_key"
ON "AccountDeletionCleanup"("userId");

CREATE INDEX "AccountDeletionCleanup_nextAttemptAt_id_idx"
ON "AccountDeletionCleanup"("nextAttemptAt", "id");

CREATE INDEX "AccountDeletionCleanup_claimExpiresAt_idx"
ON "AccountDeletionCleanup"("claimExpiresAt");

CREATE INDEX "AccountDeletionCleanup_due_idx"
ON "AccountDeletionCleanup"("nextAttemptAt", "id")
WHERE "inventorySealedAt" IS NOT NULL;

CREATE UNIQUE INDEX "AccountDeletionStorageObject_storageObjectId_key"
ON "AccountDeletionStorageObject"("storageObjectId");

CREATE INDEX "AccountDeletionStorageObject_cleanupId_removedAt_id_idx"
ON "AccountDeletionStorageObject"("cleanupId", "removedAt", "id");

ALTER TABLE "AccountDeletionCleanup"
ADD CONSTRAINT "AccountDeletionCleanup_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AccountDeletionStorageObject"
ADD CONSTRAINT "AccountDeletionStorageObject_cleanupId_fkey"
FOREIGN KEY ("cleanupId") REFERENCES "AccountDeletionCleanup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION "nexion_require_account_deletion_inventory_seal"()
RETURNS TRIGGER AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM "AccountDeletionCleanup"
        WHERE "id" = NEW."id"
          AND "inventorySealedAt" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'Account deletion cleanup inventory must be sealed before commit'
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "AccountDeletionCleanup_inventory_seal_required"
AFTER INSERT OR UPDATE ON "AccountDeletionCleanup"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "nexion_require_account_deletion_inventory_seal"();

CREATE FUNCTION "nexion_protect_account_deletion_inventory_seal"()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD."inventorySealedAt" IS NOT NULL
       AND NEW."inventorySealedAt" IS DISTINCT FROM OLD."inventorySealedAt" THEN
        RAISE EXCEPTION 'Account deletion cleanup inventory seal is immutable'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AccountDeletionCleanup_inventory_seal_immutable"
BEFORE UPDATE ON "AccountDeletionCleanup"
FOR EACH ROW EXECUTE FUNCTION "nexion_protect_account_deletion_inventory_seal"();

CREATE FUNCTION "nexion_protect_account_deletion_inventory"()
RETURNS TRIGGER AS $$
DECLARE
    inventory_is_sealed BOOLEAN;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "inventorySealedAt" IS NOT NULL
        INTO inventory_is_sealed
        FROM "AccountDeletionCleanup"
        WHERE "id" = NEW."cleanupId";

        IF inventory_is_sealed IS NULL THEN
            RAISE EXCEPTION 'Account deletion cleanup inventory owner is missing'
                USING ERRCODE = '23503';
        END IF;
        IF inventory_is_sealed THEN
            RAISE EXCEPTION 'Account deletion cleanup inventory is sealed'
                USING ERRCODE = '55000';
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF pg_trigger_depth() > 1 THEN
            RETURN OLD;
        END IF;
        RAISE EXCEPTION 'Account deletion cleanup inventory cannot be deleted directly'
            USING ERRCODE = '55000';
    END IF;

    IF NEW."cleanupId" IS DISTINCT FROM OLD."cleanupId"
       OR NEW."storageObjectId" IS DISTINCT FROM OLD."storageObjectId"
       OR NEW."provider" IS DISTINCT FROM OLD."provider"
       OR NEW."objectKey" IS DISTINCT FROM OLD."objectKey" THEN
        RAISE EXCEPTION 'Account deletion cleanup object identity is immutable'
            USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AccountDeletionStorageObject_identity_immutable"
BEFORE INSERT OR UPDATE OR DELETE ON "AccountDeletionStorageObject"
FOR EACH ROW EXECUTE FUNCTION "nexion_protect_account_deletion_inventory"();

CREATE FUNCTION "nexion_guard_account_deletion_cleanup_delete"()
RETURNS TRIGGER AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "User" WHERE "id" = OLD."userId") THEN
        RAISE EXCEPTION 'Account deletion cleanup cannot be removed before its user'
            USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AccountDeletionCleanup_delete_guard"
BEFORE DELETE ON "AccountDeletionCleanup"
FOR EACH ROW EXECUTE FUNCTION "nexion_guard_account_deletion_cleanup_delete"();

COMMIT;
