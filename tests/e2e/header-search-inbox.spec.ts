import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import type { NotificationType, PrismaClient } from "@prisma/client";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { APP_ORIGIN, appUrl, isolatedClientIp, trustedBrowserHeaders } from "./support/nexus";

type Actor = { id: string; email: string; password: string; name: string };
type Owned = { users: string[]; projects: string[] };

async function createActor(prisma: PrismaClient, owned: Owned, firstName: string, lastName: string): Promise<Actor> {
  const { hash } = await import("bcryptjs");
  const marker = crypto.randomUUID().slice(0, 8);
  const password = "SearchInboxWorkspace123!";
  const user = await prisma.user.create({ data: {
    email: `search-inbox-${marker}@nexus.test`, passwordHash: await hash(password, 12), referralCode: `SI-${marker}`,
    ...await currentLegalAcceptanceData(prisma), status: "ACTIVE", emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(),
    profile: { create: { firstName, lastName, headline: "Building useful, accessible products through engineering and design", city: "Bengaluru", country: "India", timezone: "Asia/Kolkata", languages: ["English"] } },
    preference: { create: { defaultProfileVisibility: "PUBLIC", locationVisibility: "PUBLIC", messagingPermission: "REQUESTS" } }, notificationSetting: { create: {} },
  } });
  owned.users.push(user.id);
  return { id: user.id, email: user.email, password, name: `${firstName} ${lastName}` };
}

async function fixtures(prisma: PrismaClient, owned: Owned) {
  const token = `Harbor${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const owner = await createActor(prisma, owned, "Navigator", token);
  const engineer = await createActor(prisma, owned, token, "Engineer");
  const designer = await createActor(prisma, owned, token, "Designer");
  const project = await prisma.project.create({ data: { creatorId: engineer.id, title: `${token} accessible education`, slug: `${token.toLowerCase()}-education`, description: "A public collaboration combining inclusive product design with reliable engineering.", visibility: "PUBLIC" } });
  owned.projects.push(project.id);
  const privateProject = await prisma.project.create({ data: { creatorId: designer.id, title: `${token} confidential research`, slug: `${token.toLowerCase()}-private`, description: "This private project must never appear in search.", visibility: "PRIVATE" } });
  owned.projects.push(privateProject.id);
  const types: NotificationType[] = ["SYSTEM", "OPPORTUNITY_MATCH", "CONNECTION_REQUEST"];
  const notifications = Array.from({ length: 32 }, (_, index) => ({
    id: crypto.randomUUID(), userId: owner.id, actorId: engineer.id, type: types[index % types.length]!,
    title: `${token} update ${String(index + 1).padStart(2, "0")}`,
    body: "A useful update from your network. Review the context and choose your next step.",
    actionUrl: index === 1 ? "/search" : null,
    createdAt: new Date(Date.now() - index * 60_000),
  }));
  await prisma.notification.createMany({ data: notifications });
  const peerNotification = await prisma.notification.create({ data: { userId: engineer.id, type: "SYSTEM", title: "Another member's private update", body: "Mark-all must not modify this notification." } });
  return { token, owner, engineer, designer, project, privateProject, notifications, peerNotification };
}

async function login(page: Page, testInfo: TestInfo, member: Actor) {
  const headers = trustedBrowserHeaders(isolatedClientIp(testInfo, member.email), APP_ORIGIN);
  await page.context().setExtraHTTPHeaders(headers);
  await page.goto(appUrl("/login"));
  const response = await page.request.post(appUrl("/api/auth/login"), { data: { email: member.email, password: member.password }, headers: { origin: APP_ORIGIN, ...headers } });
  expect(response).toBeOK();
  const token = response.headersArray().find(({ name, value }) => name.toLowerCase() === "set-cookie" && value.startsWith("nexus_session="))?.value.match(/^nexus_session=([^;]+)/)?.[1];
  if (!token) throw new Error("Search fixture login did not issue a session");
  await page.context().addCookies([{ name: "nexus_session", value: token, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]);
}

async function cleanup(prisma: PrismaClient, owned: Owned) {
  try {
    if (owned.projects.length) await prisma.project.deleteMany({ where: { id: { in: owned.projects } } });
    if (owned.users.length) {
      await prisma.auditLog.deleteMany({ where: { OR: [{ actorId: { in: owned.users } }, { targetUserId: { in: owned.users } }] } });
      await prisma.analyticsEvent.deleteMany({ where: { userId: { in: owned.users } } });
      await prisma.aIRequest.deleteMany({ where: { userId: { in: owned.users } } });
      await prisma.user.deleteMany({ where: { id: { in: owned.users } } });
    }
  } finally { await prisma.$disconnect(); }
}

async function navigateFromPalette(page: Page, label: "Search everything" | "Notifications") {
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search Kinlume", exact: true });
  await dialog.getByRole("option", { name: label, exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("#main-content").getByRole("heading", { level: 1, name: label === "Notifications" ? "Notifications" : "Search", exact: true })).toBeVisible();
}

async function checkGeometry(page: Page, scope?: Locator) {
  await expect(page.locator(".standalone-state")).toHaveCount(0);
  const main = page.locator("#main-content");
  await expect(main).toHaveCount(1);
  await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(0, 0);
  const measured = scope ?? main;
  await expect.poll(() => measured.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBe(0);
  await expectNoHorizontalOverflow(page);
  await expectControlsWithinViewport(measured);
  await expectNonOverlappingControls(measured);
  if (!scope) {
    const header = page.getByRole("banner");
    await expectControlsWithinViewport(header);
    await expectNonOverlappingControls(header);
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(60);
    await expectAccessibleSmoke(page);
    await expectTextContrast(main.getByRole("heading", { level: 1 }));
  }
}

async function diagnose(page: Page, testInfo: TestInfo, stage: string, error: unknown) {
  await testInfo.attach("header-search-inbox-failure", { body: JSON.stringify({ stage, error: error instanceof Error ? error.stack : String(error) }), contentType: "application/json" });
  if (!page.isClosed()) await page.screenshot({ path: testInfo.outputPath("header-search-inbox-failure.png"), timeout: 3_000 });
}

test.describe("compact header, search and notification inbox", () => {
  test.beforeEach(({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Responsive coverage runs once in Chromium.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Requires an opted-in disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Use exactly the guarded nexus_test database");
    page.setDefaultTimeout(12_000);
    page.setDefaultNavigationTimeout(20_000);
  });

  test("submitted category searches and notification read state persist across navigation", async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! });
    const owned: Owned = { users: [], projects: [] };
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    let failed = false;
    let stage = "Prepare isolated fixtures";
    try {
      const fixture = await fixtures(prisma, owned);
      await login(page, testInfo, fixture.owner);
      await page.goto(appUrl("/search"));
      await expect(page.getByRole("heading", { name: "Who or what are you looking for?", exact: true })).toBeVisible();
      let searchRequests = 0;
      page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/search") searchRequests += 1; });
      stage = "Palette does not search on keystrokes";
      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog", { name: "Search Kinlume", exact: true });
      await palette.getByRole("combobox", { name: "Search Kinlume", exact: true }).pressSequentially(fixture.token);
      await expect(palette.getByRole("option", { name: `Search the network for “${fixture.token}”`, exact: true })).toBeVisible();
      expect(searchRequests).toBe(0);
      await palette.getByRole("link", { name: "People", exact: true }).click();
      const people = page.getByRole("region", { name: "People results", exact: true });
      await expect(people.getByRole("link")).toHaveCount(2);
      await expect(people).toContainText(fixture.engineer.name);
      await expect(people).toContainText(fixture.designer.name);
      expect(searchRequests).toBeGreaterThan(0);
      expect(new URL(page.url()).searchParams.get("type")).toBe("people");

      stage = "Project filtering, private exclusions and browser back";
      await page.getByRole("navigation", { name: "Search categories", exact: true }).getByRole("button", { name: "Projects", exact: true }).click();
      const projects = page.getByRole("region", { name: "Projects results", exact: true });
      await expect(projects.getByRole("button", { name: `View ${fixture.project.title}`, exact: true })).toBeVisible();
      await expect(page.locator("#main-content")).not.toContainText(fixture.privateProject.title);
      await projects.getByRole("button", { name: `View ${fixture.project.title}`, exact: true }).click();
      const projectDialog = page.getByRole("dialog", { name: fixture.project.title, exact: true });
      await expect(projectDialog).toContainText(fixture.project.description);
      await page.keyboard.press("Escape");
      await page.getByRole("textbox", { name: "Global search", exact: true }).fill(`${fixture.token}missing`);
      await page.getByRole("search", { name: "Network search", exact: true }).getByRole("button", { name: "Search", exact: true }).click();
      await expect(page.getByRole("heading", { name: `No grounded result for “${fixture.token}missing”.`, exact: true })).toBeVisible();
      await page.goBack();
      await expect(page.getByRole("textbox", { name: "Global search", exact: true })).toHaveValue(fixture.token);
      await expect(projects).toBeVisible();

      stage = "Non-link notifications can be marked read and survive reload";
      await page.getByRole("banner").getByRole("link", { name: "Notifications, 32 unread", exact: true }).click();
      const inbox = page.getByRole("region", { name: "Notification inbox", exact: true });
      const rows = inbox.locator("li[data-read]");
      await expect(rows).toHaveCount(30);
      const first = fixture.notifications[0]!;
      await inbox.getByRole("button", { name: `Mark “${first.title}” as read`, exact: true }).click();
      await expect(page.getByRole("banner").getByRole("link", { name: "Notifications, 31 unread", exact: true })).toBeVisible();
      const persisted = await prisma.notification.findUniqueOrThrow({ where: { id: first.id } });
      expect(persisted.readAt).not.toBeNull();
      expect(Math.abs(persisted.readAt!.getTime() - Date.now())).toBeLessThan(60_000);
      await page.reload();
      await expect(inbox.getByRole("button", { name: `Mark “${first.title}” as unread`, exact: true })).toBeVisible();
      await inbox.getByRole("button", { name: `Mark “${first.title}” as unread`, exact: true }).click();
      await expect(page.getByRole("banner").getByRole("link", { name: "Notifications, 32 unread", exact: true })).toBeVisible();
      expect((await prisma.notification.findUniqueOrThrow({ where: { id: first.id } })).readAt).toBeNull();
      await inbox.getByRole("button", { name: `Mark “${first.title}” as read`, exact: true }).click();
      await expect(inbox.getByRole("button", { name: `Mark “${first.title}” as unread`, exact: true })).toBeEnabled();

      stage = "Stable load-more and server-filtered categories";
      await inbox.getByRole("button", { name: "Load more", exact: true }).click();
      await expect(rows).toHaveCount(32);
      await expect(inbox.getByRole("button", { name: "Load more", exact: true })).toHaveCount(0);
      expect(new Set(await rows.locator("strong").allTextContents()).size).toBe(32);
      await inbox.getByRole("combobox", { name: "Notification category", exact: true }).selectOption("opportunities");
      await expect(rows).toHaveCount(11);
      expect(await rows.locator("strong").allTextContents()).toEqual(fixture.notifications.filter((item) => item.type === "OPPORTUNITY_MATCH").map((item) => item.title));
      await inbox.getByRole("combobox", { name: "Notification category", exact: true }).selectOption("connections");
      await expect(rows).toHaveCount(10);
      expect(await rows.locator("strong").allTextContents()).toEqual(fixture.notifications.filter((item) => item.type === "CONNECTION_REQUEST").map((item) => item.title));
      await inbox.getByRole("group", { name: "Notification read status", exact: true }).getByRole("button", { name: /^Unread/ }).click();
      await expect(inbox.getByRole("heading", { name: "Unread notifications", exact: true })).toBeVisible();
      await inbox.getByRole("combobox", { name: "Notification category", exact: true }).selectOption("all");
      await expect(rows).toHaveCount(30);
      await expect(inbox.getByText(first.title, { exact: true })).toHaveCount(0);

      stage = "Mark-all applies to owned notifications beyond the loaded page";
      await inbox.getByRole("button", { name: "Mark all read", exact: true }).click();
      await expect(inbox.getByRole("heading", { name: "You’re all caught up.", exact: true })).toBeVisible();
      await expect(page.getByRole("banner").getByRole("link", { name: "Notifications, 0 unread", exact: true })).toBeVisible();
      expect(await prisma.notification.count({ where: { userId: fixture.owner.id, readAt: null } })).toBe(0);
      expect((await prisma.notification.findUniqueOrThrow({ where: { id: fixture.peerNotification.id } })).readAt).toBeNull();
      await inbox.getByRole("group", { name: "Notification read status", exact: true }).getByRole("button", { name: "All", exact: true }).click();
      await expect(rows).toHaveCount(30);
      await expect(inbox.locator('li[data-read="false"]')).toHaveCount(0);
      await inbox.getByRole("button", { name: "Load more", exact: true }).click();
      await expect(rows).toHaveCount(32);
      await expect(inbox.locator('li[data-read="false"]')).toHaveCount(0);
      await checkGeometry(page);
      expect(errors).toEqual([]);
      expect(csp).toEqual([]);
    } catch (error) { failed = true; await diagnose(page, testInfo, stage, error).catch(() => undefined); throw error; }
    finally { await page.close(); try { await cleanup(prisma, owned); } catch (error) { if (!failed) throw error; } }
  });

  test("header, palette, search and inbox stay compact across themes and viewport sizes", async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! });
    const owned: Owned = { users: [], projects: [] };
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    let failed = false;
    let stage = "Prepare isolated fixtures";
    try {
      const fixture = await fixtures(prisma, owned);
      await login(page, testInfo, fixture.owner);
      await page.goto(appUrl("/search"));
      for (const theme of ["light", "dark"] as const) {
        await selectApplicationTheme(page, theme);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        for (const width of [1440, 768, 390, 320]) {
          await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          stage = `Search empty ${theme} ${width}`;
          await expect(page.getByRole("heading", { name: "Who or what are you looking for?", exact: true })).toBeVisible();
          await checkGeometry(page);
          await page.screenshot({ path: testInfo.outputPath(`search-empty-${theme}-${width}.png`) });

          stage = `Header search palette ${theme} ${width}`;
          const searchTrigger = page.getByRole("button", { name: "Open search", exact: true });
          await searchTrigger.click();
          const palette = page.getByRole("dialog", { name: "Search Kinlume", exact: true });
          await expect(palette.getByRole("combobox", { name: "Search Kinlume", exact: true })).toBeFocused();
          await palette.getByRole("combobox", { name: "Search Kinlume", exact: true }).fill(fixture.token);
          await checkGeometry(page, palette);
          await page.screenshot({ path: testInfo.outputPath(`palette-${theme}-${width}.png`) });
          await page.keyboard.press("Escape");
          await expect(searchTrigger).toBeFocused();
          await searchTrigger.click();
          await palette.getByRole("combobox", { name: "Search Kinlume", exact: true }).fill(fixture.token);
          await page.keyboard.press("Enter");

          stage = `Live search results ${theme} ${width}`;
          const people = page.getByRole("region", { name: "People results", exact: true });
          await expect(people.getByRole("link")).toHaveCount(2);
          await expect(page.getByRole("region", { name: "Projects results", exact: true })).toBeVisible();
          await checkGeometry(page);
          if (width >= 768) expect((await people.getByRole("link").first().boundingBox())!.height).toBeLessThan(130);
          await page.screenshot({ path: testInfo.outputPath(`search-results-${theme}-${width}.png`), fullPage: width >= 768 });

          stage = `Notification inbox ${theme} ${width}`;
          await navigateFromPalette(page, "Notifications");
          const inbox = page.getByRole("region", { name: "Notification inbox", exact: true });
          await expect(inbox.locator("li[data-read]")).toHaveCount(30);
          await checkGeometry(page);
          if (width >= 768) expect((await inbox.locator("li[data-read]").first().boundingBox())!.height).toBeLessThan(150);
          await page.screenshot({ path: testInfo.outputPath(`notifications-${theme}-${width}.png`) });
          await inbox.getByRole("combobox", { name: "Notification category", exact: true }).selectOption("events");
          await expect(inbox.getByRole("heading", { name: "No updates in this category.", exact: true })).toBeVisible();
          await checkGeometry(page);
          await page.screenshot({ path: testInfo.outputPath(`notifications-empty-${theme}-${width}.png`) });

          stage = `More menu ${theme} ${width}`;
          await page.getByRole("button", { name: "More navigation", exact: true }).click();
          const more = page.getByRole("dialog", { name: "More navigation", exact: true });
          await checkGeometry(page, more);
          await page.screenshot({ path: testInfo.outputPath(`header-more-${theme}-${width}.png`) });
          await page.keyboard.press("Escape");
          await navigateFromPalette(page, "Search everything");
        }
      }
      stage = "Reduced motion and keyboard focus";
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.keyboard.press("Control+k");
      const palette = page.getByRole("dialog", { name: "Search Kinlume", exact: true });
      await checkGeometry(page, palette);
      await page.keyboard.press("Escape");
      expect(errors).toEqual([]);
      expect(csp).toEqual([]);
    } catch (error) { failed = true; await diagnose(page, testInfo, stage, error).catch(() => undefined); throw error; }
    finally { await page.close(); try { await cleanup(prisma, owned); } catch (error) { if (!failed) throw error; } }
  });
});
