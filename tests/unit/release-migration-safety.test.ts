import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

async function migration(name: string): Promise<string> {
  return readFile(path.join(process.cwd(), "prisma", "migrations", name, "migration.sql"), "utf8");
}

describe("production release migration safety", () => {
  it("keeps every migration portable to an operator-owned rehearsal schema", async () => {
    const names = [
      "0001_init",
      "20260929150100_launch_ledger_hardening",
      "20260929151900_launch_ledger_final_hardening",
    ];

    for (const name of names) {
      const sql = await migration(name);
      expect(sql, name).not.toContain('CREATE SCHEMA IF NOT EXISTS "public"');
      expect(sql, name).not.toContain('public."LaunchInvitation"');
      expect(sql, name).not.toContain('public."LaunchInvitationRedemption"');
    }
  });

  it.each([
    "20260929153000_moderation_operations",
    "20260929154000_sanitized_message_attachments",
  ])("applies %s atomically with bounded lock acquisition", async (name) => {
    const sql = await migration(name);

    expect(sql.trimStart()).toMatch(/^BEGIN;/);
    expect(sql).toContain("SET LOCAL lock_timeout");
    expect(sql).toContain("SET LOCAL statement_timeout");
    expect(sql).toMatch(/LOCK TABLE[\s\S]+IN SHARE ROW EXCLUSIVE MODE;/);
    expect(sql.trimEnd()).toMatch(/COMMIT;$/);
  });

  it("fails the media upgrade before DDL when legacy rows cannot satisfy the release contract", async () => {
    const sql = await migration("20260929154000_sanitized_message_attachments");
    const preflight = sql.indexOf("private media migration preflight");
    const firstDdl = sql.indexOf('CREATE TYPE "StoragePurpose"');

    expect(preflight).toBeGreaterThan(0);
    expect(preflight).toBeLessThan(firstDdl);
    expect(sql).toContain("more than four attachments");
    expect(sql).toContain("duplicate storage object reference");
    expect(sql).toContain("invalid storage object byte size");
    expect(sql).toContain("invalid storage object checksum");
    expect(sql).toContain("cross-purpose storage object reference");
    expect(sql).toContain("ambiguous profile avatar reference");
    expect(sql).toContain("missing internal avatar inventory");
  });

  it("backfills only owner-matched references and binds message inventory to its conversation", async () => {
    const sql = await migration("20260929154000_sanitized_message_attachments");

    expect(sql).toMatch(/attachment\."objectKey"\s*=\s*object\."objectKey"[\s\S]*object\."ownerId"\s*=\s*message\."senderId"/);
    expect(sql).toMatch(/SET\s+"conversationId"\s*=\s*message\."conversationId"/);
    expect(sql).toMatch(/profile\."userId"\s*=\s*object\."ownerId"/);
  });
});
