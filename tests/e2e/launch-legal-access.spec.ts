import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { APP_ORIGIN, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";

test.describe("legacy legal gate and account exit", () => {
  test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Creates disposable legacy accounts only in the guarded mutation lane.");
  test.describe.configure({ mode: "serial" });
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "The state-changing legal journey runs once against nexus_test.");
  });

  test("processes credential and recovery requests despite a pending-legal session", async ({ page }, testInfo) => {
    assertAnonymousMutationEnvironment(testInfo);
    const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
    if (!databaseUrl || new URL(databaseUrl).pathname !== "/nexus_test") throw new Error("The recovery journey requires disposable nexus_test.");
    const { PrismaClient } = await import("@prisma/client");
    const { hash } = await import("bcryptjs");
    const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
    const marker = crypto.randomUUID();
    await page.context().setExtraHTTPHeaders(trustedBrowserHeaders(isolatedClientIp(testInfo, marker)));
    const password = "RecoveryMember123!";
    const replacement = "RecoveredMember456!";
    const user = await prisma.user.create({ data: {
      email: `recovery-${marker}@nexus.test`,
      passwordHash: await hash(password, 12),
      referralCode: `RECOVERY-${marker}`,
      onboardingCompleted: true,
      profile: { create: { firstName: "Recovery", lastName: "Member" } },
      preference: { create: {} },
    } });
    const verification = randomBytes(32).toString("hex");
    const reset = randomBytes(32).toString("hex");
    try {
      await prisma.verificationToken.createMany({ data: [
        { userId: user.id, type: "EMAIL_VERIFICATION", tokenHash: createHash("sha256").update(verification).digest("hex"), expiresAt: new Date(Date.now() + 600_000) },
        { userId: user.id, type: "PASSWORD_RESET", tokenHash: createHash("sha256").update(reset).digest("hex"), expiresAt: new Date(Date.now() + 600_000) },
      ] });
      const signIn = (value: string) => page.request.post(appUrl("/api/auth/login"), {
        headers: { origin: APP_ORIGIN }, data: { email: user.email, password: value },
      });
      expect(await signIn(password)).toBeOK();
      expect((await signIn("incorrect-password")).status()).toBe(401);
      expect(await signIn(password)).toBeOK();
      await page.goto(appUrl(`/verify-email?token=${verification}`));
      await expect(page.getByRole("heading", { name: "Your email is verified." })).toBeVisible();
      await page.getByRole("link", { name: "Continue now" }).click();
      await page.waitForURL((url) => url.pathname === "/legal-acceptance");
      await page.goto(appUrl(`/reset-password?token=${reset}`));
      await expect(page.getByRole("heading", { name: "Choose a new password." })).toBeVisible();
      await page.getByLabel("New password", { exact: true }).fill(replacement);
      await page.getByLabel("Confirm password", { exact: true }).fill(replacement);
      await page.getByRole("button", { name: "Update password", exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/login");
      expect((await prisma.verificationToken.count({ where: { userId: user.id, usedAt: { not: null } } }))).toBe(2);
      expect((await signIn(password)).status()).toBe(401);
      expect(await signIn(replacement)).toBeOK();
    } finally {
      await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: user.id }, { targetUserId: user.id }] } });
      await prisma.user.deleteMany({ where: { id: user.id } });
      await prisma.$disconnect();
    }
  });

  test("accepts current documents explicitly while password, export, and deletion remain usable before acceptance", async ({ page }, testInfo) => {
    assertAnonymousMutationEnvironment(testInfo);
    const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
    if (!databaseUrl || new URL(databaseUrl).pathname !== "/nexus_test") throw new Error("The legal journey requires disposable nexus_test.");
    const { PrismaClient } = await import("@prisma/client");
    const { hash } = await import("bcryptjs");
    const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
    const marker = crypto.randomUUID().slice(0, 8);
    const originalPassword = "LegacyMember123!";
    const replacementPassword = "UpdatedLegacy123!";
    const userIds: string[] = [];

    async function createLegacyMember(label: string) {
      const member = await prisma.user.create({
        data: {
          email: `legacy-${label}-${marker}@nexus.test`.toLowerCase(),
          passwordHash: await hash(originalPassword, 12),
          referralCode: `LEGACY-${label}-${marker}`,
          emailVerifiedAt: new Date(),
          onboardingCompleted: true,
          onboardingCompletedAt: new Date(),
          profile: { create: { firstName: "Legacy", lastName: label } },
          preference: { create: {} },
          notificationSetting: { create: {} },
        },
      });
      userIds.push(member.id);
      return member;
    }

    async function signIn(email: string, password: string) {
      await page.goto(appUrl("/login"));
      await page.getByLabel("Email address").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(password);
      const responsePromise = page.waitForResponse((response) => response.url().endsWith("/api/auth/login") && response.request().method() === "POST");
      await page.getByRole("button", { name: "Enter Kinlume" }).click();
      expect((await responsePromise).ok()).toBe(true);
      await page.waitForURL((url) => url.pathname === "/legal-acceptance");
    }

    async function openExitControls() {
      await page.getByText("Account access and exit options", { exact: true }).click();
      await expect(page.getByRole("button", { name: "Change password", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Download account data", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Permanently delete account", exact: true })).toBeVisible();
    }

    try {
      await page.context().setExtraHTTPHeaders(trustedBrowserHeaders(isolatedClientIp(testInfo, marker)));
      const accepting = await createLegacyMember("Accepting");
      await signIn(accepting.email, originalPassword);
      await openExitControls();
      await page.getByLabel("Current password", { exact: true }).fill(originalPassword);
      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download account data", exact: true }).click();
      const download = await downloadPromise;
      const downloadPath = await download.path();
      expect(downloadPath).toBeTruthy();
      const exported = JSON.parse(await readFile(downloadPath!, "utf8")) as { account: Record<string, unknown> };
      expect(exported.account.adultEligibilityConfirmedAt).toBeNull();
      expect(exported.account.legalAcceptances).toEqual([]);
      expect(JSON.stringify(exported)).not.toMatch(/ipHash|userAgentHash|evidenceKeyVersion|contentHash/);

      await page.getByRole("checkbox", { name: /at least 18 years old/i }).check();
      await page.getByRole("checkbox", { name: /accept the current Terms of Use/i }).check();
      const acceptancePromise = page.waitForResponse((response) => response.url().endsWith("/api/legal/accept") && response.request().method() === "POST");
      await page.getByRole("button", { name: "Accept and continue", exact: true }).click();
      expect((await acceptancePromise).ok()).toBe(true);
      await page.waitForURL((url) => url.pathname === "/home");
      expect((await prisma.user.findUnique({ where: { id: accepting.id }, select: { adultEligibilityConfirmedAt: true } }))?.adultEligibilityConfirmedAt).toBeInstanceOf(Date);
      expect(await prisma.legalAcceptance.count({ where: { userId: accepting.id } })).toBe(2);

      await page.request.post(appUrl("/api/auth/logout"), { headers: { origin: APP_ORIGIN } });
      const exiting = await createLegacyMember("Exiting");
      await signIn(exiting.email, originalPassword);
      await openExitControls();
      await page.getByLabel("Current password", { exact: true }).fill(originalPassword);
      await page.getByLabel("New password", { exact: true }).fill(replacementPassword);
      await page.getByLabel("Confirm new password", { exact: true }).fill(replacementPassword);
      await page.getByRole("button", { name: "Change password", exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/login" && url.searchParams.get("passwordChanged") === "1");

      await signIn(exiting.email, replacementPassword);
      await openExitControls();
      await page.getByLabel("Current password", { exact: true }).fill(replacementPassword);
      await page.getByLabel("Type DELETE to confirm", { exact: true }).fill("DELETE");
      await page.getByRole("button", { name: "Permanently delete account", exact: true }).click();
      await page.getByRole("dialog", { name: "Delete your account?", exact: true }).getByRole("button", { name: "Delete account permanently", exact: true }).click();
      await page.waitForURL(appUrl("/"));
      expect(await prisma.user.findUnique({ where: { id: exiting.id } })).toBeNull();
    } finally {
      await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: userIds } }, { targetUserId: { in: userIds } }] } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma.$disconnect();
    }
  });
});
