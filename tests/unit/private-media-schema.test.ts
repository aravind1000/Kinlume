import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const schema = readFileSync(path.join(root, "prisma", "schema.prisma"), "utf8");
const migrationPath = path.join(root, "prisma", "migrations", "20260929154000_sanitized_message_attachments", "migration.sql");

function model(name: string): string {
  const match = schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`));
  expect(match, `missing ${name} model`).not.toBeNull();
  return match?.[1] ?? "";
}

describe("private sanitized media schema", () => {
  it("adds the fixed media migration and lifecycle enums", () => {
    expect(() => readFileSync(migrationPath, "utf8")).not.toThrow();
    expect(schema).toMatch(/enum StoragePurpose\s*\{[\s\S]*PROFILE_AVATAR[\s\S]*MESSAGE_IMAGE[\s\S]*\}/);
    expect(schema).toMatch(/enum StorageLifecycleStatus\s*\{[\s\S]*PENDING_UPLOAD[\s\S]*STAGED[\s\S]*ATTACHED[\s\S]*DELETE_PENDING[\s\S]*DELETE_IN_PROGRESS[\s\S]*DELETE_FAILED[\s\S]*\}/);
  });

  it("keeps opaque durable inventory with nullable retained ownership and cleanup fencing", () => {
    const storage = model("StorageObject");
    for (const contract of [
      /ownerId\s+String\?/,
      /conversationId\s+String\?/,
      /purpose\s+StoragePurpose/,
      /status\s+StorageLifecycleStatus/,
      /sanitizerVersion\s+String\?/,
      /width\s+Int\?/,
      /height\s+Int\?/,
      /checksum\s+String/,
      /expiresAt\s+DateTime\?/,
      /attachedAt\s+DateTime\?/,
      /deleteRequestedAt\s+DateTime\?/,
      /attemptCount\s+Int/,
      /nextAttemptAt\s+DateTime\?/,
      /claimId\s+String\?.*@db\.Uuid/,
      /claimFencingToken\s+BigInt\?/,
      /claimExpiresAt\s+DateTime\?/,
      /lastErrorCode\s+String\?/,
      /owner\s+User\?.*onDelete: SetNull/,
      /conversation\s+Conversation\?.*onDelete: SetNull/,
    ]) expect(storage).toMatch(contract);
    expect(storage).not.toMatch(/publicUrl|signedUrl/i);
  });

  it("binds profiles and ordered message attachments to opaque inventory rows", () => {
    expect(model("Profile")).toMatch(/avatarStorageObjectId\s+String\?\s+@unique/);
    const attachment = model("MessageAttachment");
    expect(attachment).toMatch(/storageObjectId\s+String\?\s+@unique/);
    expect(attachment).toMatch(/position\s+Int/);
    expect(attachment).toMatch(/altText\s+String/);
    expect(attachment).toMatch(/storageObject\s+StorageObject\?/);
  });

  it("installs lifecycle, bounds, uniqueness, and exact-reference database constraints", () => {
    const migration = readFileSync(migrationPath, "utf8");
    expect(migration).toMatch(/StorageObject.*lifecycle|lifecycle.*StorageObject/is);
    expect(migration).toMatch(/StorageObject.*dimensions|dimensions.*StorageObject/is);
    expect(migration).toMatch(/StorageObject.*claim|claim.*StorageObject/is);
    expect(migration).toMatch(/MessageAttachment.*position/is);
    expect(migration).toMatch(/MessageAttachment.*storageObjectId/is);
    expect(migration).toMatch(/ON DELETE SET NULL/);
  });
});
