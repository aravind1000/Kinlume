import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const migrationPath = "prisma/migrations/20260929151950_account_deletion_cleanup/migration.sql";
const migration = existsSync(migrationPath) ? readFileSync(migrationPath, "utf8") : "";
const stateGuardMigrationPath = "prisma/migrations/20260929151951_account_deletion_state_guards/migration.sql";
const stateGuardMigration = existsSync(stateGuardMigrationPath) ? readFileSync(stateGuardMigrationPath, "utf8") : "";
const manifest = readFileSync("prisma/migrations/release-manifest.json", "utf8");
const rehearsal = readFileSync("scripts/migration-rehearsal.mjs", "utf8");

function model(name: string): string {
  return schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`, "m"))?.[1] ?? "";
}

describe("account deletion cleanup persistence", () => {
  it("retains a sealed, fenced, retryable inventory until provider cleanup succeeds", () => {
    const cleanup = model("AccountDeletionCleanup");
    const object = model("AccountDeletionStorageObject");
    expect(cleanup).toMatch(/userId\s+String\s+@unique/);
    expect(cleanup).toMatch(/inventorySealedAt\s+DateTime\?/);
    expect(cleanup).toMatch(/nextAttemptAt\s+DateTime\s+@default\(now\(\)\)/);
    expect(cleanup).toMatch(/attemptCount\s+Int\s+@default\(0\)/);
    expect(cleanup).toMatch(/claimId\s+String\?\s+@db\.Uuid/);
    expect(cleanup).toMatch(/claimFencingToken\s+BigInt\?/);
    expect(cleanup).toMatch(/@@index\(\[nextAttemptAt, id\]/);
    expect(object).toMatch(/storageObjectId\s+String\s+@unique/);
    expect(object).toMatch(/provider\s+String/);
    expect(object).toMatch(/objectKey\s+String/);
    expect(object).toMatch(/removedAt\s+DateTime\?/);
    expect(object).not.toMatch(/raw|payload|response/i);
  });

  it("ships as the exact additive 51950 migration with database invariants and rehearsal", () => {
    expect(migration).toMatch(/^BEGIN;[\s\S]*COMMIT;\s*$/);
    expect(migration).not.toMatch(/\bDROP\s+(TABLE|COLUMN|TYPE)\b/i);
    for (const artifact of [
      "AccountDeletionCleanup_due_idx",
      "AccountDeletionCleanup_claim_columns_check",
      "AccountDeletionCleanup_inventory_seal_required",
      "AccountDeletionStorageObject_identity_immutable",
    ]) expect(migration).toContain(`"${artifact}"`);
    expect(manifest).toContain('"20260929151950_account_deletion_cleanup"');
    expect(stateGuardMigration).toMatch(/^BEGIN;[\s\S]*COMMIT;\s*$/);
    expect(stateGuardMigration).toContain('"User_account_deletion_cleanup_required"');
    expect(stateGuardMigration).toContain('"User_pending_storage_deletion_guard"');
    expect(manifest).toContain('"20260929151951_account_deletion_state_guards"');
    expect(rehearsal).toContain('"20260929151950_account_deletion_cleanup"');
    expect(rehearsal).toContain('"20260929151951_account_deletion_state_guards"');
    expect(rehearsal).toContain("accountDeletionCleanupUpgradeVerified");
  });
});
