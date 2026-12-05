BEGIN;

-- Once membership is sealed, freeze every field that defines membership,
-- rendering, and provider replay identity. Lifecycle/claim fields and encrypted
-- payload erasure remain mutable so delivery and retention can progress.
CREATE OR REPLACE FUNCTION "nexion_protect_email_dispatch_seal"()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD."membershipSealedAt" IS NOT NULL AND (
        NEW."membershipSealedAt" IS DISTINCT FROM OLD."membershipSealedAt"
        OR NEW."category" IS DISTINCT FROM OLD."category"
        OR NEW."deliveryMode" IS DISTINCT FROM OLD."deliveryMode"
        OR NEW."templateKey" IS DISTINCT FROM OLD."templateKey"
        OR NEW."templateVersion" IS DISTINCT FROM OLD."templateVersion"
        OR NEW."providerIdempotencyKey" IS DISTINCT FROM OLD."providerIdempotencyKey"
        OR NEW."membershipDigest" IS DISTINCT FROM OLD."membershipDigest"
        OR NEW."memberCount" IS DISTINCT FROM OLD."memberCount"
        OR NEW."cryptoVersion" IS DISTINCT FROM OLD."cryptoVersion"
        OR NEW."encryptionKeyId" IS DISTINCT FROM OLD."encryptionKeyId"
    ) THEN
        RAISE EXCEPTION 'EmailDispatch sealed delivery contract is immutable'
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "EmailDispatch_membership_seal_immutable" ON "EmailDispatch";

CREATE TRIGGER "EmailDispatch_membership_seal_immutable"
BEFORE UPDATE ON "EmailDispatch"
FOR EACH ROW EXECUTE FUNCTION "nexion_protect_email_dispatch_seal"();

COMMIT;
