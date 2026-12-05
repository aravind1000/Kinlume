BEGIN;

-- The previous xmin-based guard could be bypassed by updating the parent row in
-- a later transaction. A durable explicit seal closes membership independently
-- of PostgreSQL tuple versions while still allowing parent lifecycle updates.
ALTER TABLE "EmailDispatch"
    ADD COLUMN "membershipSealedAt" TIMESTAMP(3);

UPDATE "EmailDispatch"
SET "membershipSealedAt" = "createdAt"
WHERE "membershipSealedAt" IS NULL;

CREATE OR REPLACE FUNCTION "nexion_protect_email_dispatch_seal"()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD."membershipSealedAt" IS NOT NULL
       AND NEW."membershipSealedAt" IS DISTINCT FROM OLD."membershipSealedAt" THEN
        RAISE EXCEPTION 'EmailDispatch membership seal is immutable'
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "EmailDispatch_membership_seal_immutable" ON "EmailDispatch";

CREATE TRIGGER "EmailDispatch_membership_seal_immutable"
BEFORE UPDATE OF "membershipSealedAt" ON "EmailDispatch"
FOR EACH ROW EXECUTE FUNCTION "nexion_protect_email_dispatch_seal"();

CREATE OR REPLACE FUNCTION "nexion_require_email_dispatch_membership_seal"()
RETURNS TRIGGER AS $$
BEGIN
    -- Constraint triggers are deferred to commit. Querying the final tuple makes
    -- parent creation plus item insertion plus sealing one atomic operation.
    IF NOT EXISTS (
        SELECT 1
        FROM "EmailDispatch" AS dispatch
        WHERE dispatch."id" = NEW."id"
          AND dispatch."membershipSealedAt" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'EmailDispatch membership must be sealed before commit'
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "EmailDispatch_membership_seal_required" ON "EmailDispatch";

CREATE CONSTRAINT TRIGGER "EmailDispatch_membership_seal_required"
AFTER INSERT OR UPDATE ON "EmailDispatch"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "nexion_require_email_dispatch_membership_seal"();

CREATE OR REPLACE FUNCTION "nexion_protect_email_dispatch_item"()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' AND EXISTS (
        SELECT 1
        FROM "EmailDispatch" AS dispatch
        WHERE dispatch."id" = NEW."dispatchId"
          AND dispatch."membershipSealedAt" IS NULL
    ) THEN
        RETURN NEW;
    END IF;

    -- A cascading parent deletion runs this trigger at nested trigger depth;
    -- direct membership deletion remains forbidden.
    IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
    END IF;

    RAISE EXCEPTION 'EmailDispatchItem rows are immutable'
        USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "EmailDispatchItem_immutable" ON "EmailDispatchItem";

CREATE TRIGGER "EmailDispatchItem_immutable"
BEFORE INSERT OR UPDATE OR DELETE ON "EmailDispatchItem"
FOR EACH ROW EXECUTE FUNCTION "nexion_protect_email_dispatch_item"();

COMMIT;
