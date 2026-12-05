import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { APP_ORIGIN, apiData, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";

type Actor = { id: string; email: string; password: string };
type Overview = {
  provider: string;
  planCode: string;
  limits: Record<string, number | null>;
  subscriptions: { id: string; billingStatus: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string }[];
  usageRecords: { type: string; quantity: number; windowEnd: string }[];
};
const panes = [{ label: "Overview", key: "overview" }, { label: "Compare plans", key: "compare" }, { label: "Usage", key: "usage" }, { label: "Subscription", key: "subscription" }];
const widths = [1440, 768, 390, 320];

async function fixture(prisma: PrismaClient, ownedIds: string[]): Promise<Actor> {
  const { hash } = await import("bcryptjs"); const marker = crypto.randomUUID().slice(0, 8); const password = "BillingWorkspace123!";
  const email = `billing-workspace-${marker}@nexus.test`; const legal = await currentLegalAcceptanceData(prisma);
  const now = new Date(); const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const user = await prisma.user.create({ data: {
    email, passwordHash: await hash(password, 12), referralCode: `BW-${marker}`, ...legal, status: "ACTIVE", emailVerifiedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
    profile: { create: { firstName: "Billing", lastName: marker, headline: "Building useful professional relationships", timezone: "Asia/Kolkata", languages: ["English"] } },
    preference: { create: {} }, notificationSetting: { create: {} }, usageRecords: { create: [
      { type: "DAILY_DISCOVERY", quantity: 2, windowStart: day, windowEnd: new Date(day.getTime() + 86_400_000) },
      { type: "AI_QUERY", quantity: 3, windowStart: month, windowEnd: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) },
    ] },
  } }); ownedIds.push(user.id); return { id: user.id, email, password };
}
async function login(page: Page, testInfo: TestInfo, actor: Actor) {
  const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, actor.email), APP_ORIGIN); await page.context().setExtraHTTPHeaders(headers); await page.goto(appUrl("/login"));
  const response = await page.request.post(appUrl("/api/auth/login"), { data: { email: actor.email, password: actor.password }, headers: { origin: APP_ORIGIN, ...headers } }); expect(response).toBeOK();
  const header = response.headersArray().find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session=")); const token = header?.value.match(/^nexus_session=([^;]+)/)?.[1];
  if (!token) throw new Error("Billing fixture login did not issue a session");
  await page.context().addCookies([{ name: "nexus_session", value: token, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]); expect(await page.request.get(appUrl("/api/auth/session"))).toBeOK();
}
async function cleanup(prisma: PrismaClient, ownedIds: string[]) {
  try {
    if (!ownedIds.length) return;
    await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: ownedIds } }, { targetUserId: { in: ownedIds } }] } });
    await prisma.analyticsEvent.deleteMany({ where: { userId: { in: ownedIds } } }); await prisma.aIRequest.deleteMany({ where: { userId: { in: ownedIds } } });
    await prisma.user.deleteMany({ where: { id: { in: ownedIds } } });
  } finally { await prisma.$disconnect(); }
}
async function selectPane(page: Page, label: string) {
  const pane = panes.find((item) => item.label === label); if (!pane) throw new Error(`Unknown billing pane ${label}`);
  const link = page.getByRole("navigation", { name: "Billing sections", exact: true }).getByRole("link", { name: label, exact: true }); await link.click();
  await expect(page).toHaveURL(new RegExp(`[?&]tab=${pane.key}(?:&|#|$)`)); await expect(link).toHaveAttribute("aria-current", "page");
}
async function appearance(page: Page, theme: "light" | "dark") {
  await selectApplicationTheme(page, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}
async function geometry(page: Page) {
  const root = page.locator(".billing-page"); await page.evaluate(() => window.scrollTo(0, 0)); await page.mouse.move(0, 0);
  await expect.poll(() => root.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBe(0);
  await expectNoHorizontalOverflow(page); await expectControlsWithinViewport(root); await expectNonOverlappingControls(root); await expectAccessibleSmoke(page);
}
async function diagnose(page: Page, testInfo: TestInfo, stage: string, error: unknown) {
  await testInfo.attach("billing-workspace-failure", { body: JSON.stringify({ stage, error: error instanceof Error ? error.stack ?? error.message : String(error) }, null, 2), contentType: "application/json" });
  if (!page.isClosed()) await page.screenshot({ path: testInfo.outputPath("billing-workspace-failure.png"), timeout: 3_000 });
}

test.describe("compact Plans and billing workspace", () => {
  test.beforeEach(({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Explicit responsive coverage runs once in Chromium.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Billing tests require an opted-in disposable database."); assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Billing tests require exactly the guarded nexus_test database");
    if (process.env.PAYMENT_PROVIDER !== "mock") throw new Error("Billing browser mutations must never create real charges");
    page.setDefaultTimeout(12_000); page.setDefaultNavigationTimeout(20_000);
  });

  test("four deep-link panes stay compact and accessible at all screen sizes and themes", async ({ page }, testInfo) => {
    test.setTimeout(180_000); const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const ownedIds: string[] = [];
    const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message)); const csp = await installCspRecorder(page); let failed = false; let stage = "Create isolated billing actor";
    try {
      const owner = await fixture(prisma, ownedIds); await login(page, testInfo, owner); await page.goto(appUrl("/billing?tab=usage"));
      await expect(page.getByRole("heading", { level: 1, name: "Plans & billing.", exact: true })).toBeVisible();
      await expect(page.getByRole("progressbar", { name: "Daily discoveries used", exact: true })).toHaveAttribute("value", "2");
      for (const theme of ["light", "dark"] as const) {
        await appearance(page, theme);
        for (const width of widths) {
          await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          for (const pane of panes) {
            stage = `${pane.label} pane, ${theme}, ${width}px`; await selectPane(page, pane.label); await geometry(page);
            await expectTextContrast(page.locator(".billing-page h1")); await expectTextContrast(page.getByRole("navigation", { name: "Billing sections", exact: true }).getByRole("link", { name: pane.label, exact: true }));
            if (pane.key === "compare") {
              const pro = page.getByRole("button", { name: "Try Pro", exact: true }); await expect(pro).toBeEnabled(); await expectTextContrast(pro);
              const allowances = page.locator(".billing-page summary").filter({ hasText: "View Pro allowances" }); await allowances.click(); await geometry(page);
              await expect(allowances.locator("..")).toHaveAttribute("open", ""); await allowances.click();
              await pro.click(); const review = page.getByRole("dialog", { name: "Review Pro plan", exact: true }); await expect(review).toBeVisible();
              // Inspect the settled modal, not a partially transparent entrance frame.
              await expect.poll(() => review.evaluate((element) => [element, element.parentElement].some((node) => node?.getAnimations().some((animation) => animation.playState === "running")))).toBe(false);
              await expect(review.locator("..")).toHaveCSS("opacity", "1");
              await expectNoHorizontalOverflow(page); await expectControlsWithinViewport(review); await expectNonOverlappingControls(review); await expectAccessibleSmoke(page);
              await expectTextContrast(review.getByRole("button", { name: "Activate test plan", exact: true }));
              if (width === 320 || width === 1440) await page.screenshot({ path: testInfo.outputPath(`billing-review-${theme}-${width}.png`) });
              await review.getByRole("button", { name: "Not now", exact: true }).click(); await expect(review).toHaveCount(0);
            }
            await page.screenshot({ path: testInfo.outputPath(`billing-${pane.key}-${theme}-${width}.png`), fullPage: width >= 768 });
          }
        }
      }
      stage = "Keyboard and reduced motion"; await page.getByRole("navigation", { name: "Billing sections", exact: true }).getByRole("link", { name: "Compare plans", exact: true }).focus(); await page.keyboard.press("Enter");
      await expect(page.getByRole("button", { name: "Try Pro", exact: true })).toBeVisible();
      await page.emulateMedia({ reducedMotion: "reduce" }); await selectPane(page, "Usage"); await geometry(page);
      expect(await page.locator(".billing-page").evaluate((element) => element.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"))).toBe(false);
      expect(errors).toEqual([]); expect(csp).toEqual([]);
    } catch (error) { failed = true; await diagnose(page, testInfo, stage, error).catch(() => undefined); throw error; }
    finally { await Promise.allSettled([page.close()]); try { await cleanup(prisma, ownedIds); } catch (error) { if (!failed) throw error; } }
  });

  for (const plan of [{ code: "PRO", name: "Pro", price: "₹299.00", discoveries: 20, ai: 200 }, { code: "BUSINESS", name: "Business", price: "₹2,499.00", discoveries: null, ai: null }] as const) test(`${plan.name} mock upgrade, usage and cancellation persist and the return URL cannot grant a plan`, async ({ page }, testInfo) => {
    test.setTimeout(120_000); const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const ownedIds: string[] = [];
    const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message)); const csp = await installCspRecorder(page); let failed = false; let stage = "Create isolated billing actor";
    try {
      const owner = await fixture(prisma, ownedIds); await login(page, testInfo, owner); await page.setViewportSize({ width: 390, height: 844 });
      stage = "Return URL cannot activate a paid entitlement"; await page.goto(appUrl("/billing?billing=success"));
      await expect(page.getByRole("heading", { name: "Kinlume FREE", exact: true })).toBeVisible();
      expect((await prisma.user.findUnique({ where: { id: owner.id } }))?.planCode).toBe("FREE");
      stage = "Persist actual mock upgrade"; await selectPane(page, "Compare plans");
      await page.getByRole("combobox", { name: "Pricing region", exact: true }).selectOption("INR");
      for (const [name, amount] of [["Pro", "₹299.00"], ["Elite", "₹799.00"], ["Business", "₹2,499.00"]] as const) {
        const card = page.getByRole("heading", { level: 3, name, exact: true }).locator("xpath=ancestor::article");
        await expect(card).toContainText(amount); await expect(card).toContainText("INR / month");
      }
      const checkoutPromise = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/billing/checkout" && response.request().method() === "POST");
      await page.getByRole("button", { name: `Try ${plan.name}`, exact: true }).click();
      const review = page.getByRole("dialog", { name: `Review ${plan.name} plan`, exact: true }); await expect(review).toBeVisible();
      await expect(review).toContainText(plan.price); await expect(review).toContainText("INR per month");
      await expect(review).toContainText("no money is charged");
      if (plan.code === "BUSINESS") await expect(review).toContainText("Business covers one account");
      expect((await prisma.user.findUnique({ where: { id: owner.id } }))?.planCode).toBe("FREE");
      await review.getByRole("button", { name: "Activate test plan", exact: true }).click();
      const checkout = await checkoutPromise; expect(checkout.ok(), `Checkout returned HTTP ${checkout.status()}`).toBe(true); expect(checkout.request().postDataJSON()).toEqual({ planCode: plan.code });
      await expect(page.getByRole("heading", { name: `Kinlume ${plan.code}`, exact: true })).toBeVisible(); await expect(page.getByText("Test mode — no payment is collected.", { exact: true })).toBeVisible();
      expect((await prisma.user.findUnique({ where: { id: owner.id } }))?.planCode).toBe(plan.code);
      let overview = await apiData<Overview>(await page.request.get(appUrl("/api/billing"))); expect(overview).toMatchObject({ provider: "mock", planCode: plan.code, limits: { DAILY_DISCOVERY: plan.discoveries, AI_QUERY: plan.ai } });
      expect(overview.usageRecords).toContainEqual(expect.objectContaining({ type: "DAILY_DISCOVERY", quantity: 2 }));
      const subscription = overview.subscriptions.find((item) => item.billingStatus === "ACTIVE"); expect(subscription).toBeDefined(); expect(subscription?.cancelAtPeriodEnd).toBe(false);
      await selectPane(page, "Usage");
      if (plan.discoveries !== null) {
        await expect(page.getByRole("progressbar", { name: "Daily discoveries used", exact: true })).toHaveAttribute("value", "2");
        await expect(page.getByRole("progressbar", { name: "Daily discoveries used", exact: true })).toHaveAttribute("max", String(plan.discoveries));
      } else {
        await expect(page.getByRole("progressbar", { name: "Daily discoveries used", exact: true })).toHaveCount(0);
        await expect(page.locator('[data-feature="DAILY_DISCOVERY"]')).toContainText("Unlimited allowance");
        await expect(page.locator('[data-feature="DAILY_DISCOVERY"]')).toContainText("2");
      }
      stage = "Cancel confirmation is reversible and keyboard accessible"; await selectPane(page, "Subscription");
      await page.getByRole("button", { name: "Cancel renewal", exact: true }).click(); const dialog = page.getByRole("dialog", { name: "Cancel renewal?", exact: true }); await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0); expect((await prisma.subscription.findUnique({ where: { id: subscription!.id } }))?.cancelAtPeriodEnd).toBe(false);
      await page.getByRole("button", { name: "Cancel renewal", exact: true }).click(); await expect(dialog).toBeVisible();
      await expectTextContrast(dialog.getByRole("button", { name: "Cancel renewal", exact: true }));
      const cancelPromise = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/billing/cancel" && response.request().method() === "POST");
      await dialog.getByRole("button", { name: "Cancel renewal", exact: true }).click(); const cancellation = await cancelPromise; expect(cancellation.ok(), `Cancellation returned HTTP ${cancellation.status()}`).toBe(true); await expect(dialog).toHaveCount(0);
      await expect(page.getByText("Renewal cancelled", { exact: true })).toBeVisible();
      overview = await apiData<Overview>(await page.request.get(appUrl("/api/billing"))); expect(overview.planCode).toBe(plan.code); expect(overview.subscriptions).toContainEqual(expect.objectContaining({ id: subscription!.id, cancelAtPeriodEnd: true, currentPeriodEnd: subscription!.currentPeriodEnd }));
      expect(await prisma.subscription.findUnique({ where: { id: subscription!.id } })).toMatchObject({ cancelAtPeriodEnd: true, billingStatus: "ACTIVE" });
      stage = "State survives reload and returns to Settings"; await page.reload(); await expect(page.getByText("Renewal cancelled", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Cancel renewal", exact: true })).toHaveCount(0); await geometry(page);
      await page.locator(".billing-page").getByRole("link", { name: "Back to settings", exact: true }).click(); await expect(page).toHaveURL(/\/settings\?tab=plan#plan$/);
      expect(errors).toEqual([]); expect(csp).toEqual([]);
    } catch (error) { failed = true; await diagnose(page, testInfo, stage, error).catch(() => undefined); throw error; }
    finally { await Promise.allSettled([page.close()]); try { await cleanup(prisma, ownedIds); } catch (error) { if (!failed) throw error; } }
  });
});
