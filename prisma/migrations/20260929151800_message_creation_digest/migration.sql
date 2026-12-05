BEGIN;

-- Message bodies are mutable and deletion deliberately erases them. Preserve a
-- one-way digest of the original, sanitized create input so an exact client
-- retry remains identifiable without retaining deleted plaintext.
ALTER TABLE "Message"
    ADD COLUMN "creationInputDigest" TEXT;

ALTER TABLE "Message"
    ADD CONSTRAINT "Message_creationInputDigest_format_check"
    CHECK (
        "creationInputDigest" IS NULL
        OR "creationInputDigest" ~ '^[0-9a-f]{64}$'
    );

CREATE FUNCTION "nexion_protect_message_creation_identity"()
RETURNS TRIGGER AS $$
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
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Message_creation_identity_immutable"
BEFORE INSERT OR UPDATE ON "Message"
FOR EACH ROW EXECUTE FUNCTION "nexion_protect_message_creation_identity"();

COMMIT;
