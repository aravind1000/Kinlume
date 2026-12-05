BEGIN;

CREATE FUNCTION "nexion_require_deleted_user_cleanup"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."status" = 'DELETED'
       AND NOT EXISTS (
          SELECT 1
          FROM "AccountDeletionCleanup"
          WHERE "userId" = NEW."id"
            AND "inventorySealedAt" IS NOT NULL
       ) THEN
        RAISE EXCEPTION 'Deleted users require a sealed account deletion cleanup'
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "User_account_deletion_cleanup_required"
AFTER INSERT OR UPDATE ON "User"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "nexion_require_deleted_user_cleanup"();

CREATE FUNCTION "nexion_block_user_deletion_with_pending_storage"()
RETURNS TRIGGER AS $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "AccountDeletionCleanup" AS "cleanup"
        JOIN "AccountDeletionStorageObject" AS "object"
          ON "object"."cleanupId" = "cleanup"."id"
        WHERE "cleanup"."userId" = OLD."id"
          AND "object"."removedAt" IS NULL
    ) THEN
        RAISE EXCEPTION 'User deletion is blocked until storage cleanup succeeds'
            USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "User_pending_storage_deletion_guard"
BEFORE DELETE ON "User"
FOR EACH ROW EXECUTE FUNCTION "nexion_block_user_deletion_with_pending_storage"();

COMMIT;
