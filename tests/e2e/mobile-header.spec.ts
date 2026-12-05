import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { appUrl, loginViaApi } from "./support/nexus";
import { selectApplicationTheme } from "./support/theme";

test.use({ channel: process.env.NEXUS_SCROLL_BROWSER_CHANNEL === "msedge" ? "msedge" : undefined });

const widths = [320, 360, 361, 375, 390, 396, 414, 430, 540, 600, 601, 768, 820, 900, 901, 1024];

async function settle(page: Page) {
  await expect(page.locator("#main-content h1")).toBeVisible();
  await expect(page.locator(".standalone-state, .loading-state")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function expectContainedPaint(control: Locator) {
  const outside = await control.evaluate((element) => {
    const parent = element.getBoundingClientRect();
    const outside: { node: string; left: number; right: number; top: number; bottom: number }[] = [];
    for (const child of element.querySelectorAll("svg, img, span")) {
      const style = getComputedStyle(child);
      const rect = child.getBoundingClientRect();
      if (style.display === "none" || style.visibility !== "visible" || !rect.width || !rect.height || child.classList.contains("sr-only")) continue;
      if (rect.left < parent.left - .5 || rect.right > parent.right + .5 || rect.top < parent.top - .5 || rect.bottom > parent.bottom + .5) {
        outside.push({ node: child.outerHTML.slice(0, 180), left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
      }
    }
    return outside;
  });
  expect(outside, "Icons, avatar photos, labels and notification badges must fit inside their actual action").toEqual([]);
}

async function expectHeader(page: Page, width: number) {
  const banner = page.getByRole("banner");
  await expect(banner).toHaveCSS("height", "56px");
  await expectNoHorizontalOverflow(page);
  await expectControlsWithinViewport(banner);
  await expectNonOverlappingControls(banner);
  const logo = banner.getByRole("link", { name: "Kinlume home", exact: true });
  const search = banner.getByRole("button", { name: "Open search", exact: true });
  const photo = banner.getByRole("link", { name: "View your profile", exact: true });
  const notifications = banner.getByRole("link", { name: /^Notifications,/ });
  const more = banner.getByRole("button", { name: "More navigation", exact: true });
  await expect(logo).toHaveAttribute("href", "/home");
  await expect(logo.locator(".nexus-mark svg")).toBeVisible();
  for (const control of [logo, search, photo, notifications, more]) {
    await expect(control).toBeInViewport({ ratio: 1 });
    await expectContainedPaint(control);
    if (width <= 600) {
      const bounds = await control.boundingBox();
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
    }
  }
  // A button box can fit while its icon/text spills outside it. Compare the
  // actual text range too, not just interactive rectangles/document width.
  const label = await search.evaluate((element) => {
    const span = element.querySelector("span");
    if (!span) throw new Error("Search must retain a visible label");
    const range = document.createRange();
    range.selectNodeContents(span);
    const rect = range.getBoundingClientRect();
    const button = element.getBoundingClientRect();
    const icon = element.querySelector("svg")!.getBoundingClientRect();
    return { text: span.textContent, textLeft: rect.left, textRight: rect.right, iconRight: icon.right, buttonRight: button.right };
  });
  expect(label.text).toContain("Search");
  expect(label.textLeft).toBeGreaterThanOrEqual(label.iconRight);
  expect(label.textRight).toBeLessThanOrEqual(label.buttonRight);
  if (width <= 600) {
    const controls = banner.locator("a[href]:visible, button:visible");
    await expect(controls).toHaveCount(5);
    await expect(logo).toBeVisible();
    await expect(logo.locator(".nexus-wordmark")).toBeHidden();
    await expect(more.locator(":scope > span")).toBeHidden();
    await expect(banner.getByRole("link", { name: "Connection requests", exact: true })).toBeHidden();
    await expect(banner.getByRole("button", { name: /Switch to (?:light|dark) theme/ })).toBeHidden();
    const ordered = [logo, search, more, notifications, photo];
    const bounds = await Promise.all(ordered.map((item) => item.boundingBox()));
    for (let index = 0; index < bounds.length; index += 1) {
      expect(bounds[index]!.y).toBeCloseTo(bounds[0]!.y, 1);
      if (index > 0) expect(bounds[index]!.x).toBeGreaterThanOrEqual(bounds[index - 1]!.x + bounds[index - 1]!.width);
    }
    await logo.focus();
    for (const control of ordered.slice(1)) {
      await page.keyboard.press("Tab");
      await expect(control).toBeFocused();
    }
  } else {
    await expect(more.locator(":scope > span")).toHaveText("More");
    await expect(more.locator(":scope > span")).toBeVisible();
    await expect(banner.getByRole("link", { name: "Connection requests", exact: true })).toBeVisible();
    await expect(banner.getByRole("button", { name: /Switch to (?:light|dark) theme/ })).toBeVisible();
  }
  const navigation = page.getByRole("navigation", { name: "Mobile navigation", exact: true });
  if (width <= 900) {
    await expect(navigation).toBeInViewport({ ratio: 1 });
    await expect(navigation.getByRole("link")).toHaveCount(5);
  } else await expect(navigation).toBeHidden();
}

test.describe("mobile application header", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "The suite explicitly creates both touch and fine-pointer contexts.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Authentication runs only against the disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Header checks require the exact guarded nexus_test database.");
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  for (const touch of [false, true]) {
    test(`${touch ? "touch" : "fine-pointer"} header keeps the logo and four phone actions inside one row with icon-only More`, async ({ browser }, testInfo) => {
      test.setTimeout(180_000);
      const context = await browser.newContext({ viewport: { width: 320, height: 844 }, hasTouch: touch, isMobile: touch, deviceScaleFactor: touch ? 2 : 1, reducedMotion: "reduce" });
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        // Only the remote demo image is made deterministic. Authentication,
        // profile data, unread count and navigation still use the real API.
        await page.route("https://api.dicebear.com/**", (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#dbeafe"/><circle cx="48" cy="38" r="19" fill="#315a80"/><path d="M15 96a33 33 0 0 1 66 0" fill="#315a80"/></svg>' }));
        const csp = await installCspRecorder(page);
        await loginViaApi(page, "founder", testInfo);
        await page.goto(appUrl("/home"));
        await settle(page);
        const avatar = page.getByRole("banner").locator(".topbar-profile img");
        await expect(avatar).toBeVisible();
        await expect.poll(() => avatar.evaluate((element) => element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0)).toBe(true);
        await expect(page.getByRole("banner").locator(".notification-count-badge")).toBeVisible();
        expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(touch);
        for (const theme of ["light", "dark"] as const) {
          await selectApplicationTheme(page, theme);
          for (const width of widths) await test.step(`${theme} ${width}px`, async () => {
            await page.setViewportSize({ width, height: width > 600 ? 900 : 844 });
            await expectHeader(page, width);
            if ([320, 375, 390, 396, 600, 601, 900, 901].includes(width)) await page.screenshot({ path: testInfo.outputPath(`header-${theme}-${width}.png`), animations: "disabled" });
          });
        }
        await test.step("UI-only 99+ badge stress fixture stays inside its target", async () => {
          // This response fixture exercises the widest badge without creating
          // fake notifications or modifying any persisted notification state.
          await page.route("**/api/notifications?limit=1", async (route) => {
            const response = await route.fetch();
            const payload = await response.json() as { data: Record<string, unknown> };
            await route.fulfill({ response, json: { ...payload, data: { ...payload.data, unreadCount: 123 } } });
          });
          await page.reload();
          await settle(page);
          await expect(page.getByRole("banner").locator(".notification-count-badge")).toHaveText("99+");
          for (const width of [320, 360, 375, 390, 396, 600, 601]) {
            await page.setViewportSize({ width, height: 844 });
            await expectHeader(page, width);
          }
          await page.setViewportSize({ width: 320, height: 844 });
          await page.screenshot({ path: testInfo.outputPath("header-99-plus-320.png"), animations: "disabled" });
        });
        expect(errors).toEqual([]);
        expect(csp).toEqual([]);
      } catch (error) {
        await page.screenshot({ path: testInfo.outputPath("header-failure.png"), animations: "disabled" });
        throw error;
      } finally { await context.close(); }
    });
  }

  test("phone More retains connections and theme, survives breakpoint changes, and header actions navigate", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(12_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await loginViaApi(page, "founder", testInfo);
    await page.goto(appUrl("/home"));
    await settle(page);
    const trigger = page.getByRole("button", { name: "More navigation", exact: true });
    const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
    await trigger.click();
    const close = menu.getByRole("button", { name: "Close navigation menu", exact: true });
    await expect(close).toBeFocused();
    await expect(menu.getByRole("link", { name: "Connection requests", exact: true })).toHaveAttribute("href", "/connections");
    for (const theme of ["dark", "light"] as const) {
      await selectApplicationTheme(page, theme);
      await expect(menu).toBeVisible();
    }
    await menu.getByRole("link", { name: "Connection requests", exact: true }).focus();
    await page.setViewportSize({ width: 601, height: 844 });
    await expect(close).toBeFocused();
    for (const viewport of [{ width: 600, height: 600 }, { width: 601, height: 600 }, { width: 900, height: 600 }, { width: 901, height: 600 }, { width: 320, height: 480 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await expect(menu).toBeInViewport({ ratio: 1 });
      await expectNoHorizontalOverflow(page);
      await expectNonOverlappingControls(menu);
      const utilities = menu.getByRole("link", { name: "Connection requests", exact: true });
      if (viewport.width <= 600) await expect(utilities).toBeVisible();
      else await expect(utilities).toBeHidden();
      await close.focus();
      await page.keyboard.press("Shift+Tab");
      await expect(menu.getByRole("button", { name: "Log out", exact: true })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();
      const controls = menu.locator("a[href]:visible, button:not(:disabled):visible");
      for (let index = 0; index < await controls.count(); index += 1) {
        await controls.nth(index).focus();
        await expect(controls.nth(index)).toBeInViewport({ ratio: 1 });
        await expect(close).toBeInViewport({ ratio: 1 });
      }
    }
    await menu.getByRole("link", { name: "Connection requests", exact: true }).click();
    await expect(page).toHaveURL(appUrl("/connections"));
    await expect(menu).toHaveCount(0);
    await settle(page);
    const banner = page.getByRole("banner");
    await banner.getByRole("button", { name: "Open search", exact: true }).click();
    const search = page.getByRole("dialog", { name: "Search Kinlume", exact: true });
    await expect(search).toBeInViewport({ ratio: 1 });
    await expect(search.getByRole("combobox")).toBeFocused();
    await search.getByRole("combobox").fill("Circles");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(appUrl("/circles"));
    await expect(search).toHaveCount(0);
    await settle(page);
    await banner.getByRole("link", { name: /^Notifications,/ }).click();
    await expect(page).toHaveURL(appUrl("/notifications"));
    await settle(page);
    await banner.getByRole("link", { name: "View your profile", exact: true }).click();
    await expect(page).toHaveURL(appUrl("/profile"));
    await settle(page);
    await expectHeader(page, 390);
    await banner.getByRole("link", { name: "Kinlume home", exact: true }).click();
    await expect(page).toHaveURL(appUrl("/home"));
    await settle(page);
    await expectHeader(page, 390);
  });
});
