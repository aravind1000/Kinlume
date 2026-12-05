import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { APP_ORIGIN, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";

const widths = [1440, 768, 390, 320];

async function theme(page: Page, value: "light" | "dark") {
  await page.evaluate((nextTheme) => {
    localStorage.setItem("nexus-theme", nextTheme);
    document.documentElement.dataset.theme = nextTheme;
  }, value);
}

async function checkLayout(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await expectNoHorizontalOverflow(page);
  await expectControlsWithinViewport(page.locator("body"));
  await expectNonOverlappingControls(page.locator("body"));
  await expectAccessibleSmoke(page);
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveCount(1);
  await expectTextContrast(title);
  expect(await title.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeLessThanOrEqual(32);
  await expect(page.getByRole("button", { name: /pause.*animation/i })).toHaveCount(0);
}

async function capture(page: Page, testInfo: TestInfo, name: string, width: number, color: string) {
  if ((width === 1440 && color === "light") || (width === 390 && color === "dark")) {
    await page.screenshot({ path: testInfo.outputPath(`${name}-${color}-${width}.png`), fullPage: true, animations: "disabled" });
  }
}

test.describe("compact signup journey", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite includes its own responsive viewport matrix.");
    await page.emulateMedia({ reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
  });

  test("account creation and recovery are compact across light, dark, desktop and mobile", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    await page.goto(appUrl("/signup"));
    for (const color of ["light", "dark"] as const) {
      await theme(page, color);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 1000 });
        for (const route of ["signup", "login", "forgot-password", "reset-password"]) {
          await page.goto(appUrl(`/${route}`));
          await expect(page.locator("html")).toHaveAttribute("data-theme", color);
          await checkLayout(page);
          const card = page.locator(".auth-card");
          expect((await card.boundingBox())!.width).toBeLessThanOrEqual(480);
          if (route === "signup") {
            await expect(page.getByRole("checkbox", { name: /at least 18/i })).not.toBeChecked();
            await expect(page.getByRole("checkbox", { name: /accept the current Terms/i })).not.toBeChecked();
          }
          await capture(page, testInfo, route, width, color);
        }
      }
    }
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("verification, legal consent and all six profile steps remain aligned and keyboard usable", async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Creates only owned signup fixtures in nexus_test.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Use the exact guarded test database");
    const { PrismaClient } = await import("@prisma/client");
    const { hash } = await import("bcryptjs");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! });
    const ids: string[] = [];
    const password = "SignupLayout123!";
    const marker = crypto.randomUUID();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, marker));
    await page.context().setExtraHTTPHeaders(headers);
    page.on("dialog", async (dialog) => {
      if (dialog.type() === "beforeunload") await dialog.accept();
      else await dialog.dismiss();
    });

    async function inspectAllSizes(name: string) {
      for (const color of ["light", "dark"] as const) {
        await theme(page, color);
        for (const width of widths) {
          await page.setViewportSize({ width, height: 1000 });
          await checkLayout(page);
          await capture(page, testInfo, name, width, color);
        }
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
      await theme(page, "light");
    }

    try {
      const passwordHash = await hash(password, 12);
      for (const stage of ["legal", "verification", "profile"] as const) {
        const member = await prisma.user.create({ data: {
          email: `signup-${stage}-${marker}@nexus.test`, passwordHash, referralCode: `SIGNUP-${stage}-${marker}`,
          ...(stage === "legal" ? {} : await currentLegalAcceptanceData(prisma)),
          emailVerifiedAt: stage === "profile" ? new Date() : null,
          profile: { create: { firstName: "Asha", lastName: "Rao" } }, preference: { create: {} },
        } });
        ids.push(member.id);
        const login = await page.request.post(appUrl("/api/auth/login"), { headers: { ...headers, origin: APP_ORIGIN }, data: { email: member.email, password } });
        expect(login).toBeOK();
        const token = login.headersArray().find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session="))?.value.match(/^nexus_session=([^;]+)/)?.[1];
        if (!token) throw new Error("Expected signup fixture session");
        await page.context().addCookies([{ name: "nexus_session", value: token, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]);
        if (stage !== "profile") {
          await page.goto(appUrl(stage === "legal" ? "/legal-acceptance" : "/verify-email"));
          expect((await page.request.delete(appUrl("/api/uploads"), { headers: { origin: APP_ORIGIN } })).status()).toBe(403);
          await inspectAllSizes(stage);
          if (stage === "legal") {
            await page.getByText("Account access and exit options", { exact: true }).click();
            await inspectAllSizes("legal-exit-options");
          }
          continue;
        }
        const removeAbsentPhoto = await page.request.delete(appUrl("/api/uploads"), { headers: { origin: APP_ORIGIN } });
        expect(removeAbsentPhoto).toBeOK();
        expect(await removeAbsentPhoto.json()).toMatchObject({ data: { removed: false } });
        await page.goto(appUrl("/onboarding"));
        await expect(page.getByLabel(/First name/)).toHaveValue("Asha");
        await expect(page.getByLabel(/Last name/)).toHaveValue("Rao");
        await inspectAllSizes("onboarding-identity");
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await expect(page.locator(".onboarding-card").getByRole("alert")).toBeVisible();
        await page.getByLabel(/City or region/).fill("Bengaluru, India");
        await page.getByLabel("Languages").fill("English, Hindi");
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page.getByLabel(/focused on right now/).fill("Build accessible products with thoughtful collaborators");
        await inspectAllSizes("onboarding-direction");
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page.getByLabel("Technical or craft skills").fill("TypeScript, product design");
        await inspectAllSizes("onboarding-skills");
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page.getByLabel(/What would you gladly offer/).fill("Code reviews, mentoring");
        await page.getByLabel(/What would move you forward/).fill("Customer research advice");
        await inspectAllSizes("onboarding-exchange");
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page.getByLabel("Interests and curiosity", { exact: true }).fill("Education, accessible design");
        await expect(page.getByLabel(/Default field visibility/)).toHaveValue("MATCHING_ONLY");
        await inspectAllSizes("onboarding-preferences");
        await page.getByLabel(/Default field visibility/).selectOption("PRIVATE");
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await expect(page.getByRole("button", { name: "Show me who I should meet" })).toBeEnabled();
        await inspectAllSizes("onboarding-review");
        await page.getByRole("button", { name: "Back", exact: true }).click();
        await expect(page.getByLabel(/Default field visibility/)).toHaveValue("PRIVATE");
        // Layout checks never finish onboarding or publish the entered profile.
        expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).onboardingCompleted).toBe(false);
      }
      expect(errors).toEqual([]);
      expect(csp).toEqual([]);
    } finally {
      if (!page.isClosed()) await page.goto("about:blank");
      if (ids.length) {
        await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ids } }, { targetUserId: { in: ids } }] } });
        await prisma.emailDelivery.deleteMany({ where: { userId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
      await prisma.$disconnect();
    }
  });
});
