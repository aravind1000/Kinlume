import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { apiData, appUrl, loginViaApi } from "./support/nexus";

test.use({ channel: process.env.NEXUS_SCROLL_BROWSER_CHANNEL === "msedge" ? "msedge" : undefined });

const viewports = [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 320, height: 700 },
];

async function stablePage(page: Page) {
  await expect(page.locator(".standalone-state")).toHaveCount(0);
  await expect(page.locator("main").first()).toBeVisible();
  await expect(page.locator("h1").first()).toBeVisible();
  await expect(page.locator(".loading-state")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.mouse.move(0, 0);
  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
}

async function stableWidth(page: Page) {
  await expectNoHorizontalOverflow(page);
  await expectControlsWithinViewport(page.locator("body"));
  await page.evaluate(() => window.scrollTo({ left: 10_000, behavior: "instant" }));
  await expect.poll(() => page.evaluate(() => window.scrollX), { message: "The document must not pan sideways" }).toBe(0);
  const root = await page.locator("html").evaluate((element) => ({
    overflowY: getComputedStyle(element).overflowY,
    bodyOverflowY: getComputedStyle(document.body).overflowY,
  }));
  expect(root.overflowY, "Do not conceal usable page content with a global scroll lock").not.toMatch(/hidden|clip/);
  expect(root.bodyOverflowY, "Normal pages must retain vertical scrolling when their content needs it").not.toMatch(/hidden|clip/);
}

async function reachBottom(page: Page) {
  await expect.poll(() => page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    // Registration policy and other live content may finish loading after the
    // route heading. Test the current bottom, not a stale pre-response height.
    window.scrollTo({ top: root.scrollHeight, left: 0, behavior: "instant" });
    return Math.abs(root.scrollHeight - root.clientHeight - root.scrollTop);
  }), { message: "The natural document bottom must remain reachable, including on short screens" }).toBeLessThanOrEqual(2);
  await expectNoHorizontalOverflow(page);
  await expectControlsWithinViewport(page.locator("body"));
  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
}

async function viewportContains(page: Page, locator: Locator) {
  const bounds = await locator.boundingBox();
  const viewport = page.viewportSize();
  if (!bounds || !viewport) throw new Error("Expected a visible, measurable workspace");
  expect(bounds.y, "Workspace begins below the fixed header").toBeGreaterThanOrEqual(55);
  const bottomNavigation = page.locator(".mobile-bottom-nav");
  const navigationBounds = await bottomNavigation.isVisible() ? await bottomNavigation.boundingBox() : null;
  expect(bounds.y + bounds.height, "Workspace must fit above the mobile navigation or viewport bottom")
    .toBeLessThanOrEqual((navigationBounds?.y ?? viewport.height) + 1);
  await expect.poll(() => page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return root.scrollHeight - root.clientHeight;
  }), { message: "A viewport workspace should not also create an outer page scrollbar" }).toBeLessThanOrEqual(2);
}

test.describe("stable document and intentional scrolling", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly tests desktop, tablet, mobile, short screens and zoom reflow.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Authenticated page visits write sessions and activity only in the disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Scroll regressions require the exact guarded nexus_test database.");
    page.setDefaultTimeout(12_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus || page.isClosed()) return;
    const geometry = await page.evaluate(() => {
      const box = (element: Element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          tag: element.tagName, id: element.id, className: element.getAttribute("class"),
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom },
          scrollTop: element.scrollTop, scrollLeft: element.scrollLeft,
          clientHeight: element.clientHeight, scrollHeight: element.scrollHeight,
          clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
          overflowX: style.overflowX, overflowY: style.overflowY, position: style.position,
          minHeight: style.minHeight, maxHeight: style.maxHeight, transform: style.transform,
        };
      };
      const selectors = [
        "html", "body", "#main-content", ".messages-page", ".chat-panel", ".message-stream", ".message-composer",
        'textarea[aria-label="Write a message"]', ".message-composer textarea", ".mobile-bottom-nav",
        "#nexion-search-dialog", "[data-search-results]", "#nexion-command-0", "[role='option'][aria-selected='true']",
        "#nexion-more-menu", ".admin-table-scroll", ".admin-table .sr-only",
      ];
      return {
        url: location.href, viewport: { width: innerWidth, height: innerHeight },
        window: { x: scrollX, y: scrollY }, activeElement: document.activeElement ? box(document.activeElement) : null,
        elements: selectors.map((selector) => ({
          selector,
          nodes: Array.from(document.querySelectorAll(selector)).map((element) => {
            const ancestors = [];
            for (let parent = element.parentElement; parent; parent = parent.parentElement) ancestors.push(box(parent));
            return { element: box(element), ancestors };
          }),
        })),
      };
    });
    await testInfo.attach("scroll-failure-geometry", { body: JSON.stringify(geometry, null, 2), contentType: "application/json" });
    await page.screenshot({ path: testInfo.outputPath("scroll-failure.png"), animations: "disabled" });
  });

  test("public entry, account and legal pages have no sideways pan and retain their complete content", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    for (const path of ["/", "/login", "/signup", "/forgot-password", "/reset-password", "/verify-email", "/privacy", "/terms"]) {
      await page.goto(appUrl(path));
      await stablePage(page);
      for (const viewport of viewports) {
        await test.step(`${path} at ${viewport.width}x${viewport.height}`, async () => {
          await page.setViewportSize(viewport);
          await stableWidth(page);
          await reachBottom(page);
        });
      }
    }
    await page.goto(appUrl("/"));
    await page.setViewportSize({ width: 667, height: 375 });
    await stableWidth(page);
    await reachBottom(page);
    await page.screenshot({ path: testInfo.outputPath("landing-short-landscape.png"), animations: "disabled" });
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("all main product routes fit the viewport without disabling necessary page scrolling", async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    await loginViaApi(page, "founder", testInfo);
    const paths = [
      "/home", "/discover", "/matches", "/opportunities", "/circles", "/events", "/journeys",
      "/profile", "/profile/edit", "/connections", "/constellations", "/compiler",
      "/settings", "/settings?tab=privacy", "/settings?tab=notifications", "/settings?tab=account",
      "/billing", "/billing?tab=compare", "/referrals", "/help", "/notifications", "/search?q=design", "/report",
    ];
    for (const path of paths) {
      await page.setViewportSize(viewports[0]!);
      await page.goto(appUrl(path));
      await stablePage(page);
      for (const viewport of viewports) {
        await test.step(`${path} at ${viewport.width}x${viewport.height}`, async () => {
          await page.setViewportSize(viewport);
          await stableWidth(page);
          await expectNonOverlappingControls(page.getByRole("banner"));
          await reachBottom(page);
        });
      }
    }
    // This is layout reflow coverage at the CSS viewport produced by a 1440px
    // display at 200% browser zoom, not a claim to emulate native browser zoom.
    for (const path of ["/home", "/profile/edit", "/settings", "/billing?tab=compare"]) {
      await page.setViewportSize({ width: 720, height: 450 });
      await page.goto(appUrl(path));
      await stablePage(page);
      await stableWidth(page);
      await reachBottom(page);
    }
    await page.screenshot({ path: testInfo.outputPath("billing-zoom-reflow.png"), animations: "disabled" });
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("real seeded detail pages keep their controls accessible at narrow widths", async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    await loginViaApi(page, "founder", testInfo);
    const matches = await apiData<{ matches: { id: string; candidate: { id: string } }[] }>(await page.request.get(appUrl("/api/matches?limit=6")));
    const opportunities = await apiData<{ opportunities: { id: string }[] }>(await page.request.get(appUrl("/api/opportunities?limit=1")));
    const circles = await apiData<{ circles: { id: string }[] }>(await page.request.get(appUrl("/api/circles?limit=1")));
    const events = await apiData<{ events: { id: string }[] }>(await page.request.get(appUrl("/api/events?limit=1")));
    const journeys = await apiData<{ journeys: { id: string }[] }>(await page.request.get(appUrl("/api/journeys?limit=1")));
    const constellations = await apiData<{ constellations: { id: string }[] }>(await page.request.get(appUrl("/api/constellations?limit=1")));
    const records = [
      ["/matches", matches.matches[0]?.id], ["/profile", matches.matches[0]?.candidate.id],
      ["/opportunities", opportunities.opportunities[0]?.id], ["/circles", circles.circles[0]?.id],
      ["/events", events.events[0]?.id], ["/journeys", journeys.journeys[0]?.id],
      ["/constellations", constellations.constellations[0]?.id],
    ] as const;
    for (const [prefix, id] of records) {
      expect(id, `The deterministic community must provide a real ${prefix} detail`).toBeTruthy();
      if (!id) throw new Error(`Missing seeded ${prefix} detail`);
      await page.setViewportSize(viewports[0]!);
      await page.goto(appUrl(`${prefix}/${encodeURIComponent(id)}`));
      await stablePage(page);
      for (const viewport of [viewports[0]!, viewports[2]!, viewports[3]!, viewports[4]!, { width: 667, height: 375 }]) {
        await test.step(`${prefix} detail at ${viewport.width}x${viewport.height}`, async () => {
          await page.setViewportSize(viewport);
          await stableWidth(page);
          await reachBottom(page);
        });
      }
    }
  });

  test("messaging confines scrolling to its panels and keeps the composer onscreen", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await loginViaApi(page, "engineer", testInfo);
    const inbox = await apiData<{ conversations: { id: string; kind: string }[] }>(await page.request.get(appUrl("/api/conversations")));
    const conversation = inbox.conversations.find((entry) => entry.kind === "DIRECT");
    if (!conversation) throw new Error("The seeded engineer needs an accepted direct conversation");
    const sizes = [...viewports, { width: 667, height: 375 }, { width: 720, height: 450 }];
    for (const viewport of sizes) {
      await test.step(`Messages at ${viewport.width}x${viewport.height}`, async () => {
        await page.setViewportSize(viewport);
        await page.goto(appUrl(`/messages?conversation=${encodeURIComponent(conversation.id)}`));
        await expect(page.getByRole("textbox", { name: "Write a message", exact: true })).toBeVisible();
        await expect(page.locator(".message-stream .loading-state")).toHaveCount(0);
        await stableWidth(page);
        const shortScreen = viewport.height <= 480;
        if (shortScreen) await reachBottom(page);
        else await viewportContains(page, page.locator(".messages-page"));
        const stream = page.locator(".message-stream");
        await expect(stream).toHaveCSS("overflow-y", /auto|scroll/);
        await expect(stream).toHaveCSS("overscroll-behavior-y", /contain|none/);
        const composer = await page.locator(".message-composer").boundingBox();
        const streamBounds = await stream.boundingBox();
        if (!composer || !streamBounds) throw new Error("The transcript and composer must remain rendered");
        expect(streamBounds.height).toBeGreaterThan(20);
        expect(streamBounds.y + streamBounds.height).toBeLessThanOrEqual(composer.y + 1);
        await stream.evaluate((element) => { element.scrollTop = element.scrollHeight; });
        await stream.hover();
        const pageTop = await page.evaluate(() => window.scrollY);
        if (!shortScreen) expect(pageTop).toBe(0);
        await page.mouse.wheel(0, 1000);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(pageTop);
        await stream.evaluate((element) => { element.scrollTop = 0; });
        await page.mouse.wheel(0, -1000);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(pageTop);
        if (shortScreen) {
          // Short landscape screens and software keyboards need natural outer
          // scrolling, rather than a viewport lock that clips the editor.
          const input = page.getByRole("textbox", { name: "Write a message", exact: true });
          await input.focus();
          await expect(input).toBeInViewport({ ratio: 1 });
          const inputBounds = await input.boundingBox();
          const bottomNavigation = page.locator(".mobile-bottom-nav");
          const navigationBounds = await bottomNavigation.isVisible() ? await bottomNavigation.boundingBox() : null;
          if (!inputBounds) throw new Error("Short-screen message editor must be reachable");
          expect(inputBounds.y + inputBounds.height).toBeLessThanOrEqual((navigationBounds?.y ?? viewport.height) + 1);
        }
        await expectNonOverlappingControls(page.locator(".chat-panel"));
        if ([1440, 390, 667].includes(viewport.width)) await page.screenshot({ path: testInfo.outputPath(`messages-bounded-${viewport.width}.png`), animations: "disabled" });
      });
    }
  });

  test("Agent fits desktop screens and short-screen content remains reachable", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await loginViaApi(page, "founder", testInfo);
    for (const viewport of [...viewports, { width: 667, height: 375 }, { width: 720, height: 450 }]) {
      await test.step(`Agent at ${viewport.width}x${viewport.height}`, async () => {
        await page.setViewportSize(viewport);
        await page.goto(appUrl("/agent"));
        await expect(page.getByRole("textbox", { name: "Ask Kinlume", exact: true })).toBeVisible();
        await stableWidth(page);
        if (viewport.width >= 1024 && viewport.height >= 700) await viewportContains(page, page.locator(".agent-page"));
        else await reachBottom(page);
        await page.getByRole("textbox", { name: "Ask Kinlume", exact: true }).focus();
        await expect(page.getByRole("textbox", { name: "Ask Kinlume", exact: true })).toBeInViewport();
        await expectNonOverlappingControls(page.locator(".agent-page"));
        if ([1280, 390, 667].includes(viewport.width)) await page.screenshot({ path: testInfo.outputPath(`agent-bounded-${viewport.width}.png`), animations: "disabled" });
      });
    }
  });

  test("cursor movement never translates the page or tilts the illustration", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize(viewports[0]!);
    await page.goto(appUrl("/"));
    const stage = page.locator("[data-orbit-stage]").first();
    const scene = stage.locator("[data-orbit-scene]");
    const title = page.getByRole("heading", { level: 1 });
    await expect(stage).toBeVisible();
    const bounds = await stage.boundingBox();
    const initialTitle = await title.boundingBox();
    const initialTransform = await scene.evaluate((element) => getComputedStyle(element).transform);
    if (!bounds || !initialTitle) throw new Error("Landing title and illustration must be visible");
    for (const [x, y] of [[.1, .1], [.9, .1], [.9, .9], [.1, .9]] as const) {
      await page.mouse.move(bounds.x + bounds.width * x, bounds.y + bounds.height * y);
      await expect(scene).toHaveCSS("transform", initialTransform);
      const currentTitle = await title.boundingBox();
      expect(currentTitle).toEqual(initialTitle);
      expect(await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual({ x: 0, y: 0 });
    }
    await stableWidth(page);
  });

  test("search and More scroll only inside their dialogs and preserve the underlying page", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await loginViaApi(page, "founder", testInfo);
    for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }, { width: 667, height: 375 }]) {
      await test.step(`Header dialogs at ${viewport.width}x${viewport.height}`, async () => {
        await page.setViewportSize(viewport);
        await page.goto(appUrl("/home"));
        await stablePage(page);
        await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, left: 0, behavior: "instant" }));
        const position = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
        expect(position.y, "Exercise overlays over an already scrolled page").toBeGreaterThan(0);
        const mainLeft = await page.locator("#main-content").evaluate((element) => element.getBoundingClientRect().left);
        const searchTrigger = page.getByRole("button", { name: "Open search", exact: true });
        await searchTrigger.focus();
        await page.keyboard.press("Enter");
        const search = page.getByRole("dialog", { name: "Search Kinlume", exact: true });
        const input = search.getByRole("combobox");
        const results = search.locator("[data-search-results]");
        await expect(input).toBeFocused();
        await expect(search).toBeInViewport({ ratio: 1 });
        const options = search.getByRole("option");
        const count = await options.count();
        expect(count).toBeGreaterThan(10);
        await page.keyboard.press("Alt+End");
        await expect(input).toHaveAttribute("aria-activedescendant", `nexion-command-${count - 1}`);
        await expect(options.last()).toHaveAttribute("aria-selected", "true");
        await expect(options.last()).toBeInViewport({ ratio: 1 });
        await expect.poll(() => results.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
        await expect.poll(() => page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual(position);
        expect(await page.locator("#main-content").evaluate((element) => element.getBoundingClientRect().left)).toBe(mainLeft);
        await expectControlsWithinViewport(search);
        await expectNonOverlappingControls(search);
        await expectNoHorizontalOverflow(page);
        await results.hover();
        await page.mouse.wheel(0, 1000);
        // wheel() dispatches input without waiting for the browser's scrolling
        // to finish. Reach the intended list boundary before keyboard navigation
        // so a pending wheel frame cannot move the newly selected first option.
        await expect.poll(() => results.evaluate((element) =>
          Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop),
        )).toBeLessThanOrEqual(1);
        await expect.poll(() => page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual(position);
        await page.keyboard.press("Alt+Home");
        await expect(input).toHaveAttribute("aria-activedescendant", "nexion-command-0");
        await expect(options.first()).toBeInViewport({ ratio: 1 });
        await page.keyboard.press("Escape");
        await expect(search).toHaveCount(0);
        await expect(searchTrigger).toBeFocused();
        await expect.poll(() => page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual(position);
        await stableWidth(page);

        const moreTrigger = page.getByRole("button", { name: "More navigation", exact: true });
        await moreTrigger.focus();
        await page.keyboard.press("Enter");
        const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
        await expect(menu).toBeInViewport({ ratio: 1 });
        await expect(menu.getByRole("button", { name: "Close navigation menu", exact: true })).toBeFocused();
        // Walk actual menu controls with focus; in short landscape this scrolls
        // the menu to its last action without invoking any navigation or logout.
        const controls = menu.locator("a[href]:visible, button:not(:disabled):visible");
        for (let index = 0; index < await controls.count(); index += 1) {
          await controls.nth(index).focus();
          await expect(controls.nth(index)).toBeInViewport({ ratio: 1 });
          await expect.poll(() => page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual(position);
        }
        await expectControlsWithinViewport(menu);
        await expectNonOverlappingControls(menu);
        await expectNoHorizontalOverflow(page);
        expect(await page.locator("#main-content").evaluate((element) => element.getBoundingClientRect().left)).toBe(mainLeft);
        await menu.hover();
        await page.mouse.wheel(0, 1000);
        await expect.poll(() => page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual(position);
        await page.screenshot({ path: testInfo.outputPath(`more-scroll-contained-${viewport.width}.png`), animations: "disabled" });
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
        await expect(moreTrigger).toBeFocused();
        await expect.poll(() => page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))).toEqual(position);
        await stableWidth(page);
      });
    }
  });

  test("admin tables keep horizontal scrolling inside the table rather than panning the page", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await loginViaApi(page, "admin", testInfo);
    await page.goto(appUrl("/admin"));
    await stablePage(page);
    for (const viewport of [viewports[0]!, viewports[3]!, viewports[4]!]) {
      await test.step(`Admin at ${viewport.width}x${viewport.height}`, async () => {
        await page.setViewportSize(viewport);
        await page.getByRole("tab", { name: "Overview", exact: true }).click();
        await stableWidth(page);
        await reachBottom(page);
        await page.getByRole("tab", { name: "Users", exact: true }).click();
        const table = page.locator(".admin-table-scroll");
        await expect(table).toBeVisible();
        await expect(table).toHaveAttribute("data-horizontal-scroll", "");
        await expect(table).toHaveCSS("overflow-x", /auto|scroll/);
        await expect(table).toHaveCSS("overscroll-behavior-x", /contain|none/);
        await stableWidth(page);
        await table.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
        await expect.poll(() => table.evaluate((element) => Math.abs(element.scrollWidth - element.clientWidth - element.scrollLeft))).toBeLessThanOrEqual(2);
        await expect.poll(() => page.evaluate(() => window.scrollX)).toBe(0);
        const firstRowActions = table.locator(".admin-row-actions").first();
        await expect(firstRowActions).toBeVisible();
        const bounds = await firstRowActions.boundingBox();
        if (!bounds) throw new Error("The real user table must have reachable moderation actions");
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width + 1);
        await reachBottom(page);
        await table.evaluate((element) => { element.scrollLeft = 0; });
        await page.screenshot({ path: testInfo.outputPath(`admin-table-contained-${viewport.width}.png`), animations: "disabled" });
      });
    }
  });
});
