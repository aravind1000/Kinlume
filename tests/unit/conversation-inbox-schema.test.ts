import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RELEASE_DATABASE_OBJECTS } from "@/lib/db/release-constraints";

describe("additive conversation inbox migration", () => {
  const sql = readFileSync("prisma/migrations/20260930110000_conversation_inbox/migration.sql", "utf8");

  it("adds per-participant organization with safe existing-row defaults and bounded locks", () => {
    expect(sql.trimStart()).toMatch(/^BEGIN;/);
    expect(sql.trimEnd()).toMatch(/COMMIT;$/);
    expect(sql).toContain("SET LOCAL lock_timeout");
    expect(sql).toContain("SET LOCAL statement_timeout");
    expect(sql).toContain('"inboxFolder" "ConversationInboxFolder" NOT NULL DEFAULT \'FOCUSED\'');
    for (const column of ["starredAt", "archivedAt", "markedUnreadAt"]) expect(sql).toContain(`ADD COLUMN "${column}" TIMESTAMP(3)`);
    expect(sql).not.toMatch(/DROP\s|DELETE\s|UPDATE\s+"(?:Message|ConversationParticipant)"/i);
  });

  it("pins the new fields and query index in fail-closed release readiness", () => {
    for (const name of ["starredAt", "archivedAt", "markedUnreadAt", "inboxFolder"]) {
      expect(RELEASE_DATABASE_OBJECTS).toContainEqual(expect.objectContaining({ kind: "column", table: "ConversationParticipant", name }));
    }
    expect(RELEASE_DATABASE_OBJECTS).toContainEqual(expect.objectContaining({ kind: "index", table: "ConversationParticipant", name: "ConversationParticipant_userId_archivedAt_inboxFolder_idx" }));
  });

  it("adds opt-in history deletion without touching existing rows or peer messages", () => {
    const deletionSql = readFileSync("prisma/migrations/20260930120000_conversation_history_clear/migration.sql", "utf8");
    expect(deletionSql).toContain('ADD COLUMN "historyClearedAt" TIMESTAMP(3)');
    expect(deletionSql).not.toMatch(/DROP\s|DELETE\s|UPDATE\s|NOT NULL|DEFAULT/i);
    expect(RELEASE_DATABASE_OBJECTS).toContainEqual(expect.objectContaining({ kind: "column", table: "ConversationParticipant", name: "historyClearedAt" }));
  });
});
