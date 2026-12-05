import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = path.join(
  process.cwd(),
  "prisma/migrations/20260930100000_release_schema_alignment/migration.sql",
);

describe("release schema alignment migration", () => {
  it("removes superseded constraints and indexes without destructive table rewrites", async () => {
    const sql = await readFile(migrationPath, "utf8");

    expect(sql).toContain('DROP CONSTRAINT IF EXISTS "LaunchInvitationRedemption_invitationId_fkey"');
    expect(sql).toContain('DROP INDEX IF EXISTS "ModerationAction_targetUserId_createdAt_idx"');
    expect(sql).toContain('DROP INDEX IF EXISTS "StorageObject_ownerId_createdAt_idx"');
    expect(sql).not.toMatch(/DROP\s+(?:TABLE|COLUMN|TYPE)\b/i);
  });

  it("retains the compatibility defaults required during the forward-only media cutover", async () => {
    const sql = await readFile(migrationPath, "utf8");

    expect(sql).not.toMatch(/ALTER COLUMN\s+"(?:updatedAt|altText|purpose|status)"\s+DROP DEFAULT/i);

    const schema = await readFile(path.join(process.cwd(), "prisma/schema.prisma"), "utf8");
    expect(schema).toMatch(/model MessageAttachment\s*\{[\s\S]*?altText\s+String\s+@default\(""\)/);
    expect(schema).toMatch(/model StorageObject\s*\{[\s\S]*?purpose\s+StoragePurpose\s+@default\(PROFILE_AVATAR\)/);
    expect(schema).toMatch(/model StorageObject\s*\{[\s\S]*?status\s+StorageLifecycleStatus\s+@default\(DELETE_PENDING\)/);
    expect(schema).toMatch(/model StorageObject\s*\{[\s\S]*?updatedAt\s+DateTime\s+@default\(now\(\)\)\s+@updatedAt/);
  });

  it("commits the alignment atomically under bounded table locks", async () => {
    const sql = await readFile(migrationPath, "utf8");
    expect(sql.trimStart()).toMatch(/^BEGIN;/);
    expect(sql).toContain("SET LOCAL lock_timeout");
    expect(sql).toContain("SET LOCAL statement_timeout");
    expect(sql).toContain('LOCK TABLE "LaunchInvitationRedemption", "ModerationAction", "StorageObject"');
    expect(sql.trimEnd()).toMatch(/COMMIT;$/);
  });

  it("maps Prisma to the immutable composite invitation/cohort constraint name", async () => {
    const schema = await readFile(path.join(process.cwd(), "prisma/schema.prisma"), "utf8");
    expect(schema).toMatch(/invitation\s+LaunchInvitation\s+@relation\([^\n]+map:\s*"LaunchInvitationRedemption_invitation_cohort_fkey"/);
  });
});
