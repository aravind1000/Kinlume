BEGIN;
ALTER TABLE "StorageObject"
  DROP CONSTRAINT "StorageObject_lifecycle_check",
  DROP CONSTRAINT "StorageObject_dimensions_check",
  DROP CONSTRAINT "StorageObject_bytes_checksum_check",
  DROP CONSTRAINT "StorageObject_message_scope_check";

ALTER TABLE "StorageObject"
  ADD CONSTRAINT "StorageObject_lifecycle_check" CHECK (
    ("status" = 'PENDING_UPLOAD' AND "attachedAt" IS NULL)
    OR ("status" = 'STAGED' AND "purpose" IN ('MESSAGE_IMAGE', 'MESSAGE_FILE') AND "expiresAt" IS NOT NULL AND "attachedAt" IS NULL)
    OR ("status" = 'ATTACHED' AND "attachedAt" IS NOT NULL)
    OR ("status" IN ('DELETE_PENDING', 'DELETE_FAILED'))
    OR ("status" = 'DELETE_IN_PROGRESS' AND "claimId" IS NOT NULL AND "claimFencingToken" IS NOT NULL AND "claimExpiresAt" IS NOT NULL)
  ),
  ADD CONSTRAINT "StorageObject_dimensions_check" CHECK (
    ("purpose" <> 'MESSAGE_FILE' AND (("width" IS NULL AND "height" IS NULL AND "sanitizerVersion" IS NULL)
      OR ("width" BETWEEN 1 AND 2048 AND "height" BETWEEN 1 AND 2048 AND "sanitizerVersion" IS NOT NULL)))
    OR ("purpose" = 'MESSAGE_FILE' AND "width" IS NULL AND "height" IS NULL AND "sanitizerVersion" = 'kinlume-file-signature-v1')
  ),
  ADD CONSTRAINT "StorageObject_bytes_checksum_check" CHECK (
    "checksum" ~ '^[0-9a-f]{64}$' AND (
      ("purpose" <> 'MESSAGE_FILE' AND "sizeBytes" BETWEEN 1 AND 8388608 AND ("sanitizerVersion" IS NULL OR "sizeBytes" <= 2097152))
      OR ("purpose" = 'MESSAGE_FILE' AND "sizeBytes" >= 1 AND (
        ("mimeType" = 'application/pdf' AND "sizeBytes" <= 10485760)
        OR ("mimeType" IN ('audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/mp4') AND "sizeBytes" <= 15728640)
        OR ("mimeType" IN ('video/mp4', 'video/webm') AND "sizeBytes" <= 26214400)
      ))
    )
  ),
  ADD CONSTRAINT "StorageObject_message_scope_check" CHECK (
    ("purpose" = 'PROFILE_AVATAR' AND "conversationId" IS NULL)
    OR ("purpose" IN ('MESSAGE_IMAGE', 'MESSAGE_FILE') AND "conversationId" IS NOT NULL)
  );
COMMIT;
