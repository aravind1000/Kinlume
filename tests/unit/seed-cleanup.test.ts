import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isDisposableMediaSeedTarget } from "../../prisma/seed-helpers";

describe("deterministic demo reseed cleanup", () => {
  it.each([
    "postgresql://localhost:55432/nexus",
    "postgresql://db.example/nexus_test",
    "postgresql://localhost/nexus_test?schema=private",
    "postgresql://localhost/nexus_test?host=db.example",
    "postgresql://localhost/nexus_test_shadow",
    "postgresql://localhost/nexus_test#ignored",
    "not-a-url",
  ])("refuses uploaded-media cleanup outside the exact disposable target: %s", (url) => {
    expect(isDisposableMediaSeedTarget(url, url)).toBe(false);
  });

  it("requires matching explicit disposable test configuration", () => {
    const url = "postgresql://localhost:55432/nexus_test?schema=public";
    expect(isDisposableMediaSeedTarget(url, undefined)).toBe(false);
    expect(isDisposableMediaSeedTarget(url, "postgresql://localhost/nexus")).toBe(false);
    expect(isDisposableMediaSeedTarget(url, url)).toBe(true);
  });

  it("checks the disposable target before clearing scoped media and seed data", async () => {
    const source = await readFile(path.join(process.cwd(), "prisma", "seed.ts"), "utf8");
    const start = source.indexOf("async function clearSeedData");
    const cleanup = source.slice(start, source.indexOf("async function seedLaunchAccess", start));
    const guard = cleanup.indexOf("isDisposableMediaSeedTarget(");
    const identity = cleanup.indexOf("SELECT current_database()");
    const attachments = cleanup.indexOf("prisma.messageAttachment.deleteMany()");
    const inventory = cleanup.indexOf("prisma.storageObject.deleteMany()");
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(identity).toBeGreaterThan(guard);
    expect(attachments).toBeGreaterThan(identity);
    expect(inventory).toBeGreaterThan(attachments);
    expect(inventory).toBeLessThan(cleanup.indexOf("TRUNCATE TABLE"));
    expect(inventory).toBeLessThan(cleanup.indexOf("prisma.conversation.deleteMany()"));
  });
  it("removes shared rate-limit buckets before rebuilding the application graph", async () => {
    const source = await readFile(path.join(process.cwd(), "prisma", "seed.ts"), "utf8");
    const cleanupStart = source.indexOf("async function clearSeedData");
    const cleanupEnd = source.indexOf("async function seedCatalogs", cleanupStart);
    const cleanup = source.slice(cleanupStart, cleanupEnd);

    expect(cleanupStart).toBeGreaterThanOrEqual(0);
    expect(cleanup).toContain("prisma.rateLimitBucket.deleteMany()");
    expect(cleanup.indexOf("prisma.rateLimitBucket.deleteMany()"))
      .toBeLessThan(cleanup.indexOf("prisma.user.deleteMany()"));
  });

  it("resets immutable local launch ledgers before users and records explicit demo acceptance", async () => {
    const source = await readFile(path.join(process.cwd(), "prisma", "seed.ts"), "utf8");
    const cleanupStart = source.indexOf("async function clearSeedData");
    const cleanupEnd = source.indexOf("async function seedCatalogs", cleanupStart);
    const cleanup = source.slice(cleanupStart, cleanupEnd);

    expect(cleanup).toContain('TRUNCATE TABLE "LaunchInvitationRedemption", "LaunchInvitation", "LaunchCohort", "LegalAcceptance"');
    expect(cleanup.indexOf("TRUNCATE TABLE")).toBeLessThan(cleanup.indexOf("prisma.user.deleteMany()"));
    expect(source).toContain("adultEligibilityConfirmedAt: createdAt");
    expect(source).toContain("acceptedAt: new Date(Math.max(createdAt.getTime(), document.effectiveAt.getTime()))");
    expect(source).toContain("prisma.legalAcceptance.createMany");
    expect(source).toContain("deriveDeterministicDemoInvitationCode");
    expect(source).not.toMatch(/DEMO_(?:LAUNCH_)?INVITATION_CODE\s*=\s*["'][A-Za-z0-9_-]{20,}/);
  });
});
