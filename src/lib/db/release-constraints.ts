import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";

type CatalogValue = string | number | boolean | null | readonly CatalogValue[] | { readonly [key: string]: CatalogValue };
type ObjectKind = "relation" | "column" | "constraint" | "index" | "function" | "trigger" | "default" | "absent-constraint" | "absent-index";
type ReleaseObject = Readonly<{ kind: ObjectKind; table: string; name: string; value: CatalogValue }>;

function constraint(table: string, name: string, definition: string, foreignTable: string | null = null): ReleaseObject {
  return { kind: "constraint", table, name, value: {
    definition, type: foreignTable ? "f" : "c", validated: true, deferrable: false,
    initiallyDeferred: false, noInherit: foreignTable !== null, foreignTable, foreignSchemaIsCurrent: foreignTable ? true : null,
  } };
}

function index(table: string, name: string, columns: readonly string[], unique = false, predicate: string | null = null, method = "btree", primary = false): ReleaseObject {
  const quotedName = /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name}"`;
  return { kind: "index", table, name, value: {
    definition: `CREATE ${unique ? "UNIQUE " : ""}INDEX ${quotedName} ON @schema@."${table}" USING ${method} (${columns.join(", ")})${predicate ? ` WHERE ${predicate}` : ""}`,
    columns, unique, predicate, method, valid: true, ready: true, live: true,
    primary, exclusion: false, immediate: true, nullsNotDistinct: false,
    keyCount: columns.length, attributeCount: columns.length, expressions: null,
  } };
}

function trigger(table: string, name: string, functionName: string, type: number): ReleaseObject {
  return { kind: "trigger", table, name, value: {
    functionName, functionSchemaIsCurrent: true, type, enabled: "O", internal: false,
    deferrable: false, initiallyDeferred: false, argumentCount: 0, arguments: "", columns: "",
    condition: null, oldTable: null, newTable: null,
  } };
}

function triggerFunction(name: string, source: string): ReleaseObject {
  return { kind: "function", table: "", name, value: {
    source, language: "plpgsql", returnType: "trigger", argumentTypes: "", kind: "f",
    securityDefiner: false, leakproof: false, strict: false, volatility: "v", parallel: "u",
    returnsSet: false, configuration: null,
  } };
}

/**
 * Compiled PostgreSQL definitions from the immutable release migrations. These
 * are deliberately exact: retaining an object's name while weakening its body,
 * predicate, validation state, FK target, or execution settings is schema drift.
 * Only schema identity is relative, so the guarded generated-schema rehearsal
 * exercises the same contract as the deployed application's schema.
 */
export const RELEASE_DATABASE_OBJECTS: readonly ReleaseObject[] = [
  { kind: "relation", table: "MessageReceipt", name: "MessageReceipt", value: "r" },
  { kind: "relation", table: "UserPasskey", name: "UserPasskey", value: "r" },
  { kind: "relation", table: "PasskeyChallenge", name: "PasskeyChallenge", value: "r" },
  ...["CirclePostReaction", "CircleCommentReaction", "CirclePostSave"].map((table): ReleaseObject => ({ kind: "relation", table, name: table, value: "r" })),
  ...["Post", "PostComment", "PostReaction", "PostSave", "PostCommentReaction", "PostImage"].map((table): ReleaseObject => ({ kind: "relation", table, name: table, value: "r" })),
  ...["User", "Plan", "LegalDocumentVersion", "AnonymousIntroduction", "EngagementStreamState", "StreamLease", "PresenceState", "EphemeralSignal", "ModerationReview", "ModerationAppeal", "ModerationEvidence", "StorageObject", "MessageAttachment", "AccountDeletionCleanup"].map((table): ReleaseObject => ({ kind: "relation", table, name: table, value: "r" })),
  ...([
    ["UserPreference", "readReceipts", "boolean", true],
    ["UserPasskey", "credentialId", "text", true],
    ["UserPasskey", "userHandle", "text", true],
    ["UserPasskey", "publicKey", "bytea", true],
    ["UserPasskey", "counter", "bigint", true],
    ["PasskeyChallenge", "tokenHash", "text", true],
    ["PasskeyChallenge", "challenge", "text", true],
    ["PasskeyChallenge", "expiresAt", "timestamp(3) without time zone", true],
    ["MessageReceipt", "deliveredAt", "timestamp(3) without time zone", true],
    ["MessageReceipt", "readAt", "timestamp(3) without time zone", false],
    ["User", "adultEligibilityConfirmedAt", "timestamp(3) without time zone", false],
    ["AnonymousIntroduction", "pairKey", "text", true],
    ["Profile", "avatarStorageObjectId", "text", false],
    ["MessageAttachment", "storageObjectId", "text", false],
    ["StorageObject", "conversationId", "text", false],
    ["ConversationParticipant", "starredAt", "timestamp(3) without time zone", false],
    ["ConversationParticipant", "archivedAt", "timestamp(3) without time zone", false],
    ["ConversationParticipant", "inboxFolder", '"ConversationInboxFolder"', true],
    ["ConversationParticipant", "markedUnreadAt", "timestamp(3) without time zone", false],
    ["ConversationParticipant", "historyClearedAt", "timestamp(3) without time zone", false],
    ["CirclePost", "isPinned", "boolean", true],
    ["CirclePost", "isLocked", "boolean", true],
    ["CirclePost", "editedAt", "timestamp(3) without time zone", false],
    ["CircleComment", "parentId", "text", false],
    ["CircleComment", "editedAt", "timestamp(3) without time zone", false],
    ["Post", "kind", '"SignalKind"', true],
    ["Post", "topics", "text[]", true],
    ["Post", "linkUrl", "text", false],
    ["Post", "isResolved", "boolean", true],
    ["Post", "commentsLocked", "boolean", true],
    ["Post", "editedAt", "timestamp(3) without time zone", false],
    ["Post", "repostOfId", "text", false],
    ["PostComment", "parentId", "text", false],
    ["PostComment", "editedAt", "timestamp(3) without time zone", false],
    ["PostImage", "storageObjectId", "text", true],
    ["PostImage", "postId", "text", true],
    ["PostImage", "position", "integer", true],
    ["PostImage", "altText", "text", true],
  ] as const).map(([table, name, type, notNull]): ReleaseObject => ({ kind: "column", table, name, value: { type, notNull, generated: "", identity: "" } })),
  index("ConversationParticipant", "ConversationParticipant_userId_archivedAt_inboxFolder_idx", ['"userId"', '"archivedAt"', '"inboxFolder"']),
  index("CirclePost", "CirclePost_circleId_isPinned_createdAt_id_idx", ['"circleId"', '"isPinned"', '"createdAt"', 'id']),
  index("CircleComment", "CircleComment_postId_parentId_createdAt_id_idx", ['"postId"', '"parentId"', '"createdAt"', 'id']),
  index("CircleComment", "CircleComment_parentId_idx", ['"parentId"']),
  index("CirclePostReaction", "CirclePostReaction_userId_idx", ['"userId"']),
  index("CircleCommentReaction", "CircleCommentReaction_userId_idx", ['"userId"']),
  index("CirclePostSave", "CirclePostSave_userId_createdAt_idx", ['"userId"', '"createdAt"']),
  constraint("CircleComment", "CircleComment_parent_not_self_check", `CHECK ((("parentId" IS NULL) OR ("parentId" <> id)))`),
  constraint("CircleComment", "CircleComment_parentId_fkey", `FOREIGN KEY ("parentId") REFERENCES "CircleComment"(id) ON UPDATE CASCADE ON DELETE SET NULL`, "CircleComment"),
  constraint("CirclePostReaction", "CirclePostReaction_postId_fkey", `FOREIGN KEY ("postId") REFERENCES "CirclePost"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "CirclePost"),
  constraint("CirclePostReaction", "CirclePostReaction_userId_fkey", `FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "User"),
  constraint("CircleCommentReaction", "CircleCommentReaction_commentId_fkey", `FOREIGN KEY ("commentId") REFERENCES "CircleComment"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "CircleComment"),
  constraint("CircleCommentReaction", "CircleCommentReaction_userId_fkey", `FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "User"),
  constraint("CirclePostSave", "CirclePostSave_postId_fkey", `FOREIGN KEY ("postId") REFERENCES "CirclePost"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "CirclePost"),
  constraint("CirclePostSave", "CirclePostSave_userId_fkey", `FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "User"),
  index("Post", "Post_authorId_repostOfId_key", ['"authorId"', '"repostOfId"'], true),
  index("Post", "Post_repostOfId_createdAt_idx", ['"repostOfId"', '"createdAt"']),
  index("Post", "Post_visibility_createdAt_id_idx", ["visibility", '"createdAt"', "id"]),
  index("Post", "Post_kind_isResolved_createdAt_id_idx", ["kind", '"isResolved"', '"createdAt"', "id"]),
  index("Post", "Post_topics_idx", ["topics"], false, null, "gin"),
  index("PostComment", "PostComment_postId_parentId_createdAt_id_idx", ['"postId"', '"parentId"', '"createdAt"', "id"]),
  index("PostComment", "PostComment_parentId_idx", ['"parentId"']),
  index("PostComment", "PostComment_authorId_createdAt_idx", ['"authorId"', '"createdAt"']),
  ...["PostReaction", "PostSave"].flatMap((table) => [
    index(table, `${table}_pkey`, ['"postId"', '"userId"'], true, null, "btree", true),
    index(table, `${table}_userId_createdAt_idx`, ['"userId"', '"createdAt"']),
    constraint(table, `${table}_postId_fkey`, `FOREIGN KEY ("postId") REFERENCES "Post"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "Post"),
    constraint(table, `${table}_userId_fkey`, `FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "User"),
  ]),
  index("PostCommentReaction", "PostCommentReaction_pkey", ['"commentId"', '"userId"'], true, null, "btree", true),
  index("PostCommentReaction", "PostCommentReaction_userId_createdAt_idx", ['"userId"', '"createdAt"']),
  constraint("PostCommentReaction", "PostCommentReaction_commentId_fkey", `FOREIGN KEY ("commentId") REFERENCES "PostComment"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "PostComment"),
  constraint("PostCommentReaction", "PostCommentReaction_userId_fkey", `FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "User"),
  constraint("Post", "Post_repostOfId_fkey", `FOREIGN KEY ("repostOfId") REFERENCES "Post"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "Post"),
  constraint("PostComment", "PostComment_parentId_fkey", `FOREIGN KEY ("parentId") REFERENCES "PostComment"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "PostComment"),
  constraint("Post", "Post_topics_limit_check", `CHECK ((cardinality(topics) <= 5))`),
  constraint("Post", "Post_repost_not_self_check", `CHECK ((("repostOfId" IS NULL) OR ("repostOfId" <> id)))`),
  constraint("PostComment", "PostComment_parent_not_self_check", `CHECK ((("parentId" IS NULL) OR ("parentId" <> id)))`),
  index("PostImage", "PostImage_storageObjectId_key", ['"storageObjectId"'], true),
  index("PostImage", "PostImage_postId_position_key", ['"postId"', '"position"'], true),
  constraint("PostImage", "PostImage_position_check", `CHECK ((("position" >= 0) AND ("position" <= 3)))`),
  constraint("PostImage", "PostImage_alt_text_check", `CHECK ((char_length("altText") <= 500))`),
  constraint("PostImage", "PostImage_postId_fkey", `FOREIGN KEY ("postId") REFERENCES "Post"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "Post"),
  constraint("PostImage", "PostImage_storageObjectId_fkey", `FOREIGN KEY ("storageObjectId") REFERENCES "StorageObject"(id) ON UPDATE CASCADE ON DELETE RESTRICT`, "StorageObject"),
  index("StreamLease", "StreamLease_userId_expiresAt_idx", ['"userId"', '"expiresAt"']),
  index("ModerationReview", "moderation_open_review_once", ['"subjectType"', '"subjectId"'], true, `(status = ANY (ARRAY['OPEN'::"ModerationReviewStatus", 'CLAIMED'::"ModerationReviewStatus"]))`),
  index("StorageObject", "StorageObject_ownerId_purpose_status_createdAt_idx", ['"ownerId"', "purpose", "status", '"createdAt"']),
  index("StorageObject", "StorageObject_conversationId_status_expiresAt_idx", ['"conversationId"', "status", '"expiresAt"']),
  index("StorageObject", "StorageObject_status_nextAttemptAt_id_idx", ["status", '"nextAttemptAt"', "id"]),
  index("StorageObject", "StorageObject_claimExpiresAt_idx", ['"claimExpiresAt"']),
  index("StorageObject", "StorageObject_objectKey_key", ['"objectKey"'], true),
  index("MessageAttachment", "MessageAttachment_storageObjectId_key", ['"storageObjectId"'], true),
  index("MessageAttachment", "MessageAttachment_messageId_position_key", ['"messageId"', '"position"'], true),
  index("MessageAttachment", "MessageAttachment_messageId_createdAt_idx", ['"messageId"', '"createdAt"']),
  index("Profile", "Profile_avatarStorageObjectId_key", ['"avatarStorageObjectId"'], true),
  constraint("ModerationAction", "moderation_action_claim_complete", `CHECK (((("expiryClaimId" IS NULL) AND ("expiryClaimHolderId" IS NULL) AND ("expiryClaimFencingToken" IS NULL) AND ("expiryClaimedAt" IS NULL) AND ("expiryClaimExpiresAt" IS NULL)) OR (("expiryClaimId" IS NOT NULL) AND ("expiryClaimHolderId" IS NOT NULL) AND ("expiryClaimFencingToken" > 0) AND ("expiryClaimedAt" IS NOT NULL) AND ("expiryClaimExpiresAt" > "expiryClaimedAt"))))`),
  constraint("StorageObject", "StorageObject_lifecycle_check", `CHECK ((((status = 'PENDING_UPLOAD'::"StorageLifecycleStatus") AND ("attachedAt" IS NULL)) OR ((status = 'STAGED'::"StorageLifecycleStatus") AND (purpose = ANY (ARRAY['MESSAGE_IMAGE'::"StoragePurpose", 'MESSAGE_FILE'::"StoragePurpose", 'POST_IMAGE'::"StoragePurpose"])) AND ("expiresAt" IS NOT NULL) AND ("attachedAt" IS NULL)) OR ((status = 'ATTACHED'::"StorageLifecycleStatus") AND ("attachedAt" IS NOT NULL)) OR (status = ANY (ARRAY['DELETE_PENDING'::"StorageLifecycleStatus", 'DELETE_FAILED'::"StorageLifecycleStatus"])) OR ((status = 'DELETE_IN_PROGRESS'::"StorageLifecycleStatus") AND ("claimId" IS NOT NULL) AND ("claimFencingToken" IS NOT NULL) AND ("claimExpiresAt" IS NOT NULL))))`),
  constraint("StorageObject", "StorageObject_dimensions_check", `CHECK ((((purpose <> 'MESSAGE_FILE'::"StoragePurpose") AND (((width IS NULL) AND (height IS NULL) AND ("sanitizerVersion" IS NULL)) OR (((width >= 1) AND (width <= 2048)) AND ((height >= 1) AND (height <= 2048)) AND ("sanitizerVersion" IS NOT NULL)))) OR ((purpose = 'MESSAGE_FILE'::"StoragePurpose") AND (width IS NULL) AND (height IS NULL) AND ("sanitizerVersion" = 'kinlume-file-signature-v1'::text))))`),
  constraint("StorageObject", "StorageObject_bytes_checksum_check", `CHECK (((checksum ~ '^[0-9a-f]{64}$'::text) AND (((purpose <> 'MESSAGE_FILE'::"StoragePurpose") AND (("sizeBytes" >= 1) AND ("sizeBytes" <= 8388608)) AND (("sanitizerVersion" IS NULL) OR ("sizeBytes" <= 2097152))) OR ((purpose = 'MESSAGE_FILE'::"StoragePurpose") AND ("sizeBytes" >= 1) AND ((("mimeType" = 'application/pdf'::text) AND ("sizeBytes" <= 10485760)) OR (("mimeType" = ANY (ARRAY['audio/mpeg'::text, 'audio/ogg'::text, 'audio/wav'::text, 'audio/mp4'::text])) AND ("sizeBytes" <= 15728640)) OR (("mimeType" = ANY (ARRAY['video/mp4'::text, 'video/webm'::text])) AND ("sizeBytes" <= 26214400)))))))`),
  constraint("StorageObject", "StorageObject_claim_check", `CHECK (((("claimId" IS NULL) AND ("claimFencingToken" IS NULL) AND ("claimExpiresAt" IS NULL)) OR (("claimId" IS NOT NULL) AND ("claimFencingToken" IS NOT NULL) AND ("claimExpiresAt" IS NOT NULL))))`),
  constraint("StorageObject", "StorageObject_error_code_check", `CHECK ((("lastErrorCode" IS NULL) OR ((char_length("lastErrorCode") >= 1) AND (char_length("lastErrorCode") <= 80))))`),
  constraint("StorageObject", "StorageObject_message_scope_check", `CHECK ((((purpose = ANY (ARRAY['PROFILE_AVATAR'::"StoragePurpose", 'POST_IMAGE'::"StoragePurpose"])) AND ("conversationId" IS NULL)) OR ((purpose = ANY (ARRAY['MESSAGE_IMAGE'::"StoragePurpose", 'MESSAGE_FILE'::"StoragePurpose"])) AND ("conversationId" IS NOT NULL))))`),
  constraint("StorageObject", "StorageObject_post_image_sanitized_check", `CHECK (((purpose <> 'POST_IMAGE'::"StoragePurpose") OR (("sanitizerVersion" IS NOT NULL) AND ("sanitizerVersion" = 'nexion-sharp-webp-v1'::text) AND ("mimeType" = 'image/webp'::text) AND (width IS NOT NULL) AND (height IS NOT NULL) AND ((width >= 1) AND (width <= 2048)) AND ((height >= 1) AND (height <= 2048)) AND (("sizeBytes" >= 1) AND ("sizeBytes" <= 2097152)))))`),
  constraint("MessageReceipt", "MessageReceipt_read_after_delivery_check", `CHECK ((("readAt" IS NULL) OR ("readAt" >= "deliveredAt")))`),
  constraint("StorageObject", "StorageObject_file_validation_required_check", `CHECK (((purpose <> 'MESSAGE_FILE'::"StoragePurpose") OR ("sanitizerVersion" IS NOT NULL)))`),
  constraint("MessageReceipt", "MessageReceipt_messageId_fkey", `FOREIGN KEY ("messageId") REFERENCES "Message"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "Message"),
  constraint("MessageReceipt", "MessageReceipt_userId_fkey", `FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "User"),
  index("MessageReceipt", "MessageReceipt_userId_deliveredAt_idx", ['"userId"', '"deliveredAt"']),
  constraint("UserPasskey", "UserPasskey_counter_check", `CHECK (((counter >= 0) AND (counter <= '4294967295'::bigint)))`),
  constraint("UserPasskey", "UserPasskey_deviceType_check", `CHECK (("deviceType" = ANY (ARRAY['singleDevice'::text, 'multiDevice'::text])))`),
  constraint("PasskeyChallenge", "PasskeyChallenge_scope_check", `CHECK ((((purpose = 'REGISTER'::text) AND ("userId" IS NOT NULL) AND ("sessionId" IS NOT NULL)) OR ((purpose = 'AUTHENTICATE'::text) AND ("userId" IS NULL) AND ("sessionId" IS NULL))))`),
  constraint("UserPasskey", "UserPasskey_userId_fkey", `FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "User"),
  constraint("PasskeyChallenge", "PasskeyChallenge_userId_fkey", `FOREIGN KEY ("userId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "User"),
  constraint("PasskeyChallenge", "PasskeyChallenge_sessionId_fkey", `FOREIGN KEY ("sessionId") REFERENCES "Session"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "Session"),
  index("UserPasskey", "UserPasskey_credentialId_key", ['"credentialId"'], true),
  index("UserPasskey", "UserPasskey_userId_createdAt_idx", ['"userId"', '"createdAt"']),
  index("PasskeyChallenge", "PasskeyChallenge_expiresAt_idx", ['"expiresAt"']),
  index("PasskeyChallenge", "PasskeyChallenge_userId_purpose_idx", ['"userId"', "purpose"]),
  index("PasskeyChallenge", "PasskeyChallenge_sessionId_idx", ['"sessionId"']),
  constraint("MessageAttachment", "MessageAttachment_position_check", `CHECK ((("position" >= 0) AND ("position" <= 3)))`),
  constraint("MessageAttachment", "MessageAttachment_alt_text_check", `CHECK ((char_length("altText") <= 500))`),
  constraint("Message", "Message_creationInputDigest_format_check", `CHECK ((("creationInputDigest" IS NULL) OR ("creationInputDigest" ~ '^[0-9a-f]{64}$'::text)))`),
  constraint("StorageObject", "StorageObject_ownerId_fkey", `FOREIGN KEY ("ownerId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE SET NULL`, "User"),
  constraint("StorageObject", "StorageObject_conversationId_fkey", `FOREIGN KEY ("conversationId") REFERENCES "Conversation"(id) ON UPDATE CASCADE ON DELETE SET NULL`, "Conversation"),
  constraint("Profile", "Profile_avatarStorageObjectId_fkey", `FOREIGN KEY ("avatarStorageObjectId") REFERENCES "StorageObject"(id) ON UPDATE CASCADE ON DELETE SET NULL`, "StorageObject"),
  constraint("MessageAttachment", "MessageAttachment_storageObjectId_fkey", `FOREIGN KEY ("storageObjectId") REFERENCES "StorageObject"(id) ON UPDATE CASCADE ON DELETE SET NULL`, "StorageObject"),
  constraint("MessageAttachment", "MessageAttachment_messageId_fkey", `FOREIGN KEY ("messageId") REFERENCES "Message"(id) ON UPDATE CASCADE ON DELETE CASCADE`, "Message"),
  constraint("LaunchInvitationRedemption", "LaunchInvitationRedemption_invitation_cohort_fkey", `FOREIGN KEY ("invitationId", "cohortId") REFERENCES "LaunchInvitation"(id, "cohortId") ON UPDATE RESTRICT ON DELETE RESTRICT`, "LaunchInvitation"),
  trigger("StorageObject", "StorageObject_exact_reference_delete_guard", "guard_referenced_storage_object_delete", 11),
  trigger("PostImage", "PostImage_detach_cleanup", "queue_detached_post_image", 9),
  trigger("PostImage", "PostImage_inventory_guard", "guard_post_image_inventory", 23),
  trigger("Message", "Message_creation_identity_immutable", "nexion_protect_message_creation_identity", 23),
  triggerFunction("guard_referenced_storage_object_delete", `
BEGIN
  IF EXISTS (SELECT 1 FROM "Profile" WHERE "avatarStorageObjectId" = OLD."id")
     OR EXISTS (SELECT 1 FROM "MessageAttachment" WHERE "storageObjectId" = OLD."id")
     OR EXISTS (SELECT 1 FROM "PostImage" WHERE "storageObjectId" = OLD."id") THEN
    RAISE EXCEPTION 'referenced storage object cannot be deleted' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
`),
  triggerFunction("nexion_protect_message_creation_identity", `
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
`),
  triggerFunction("queue_detached_post_image", `
BEGIN
  UPDATE "StorageObject"
  SET "status" = 'DELETE_PENDING', "deleteRequestedAt" = clock_timestamp(),
      "nextAttemptAt" = clock_timestamp(), "expiresAt" = NULL, "updatedAt" = clock_timestamp()
  WHERE "id" = OLD."storageObjectId" AND "purpose" = 'POST_IMAGE' AND "status" = 'ATTACHED';
  RETURN OLD;
END;
`),
  triggerFunction("guard_post_image_inventory", `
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
`),
  ...([
    ["UserPreference", "readReceipts", "true"],
    ["Post", "kind", `'UPDATE'::"SignalKind"`],
    ["Post", "topics", "ARRAY[]::text[]"],
    ["Post", "isResolved", "false"],
    ["Post", "commentsLocked", "false"],
    ["PostImage", "altText", "''::text"],
    ["EngagementStreamState", "updatedAt", "CURRENT_TIMESTAMP"],
    ["PresenceState", "updatedAt", "CURRENT_TIMESTAMP"],
    ["MessageAttachment", "altText", "''::text"],
    ["StorageObject", "purpose", `'PROFILE_AVATAR'::"StoragePurpose"`],
    ["StorageObject", "status", `'DELETE_PENDING'::"StorageLifecycleStatus"`],
    ["StorageObject", "updatedAt", "CURRENT_TIMESTAMP"],
  ] as const).map(([table, name, value]): ReleaseObject => ({ kind: "default", table, name, value })),
  { kind: "absent-constraint", table: "LaunchInvitationRedemption", name: "LaunchInvitationRedemption_invitationId_fkey", value: true },
  { kind: "absent-index", table: "ModerationAction", name: "ModerationAction_targetUserId_createdAt_idx", value: true },
  { kind: "absent-index", table: "StorageObject", name: "StorageObject_ownerId_createdAt_idx", value: true },
];

export type ReleaseCatalogRow = Readonly<{ kind: string; table: string; name: string; value: unknown }>;

export function assertReleaseDatabaseObjects(rows: readonly ReleaseCatalogRow[]): void {
  const key = (row: Pick<ReleaseCatalogRow, "kind" | "table" | "name">) => `${row.kind}:${row.table}:${row.name}`;
  const actual = new Map(rows.map((row) => [key(row), row.value]));
  if (rows.length !== RELEASE_DATABASE_OBJECTS.length || actual.size !== rows.length
    || RELEASE_DATABASE_OBJECTS.some((expected) => !isDeepStrictEqual(actual.get(key(expected)), expected.value))) {
    // Deliberately do not include catalog definitions in health output/logs.
    throw new Error("Database final schema does not match the release contract");
  }
}

export async function readReleaseDatabaseObjects(tx: Prisma.TransactionClient): Promise<ReleaseCatalogRow[]> {
  const targets = RELEASE_DATABASE_OBJECTS.map(({ kind, table, name }) => ({ kind, table, name }));
  return tx.$queryRaw<ReleaseCatalogRow[]>`
    WITH targets AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(targets)}::jsonb)
        AS target(kind text, "table" text, name text)
    ), scoped AS (
      SELECT target.*, relation.oid AS relation_oid
      FROM targets target
      LEFT JOIN pg_namespace namespace ON namespace.nspname = current_schema()
      LEFT JOIN pg_class relation ON relation.relnamespace = namespace.oid AND relation.relname = target."table"
    )
    SELECT kind, "table", name, CASE kind
      WHEN 'relation' THEN (SELECT to_jsonb(relkind::text) FROM pg_class WHERE oid = relation_oid)
      WHEN 'column' THEN (
        SELECT jsonb_build_object('type', format_type(atttypid, atttypmod), 'notNull', attnotnull, 'generated', attgenerated::text, 'identity', attidentity::text)
        FROM pg_attribute WHERE attrelid = relation_oid AND attname = name AND NOT attisdropped
      )
      WHEN 'constraint' THEN (
        SELECT jsonb_build_object('definition', pg_get_constraintdef(c.oid, false), 'type', c.contype::text,
          'validated', c.convalidated, 'deferrable', c.condeferrable, 'initiallyDeferred', c.condeferred,
          'noInherit', c.connoinherit, 'foreignTable', foreign_relation.relname,
          'foreignSchemaIsCurrent', foreign_namespace.nspname = current_schema())
        FROM pg_constraint c
        LEFT JOIN pg_class foreign_relation ON foreign_relation.oid = c.confrelid
        LEFT JOIN pg_namespace foreign_namespace ON foreign_namespace.oid = foreign_relation.relnamespace
        WHERE c.conrelid = relation_oid AND c.connamespace = current_schema()::regnamespace AND c.conname = name
      )
      WHEN 'index' THEN (
        SELECT jsonb_build_object('definition', replace(pg_get_indexdef(i.indexrelid),
            ' ON ' || quote_ident(current_schema()) || '.' || quote_ident(scoped."table") || ' USING ',
            ' ON @schema@.' || quote_ident(scoped."table") || ' USING '),
          'columns', (SELECT jsonb_agg(pg_get_indexdef(i.indexrelid, position, false) ORDER BY position)
            FROM generate_series(1, i.indnatts) position), 'unique', i.indisunique,
          'predicate', pg_get_expr(i.indpred, i.indrelid, false), 'method', access_method.amname,
          'valid', i.indisvalid, 'ready', i.indisready, 'live', i.indislive,
          'primary', i.indisprimary, 'exclusion', i.indisexclusion, 'immediate', i.indimmediate,
          'nullsNotDistinct', i.indnullsnotdistinct, 'keyCount', i.indnkeyatts, 'attributeCount', i.indnatts,
          'expressions', pg_get_expr(i.indexprs, i.indrelid, false))
        FROM pg_index i JOIN pg_class index_relation ON index_relation.oid = i.indexrelid
        JOIN pg_am access_method ON access_method.oid = index_relation.relam
        WHERE i.indrelid = relation_oid AND index_relation.relnamespace = current_schema()::regnamespace AND index_relation.relname = name
      )
      WHEN 'function' THEN (
        SELECT jsonb_build_object('source', replace(p.prosrc, E'\r\n', E'\n'), 'language', language.lanname,
          'returnType', format_type(p.prorettype, NULL), 'argumentTypes', p.proargtypes::text, 'kind', p.prokind::text,
          'securityDefiner', p.prosecdef, 'leakproof', p.proleakproof, 'strict', p.proisstrict,
          'volatility', p.provolatile::text, 'parallel', p.proparallel::text,
          'returnsSet', p.proretset, 'configuration', to_jsonb(p.proconfig))
        FROM pg_proc p JOIN pg_language language ON language.oid = p.prolang
        WHERE p.pronamespace = current_schema()::regnamespace AND p.proname = name AND p.pronargs = 0
      )
      WHEN 'trigger' THEN (
        SELECT jsonb_build_object('functionName', p.proname, 'functionSchemaIsCurrent', p.pronamespace = current_schema()::regnamespace,
          'type', t.tgtype, 'enabled', t.tgenabled::text, 'internal', t.tgisinternal,
          'deferrable', t.tgdeferrable, 'initiallyDeferred', t.tginitdeferred, 'argumentCount', t.tgnargs,
          'arguments', encode(t.tgargs, 'hex'), 'columns', t.tgattr::text,
          'condition', pg_get_expr(t.tgqual, t.tgrelid, false), 'oldTable', t.tgoldtable, 'newTable', t.tgnewtable)
        FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE t.tgrelid = relation_oid AND t.tgname = name
      )
      WHEN 'default' THEN (
        SELECT to_jsonb(pg_get_expr(d.adbin, d.adrelid, false))
        FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = relation_oid AND a.attname = name AND NOT a.attisdropped
      )
      WHEN 'absent-constraint' THEN to_jsonb(NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conrelid = relation_oid AND connamespace = current_schema()::regnamespace AND conname = name
      ))
      WHEN 'absent-index' THEN to_jsonb(NOT EXISTS (
        SELECT 1 FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relname = name
      ))
    END AS value
    FROM scoped
  `;
}
