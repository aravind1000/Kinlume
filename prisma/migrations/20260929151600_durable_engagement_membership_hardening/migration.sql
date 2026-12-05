BEGIN;

-- Dispatch membership is assembled only in the transaction that creates the
-- dispatch. Once that transaction commits, later INSERT/UPDATE/DELETE attempts
-- are rejected so the encrypted rendering, memberCount, and membershipDigest
-- remain one immutable delivery unit.
CREATE OR REPLACE FUNCTION "nexion_protect_email_dispatch_item"()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' AND EXISTS (
        SELECT 1
        FROM "EmailDispatch" AS dispatch
        WHERE dispatch."id" = NEW."dispatchId"
          AND dispatch.xmin = (txid_current()::text)::xid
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
