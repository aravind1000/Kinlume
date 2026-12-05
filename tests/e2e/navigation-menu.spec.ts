import { expect, test, type Locator } from "@playwright/test";
import {
  expectControlsWithinViewport,
  expectNoHorizontalOverflow,
  expectNonOverlappingControls,
  expectTextContrast,
} from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { appUrl, loginViaApi } from "./support/nexus";
import { selectApplicationTheme } from "./support/theme";

const secondaryDestinations = [
  ["Matches", "/matches"],
  ["Circles", "/circles"], ["Events", "/events"], ["Journeys", "/journeys"],
  ["Kinlume Agent", "/agent"], ["Human Compiler", "/compiler"],
  ["Constellations", "/constellations"], ["Referrals", "/referrals"],
  ["View plan", "/billing"], ["Settings", "/settings"], ["Help & safety", "/help"],
] as const;
const primaryRoutes = ["/home", "/discover", "/connections", "/messages", "/opportunities", "/profile"];

async function expectDistinctSecondaryDestinations(menu: Locator, mobile = false): Promise<void> {
  for (const [name, href] of secondaryDestinations) {
    await expect(menu.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
  }
  const hrefs = await menu.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(hrefs.slice(mobile ? 1 : 0)).toEqual(secondaryDestinations.map(([, href]) => href));
  expect(new Set(hrefs).size).toBe(hrefs.length);
  for (const href of primaryRoutes.filter((route) => !mobile || route !== "/connections")) expect(hrefs).not.toContain(href);
  if (mobile) await expect(menu.getByRole("link", { name: "Connection requests", exact: true })).toHaveAttribute("href", "/connections");
  await expect(menu.getByRole("navigation", { name: "Secondary navigation" }).getByRole("link")).toHaveCount(8);
  await expect(menu.locator('a[href="/profile"]')).toHaveCount(0);
  await expect(menu.getByRole("button", { name: "Log out", exact: true })).toBeVisible();
}

test.describe("header navigation menu", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly covers desktop, tablet, and narrow mobile viewports.");
  });

  test("desktop More keeps only distinct secondary links while primary destinations stay in the header", async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    const cspViolations = await installCspRecorder(page);
    const browserErrors: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    await loginViaApi(page, "designer", testInfo);
    await page.goto(appUrl("/home"));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    for (const width of [1440, 1024, 901]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator("aside.sidebar, #nexus-primary-sidebar")).toHaveCount(0);
      await expect(page.locator(".app-column")).toHaveCSS("margin-left", "0px");
      const column = await page.locator(".app-column").boundingBox();
      expect(column?.x).toBe(0);
      // Fill the body's content box. The root's clientWidth can still include
      // a reserved stable gutter before this page needs a vertical scrollbar.
      const layoutWidth = await page.evaluate(() => document.body.getBoundingClientRect().width);
      expect(column?.width).toBe(layoutWidth);
      await expect(page.getByRole("banner")).toHaveCSS("height", "56px");
      await expectNoHorizontalOverflow(page);
      await expectControlsWithinViewport(page.getByRole("banner"));
      await expectNonOverlappingControls(page.getByRole("banner"));
      for (const href of primaryRoutes.filter((href) => href !== "/profile")) {
        await expect(page.getByRole("navigation", { name: "Network shortcuts" }).locator(`a[href="${href}"]`)).toBeVisible();
      }
      await expect(page.getByRole("banner").getByRole("link", { name: "View your profile" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Home overview" })).toHaveAttribute("aria-current", "page");
      await page.screenshot({ path: testInfo.outputPath(`full-width-home-${width}.png`) });

      const trigger = page.getByRole("button", { name: "More navigation", exact: true });
      await trigger.focus();
      await page.keyboard.press("Enter");
      const menu = page.getByRole("dialog", { name: "More navigation" });
      await expect(menu).toHaveAttribute("aria-modal", "true");
      await expect(trigger).toHaveAttribute("aria-expanded", "true");
      await expectDistinctSecondaryDestinations(menu);
      await expect(menu.getByRole("navigation", { name: "Secondary navigation" }).getByRole("group")).toHaveCount(2);
      await expect(menu.getByRole("heading", { name: "More", exact: true })).toBeVisible();
      await expect(menu.locator('[aria-current="page"]')).toHaveCount(0);
      const menuBounds = await menu.boundingBox();
      expect(menuBounds?.width).toBeLessThanOrEqual(480);
      await expectControlsWithinViewport(menu);
      await expectNonOverlappingControls(menu);
      await page.screenshot({ path: testInfo.outputPath(`more-navigation-${width}.png`) });
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
    }
    expect(browserErrors).toEqual([]);
    expect(cspViolations).toEqual([]);
  });

  test("narrow mobile screens retain all options, readable themes, and five bottom tabs", async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await loginViaApi(page, "engineer", testInfo);
    await page.goto(appUrl("/home"));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    for (const [width, theme] of [[390, "light"], [320, "dark"]] as const) {
      await page.setViewportSize({ width, height: 600 });
      await selectApplicationTheme(page, theme);
      await expect(page.getByRole("banner")).toHaveCSS("height", "56px");
      await expect(page.locator(".app-column")).toHaveCSS("margin-left", "0px");
      await expect(page.locator("aside.sidebar, #nexus-primary-sidebar")).toHaveCount(0);
      const mobileNavigation = page.getByRole("navigation", { name: "Mobile navigation" });
      await expect(mobileNavigation.getByRole("link")).toHaveCount(5);
      for (const href of primaryRoutes.filter((href) => href !== "/connections")) {
        await expect(mobileNavigation.locator(`a[href="${href}"]`)).toBeVisible();
      }
      await expect(page.getByRole("banner").getByRole("link", { name: "Connection requests" })).toBeHidden();
      const trigger = page.getByRole("button", { name: "More navigation", exact: true });
      await trigger.click();
      const menu = page.getByRole("dialog", { name: "More navigation" });
      await expectDistinctSecondaryDestinations(menu, true);
      await expect(menu).toBeInViewport({ ratio: 1 });
      await expectControlsWithinViewport(menu);
      await expectNonOverlappingControls(menu);
      await expectNoHorizontalOverflow(page);
      await menu.getByRole("link", { name: "Matches", exact: true }).scrollIntoViewIfNeeded();
      await expectTextContrast(menu.getByRole("link", { name: "Matches", exact: true }));
      await page.screenshot({ path: testInfo.outputPath(`more-mobile-${width}-${theme}.png`) });
      for (const name of ["Human Compiler", "View plan", "Settings", "Help & safety"]) {
        const link = menu.getByRole("link", { name, exact: true });
        await link.scrollIntoViewIfNeeded();
        await expect(link).toBeInViewport({ ratio: 1 });
      }
      await expectTextContrast(menu.getByRole("link", { name: "Settings", exact: true }));
      await menu.getByRole("link", { name: "Referrals", exact: true }).click();
      await expect(page).toHaveURL(/\/referrals$/u);
      await expect(menu).toHaveCount(0);
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await expect(trigger).toHaveAttribute("data-active", "true");
      await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
      await expectNoHorizontalOverflow(page);
      await trigger.click();
      await expect(menu.getByRole("link", { name: "Referrals", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(menu.locator('[aria-current="page"]')).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  });

  test("More contains keyboard focus, closes predictably, and hands off to global search", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginViaApi(page, "mentor", testInfo);
    await page.goto(appUrl("/home"));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const trigger = page.getByRole("button", { name: "More navigation", exact: true });
    const menu = page.getByRole("dialog", { name: "More navigation" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const close = menu.getByRole("button", { name: "Close navigation menu" });
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(menu.getByRole("button", { name: "Log out" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.click();
    await close.click();
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await menu.locator("..").click({ position: { x: 4, y: 4 } });
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.click();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(menu).toHaveCount(0);
    const search = page.getByRole("dialog", { name: "Search Kinlume" });
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(search.getByRole("combobox")).toBeFocused();
    await search.getByRole("combobox").fill("Circles");
    // Typed queries now prioritize searching the network; the page shortcut is next.
    await page.keyboard.press("ArrowDown");
    await expect(search.getByRole("option", { name: "Circles", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/circles$/u);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
  });
});
