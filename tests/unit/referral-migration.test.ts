import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Static contracts only: Task 8 still owns deployment/restore fixture evidence.
const enumPath = "prisma/migrations/20260929130000_referral_cancelled_status/migration.sql";
const lifecyclePath = "prisma/migrations/20260929130100_referral_lifecycle/migration.sql";
const read = (path: string) => existsSync(path) ? readFileSync(path, "utf8") : "";

describe("referral migration safety contracts", () => {
  it("commits the new enum value in an earlier isolated migration", () => {
    expect(read(enumPath).trim()).toBe('ALTER TYPE "ReferralStatus" ADD VALUE IF NOT EXISTS \'CANCELLED\';');
    expect(enumPath < lifecyclePath).toBe(true);
  });

  it("locks writes and rejects ambiguous financial attribution before cleanup in a transaction", () => {
    const sql = read(lifecyclePath);
    expect(sql).toMatch(/BEGIN;/);
    expect(sql).toMatch(/LOCK TABLE "Referral" IN ACCESS EXCLUSIVE MODE;/);
    expect(sql).toMatch(/COUNT\(DISTINCT "inviterId"\)/);
    expect(sql).toMatch(/COUNT\(DISTINCT "rewardType"\)/);
    expect(sql.indexOf("RAISE EXCEPTION")).toBeGreaterThan(-1);
    expect(sql.indexOf("RAISE EXCEPTION")).toBeLessThan(sql.indexOf('UPDATE "Referral"'));
    expect(sql.trim()).toMatch(/COMMIT;$/);
    expect(sql).not.toMatch(/\bDELETE\b/i);
  });

  it("preserves audit rows and adds recipient and pending-only unique constraints", () => {
    const sql = read(lifecyclePath);
    expect(sql).toMatch(/"recipientId"\s*=\s*NULL/);
    expect(sql).toContain('CREATE UNIQUE INDEX "Referral_recipientId_key" ON "Referral"("recipientId")');
    expect(sql).toMatch(/CREATE UNIQUE INDEX "Referral_inviterId_invitedEmailHash_pending_key"[\s\S]*WHERE "status" = 'INVITED' AND "invitedEmailHash" IS NOT NULL/);
    expect(sql).toContain('UPDATE "User"');
    for (const milestone of ["registeredAt", "onboardedAt", "activatedAt", "rewardedAt"]) expect(sql).toContain(`MIN("${milestone}")`);
  });
});
