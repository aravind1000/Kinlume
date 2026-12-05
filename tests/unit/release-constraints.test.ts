import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

import { assertReleaseDatabaseObjects, readReleaseDatabaseObjects, RELEASE_DATABASE_OBJECTS, type ReleaseCatalogRow } from "@/lib/db/release-constraints";

function withDrift(name: string, mutate: (value: Record<string, unknown>) => void): ReleaseCatalogRow[] {
  return RELEASE_DATABASE_OBJECTS.map((object) => {
    if (object.name !== name) return object;
    const value = structuredClone(object.value) as Record<string, unknown>;
    mutate(value);
    return { ...object, value };
  });
}

describe("exact release database definitions", () => {
  it("accepts only the complete compiled catalog regardless of query result ordering", () => {
    expect(() => assertReleaseDatabaseObjects([...RELEASE_DATABASE_OBJECTS].reverse())).not.toThrow();
    expect(() => assertReleaseDatabaseObjects(RELEASE_DATABASE_OBJECTS.slice(1))).toThrow("release contract");
    expect(() => assertReleaseDatabaseObjects([...RELEASE_DATABASE_OBJECTS.slice(1), RELEASE_DATABASE_OBJECTS[1]!])).toThrow("release contract");
  });

  it.each([
    "StorageObject_lifecycle_check", "StorageObject_dimensions_check", "StorageObject_bytes_checksum_check",
    "StorageObject_claim_check", "StorageObject_error_code_check", "StorageObject_message_scope_check",
    "MessageAttachment_position_check", "MessageAttachment_alt_text_check", "Message_creationInputDigest_format_check",
    "moderation_action_claim_complete",
    "Post_topics_limit_check", "Post_repost_not_self_check", "PostComment_parent_not_self_check",
    "PostImage_position_check", "PostImage_alt_text_check", "StorageObject_post_image_sanitized_check",
  ])("rejects a same-name %s replaced by CHECK (true)", (name) => {
    expect(() => assertReleaseDatabaseObjects(withDrift(name, (value) => { value.definition = "CHECK (true)"; }))).toThrow("release contract");
  });

  it("rejects the previous weaker media scope that allowed message images with no conversation", () => {
    expect(() => assertReleaseDatabaseObjects(withDrift("StorageObject_message_scope_check", (value) => {
      value.definition = `CHECK ((((purpose = 'PROFILE_AVATAR'::"StoragePurpose") AND ("conversationId" IS NULL)) OR (purpose = 'MESSAGE_IMAGE'::"StoragePurpose")))`;
    }))).toThrow("release contract");
  });

  it.each([
    ["an unvalidated FK", "MessageAttachment_storageObjectId_fkey", "validated", false],
    ["a deferred FK", "Profile_avatarStorageObjectId_fkey", "deferrable", true],
    ["a cross-schema FK", "StorageObject_ownerId_fkey", "foreignSchemaIsCurrent", false],
    ["a wrong FK target", "StorageObject_conversationId_fkey", "foreignTable", "User"],
    ["a changed FK deletion action", "MessageAttachment_storageObjectId_fkey", "definition", `FOREIGN KEY ("storageObjectId") REFERENCES "StorageObject"(id) ON UPDATE CASCADE ON DELETE CASCADE`],
    ["a reordered composite FK", "LaunchInvitationRedemption_invitation_cohort_fkey", "definition", `FOREIGN KEY ("cohortId", "invitationId") REFERENCES "LaunchInvitation"("cohortId", id) ON UPDATE RESTRICT ON DELETE RESTRICT`],
    ["a disabled trigger", "Message_creation_identity_immutable", "enabled", "D"],
    ["a replica-only trigger", "StorageObject_exact_reference_delete_guard", "enabled", "R"],
    ["an update-only trigger", "Message_creation_identity_immutable", "type", 19],
    ["a cross-schema trigger function", "Message_creation_identity_immutable", "functionSchemaIsCurrent", false],
    ["a conditional trigger", "StorageObject_exact_reference_delete_guard", "condition", "false"],
    ["a security-definer function", "guard_referenced_storage_object_delete", "securityDefiner", true],
    ["a function with changed search path", "nexion_protect_message_creation_identity", "configuration", ["search_path=other"]],
    ["an invalid index", "StorageObject_status_nextAttemptAt_id_idx", "valid", false],
    ["a nonunique object reference", "MessageAttachment_storageObjectId_key", "unique", false],
    ["a widened moderation predicate", "moderation_open_review_once", "predicate", null],
    ["reversed index ordering", "StreamLease_userId_expiresAt_idx", "columns", ['"expiresAt"', '"userId"']],
    ["changed index sort options", "StorageObject_status_nextAttemptAt_id_idx", "definition", `CREATE INDEX "StorageObject_status_nextAttemptAt_id_idx" ON @schema@."StorageObject" USING btree (status, "nextAttemptAt" DESC, id)`],
    ["a nonready index", "Profile_avatarStorageObjectId_key", "ready", false],
    ["a nonunique repost author index", "Post_authorId_repostOfId_key", "unique", false],
    ["a missing reaction primary identity", "PostReaction_pkey", "primary", false],
    ["a changed topics index method", "Post_topics_idx", "method", "btree"],
    ["a repost FK that retains withdrawn source content", "Post_repostOfId_fkey", "definition", `FOREIGN KEY ("repostOfId") REFERENCES "Post"(id) ON UPDATE CASCADE ON DELETE SET NULL`],
    ["a nonunique signal photo reference", "PostImage_storageObjectId_key", "unique", false],
    ["a disabled photo ownership guard", "PostImage_inventory_guard", "enabled", "D"],
    ["a disabled cascaded photo cleanup", "PostImage_detach_cleanup", "enabled", "D"],
  ])("rejects %s even when the object name is unchanged", (_label, name, property, replacement) => {
    expect(() => assertReleaseDatabaseObjects(withDrift(String(name), (value) => { value[String(property)] = replacement; }))).toThrow("release contract");
  });

  it("rejects no-op functions that retain the old substring probes inside comments", () => {
    for (const name of ["guard_referenced_storage_object_delete", "nexion_protect_message_creation_identity", "queue_detached_post_image", "guard_post_image_inventory"]) {
      expect(() => assertReleaseDatabaseObjects(withDrift(name, (value) => {
        value.source = `\nBEGIN\n RETURN ${name.startsWith("guard") ? "OLD" : "NEW"};\n/* ${String(value.source)} */\nEND;\n`;
      }))).toThrow("release contract");
    }
  });

  it.each(RELEASE_DATABASE_OBJECTS.filter((object) => object.kind === "default"))(
    "rejects a changed $table.$name default despite retaining an attrdef entry", (object) => {
      const drifted = RELEASE_DATABASE_OBJECTS.map((current) => current === object ? { ...current, value: "NULL::text" } : current);
      expect(() => assertReleaseDatabaseObjects(drifted)).toThrow("release contract");
    },
  );

  it("keeps trigger sources byte-exact to the checked-in migration bodies, allowing only CRLF normalization", async () => {
    for (const [name, migration] of [
      ["guard_referenced_storage_object_delete", "20261003152000_feed_images"],
      ["nexion_protect_message_creation_identity", "20260929151800_message_creation_digest"],
      ["queue_detached_post_image", "20261003152000_feed_images"],
      ["guard_post_image_inventory", "20261003152000_feed_images"],
    ]) {
      const sql = (await readFile(`prisma/migrations/${migration}/migration.sql`, "utf8")).replace(/\r\n/g, "\n");
      const marker = sql.indexOf(`FUNCTION "${name}"()`);
      const sourceStart = sql.indexOf("$$", marker) + 2;
      const sourceEnd = sql.indexOf("$$ LANGUAGE plpgsql", sourceStart);
      const expected = RELEASE_DATABASE_OBJECTS.find((object) => object.kind === "function" && object.name === name)!;
      expect(marker).toBeGreaterThan(-1);
      expect(sourceEnd).toBeGreaterThan(sourceStart);
      expect((expected.value as Record<string, unknown>).source).toBe(sql.slice(sourceStart, sourceEnd));
    }
  });

  it("binds target names as data and limits every catalog lookup to the active schema", async () => {
    const query = vi.fn().mockResolvedValue([]);
    await readReleaseDatabaseObjects({ $queryRaw: query } as unknown as Prisma.TransactionClient);
    const [strings, targets] = query.mock.calls[0] as [TemplateStringsArray, string];
    const sql = strings.join("?");
    expect(JSON.parse(targets)).toEqual(RELEASE_DATABASE_OBJECTS.map(({ kind, table, name }) => ({ kind, table, name })));
    expect(sql).toContain("namespace.nspname = current_schema()");
    expect(sql).toContain("relation.relnamespace = namespace.oid");
    expect(sql).toContain("c.connamespace = current_schema()::regnamespace");
    expect(sql).toContain("index_relation.relnamespace = current_schema()::regnamespace");
    expect(sql).toContain("p.pronamespace = current_schema()::regnamespace");
    expect(sql).toContain("foreign_namespace.nspname = current_schema()");
    expect(sql).not.toContain("LIKE");
    expect(sql).not.toContain("position(");
  });
});
