import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const schemaPath = "prisma/schema.prisma";
const migrationPath = "prisma/migrations/20260929150000_launch_access_and_legal/migration.sql";
const hardeningMigrationPath = "prisma/migrations/20260929150100_launch_ledger_hardening/migration.sql";
const finalHardeningMigrationPath = "prisma/migrations/20260929151900_launch_ledger_final_hardening/migration.sql";
const schema = readFileSync(schemaPath, "utf8");
const migration = existsSync(migrationPath) ? readFileSync(migrationPath, "utf8") : "";
const hardeningMigration = existsSync(hardeningMigrationPath) ? readFileSync(hardeningMigrationPath, "utf8") : "";
const finalHardeningMigration = existsSync(finalHardeningMigrationPath) ? readFileSync(finalHardeningMigrationPath, "utf8") : "";

function model(name: string): string {
  const match = schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`, "m"));
  return match?.[1] ?? "";
}

describe("launch access and legal Prisma contract", () => {
  it("keeps legacy users nullable while relating explicit legal evidence", () => {
    const user = model("User");

    expect(user).toMatch(/adultEligibilityConfirmedAt\s+DateTime\?/);
    expect(user).toMatch(/legalAcceptances\s+LegalAcceptance\[\]/);
    expect(user).toMatch(/launchInvitationRedemptions\s+LaunchInvitationRedemption\[\]/);
    expect(user).not.toMatch(/adultEligibilityConfirmedAt\s+DateTime\s+@default/);
  });

  it("models immutable versioned legal documents and evidence", () => {
    expect(schema).toMatch(/enum LegalDocumentKind\s*\{[\s\S]*TERMS[\s\S]*PRIVACY[\s\S]*\}/);

    const document = model("LegalDocumentVersion");
    expect(document).toMatch(/kind\s+LegalDocumentKind/);
    expect(document).toMatch(/version\s+String/);
    expect(document).toMatch(/contentHash\s+String/);
    expect(document).toMatch(/effectiveAt\s+DateTime/);
    expect(document).toMatch(/@@unique\(\[kind, version\]\)/);

    const acceptance = model("LegalAcceptance");
    expect(acceptance).toMatch(/userId\s+String/);
    expect(acceptance).toMatch(/documentVersionId\s+String/);
    expect(acceptance).toMatch(/acceptedAt\s+DateTime/);
    expect(acceptance).toMatch(/ipHash\s+String\?/);
    expect(acceptance).toMatch(/userAgentHash\s+String\?/);
    expect(acceptance).toMatch(/evidenceFormatVersion\s+Int/);
    expect(acceptance).toMatch(/evidenceKeyVersion\s+Int/);
    expect(acceptance).toMatch(/@@unique\(\[userId, documentVersionId\]\)/);
  });

  it("models bounded cohorts, digest-only invitations, and an attribution ledger", () => {
    const cohort = model("LaunchCohort");
    expect(cohort).toMatch(/capacity\s+Int/);
    expect(cohort).toMatch(/usedCount\s+Int/);
    expect(cohort).toMatch(/startsAt\s+DateTime/);
    expect(cohort).toMatch(/endsAt\s+DateTime\?/);
    expect(cohort).toMatch(/closedAt\s+DateTime\?/);
    expect(cohort).toMatch(/@@index\(\[closedAt, startsAt, endsAt, usedCount, capacity\], map: "LaunchCohort_availability_idx"\)/);

    const invitation = model("LaunchInvitation");
    expect(invitation).toMatch(/cohortId\s+String/);
    expect(invitation).toMatch(/codeHash\s+String\s+@unique/);
    expect(invitation).toMatch(/emailHash\s+String\?/);
    expect(invitation).toMatch(/emailHashKeyVersion\s+Int\?/);
    expect(invitation).toMatch(/maxUses\s+Int/);
    expect(invitation).toMatch(/usedCount\s+Int/);
    expect(invitation).toMatch(/revokedAt\s+DateTime\?/);
    expect(invitation).toMatch(/@@unique\(\[id, cohortId\], map: "LaunchInvitation_id_cohortId_key"\)/);
    expect(invitation).not.toMatch(/^\s*(code|plaintext|token)\s+/m);

    const redemption = model("LaunchInvitationRedemption");
    expect(redemption).toMatch(/invitationId\s+String/);
    expect(redemption).toMatch(/cohortId\s+String/);
    expect(redemption).toMatch(/userId\s+String\?\s+@unique/);
    expect(redemption).toMatch(/invitation\s+LaunchInvitation\s+@relation\(fields: \[invitationId, cohortId\], references: \[id, cohortId\], onDelete: Restrict, onUpdate: Restrict, map: "LaunchInvitationRedemption_invitation_cohort_fkey"\)/);
    expect(redemption).toMatch(/onDelete:\s*SetNull/);
    expect(redemption).toMatch(/consumedAt\s+DateTime/);
  });
});

describe("launch access and legal migration contract", () => {
  it("is additive and never backfills legacy eligibility or acceptance", () => {
    expect(migration).not.toBe("");
    expect(migration).toContain('ADD COLUMN "adultEligibilityConfirmedAt" TIMESTAMP(3)');
    expect(migration).not.toMatch(/UPDATE\s+"User"/i);
    expect(migration).not.toMatch(/INSERT\s+INTO\s+"LegalAcceptance"/i);
    expect(migration).not.toMatch(/\bDROP\s+TABLE\b/i);
  });

  it("installs the exact immutable release legal catalog without accepting for users", () => {
    expect(migration).toMatch(/INSERT INTO "LegalDocumentVersion"/);
    expect(migration).toMatch(/'TERMS',[\s\S]*'2026-09-29',[\s\S]*'12fb93a25302c7b56cff69ec0cf9f71d9d399e0a8d34f8fe23bffe48a215c552',[\s\S]*TIMESTAMP '2026-09-29 00:00:00'/);
    expect(migration).toMatch(/'PRIVACY',[\s\S]*'2026-09-29',[\s\S]*'02fb911cb8699f6e5b52cc4f82df9e4745432f0174a8c432120a18c2723a3317',[\s\S]*TIMESTAMP '2026-09-29 00:00:00'/);
    expect(migration.indexOf('INSERT INTO "LegalDocumentVersion"')).toBeLessThan(
      migration.indexOf('CREATE TRIGGER "LegalDocumentVersion_immutable"'),
    );
    expect(migration).not.toMatch(/INSERT\s+INTO\s+"LegalAcceptance"/i);
  });

  it("enforces digests, positive capacities, bounded counters, and time windows", () => {
    for (const constraint of [
      "LegalDocumentVersion_contentHash_format_check",
      "LaunchCohort_capacity_positive_check",
      "LaunchCohort_usedCount_bounds_check",
      "LaunchCohort_window_check",
      "LaunchInvitation_codeHash_format_check",
      "LaunchInvitation_emailHash_format_check",
      "LaunchInvitation_maxUses_positive_check",
      "LaunchInvitation_usedCount_bounds_check",
    ]) {
      expect(migration).toContain(`CONSTRAINT "${constraint}"`);
    }

    expect(migration).toMatch(/"usedCount"\s*>=\s*0\s+AND\s+"usedCount"\s*<=\s*"capacity"/);
    expect(migration).toMatch(/"usedCount"\s*>=\s*0\s+AND\s+"usedCount"\s*<=\s*"maxUses"/);
    expect(migration).toMatch(/"startsAt"\s*<\s*"endsAt"/);
    expect(migration).toMatch(/char_length\("codeHash"\)\s*=\s*64/);
    expect(migration).toMatch(/char_length\("contentHash"\)\s*=\s*64/);
    expect(migration).toContain(`"contentHash" ~ '^[0-9a-f]{64}$'`);
    expect(migration).toContain(`"codeHash" ~ '^[0-9a-f]{64}$'`);
    expect(migration).toContain(`"emailHash" ~ '^[0-9a-f]{64}$'`);
    expect(migration).toMatch(/"emailHash" IS NULL AND "emailHashKeyVersion" IS NULL/);
    expect(migration).toMatch(/"emailHash" IS NOT NULL[\s\S]*"emailHashKeyVersion" IS NOT NULL[\s\S]*"emailHashKeyVersion" > 0/);
    expect(migration).not.toMatch(/"(code|plaintext|token)"\s+TEXT/);
  });

  it("creates unique attribution and preserves redemptions after account deletion", () => {
    expect(migration).toContain('CREATE UNIQUE INDEX "LegalDocumentVersion_kind_version_key"');
    expect(migration).toContain('CREATE UNIQUE INDEX "LegalAcceptance_userId_documentVersionId_key"');
    expect(migration).toContain('CREATE UNIQUE INDEX "LaunchInvitation_codeHash_key"');
    expect(migration).toContain('CREATE UNIQUE INDEX "LaunchInvitationRedemption_userId_key"');
    expect(migration).toMatch(/LaunchInvitationRedemption_userId_fkey[\s\S]*ON DELETE SET NULL/);
    expect(migration).toMatch(/LaunchInvitationRedemption_invitationId_fkey[\s\S]*ON DELETE RESTRICT/);
    expect(migration).toMatch(/LaunchInvitationRedemption_cohortId_fkey[\s\S]*ON DELETE RESTRICT/);
    expect(hardeningMigration).toContain('CONSTRAINT "LaunchInvitation_id_cohortId_key"');
    expect(hardeningMigration).toMatch(/LaunchInvitationRedemption_invitation_cohort_fkey[\s\S]*FOREIGN KEY \("invitationId", "cohortId"\)[\s\S]*ON DELETE RESTRICT ON UPDATE RESTRICT/);
    expect(migration).toContain('CREATE TRIGGER "LaunchInvitationRedemption_cohort_match"');
    expect(migration).toMatch(/WHERE "id" = NEW\."invitationId"[\s\S]*"cohortId" = NEW\."cohortId"/);
  });

  it("makes legal rows and the redemption ledger immutable and prevents invitation reopening", () => {
    expect(migration).toContain('CREATE TRIGGER "LegalDocumentVersion_immutable"');
    expect(migration).toContain('CREATE TRIGGER "LegalAcceptance_immutable"');
    expect(migration).toContain('CREATE TRIGGER "LegalAcceptance_require_user"');
    expect(migration).toContain('CREATE TRIGGER "LaunchInvitationRedemption_immutable"');
    expect(migration).toContain('CREATE TRIGGER "LaunchInvitationRedemption_require_user"');
    expect(migration).toContain('CREATE TRIGGER "LaunchInvitation_no_reopen"');
    expect(migration).toMatch(/IF NEW\."userId" IS NULL THEN[\s\S]*ERRCODE = '23502'/);
    expect(migration).toMatch(/OLD\."revokedAt" IS NOT NULL AND NEW\."revokedAt" IS NULL/);
    expect(migration).toMatch(/OLD\."userId" IS NOT NULL[\s\S]*NEW\."userId" IS NULL/);
    expect(hardeningMigration).toMatch(/NOT EXISTS \([\s\S]*FROM "User"[\s\S]*WHERE "id" = OLD\."userId"[\s\S]*\)/);
  });

  it("permits attribution anonymization only inside the FK delete cascade and pins used invitations to their cohort", () => {
    expect(finalHardeningMigration).not.toBe("");
    expect(finalHardeningMigration).toMatch(/pg_trigger_depth\(\)\s*>\s*1/);
    expect(finalHardeningMigration).toMatch(/NOT EXISTS \([\s\S]*FROM "User"[\s\S]*WHERE "id" = OLD\."userId"[\s\S]*\)/);
    expect(finalHardeningMigration).toContain('CREATE TRIGGER "LaunchInvitation_used_cohort_immutable"');
    expect(finalHardeningMigration).toMatch(/OLD\."usedCount"\s*>\s*0/);
    expect(finalHardeningMigration).toMatch(/OLD\."cohortId"\s+IS DISTINCT FROM\s+NEW\."cohortId"/);
    expect(finalHardeningMigration).toContain('LaunchInvitationRedemption_invitation_cohort_fkey');
  });

  it("keeps ledger repairs in the ordered forward migration instead of rewriting the applied launch baseline", () => {
    expect(hardeningMigration).not.toBe("");
    expect("20260929150000_launch_access_and_legal" < "20260929150100_launch_ledger_hardening").toBe(true);
    expect("20260929150100_launch_ledger_hardening" < "20260929151000_durable_engagement").toBe(true);
    expect("20260929151800" < "20260929151900_launch_ledger_final_hardening").toBe(true);
    expect(migration).not.toContain('CONSTRAINT "LaunchInvitation_id_cohortId_key"');
    expect(migration).not.toContain('LaunchInvitationRedemption_invitation_cohort_fkey');
    expect(migration).not.toMatch(/NOT EXISTS \([\s\S]*FROM "User"[\s\S]*WHERE "id" = OLD\."userId"[\s\S]*\)/);
  });
});
