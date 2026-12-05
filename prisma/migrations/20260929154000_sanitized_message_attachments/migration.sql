BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '5min';
LOCK TABLE "StorageObject", "Profile", "MessageAttachment", "Message", "Conversation", "User"
  IN SHARE ROW EXCLUSIVE MODE;

-- Fail before the first DDL statement so a legacy conflict leaves no partial
-- private-media schema behind. This is the private media migration preflight.
DO $private_media_preflight$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "MessageAttachment"
    GROUP BY "messageId"
    HAVING count(*) > 4
  ) THEN
    RAISE EXCEPTION 'private media migration preflight: more than four attachments on one message';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "StorageObject"
    WHERE "sizeBytes" < 1 OR "sizeBytes" > 8388608
  ) THEN
    RAISE EXCEPTION 'private media migration preflight: invalid storage object byte size';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "StorageObject"
    WHERE "checksum" IS NOT NULL AND "checksum" !~ '^[0-9a-f]{64}$'
  ) THEN
    RAISE EXCEPTION 'private media migration preflight: invalid storage object checksum';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "MessageAttachment" attachment
    JOIN "Message" message ON message."id" = attachment."messageId"
    JOIN "StorageObject" object
      ON object."objectKey" = attachment."objectKey"
     AND object."ownerId" = message."senderId"
    GROUP BY object."id"
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'private media migration preflight: duplicate storage object reference';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Profile" profile
    JOIN "StorageObject" object
      ON profile."avatarUrl" = '/api/uploads/' || object."objectKey"
     AND profile."userId" = object."ownerId"
    GROUP BY object."id"
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'private media migration preflight: ambiguous profile avatar reference';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Profile" profile
    JOIN "StorageObject" object
      ON profile."avatarUrl" = '/api/uploads/' || object."objectKey"
     AND profile."userId" = object."ownerId"
    JOIN "MessageAttachment" attachment ON attachment."objectKey" = object."objectKey"
    JOIN "Message" message
      ON message."id" = attachment."messageId"
     AND message."senderId" = object."ownerId"
  ) THEN
    RAISE EXCEPTION 'private media migration preflight: cross-purpose storage object reference';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Profile" profile
    WHERE profile."avatarUrl" LIKE '/api/uploads/%'
      AND NOT EXISTS (
        SELECT 1
        FROM "StorageObject" object
        WHERE profile."avatarUrl" = '/api/uploads/' || object."objectKey"
          AND profile."userId" = object."ownerId"
      )
  ) THEN
    RAISE EXCEPTION 'private media migration preflight: missing internal avatar inventory';
  END IF;
END;
$private_media_preflight$;

-- Private sanitized image inventory. This migration is intentionally additive
-- for the controlled forward-only writer cutover.
CREATE TYPE "StoragePurpose" AS ENUM ('PROFILE_AVATAR', 'MESSAGE_IMAGE');
CREATE TYPE "StorageLifecycleStatus" AS ENUM (
  'PENDING_UPLOAD',
  'STAGED',
  'ATTACHED',
  'DELETE_PENDING',
  'DELETE_IN_PROGRESS',
  'DELETE_FAILED'
);

ALTER TABLE "StorageObject"
  ADD COLUMN "conversationId" TEXT,
  ADD COLUMN "purpose" "StoragePurpose" NOT NULL DEFAULT 'PROFILE_AVATAR',
  ADD COLUMN "status" "StorageLifecycleStatus" NOT NULL DEFAULT 'DELETE_PENDING',
  ADD COLUMN "sanitizerVersion" TEXT,
  ADD COLUMN "width" INTEGER,
  ADD COLUMN "height" INTEGER,
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ADD COLUMN "attachedAt" TIMESTAMP(3),
  ADD COLUMN "deleteRequestedAt" TIMESTAMP(3),
  ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "nextAttemptAt" TIMESTAMP(3),
  ADD COLUMN "claimId" UUID,
  ADD COLUMN "claimFencingToken" BIGINT,
  ADD COLUMN "claimExpiresAt" TIMESTAMP(3),
  ADD COLUMN "lastErrorCode" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "StorageObject" ALTER COLUMN "ownerId" DROP NOT NULL;
ALTER TABLE "StorageObject" ALTER COLUMN "fileName" DROP NOT NULL;
ALTER TABLE "StorageObject" ALTER COLUMN "mimeType" SET DEFAULT 'image/webp';
UPDATE "StorageObject" SET "checksum" = repeat('0', 64) WHERE "checksum" IS NULL;
ALTER TABLE "StorageObject" ALTER COLUMN "checksum" SET NOT NULL;

ALTER TABLE "StorageObject" DROP CONSTRAINT IF EXISTS "StorageObject_ownerId_fkey";
ALTER TABLE "StorageObject"
  ADD CONSTRAINT "StorageObject_ownerId_fkey"
  FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "StorageObject_conversationId_fkey"
  FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Profile" ADD COLUMN "avatarStorageObjectId" TEXT;
CREATE UNIQUE INDEX "Profile_avatarStorageObjectId_key" ON "Profile"("avatarStorageObjectId");
ALTER TABLE "Profile"
  ADD CONSTRAINT "Profile_avatarStorageObjectId_fkey"
  FOREIGN KEY ("avatarStorageObjectId") REFERENCES "StorageObject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "MessageAttachment"
  ADD COLUMN "storageObjectId" TEXT,
  ADD COLUMN "position" INTEGER,
  ADD COLUMN "altText" TEXT NOT NULL DEFAULT '';

WITH ranked AS (
  SELECT "id", row_number() OVER (PARTITION BY "messageId" ORDER BY "createdAt", "id") - 1 AS position
  FROM "MessageAttachment"
)
UPDATE "MessageAttachment" attachment
SET "position" = ranked.position
FROM ranked
WHERE ranked."id" = attachment."id";

UPDATE "MessageAttachment" attachment
SET "storageObjectId" = object."id"
FROM "StorageObject" object, "Message" message
WHERE attachment."objectKey" = object."objectKey"
  AND message."id" = attachment."messageId"
  AND object."ownerId" = message."senderId";

ALTER TABLE "MessageAttachment" ALTER COLUMN "position" SET NOT NULL;
ALTER TABLE "MessageAttachment" ALTER COLUMN "objectKey" DROP NOT NULL;
ALTER TABLE "MessageAttachment" ALTER COLUMN "fileName" DROP NOT NULL;
ALTER TABLE "MessageAttachment" ALTER COLUMN "mimeType" DROP NOT NULL;
ALTER TABLE "MessageAttachment" ALTER COLUMN "sizeBytes" DROP NOT NULL;
CREATE UNIQUE INDEX "MessageAttachment_storageObjectId_key" ON "MessageAttachment"("storageObjectId");
CREATE UNIQUE INDEX "MessageAttachment_messageId_position_key" ON "MessageAttachment"("messageId", "position");
CREATE INDEX "MessageAttachment_messageId_createdAt_idx" ON "MessageAttachment"("messageId", "createdAt");
ALTER TABLE "MessageAttachment"
  ADD CONSTRAINT "MessageAttachment_storageObjectId_fkey"
  FOREIGN KEY ("storageObjectId") REFERENCES "StorageObject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

UPDATE "StorageObject" object
SET "conversationId" = message."conversationId"
FROM "MessageAttachment" attachment
JOIN "Message" message ON message."id" = attachment."messageId"
WHERE attachment."storageObjectId" = object."id";

-- Match only internal legacy references to inventory rows. Remote URLs remain
-- visibly unresolved so readiness can fail closed until an operator reconciles.
UPDATE "Profile" profile
SET "avatarStorageObjectId" = object."id"
FROM "StorageObject" object
WHERE profile."avatarUrl" = '/api/uploads/' || object."objectKey"
  AND profile."userId" = object."ownerId";

UPDATE "StorageObject" object
SET
  "purpose" = CASE
    WHEN EXISTS (SELECT 1 FROM "MessageAttachment" attachment WHERE attachment."storageObjectId" = object."id")
      THEN 'MESSAGE_IMAGE'::"StoragePurpose"
    ELSE 'PROFILE_AVATAR'::"StoragePurpose"
  END,
  "status" = CASE
    WHEN EXISTS (SELECT 1 FROM "Profile" profile WHERE profile."avatarStorageObjectId" = object."id")
      OR EXISTS (SELECT 1 FROM "MessageAttachment" attachment WHERE attachment."storageObjectId" = object."id")
      THEN 'ATTACHED'::"StorageLifecycleStatus"
    ELSE 'DELETE_PENDING'::"StorageLifecycleStatus"
  END,
  "attachedAt" = CASE
    WHEN EXISTS (SELECT 1 FROM "Profile" profile WHERE profile."avatarStorageObjectId" = object."id")
      OR EXISTS (SELECT 1 FROM "MessageAttachment" attachment WHERE attachment."storageObjectId" = object."id")
      THEN object."createdAt"
    ELSE NULL
  END,
  "deleteRequestedAt" = CASE
    WHEN NOT EXISTS (SELECT 1 FROM "Profile" profile WHERE profile."avatarStorageObjectId" = object."id")
      AND NOT EXISTS (SELECT 1 FROM "MessageAttachment" attachment WHERE attachment."storageObjectId" = object."id")
      THEN CURRENT_TIMESTAMP
    ELSE NULL
  END,
  "nextAttemptAt" = CASE
    WHEN NOT EXISTS (SELECT 1 FROM "Profile" profile WHERE profile."avatarStorageObjectId" = object."id")
      AND NOT EXISTS (SELECT 1 FROM "MessageAttachment" attachment WHERE attachment."storageObjectId" = object."id")
      THEN CURRENT_TIMESTAMP
    ELSE NULL
  END;

ALTER TABLE "StorageObject"
  ADD CONSTRAINT "StorageObject_lifecycle_check" CHECK (
    ("status" = 'PENDING_UPLOAD' AND "attachedAt" IS NULL)
    OR ("status" = 'STAGED' AND "purpose" = 'MESSAGE_IMAGE' AND "expiresAt" IS NOT NULL AND "attachedAt" IS NULL)
    OR ("status" = 'ATTACHED' AND "attachedAt" IS NOT NULL)
    OR ("status" IN ('DELETE_PENDING', 'DELETE_FAILED'))
    OR ("status" = 'DELETE_IN_PROGRESS' AND "claimId" IS NOT NULL AND "claimFencingToken" IS NOT NULL AND "claimExpiresAt" IS NOT NULL)
  ),
  ADD CONSTRAINT "StorageObject_dimensions_check" CHECK (
    ("width" IS NULL AND "height" IS NULL AND "sanitizerVersion" IS NULL)
    OR ("width" BETWEEN 1 AND 2048 AND "height" BETWEEN 1 AND 2048 AND "sanitizerVersion" IS NOT NULL)
  ),
  ADD CONSTRAINT "StorageObject_bytes_checksum_check" CHECK (
    "sizeBytes" BETWEEN 1 AND 8388608
    AND ("sanitizerVersion" IS NULL OR "sizeBytes" <= 2097152)
    AND "checksum" ~ '^[0-9a-f]{64}$'
  ),
  ADD CONSTRAINT "StorageObject_claim_check" CHECK (
    ("claimId" IS NULL AND "claimFencingToken" IS NULL AND "claimExpiresAt" IS NULL)
    OR ("claimId" IS NOT NULL AND "claimFencingToken" IS NOT NULL AND "claimExpiresAt" IS NOT NULL)
  ),
  ADD CONSTRAINT "StorageObject_error_code_check" CHECK (
    "lastErrorCode" IS NULL OR char_length("lastErrorCode") BETWEEN 1 AND 80
  ),
  ADD CONSTRAINT "StorageObject_message_scope_check" CHECK (
    ("purpose" = 'PROFILE_AVATAR' AND "conversationId" IS NULL)
    OR ("purpose" = 'MESSAGE_IMAGE' AND "conversationId" IS NOT NULL)
  );

ALTER TABLE "MessageAttachment"
  ADD CONSTRAINT "MessageAttachment_position_check" CHECK ("position" BETWEEN 0 AND 3),
  ADD CONSTRAINT "MessageAttachment_alt_text_check" CHECK (char_length("altText") <= 500);

CREATE INDEX "StorageObject_ownerId_purpose_status_createdAt_idx"
  ON "StorageObject"("ownerId", "purpose", "status", "createdAt");
CREATE INDEX "StorageObject_conversationId_status_expiresAt_idx"
  ON "StorageObject"("conversationId", "status", "expiresAt");
CREATE INDEX "StorageObject_status_nextAttemptAt_id_idx"
  ON "StorageObject"("status", "nextAttemptAt", "id");
CREATE INDEX "StorageObject_claimExpiresAt_idx" ON "StorageObject"("claimExpiresAt");

CREATE OR REPLACE FUNCTION "guard_referenced_storage_object_delete"()
RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Profile" WHERE "avatarStorageObjectId" = OLD."id")
     OR EXISTS (SELECT 1 FROM "MessageAttachment" WHERE "storageObjectId" = OLD."id") THEN
    RAISE EXCEPTION 'referenced storage object cannot be deleted' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "StorageObject_exact_reference_delete_guard"
BEFORE DELETE ON "StorageObject"
FOR EACH ROW EXECUTE FUNCTION "guard_referenced_storage_object_delete"();

COMMIT;
