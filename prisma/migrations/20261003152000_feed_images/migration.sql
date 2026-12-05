BEGIN;

CREATE TABLE "PostImage" (
  "id" TEXT NOT NULL,
  "postId" TEXT NOT NULL,
  "storageObjectId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "altText" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PostImage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PostImage_position_check" CHECK ("position" BETWEEN 0 AND 3),
  CONSTRAINT "PostImage_alt_text_check" CHECK (char_length("altText") <= 500),
  CONSTRAINT "PostImage_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PostImage_storageObjectId_fkey" FOREIGN KEY ("storageObjectId") REFERENCES "StorageObject"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PostImage_storageObjectId_key" ON "PostImage"("storageObjectId");
CREATE UNIQUE INDEX "PostImage_postId_position_key" ON "PostImage"("postId", "position");

ALTER TABLE "StorageObject"
  DROP CONSTRAINT "StorageObject_lifecycle_check",
  DROP CONSTRAINT "StorageObject_message_scope_check";
ALTER TABLE "StorageObject"
  ADD CONSTRAINT "StorageObject_lifecycle_check" CHECK (
    ("status" = 'PENDING_UPLOAD' AND "attachedAt" IS NULL)
    OR ("status" = 'STAGED' AND "purpose" IN ('MESSAGE_IMAGE', 'MESSAGE_FILE', 'POST_IMAGE') AND "expiresAt" IS NOT NULL AND "attachedAt" IS NULL)
    OR ("status" = 'ATTACHED' AND "attachedAt" IS NOT NULL)
    OR ("status" IN ('DELETE_PENDING', 'DELETE_FAILED'))
    OR ("status" = 'DELETE_IN_PROGRESS' AND "claimId" IS NOT NULL AND "claimFencingToken" IS NOT NULL AND "claimExpiresAt" IS NOT NULL)
  ),
  ADD CONSTRAINT "StorageObject_message_scope_check" CHECK (
    ("purpose" IN ('PROFILE_AVATAR', 'POST_IMAGE') AND "conversationId" IS NULL)
    OR ("purpose" IN ('MESSAGE_IMAGE', 'MESSAGE_FILE') AND "conversationId" IS NOT NULL)
  ),
  ADD CONSTRAINT "StorageObject_post_image_sanitized_check" CHECK (
    "purpose" <> 'POST_IMAGE' OR (
      "sanitizerVersion" IS NOT NULL AND "sanitizerVersion" = 'nexion-sharp-webp-v1'
      AND "mimeType" = 'image/webp' AND "width" IS NOT NULL AND "height" IS NOT NULL
      AND "width" BETWEEN 1 AND 2048 AND "height" BETWEEN 1 AND 2048 AND "sizeBytes" BETWEEN 1 AND 2097152
    )
  );

CREATE OR REPLACE FUNCTION "guard_referenced_storage_object_delete"()
RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Profile" WHERE "avatarStorageObjectId" = OLD."id")
     OR EXISTS (SELECT 1 FROM "MessageAttachment" WHERE "storageObjectId" = OLD."id")
     OR EXISTS (SELECT 1 FROM "PostImage" WHERE "storageObjectId" = OLD."id") THEN
    RAISE EXCEPTION 'referenced storage object cannot be deleted' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

-- Cascaded post/account deletion must retain an actionable cleanup inventory.
CREATE FUNCTION "queue_detached_post_image"()
RETURNS trigger AS $$
BEGIN
  UPDATE "StorageObject"
  SET "status" = 'DELETE_PENDING', "deleteRequestedAt" = clock_timestamp(),
      "nextAttemptAt" = clock_timestamp(), "expiresAt" = NULL, "updatedAt" = clock_timestamp()
  WHERE "id" = OLD."storageObjectId" AND "purpose" = 'POST_IMAGE' AND "status" = 'ATTACHED';
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "PostImage_detach_cleanup"
AFTER DELETE ON "PostImage"
FOR EACH ROW EXECUTE FUNCTION "queue_detached_post_image"();

CREATE FUNCTION "guard_post_image_inventory"()
RETURNS trigger AS $$
DECLARE inventory "StorageObject"%ROWTYPE;
BEGIN
  SELECT * INTO inventory FROM "StorageObject" WHERE "id" = NEW."storageObjectId" FOR UPDATE;
  IF NOT FOUND OR inventory."purpose" <> 'POST_IMAGE' OR inventory."status" <> 'ATTACHED'
     OR inventory."ownerId" IS NULL OR inventory."conversationId" IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM "Post" WHERE "id" = NEW."postId" AND "authorId" = inventory."ownerId" AND "repostOfId" IS NULL) THEN
    RAISE EXCEPTION 'post image inventory is not attachable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "PostImage_inventory_guard"
BEFORE INSERT OR UPDATE ON "PostImage"
FOR EACH ROW EXECUTE FUNCTION "guard_post_image_inventory"();
COMMIT;
