import { expect, test, type Page, type Response, type TestInfo } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import type { NotificationPreferenceDto } from "../../src/server/services/notification-preference-service";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { APP_ORIGIN, apiData, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";

type Actor = { id: string; email: string; password: string };
type UserDto = { id: string; discoverable: boolean; discoveryMode: string; preference: Record<string, unknown>; profilePrivacy: { field: string; visibility: string }[] };
type PublicDto = { user: { id: string; profile: { city: string | null; country: string | null; bio: string | null }; viewer: { canRequest: boolean; connectionStatus: string } } };
const tabs = ["Discovery", "Privacy", "Communication", "Email", "Plan", "Account"];
const widths = [1440, 768, 390, 320];
const responseFor = (page: Page, path: string, method: string) => page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === method);
async function responseData<T>(response: Response): Promise<T> {
  expect(response.ok(), `Settings request returned HTTP ${response.status()}`).toBe(true); return (await response.json() as { data: T }).data;
}
async function appearance(page: Page, theme: "light" | "dark") {
  await selectApplicationTheme(page, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}
async function selectTab(page: Page, tab: string) {
  await page.locator(".settings-page").getByRole("link", { name: tab, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]tab=${tab === "Email" ? "notifications" : tab.toLowerCase()}(?:&|#|$)`));
  await expect(page.locator(".settings-page").getByRole("link", { name: tab, exact: true })).toHaveAttribute("aria-current", "page");
}
async function geometry(page: Page) {
  const root = page.locator(".settings-page"); await page.evaluate(() => window.scrollTo(0, 0)); await page.mouse.move(0, 0);
  await expect.poll(() => root.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBe(0);
  await expectNoHorizontalOverflow(page); await expectControlsWithinViewport(root); await expectNonOverlappingControls(root); await expectAccessibleSmoke(page);
}
async function fixture(prisma: PrismaClient, ownedIds: string[]): Promise<Actor[]> {
  const { hash } = await import("bcryptjs"); const marker = crypto.randomUUID().slice(0, 8); const password = "SettingsWorkspace123!";
  const passwordHash = await hash(password, 12); const legal = await currentLegalAcceptanceData(prisma); const actors: Actor[] = [];
  for (const role of ["Owner", "Visitor"]) {
    const owner = role === "Owner"; const email = `settings-workspace-${role.toLowerCase()}-${marker}@nexus.test`;
    const user = await prisma.user.create({ data: {
      email, passwordHash, referralCode: `SW-${role}-${marker}`, ...legal, status: "ACTIVE", emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), discoverable: true, discoveryMode: owner ? "HIDDEN" : "VISIBLE",
      profile: { create: { firstName: `Settings${role}${marker}`, lastName: "Member", headline: "Building accessible learning products", bio: "Private planning context", city: "Bengaluru", country: "India", timezone: "Asia/Kolkata", languages: ["English"] } },
      preference: { create: { defaultProfileVisibility: "PUBLIC", locationVisibility: "PUBLIC", messagingPermission: "CONNECTIONS", presenceVisibility: "NOBODY", anonymousIntroductions: false, defaultGoalVisibility: "MATCHING_ONLY", defaultNeedVisibility: "PRIVATE", defaultOfferVisibility: "CONNECTIONS_ONLY" } },
      profilePrivacy: { create: [{ field: "location", visibility: "PRIVATE" }, { field: "bio", visibility: "PRIVATE" }, { field: "name", visibility: "PUBLIC" }] }, notificationSetting: { create: {} },
    } }); ownedIds.push(user.id); actors.push({ id: user.id, email, password });
  }
  return actors;
}
async function login(page: Page, testInfo: TestInfo, actor: Actor) {
  page.setDefaultTimeout(12_000); page.setDefaultNavigationTimeout(20_000);
  const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, actor.email), APP_ORIGIN); await page.context().setExtraHTTPHeaders(headers); await page.goto(appUrl("/login"));
  const response = await page.request.post(appUrl("/api/auth/login"), { data: { email: actor.email, password: actor.password }, headers: { origin: APP_ORIGIN, ...headers } }); expect(response).toBeOK();
  const header = response.headersArray().find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session=")); const token = header?.value.match(/^nexus_session=([^;]+)/)?.[1];
  if (!token) throw new Error("Settings fixture login did not issue a session");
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
async function diagnose(page: Page, testInfo: TestInfo, stage: string, error: unknown) {
  await testInfo.attach("settings-workspace-failure", { body: JSON.stringify({ stage, error: error instanceof Error ? error.stack ?? error.message : String(error) }, null, 2), contentType: "application/json" });
  if (!page.isClosed()) await page.screenshot({ path: testInfo.outputPath("settings-workspace-failure.png"), timeout: 3_000 });
}
async function save(page: Page, expected: unknown) {
  const pending = responseFor(page, "/api/me", "PATCH"); await page.getByRole("button", { name: "Save changes", exact: true }).click(); const response = await pending;
  expect(response.request().postDataJSON()).toEqual(expected); const user = (await responseData<{ user: UserDto }>(response)).user;
  await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled(); return user;
}

test.describe("compact Settings workspace", () => {
  test.beforeEach(({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Explicit responsive coverage runs once in Chromium.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Settings tests require an opted-in disposable database."); assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Settings tests require exactly the guarded nexus_test database");
    page.setDefaultTimeout(12_000); page.setDefaultNavigationTimeout(20_000);
  });

  test("six deep-link panes stay compact, readable and keyboard accessible across screen sizes and themes", async ({ page }, testInfo) => {
    test.setTimeout(240_000); const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const ownedIds: string[] = [];
    const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message)); const csp = await installCspRecorder(page); let failed = false; let stage = "Create isolated Settings member";
    try {
      const [owner] = await fixture(prisma, ownedIds); await login(page, testInfo, owner!); await page.goto(appUrl("/settings?tab=privacy#privacy"));
      await expect(page.getByRole("heading", { level: 1, name: "Settings & privacy.", exact: true })).toBeVisible(); await expect(page.getByRole("combobox", { name: "Location visibility", exact: true })).toHaveValue("PRIVATE");
      for (const theme of ["light", "dark"] as const) {
        await appearance(page, theme);
        for (const width of widths) {
          await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          for (const tab of tabs) {
            stage = `${tab} pane, ${theme}, ${width}px`; await selectTab(page, tab); await geometry(page);
            await expectTextContrast(page.locator(".settings-page h1")); await expectTextContrast(page.locator(".settings-page").getByRole("link", { name: tab, exact: true }));
            if (tab === "Email") await expect(page.getByRole("button", { name: "Save email preferences", exact: true })).toBeVisible();
            if (tab === "Account") await expect(page.getByRole("button", { name: "Change password", exact: true })).toBeVisible();
            await page.screenshot({ path: testInfo.outputPath(`settings-${tab.toLowerCase()}-${theme}-${width}.png`) });
          }
          // The real primary action is tested while enabled, not only an inert mock.
          await selectTab(page, "Communication"); await page.getByRole("checkbox", { name: "Anonymous introductions", exact: true }).check();
          await expect(page.getByRole("button", { name: "Save changes", exact: true })).toBeEnabled(); await expectTextContrast(page.getByRole("button", { name: "Save changes", exact: true }));
          await page.getByRole("button", { name: "Discard changes", exact: true }).click(); await expect(page.getByRole("checkbox", { name: "Anonymous introductions", exact: true })).not.toBeChecked();
        }
      }
      stage = "Keyboard navigation and reduced motion"; await selectTab(page, "Discovery");
      await page.locator(".settings-page").getByRole("link", { name: "Privacy", exact: true }).focus(); await page.keyboard.press("Enter");
      await expect(page.getByRole("combobox", { name: "Location visibility", exact: true })).toBeVisible();
      await page.emulateMedia({ reducedMotion: "reduce" }); await selectTab(page, "Communication"); await geometry(page);
      expect(await page.locator(".settings-page").evaluate((element) => element.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"))).toBe(false);
      expect(errors).toEqual([]); expect(csp).toEqual([]);
    } catch (error) { failed = true; await diagnose(page, testInfo, stage, error).catch(() => undefined); throw error; }
    finally { await Promise.allSettled([page.close()]); try { await cleanup(prisma, ownedIds); } catch (error) { if (!failed) throw error; } }
  });

  test("actual privacy, requests, presence and email choices persist without broadening unrelated settings", async ({ page, browser }, testInfo) => {
    test.setTimeout(180_000); const { PrismaClient } = await import("@prisma/client"); const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! }); const ownedIds: string[] = [];
    const visitorContext = await browser.newContext(); const visitorPage = await visitorContext.newPage(); const errors: string[] = [];
    for (const target of [page, visitorPage]) target.on("pageerror", (error) => errors.push(error.message)); const csp = await installCspRecorder(page); let failed = false; let stage = "Create isolated actors";
    try {
      const [owner, visitor] = await fixture(prisma, ownedIds); await login(page, testInfo, owner!); await login(visitorPage, testInfo, visitor!);
      await page.goto(appUrl("/settings?tab=communication#communication")); await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByRole("combobox", { name: "Connection requests", exact: true })).toHaveValue("CONNECTIONS");
      stage = "Save only an anonymous-introduction change"; await page.getByRole("checkbox", { name: "Anonymous introductions", exact: true }).check();
      await page.locator(".settings-page").getByRole("link", { name: "View profile", exact: true }).click();
      const rootLeaveDialog = page.getByRole("dialog", { name: "Leave without saving?", exact: true });
      await expect(rootLeaveDialog).toBeVisible(); await expect(page).toHaveURL(/[?&]tab=communication(?:&|#|$)/);
      await rootLeaveDialog.getByRole("button", { name: "Keep editing", exact: true }).click();
      await expect(rootLeaveDialog).toHaveCount(0); await expect(page.getByRole("checkbox", { name: "Anonymous introductions", exact: true })).toBeChecked();
      const initialSave = await save(page, { preferences: { anonymousIntroductions: true } });
      expect(initialSave).toMatchObject({ id: owner!.id, discoverable: true, discoveryMode: "HIDDEN", preference: { messagingPermission: "CONNECTIONS", anonymousIntroductions: true, locationVisibility: "PUBLIC" } });
      expect(initialSave.profilePrivacy).toContainEqual(expect.objectContaining({ field: "location", visibility: "PRIVATE" }));
      await page.reload(); await expect(page.getByRole("checkbox", { name: "Anonymous introductions", exact: true })).toBeChecked();
      await expect(page.getByRole("combobox", { name: "Connection requests", exact: true })).toHaveValue("CONNECTIONS");
      stage = "Save graph defaults without exposing location"; await selectTab(page, "Privacy");
      await expect(page.getByRole("combobox", { name: "Location visibility", exact: true })).toHaveValue("PRIVATE");
      await page.getByRole("combobox", { name: "New goal visibility", exact: true }).selectOption("PUBLIC");
      await page.getByRole("combobox", { name: "New need visibility", exact: true }).selectOption("CONNECTIONS_ONLY");
      await page.getByRole("combobox", { name: "New offer visibility", exact: true }).selectOption("PRIVATE");
      await save(page, { preferences: { defaultGoalVisibility: "PUBLIC", defaultNeedVisibility: "CONNECTIONS_ONLY", defaultOfferVisibility: "PRIVATE" } });
      stage = "Verify the profile editor consumes saved graph defaults";
      await page.goto(appUrl("/profile/edit")); await page.getByRole("tab", { name: "Goals", exact: true }).click();
      await page.getByRole("button", { name: "Add goal", exact: true }).click(); await expect(page.getByRole("combobox", { name: "goals 1 visibility", exact: true })).toHaveValue("PUBLIC");
      await page.getByRole("tab", { name: "Needs & offers", exact: true }).click();
      await page.getByRole("button", { name: "Add need", exact: true }).click(); await expect(page.getByRole("combobox", { name: "needs 1 visibility", exact: true })).toHaveValue("CONNECTIONS_ONLY");
      await page.getByRole("button", { name: "Add offer", exact: true }).click(); await expect(page.getByRole("combobox", { name: "offers 1 visibility", exact: true })).toHaveValue("PRIVATE");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.getByRole("dialog", { name: "Discard profile changes?", exact: true }).getByRole("button", { name: "Discard changes", exact: true }).click();
      await expect(page).toHaveURL(/\/profile$/); await page.goto(appUrl("/settings?tab=discovery#discovery"));
      stage = "Explicit discovery state controls profile access"; expect((await visitorPage.request.get(appUrl(`/api/profile/${owner!.id}`))).status()).toBe(404);
      await selectTab(page, "Discovery"); await expect(page.getByRole("combobox", { name: "Discovery mode", exact: true })).toHaveValue("HIDDEN");
      await page.getByRole("combobox", { name: "Discovery mode", exact: true }).selectOption("VISIBLE"); await save(page, { discoveryMode: "VISIBLE" });
      let projected = await apiData<PublicDto>(await visitorPage.request.get(appUrl(`/api/profile/${owner!.id}`)));
      expect(projected.user.profile).toMatchObject({ city: null, country: null, bio: null }); expect(projected.user.viewer.canRequest).toBe(false);
      stage = "Real presence and request settings"; await selectTab(page, "Communication");
      await page.getByRole("combobox", { name: "Connection requests", exact: true }).selectOption("NOBODY");
      await page.getByRole("combobox", { name: "Online status visibility", exact: true }).selectOption("EVERYONE");
      await save(page, { preferences: { messagingPermission: "NOBODY", presenceVisibility: "EVERYONE" } });
      expect(await page.request.post(appUrl("/api/presence"), { data: {}, headers: { origin: APP_ORIGIN } })).toBeOK();
      expect(await apiData<{ onlineUserIds: string[] }>(await visitorPage.request.get(appUrl(`/api/presence?userId=${owner!.id}`)))).toEqual({ onlineUserIds: [owner!.id] });
      const connectionInput = { receiverId: owner!.id, relationshipType: "COLLABORATION", reason: "Explore accessible learning products together" };
      expect((await visitorPage.request.post(appUrl("/api/connections"), { data: connectionInput, headers: { origin: APP_ORIGIN } })).status()).toBe(404);
      await page.getByRole("combobox", { name: "Connection requests", exact: true }).selectOption("REQUESTS");
      await page.getByRole("combobox", { name: "Online status visibility", exact: true }).selectOption("NOBODY");
      await save(page, { preferences: { messagingPermission: "REQUESTS", presenceVisibility: "NOBODY" } });
      expect(await apiData<{ onlineUserIds: string[] }>(await visitorPage.request.get(appUrl(`/api/presence?userId=${owner!.id}`)))).toEqual({ onlineUserIds: [] });
      projected = await apiData<PublicDto>(await visitorPage.request.get(appUrl(`/api/profile/${owner!.id}`))); expect(projected.user.viewer.canRequest).toBe(true);
      const connection = await apiData<{ request: { id: string; status: string } }>(await visitorPage.request.post(appUrl("/api/connections"), { data: connectionInput, headers: { origin: APP_ORIGIN } }));
      expect(connection.request.status).toBe("PENDING"); expect(await prisma.connectionRequest.findUnique({ where: { id: connection.request.id } })).toMatchObject({ senderId: visitor!.id, receiverId: owner!.id, status: "PENDING" });
      stage = "Publish location only with the explicit location control"; await selectTab(page, "Privacy");
      await page.getByRole("combobox", { name: "Location visibility", exact: true }).selectOption("PUBLIC");
      await save(page, { preferences: { locationVisibility: "PUBLIC" }, fieldPrivacy: { location: "PUBLIC" } });
      expect((await apiData<PublicDto>(await visitorPage.request.get(appUrl(`/api/profile/${owner!.id}`)))).user.profile).toMatchObject({ city: "Bengaluru", country: "India", bio: null });
      stage = "Persist real revision-controlled email preferences"; await selectTab(page, "Email");
      await page.getByRole("checkbox", { name: "Pause all optional email", exact: true }).check();
      await page.getByRole("combobox", { name: "Circles email frequency", exact: true }).selectOption("DAILY");
      await page.getByRole("combobox", { name: "Messages email frequency", exact: true }).selectOption("OFF");
      await page.getByLabel("Quiet hours start", { exact: true }).fill("22:15"); await page.getByLabel("Quiet hours end", { exact: true }).fill("07:30");
      await expect(page.getByRole("combobox", { name: "Security email frequency", exact: true })).toBeDisabled(); await expect(page.getByRole("combobox", { name: "Legal email frequency", exact: true })).toBeDisabled();
      const emailResponse = responseFor(page, "/api/notification-settings", "PATCH"); await page.getByRole("button", { name: "Save email preferences", exact: true }).click();
      const email = (await responseData<{ settings: NotificationPreferenceDto }>(await emailResponse)).settings;
      expect(email).toMatchObject({ globalEmailUnsubscribed: true, quietHoursStartMinute: 1335, quietHoursEndMinute: 450, timezone: "Asia/Kolkata" });
      expect(email.categories).toContainEqual({ category: "CIRCLES", mode: "DAILY", locked: false });
      await page.reload(); await expect(page.getByRole("checkbox", { name: "Pause all optional email", exact: true })).toBeChecked(); await expect(page.getByRole("combobox", { name: "Messages email frequency", exact: true })).toHaveValue("OFF");
      await expect(page.getByLabel("Quiet hours start", { exact: true })).toHaveValue("22:15");
      await page.getByRole("button", { name: "Clear quiet hours", exact: true }).click(); await expect(page.getByLabel("Quiet hours start", { exact: true })).toHaveValue("");
      stage = "Preserve unsaved email choices across tabs and guarded navigation";
      await selectTab(page, "Plan"); await page.locator(".settings-page").locator('a[href="/billing"]').first().click();
      const emailLeaveDialog = page.getByRole("dialog", { name: "Leave without saving?", exact: true });
      await expect(emailLeaveDialog).toBeVisible(); await expect(page).toHaveURL(/[?&]tab=plan(?:&|#|$)/);
      await emailLeaveDialog.getByRole("button", { name: "Keep editing", exact: true }).click(); await expect(emailLeaveDialog).toHaveCount(0);
      await selectTab(page, "Email"); await expect(page.getByLabel("Quiet hours start", { exact: true })).toHaveValue("");
      await expect(page.getByLabel("Quiet hours end", { exact: true })).toHaveValue("");
      await expect(page.getByRole("combobox", { name: "Circles email frequency", exact: true })).toHaveValue("DAILY");
      await page.getByRole("button", { name: "Reset email changes", exact: true }).click(); await expect(page.getByLabel("Quiet hours start", { exact: true })).toHaveValue("22:15");
      expect((await apiData<{ settings: NotificationPreferenceDto }>(await page.request.get(appUrl("/api/notification-settings")))).settings).toEqual(email);
      stage = "Account theme, secret clearing and billing navigation"; await selectTab(page, "Account"); await expect(page.locator(".settings-page").getByText(owner!.email, { exact: true })).toBeVisible();
      await page.getByRole("combobox", { name: "Color theme", exact: true }).selectOption("dark"); await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await page.getByLabel("Current password", { exact: true }).fill(owner!.password); await selectTab(page, "Privacy"); await selectTab(page, "Account");
      await expect(page.getByLabel("Current password", { exact: true })).toHaveValue("");
      await selectTab(page, "Plan"); const billing = page.locator(".settings-page").locator('a[href="/billing"]').first(); await expect(billing).toBeVisible(); await billing.click();
      await expect(page).toHaveURL(/\/billing$/); await expect(page.getByRole("heading", { level: 1 })).toBeVisible(); expect(await page.request.get(appUrl("/api/billing"))).toBeOK();
      expect(errors).toEqual([]); expect(csp).toEqual([]);
    } catch (error) { failed = true; await diagnose(page, testInfo, stage, error).catch(() => undefined); throw error; }
    finally { await Promise.allSettled([page.close(), visitorContext.close()]); try { await cleanup(prisma, ownedIds); } catch (error) { if (!failed) throw error; } }
  });
});
