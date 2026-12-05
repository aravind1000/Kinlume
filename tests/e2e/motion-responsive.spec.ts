import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { apiData, appUrl, loginViaApi } from "./support/nexus";
import { selectApplicationTheme } from "./support/theme";

test.use({ channel: process.env.NEXUS_SCROLL_BROWSER_CHANNEL === "msedge" ? "msedge" : undefined });

const sizes = [
  { width: 360, height: 800 }, { width: 540, height: 900 },
  { width: 820, height: 1180 }, { width: 1024, height: 768 },
  { width: 1920, height: 1080 }, { width: 2560, height: 1440 },
];

async function settle(page: Page) {
  await expect(page.locator(".standalone-state, .loading-state")).toHaveCount(0);
  await expect(page.locator("h1").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
}

async function expectReflow(page: Page) {
  await expectNoHorizontalOverflow(page);
  await expectControlsWithinViewport(page.locator("body"));
  await expectNonOverlappingControls(page.getByRole("banner"));
  await page.evaluate(() => window.scrollTo({ left: 10_000, behavior: "instant" }));
  await expect.poll(() => page.evaluate(() => scrollX)).toBe(0);
  const root = await page.locator("html").evaluate((element) => ({
    overflowY: getComputedStyle(element).overflowY,
    bodyOverflowY: getComputedStyle(document.body).overflowY,
  }));
  expect(root.overflowY).not.toMatch(/hidden|clip/);
  expect(root.bodyOverflowY).not.toMatch(/hidden|clip/);
  await expect.poll(() => page.evaluate(() => {
    const scroller = document.scrollingElement ?? document.documentElement;
    window.scrollTo({ top: scroller.scrollHeight, left: 0, behavior: "instant" });
    return Math.abs(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop);
  })).toBeLessThanOrEqual(2);
  await expectControlsWithinViewport(page.locator("body"));
  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
}

async function expectTouchTarget(locator: Locator) {
  await expect(locator).toBeVisible();
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error("A touch action must have a visible target");
  expect(bounds.width, "Primary touch targets must be at least 44px wide").toBeGreaterThanOrEqual(44);
  expect(bounds.height, "Primary touch targets must be at least 44px high").toBeGreaterThanOrEqual(44);
}

test.describe("responsive sizing and restrained motion", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Explicit desktop and touch contexts cover this matrix once.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Sessions and page activity require the disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Responsive checks require the exact guarded nexus_test database.");
    page.setDefaultTimeout(12_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus || page.isClosed()) return;
    const details = await page.evaluate(() => ({
      url: location.href, viewport: { width: innerWidth, height: innerHeight },
      width: document.documentElement.scrollWidth, scroll: { x: scrollX, y: scrollY },
      overflow: Array.from(document.querySelectorAll("body *")).flatMap((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        if (!rect.width || !rect.height || style.visibility === "hidden" || element.closest("[data-horizontal-scroll]")) return [];
        return rect.left < -1 || rect.right > document.documentElement.clientWidth + 1
          ? [{ html: element.outerHTML.slice(0, 220), left: rect.left, right: rect.right, width: rect.width }]
          : [];
      }).slice(0, 40),
    }));
    await testInfo.attach("responsive-geometry", { body: JSON.stringify(details, null, 2), contentType: "application/json" });
    await page.screenshot({ path: testInfo.outputPath("responsive-failure.png"), animations: "disabled" });
  });

  test("public entry and account forms reflow from small phones to ultrawide displays", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    for (const path of ["/", "/login", "/signup", "/forgot-password"]) {
      await page.goto(appUrl(path));
      await settle(page);
      for (const size of sizes) await test.step(`${path} ${size.width}px`, async () => {
        await page.setViewportSize(size);
        await expectReflow(page);
        if (path === "/" && [360, 820, 2560].includes(size.width)) await page.screenshot({ path: testInfo.outputPath(`landing-${size.width}.png`), animations: "disabled" });
      });
    }
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("main workspaces reflow at intermediate breakpoints and stay bounded on ultrawide displays", async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    await loginViaApi(page, "founder", testInfo);
    for (const path of ["/home", "/discover", "/matches", "/opportunities", "/circles", "/events", "/journeys", "/profile/edit", "/settings", "/billing", "/agent", "/compiler"]) {
      await page.goto(appUrl(path));
      await settle(page);
      for (const size of sizes) await test.step(`${path} ${size.width}px`, async () => {
        await page.setViewportSize(size);
        await expectReflow(page);
        const main = await page.locator("#main-content").boundingBox();
        if (!main) throw new Error("The product must keep its main content visible");
        expect(main.width).toBeLessThanOrEqual(1400);
        expect(main.x).toBeGreaterThanOrEqual(0);
        if (size.width <= 900) {
          await expect(page.getByRole("navigation", { name: "Mobile navigation", exact: true })).toBeInViewport({ ratio: 1 });
        } else {
          await expect(page.getByRole("navigation", { name: "Mobile navigation", exact: true })).toBeHidden();
        }
        if (path === "/home" && [360, 820, 2560].includes(size.width)) await page.screenshot({ path: testInfo.outputPath(`home-${size.width}.png`), animations: "disabled" });
      });
    }
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("page and control motion is finite, does not move the layout, and honors reduced motion", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 1280, height: 800 });
    const csp = await installCspRecorder(page);
    await page.addInitScript(() => {
      type MotionWindow = typeof window & { __nexionMotionStarts?: { name: string; transform: string }[] };
      (window as MotionWindow).__nexionMotionStarts = [];
      document.addEventListener("animationstart", (event) => {
        if (event.target instanceof Element && event.target.matches(".app-main > *")) {
          (window as MotionWindow).__nexionMotionStarts?.push({ name: event.animationName, transform: getComputedStyle(event.target).transform });
        }
      });
    });
    await loginViaApi(page, "founder", testInfo);
    await page.goto(appUrl("/discover"));
    await settle(page);
    const content = page.locator("#main-content > *").first();
    await expect(content).toHaveCSS("animation-name", "nexion-page-enter");
    await expect(content).toHaveCSS("animation-iteration-count", "1");
    await expect(content).toHaveCSS("transform", "none");
    const duration = await content.evaluate((element) => parseFloat(getComputedStyle(element).animationDuration));
    expect(duration).toBeGreaterThan(0);
    expect(duration).toBeLessThanOrEqual(.3);
    await expect.poll(() => page.evaluate(() => {
      type MotionWindow = typeof window & { __nexionMotionStarts?: { name: string; transform: string }[] };
      return (window as MotionWindow).__nexionMotionStarts?.some((event) => event.name === "nexion-page-enter" && event.transform === "none");
    })).toBe(true);
    await expect(content).toHaveCSS("opacity", "1");

    const main = page.locator("#main-content");
    const initialMain = await main.boundingBox();
    const trigger = page.getByRole("button", { name: "More navigation", exact: true });
    const initialTrigger = await trigger.boundingBox();
    await trigger.hover();
    await expect(trigger).toHaveCSS("transform", "none");
    expect(await trigger.boundingBox()).toEqual(initialTrigger);
    expect(await main.boundingBox()).toEqual(initialMain);
    await trigger.click();
    const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
    await expect(menu).toBeInViewport({ ratio: 1 });
    expect(await main.boundingBox()).toEqual(initialMain);
    const matches = menu.getByRole("link", { name: "Matches", exact: true });
    await expect(menu).toHaveCSS("opacity", "1");
    const initialLink = await matches.boundingBox();
    await matches.hover();
    expect(await matches.boundingBox()).toEqual(initialLink);
    expect(await main.boundingBox()).toEqual(initialMain);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expectNoHorizontalOverflow(page);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await settle(page);
    await expect(content).toHaveCSS("animation-name", "none");
    await expect(content).toHaveCSS("transform", "none");
    await expect(content).toHaveCSS("opacity", "1");
    await trigger.click();
    await expect(menu).toHaveCSS("animation-name", "none");
    const reducedDurations = await matches.evaluate((element) => getComputedStyle(element).transitionDuration.split(",").map((duration) => parseFloat(duration)));
    for (const reducedDuration of reducedDurations) {
      expect(Number.isFinite(reducedDuration)).toBe(true);
      // The global reduced-motion safeguard retains a 0.01ms compatibility
      // duration rather than requiring every module to compute to literal 0s.
      expect(reducedDuration).toBeLessThanOrEqual(.00001);
    }
    await page.keyboard.press("Escape");
    await expectReflow(page);
    expect(csp).toEqual([]);
  });

  test("touch phones and tablets have usable targets, search, navigation and editors", async ({ browser }, testInfo) => {
    test.setTimeout(150_000);
    for (const size of [{ width: 320, height: 700 }, sizes[0]!, sizes[2]!]) {
      const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      try {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const csp = await installCspRecorder(page);
        await loginViaApi(page, "founder", testInfo);
        await page.goto(appUrl("/home"));
        await settle(page);
        expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
        await expectReflow(page);
        const trigger = page.getByRole("button", { name: "More navigation", exact: true });
        const search = page.getByRole("button", { name: "Open search", exact: true });
        await expectTouchTarget(trigger);
        await expectTouchTarget(search);
        await expectTouchTarget(page.getByRole("link", { name: "View your profile", exact: true }));
        await trigger.tap();
        const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
        await expect(menu).toBeInViewport({ ratio: 1 });
        if (size.width <= 600) {
          await expectTouchTarget(menu.getByRole("link", { name: "Connection requests", exact: true }));
          await expectTouchTarget(menu.getByRole("button", { name: /Switch to (?:dark|light) theme/ }));
          await selectApplicationTheme(page, "dark");
          await selectApplicationTheme(page, "light");
          await expect(menu).toBeVisible();
        }
        await menu.getByRole("link", { name: "Events", exact: true }).tap();
        await expect(page).toHaveURL(appUrl("/events"));
        await settle(page);
        await expect(menu).toHaveCount(0);
        await search.tap();
        const searchDialog = page.getByRole("dialog", { name: "Search Kinlume", exact: true });
        const query = searchDialog.getByRole("combobox");
        await expect(query).toBeFocused();
        expect(await query.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
        await expect(searchDialog).toBeInViewport({ ratio: 1 });
        await page.keyboard.press("Escape");
        await expect(searchDialog).toHaveCount(0);
        const mobileNavigation = page.getByRole("navigation", { name: "Mobile navigation", exact: true });
        await expectNonOverlappingControls(mobileNavigation);
        await mobileNavigation.getByRole("link", { name: "Discover", exact: true }).tap();
        await expect(page).toHaveURL(appUrl("/discover"));
        await settle(page);
        await expectReflow(page);

        await page.goto(appUrl("/agent"));
        await settle(page);
        const editor = page.getByRole("textbox", { name: "Ask Kinlume", exact: true });
        expect(await editor.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
        await editor.tap();
        await expect(editor).toBeFocused();
        // A reduced visual height exercises layout reflow, not a claim that
        // Playwright can open a native iOS/Android software keyboard.
        await page.setViewportSize({ width: size.width, height: 480 });
        await editor.focus();
        await editor.scrollIntoViewIfNeeded();
        await expect(editor).toBeInViewport();
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(page.locator("body"));
        await page.screenshot({ path: testInfo.outputPath(`touch-editor-${size.width}.png`), animations: "disabled" });
        expect(errors).toEqual([]);
        expect(csp).toEqual([]);
      } finally {
        await context.close();
      }
    }
  });

  test("touch emoji navigation follows the responsive grid and narrow profile settings remain usable", async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ viewport: { width: 320, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const changes: string[] = [];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // Reads, read receipts and normal session activity are allowed. This layout
    // check never sends a message or writes the member's profile/preferences.
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if ((request.method() === "POST" && /^\/api\/conversations\/[^/]+\/messages$/.test(path))
        || (request.method() === "PATCH" && ["/api/me", "/api/notification-settings"].includes(path))) changes.push(`${request.method()} ${path}`);
    });
    try {
      const csp = await installCspRecorder(page);
      // The seed intentionally leaves founder available for first-connection
      // journeys; engineer and mentor already have an accepted direct thread.
      await loginViaApi(page, "engineer", testInfo);
      const inbox = await apiData<{ conversations: { id: string; kind: string }[] }>(await page.request.get(appUrl("/api/conversations")));
      const conversation = inbox.conversations.find((item) => item.kind === "DIRECT");
      if (!conversation) throw new Error("The deterministic engineer fixture needs a real accepted direct conversation");
      await page.goto(appUrl(`/messages?conversation=${encodeURIComponent(conversation.id)}`));
      const composer = page.getByRole("textbox", { name: "Write a message", exact: true });
      await expect(composer).toBeVisible();
      await expect(page.locator(".message-stream .loading-state")).toHaveCount(0);
      await page.getByRole("button", { name: "Insert emoji", exact: true }).tap();
      const picker = page.getByRole("dialog", { name: "Choose an emoji", exact: true });
      const grid = picker.getByRole("group", { name: "Emoji choices", exact: true });
      const cells = grid.getByRole("button");
      await expect(cells).toHaveCount(48);
      let phoneColumns = 0;
      for (const size of [{ width: 320, height: 800 }, { width: 820, height: 1180 }, { width: 320, height: 800 }]) {
        await test.step(`Open emoji picker reflows at ${size.width}px`, async () => {
          // Keep the same dialog mounted while resizing so stale six-column
          // keyboard offsets cannot accidentally pass this regression.
          await page.setViewportSize(size);
          await expect(picker).toBeInViewport({ ratio: 1 });
          await expectNoHorizontalOverflow(page);
          await expectControlsWithinViewport(picker);
          await expectNonOverlappingControls(picker);
          const layout = await cells.evaluateAll((buttons) => {
            const bounds = buttons.map((button) => button.getBoundingClientRect());
            const first = bounds[0];
            return {
              columns: first ? bounds.filter((bound) => Math.abs(bound.top - first.top) < 1).length : 0,
              minimumWidth: Math.min(...bounds.map((bound) => bound.width)),
              minimumHeight: Math.min(...bounds.map((bound) => bound.height)),
            };
          });
          expect(layout.minimumWidth).toBeGreaterThanOrEqual(44);
          expect(layout.minimumHeight).toBeGreaterThanOrEqual(44);
          expect(layout.columns).toBeGreaterThan(1);
          if (size.width === 320) phoneColumns = layout.columns;
          else expect(layout.columns).toBeGreaterThan(phoneColumns);
          await cells.first().focus();
          await page.keyboard.press("ArrowDown");
          await expect(cells.nth(layout.columns)).toBeFocused();
          await page.keyboard.press("ArrowUp");
          await expect(cells.first()).toBeFocused();
          await page.keyboard.press("End");
          await expect(cells.last()).toBeFocused();
          await expect(cells.last()).toBeInViewport({ ratio: 1 });
          await page.keyboard.press("Home");
          await expect(cells.first()).toBeFocused();
          await expect(cells.first()).toBeInViewport({ ratio: 1 });
          await page.screenshot({ path: testInfo.outputPath(`touch-emoji-${size.width}.png`), animations: "disabled" });
        });
      }
      await page.keyboard.press("Escape");
      await expect(picker).toHaveCount(0);
      await expect(composer).toHaveValue("");

      await page.goto(appUrl("/profile/edit"));
      await settle(page);
      await page.getByRole("tab", { name: "Goals", exact: true }).tap();
      const goals = page.getByRole("tabpanel", { name: "Goals", exact: true });
      const goalName = goals.getByRole("textbox", { name: "goals entry 1", exact: true });
      const visibility = goals.getByRole("combobox", { name: "goals 1 visibility", exact: true });
      const status = goals.getByRole("combobox", { name: "goals 1 status", exact: true });
      await expect(goalName).toHaveValue(/\S/);
      await expectReflow(page);
      const nameBounds = await goalName.boundingBox();
      const visibilityBounds = await visibility.boundingBox();
      const statusBounds = await status.boundingBox();
      if (!nameBounds || !visibilityBounds || !statusBounds) throw new Error("The seeded goal must expose all real profile controls");
      expect(visibilityBounds.y).toBeGreaterThanOrEqual(nameBounds.y + nameBounds.height);
      expect(statusBounds.y).toBeGreaterThanOrEqual(visibilityBounds.y + visibilityBounds.height);
      expect(visibilityBounds.width, "Narrow selects use the available row, not a cramped side-by-side cell").toBeGreaterThan(200);
      await expectTouchTarget(goals.getByRole("button", { name: "Remove goals 1", exact: true }));
      await expectControlsWithinViewport(goals);
      await expectNonOverlappingControls(goals);
      await page.screenshot({ path: testInfo.outputPath("touch-profile-goals-320.png"), animations: "disabled" });

      await page.goto(appUrl("/settings?tab=notifications"));
      await settle(page);
      const preferences = page.getByRole("form", { name: "Email notification preferences", exact: true });
      await expect(preferences).toBeVisible();
      await expect(page.getByRole("button", { name: "Save email preferences", exact: true })).toBeDisabled();
      for (const size of [{ width: 320, height: 800 }, { width: 820, height: 1180 }]) {
        await page.setViewportSize(size);
        await expectReflow(page);
        await expectControlsWithinViewport(preferences);
        await expectNonOverlappingControls(preferences);
        const frequencies = preferences.getByRole("combobox");
        expect(await frequencies.count()).toBeGreaterThan(1);
        const targets = await frequencies.evaluateAll((elements) => elements.map((element) => ({
          height: element.getBoundingClientRect().height, fontSize: parseFloat(getComputedStyle(element).fontSize),
        })));
        for (const target of targets) { expect(target.height).toBeGreaterThanOrEqual(44); expect(target.fontSize).toBeGreaterThanOrEqual(16); }
        if (size.width === 320) {
          const start = await preferences.getByLabel("Quiet hours start", { exact: true }).boundingBox();
          const end = await preferences.getByLabel("Quiet hours end", { exact: true }).boundingBox();
          if (!start || !end) throw new Error("Both real quiet-hour controls must be rendered");
          expect(end.y).toBeGreaterThanOrEqual(start.y + start.height);
        }
        await page.screenshot({ path: testInfo.outputPath(`touch-email-settings-${size.width}.png`), animations: "disabled" });
      }
      expect(changes).toEqual([]);
      expect(errors).toEqual([]);
      expect(csp).toEqual([]);
    } catch (error) {
      await page.screenshot({ path: testInfo.outputPath("touch-emoji-profile-failure.png"), animations: "disabled" });
      throw error;
    } finally {
      await context.close();
    }
  });
});
