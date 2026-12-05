import { expect, test } from "@playwright/test";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { APP_ORIGIN, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";
import { expectNoHorizontalOverflow } from "./support/accessibility";
import { installCspRecorder } from "./support/csp";

test.describe("passwordless passkeys", () => {
  test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Requires an explicitly isolated mutation fixture");
  test("registers, signs in, and revokes a real WebAuthn credential through the UI", async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This journey uses Chromium's virtual WebAuthn authenticator");
    assertAnonymousMutationEnvironment(testInfo);
    test.setTimeout(90_000);
    const { PrismaClient } = await import("@prisma/client");
    const { hash } = await import("bcryptjs");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL });
    const marker = crypto.randomUUID().slice(0, 10);
    const password = "VirtualPasskeyJourney123!";
    let ownerId: string | undefined;
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, marker), APP_ORIGIN);
    await context.setExtraHTTPHeaders(headers);
    const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    try {
      const owner = await prisma.user.create({ data: { email: `passkey-${marker}@nexus.test`, passwordHash: await hash(password, 12), referralCode: `PK-${marker}`, status: "ACTIVE", emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), ...await currentLegalAcceptanceData(prisma), profile: { create: { firstName: "Passkey", lastName: "Tester", languages: ["English"] } }, preference: { create: {} }, notificationSetting: { create: {} } } }); ownerId = owner.id;
      await page.goto(appUrl("/login"));
      const loggedIn = await page.request.post(appUrl("/api/auth/login"), { data: { email: owner.email, password }, headers: { origin: APP_ORIGIN, ...headers } }); expect(loggedIn).toBeOK();
      const cookie = loggedIn.headersArray().find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session="))?.value.match(/^nexus_session=([^;]+)/)?.[1];
      if (!cookie) throw new Error("Passkey fixture did not receive a session");
      await context.addCookies([{ name: "nexus_session", value: cookie, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]);
      await page.goto(appUrl("/settings?tab=account#account"));
      await page.getByRole("button", { name: "Manage passkeys", exact: true }).click();
      await expect(page.getByText("No passkeys yet. Your password still works.")).toBeVisible();
      await page.getByLabel("Current password", { exact: true }).fill(password);
      await page.getByLabel("Passkey name", { exact: true }).fill("Test device passkey");
      const enrolled = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/passkeys/register/verify" && response.request().method() === "POST");
      await page.getByRole("button", { name: "Add passkey", exact: true }).click();
      expect((await enrolled).ok()).toBe(true);
      await expect(page.getByText("Passkey added. You can now choose Sign in with a passkey on the login page.")).toBeVisible();
      expect(await prisma.userPasskey.count({ where: { userId: owner.id } })).toBe(1);
      expect((await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials).toHaveLength(1);
      await page.screenshot({ path: testInfo.outputPath("passkeys-desktop.png"), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 }); await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath("passkeys-mobile.png"), fullPage: true });
      const logout = await page.request.post(appUrl("/api/auth/logout"), { data: {}, headers: { origin: APP_ORIGIN, ...headers } }); expect(logout).toBeOK();
      await context.clearCookies({ name: "nexus_session" });
      await page.goto(appUrl("/login"));
      await expectNoHorizontalOverflow(page);
      const signedIn = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/passkeys/login/verify" && response.request().method() === "POST");
      await page.getByRole("button", { name: "Sign in with a passkey", exact: true }).click();
      expect((await signedIn).ok()).toBe(true);
      await expect(page).toHaveURL(/\/home(?:[?#]|$)/);
      const session = await page.request.get(appUrl("/api/auth/session")); expect(session).toBeOK(); expect((await session.json()).data.user.id).toBe(owner.id);
      await page.goto(appUrl("/settings?tab=account#account"));
      await page.getByRole("button", { name: "Manage passkeys", exact: true }).click();
      await page.getByLabel("Current password", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Remove passkey Test device passkey", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Remove this passkey?", exact: true });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Keep passkey", exact: true }).click();
      expect(await prisma.userPasskey.count({ where: { userId: owner.id } })).toBe(1);
      await page.getByRole("button", { name: "Remove passkey Test device passkey", exact: true }).click();
      await dialog.getByRole("button", { name: "Remove passkey", exact: true }).click();
      await expect(page.getByText("No passkeys yet. Your password still works.")).toBeVisible();
      expect(await prisma.userPasskey.count({ where: { userId: owner.id } })).toBe(0);
      expect(errors).toEqual([]); expect(csp).toEqual([]);
    } finally {
      await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId }).catch(() => undefined);
      await context.close();
      if (ownerId) { await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: ownerId }, { targetUserId: ownerId }] } }); await prisma.analyticsEvent.deleteMany({ where: { userId: ownerId } }); await prisma.user.deleteMany({ where: { id: ownerId } }); }
      await prisma.$disconnect();
    }
  });
});
