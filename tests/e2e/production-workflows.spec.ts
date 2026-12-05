import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { appUrl, APP_ORIGIN } from "./support/nexus";
import { expectNoHorizontalOverflow } from "./support/accessibility";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { installCspRecorder } from "./support/csp";

test("profile, photo, billing, data export, password change and account deletion stay connected", async ({ page }, testInfo) => {
  test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1" || testInfo.project.name !== "chromium", "Uses an isolated disposable account.");
  test.setTimeout(90_000);
  page.setDefaultTimeout(15_000);
  const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
  if (!databaseUrl || !["/nexus_test", "/nexus_e2e"].includes(new URL(databaseUrl).pathname)) throw new Error("A disposable test database is required.");
  const { PrismaClient } = await import("@prisma/client");
  const { hash } = await import("bcryptjs");
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  const marker = crypto.randomUUID().slice(0, 8);
  const email = `production-journey-${marker}@nexus.test`;
  const password = "ProductionTest123!";
  const newPassword = "UpdatedProduction123!";
  let userId = "";
  const goal = `Launch regression ${marker}`;
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const cspViolations = await installCspRecorder(page);

  async function signIn(target: Page, secret: string) {
    await target.goto(appUrl("/login"));
    const response = await target.request.post(appUrl("/api/auth/login"), { data: { email, password: secret }, headers: { origin: APP_ORIGIN } });
    expect(response).toBeOK();
    const header = response.headersArray().find((item) => item.name.toLowerCase() === "set-cookie" && item.value.startsWith("nexus_session="));
    const token = header?.value.match(/^nexus_session=([^;]+)/)?.[1];
    expect(token).toBeTruthy();
    await target.context().addCookies([{ name: "nexus_session", value: token!, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: new URL(APP_ORIGIN).protocol === "https:" }]);
  }

  try {
    const legalAcceptance = await currentLegalAcceptanceData(prisma);
    const user = await prisma.user.create({ data: { email, passwordHash: await hash(password, 12), referralCode: `prod-${marker}`, emailVerifiedAt: new Date(), onboardingCompleted: true, ...legalAcceptance, profile: { create: { firstName: "QA", lastName: marker } }, preference: { create: {} }, notificationSetting: { create: {} } } });
    userId = user.id;
    await signIn(page, password);
    await page.goto(appUrl("/profile"));
    await page.getByRole("link", { name: "Edit profile", exact: true }).click();
    await expect(page).toHaveURL(/\/profile\/edit$/);
    await page.getByRole("textbox", { name: "Headline", exact: true }).fill("Founder building a reliable launch");
    await page.getByRole("tab", { name: "Focus", exact: true }).click();
    await page.getByRole("textbox", { name: "Currently learning", exact: true }).fill("Production operations");
    await page.getByRole("tab", { name: "Goals", exact: true }).click();
    await page.getByRole("button", { name: "Add goal", exact: true }).click();
    await page.getByRole("textbox", { name: "goals entry 1", exact: true }).fill(goal);
    await page.getByRole("combobox", { name: "goals 1 visibility", exact: true }).selectOption("PRIVATE");
    await page.getByRole("tab", { name: "Basics", exact: true }).click();
    const avatar = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#4263eb" } }).png().toBuffer();
    const uploadPromise = page.waitForResponse((response) => response.url().endsWith("/api/uploads") && response.request().method() === "POST");
    await page.getByLabel("Profile photo", { exact: true }).setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: avatar });
    const uploaded = await uploadPromise;
    expect(uploaded.status(), `Profile photo upload returned HTTP ${uploaded.status()}`).toBe(201);
    await expect(page.locator(".profile-photo-editor img")).toBeVisible();
    await expect.poll(() => page.locator(".profile-photo-editor img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const headerProfile = page.getByRole("banner").getByRole("link", { name: "View your profile", exact: true });
    const headerPhoto = headerProfile.locator("img");
    // A photo saves immediately, without navigating away or reloading the shell.
    await expect(headerPhoto).toBeVisible();
    await expect(headerPhoto).toHaveAttribute("src", (await page.locator(".profile-photo-editor img").getAttribute("src"))!);
    await expect.poll(() => headerPhoto.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(headerPhoto).toHaveCSS("object-fit", "cover");
    await expect(page.getByRole("banner")).toHaveCSS("height", "56px");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(headerPhoto).toBeVisible();
    await expect(page.getByRole("banner")).toHaveCSS("height", "56px");
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("header-photo-mobile.png") });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("profile-editor.png"), fullPage: true });
    await page.getByRole("button", { name: "Save profile", exact: true }).first().click();
    await expect(page).toHaveURL(/\/profile$/);
    await expect(page.getByText("Production operations", { exact: true })).toBeVisible();
    await expect(page.getByText(goal, { exact: true })).toBeVisible();
    await expect(page.locator(".profile-hero img")).toBeVisible();
    await expect.poll(() => page.locator(".profile-hero img").evaluate((image) => ({
      currentSrc: (image as HTMLImageElement).currentSrc,
      naturalWidth: (image as HTMLImageElement).naturalWidth,
    }))).toMatchObject({
      currentSrc: expect.stringContaining("/api/media/"),
      naturalWidth: expect.any(Number),
    });
    expect(await page.locator(".profile-hero img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

    await headerProfile.click();
    await expect(page).toHaveURL(/\/profile$/);
    await page.getByRole("link", { name: "Edit profile", exact: true }).click();
    await page.getByRole("button", { name: "Remove photo", exact: true }).click();
    await expect(page.locator(".profile-photo-editor img")).toHaveCount(0);
    await expect(headerPhoto).toHaveCount(0);
    await expect(headerProfile.getByRole("img")).toHaveText(`Q${marker[0]!.toUpperCase()}`);

    await page.goto(appUrl("/billing"));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("navigation", { name: "Billing sections", exact: true }).getByRole("link", { name: "Compare plans", exact: true }).click();
    await page.getByRole("button", { name: "Try Pro", exact: true }).click();
    await page.getByRole("dialog", { name: "Review Pro plan", exact: true }).getByRole("button", { name: "Activate demo plan", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Kinlume PRO", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("billing.png"), fullPage: true });
    expect((await page.request.get(appUrl("/api/billing"))).ok()).toBe(true);
    expect((await prisma.user.findUnique({ where: { id: userId } }))?.planCode).toBe("PRO");

    await page.goto(appUrl("/settings?tab=account#account"));
    await page.getByLabel("Current password", { exact: true }).fill(password);
    const download = page.waitForEvent("download");
    const exportResponse = page.waitForResponse((response) => response.url().endsWith("/api/me/export") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Download account data" }).click();
    const exported = await exportResponse;
    expect(exported.status(), `Account export returned HTTP ${exported.status()}`).toBe(200);
    expect((await download).suggestedFilename()).toBe("kinlume-account.json");
    await page.getByLabel("New password", { exact: true }).fill(newPassword);
    await page.getByLabel("Confirm new password", { exact: true }).fill(newPassword);
    await page.getByRole("button", { name: "Change password", exact: true }).click();
    await expect(page).toHaveURL(/\/login\?passwordChanged=1$/);
    expect(await prisma.session.count({ where: { userId } })).toBe(0);
    await signIn(page, newPassword);
    await page.goto(appUrl("/settings?tab=account#account"));
    await page.getByLabel("Current password", { exact: true }).fill(newPassword);
    await page.getByLabel("Type DELETE to confirm").fill("DELETE");
    await page.getByRole("button", { name: "Permanently delete account" }).click();
    await page.getByRole("dialog", { name: "Delete your account?", exact: true }).getByRole("button", { name: "Delete account permanently", exact: true }).click();
    await expect(page).toHaveURL(appUrl("/"));
    expect(await prisma.user.findUnique({ where: { id: userId } })).toBeNull();
    expect(await prisma.storageObject.count({ where: { ownerId: userId } })).toBe(0);
    expect(pageErrors).toEqual([]);
    expect(cspViolations).toEqual([]);
  } finally {
    if (userId) {
      // If a UI assertion failed, clean up only this fixture's local files.
      const { unlink } = await import("node:fs/promises");
      const path = await import("node:path");
      const objects = await prisma.storageObject.findMany({ where: { ownerId: userId, provider: "local" } });
      const root = path.resolve(".nexus-data/uploads");
      for (const object of objects) {
        const target = path.resolve(root, object.objectKey);
        if (target.startsWith(root + path.sep)) await unlink(target).catch(() => undefined);
      }
      await prisma.user.deleteMany({ where: { id: userId } });
    }
    await prisma.goal.deleteMany({ where: { name: goal } });
    await prisma.$disconnect();
  }
});
