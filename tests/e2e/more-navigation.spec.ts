import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { appUrl, loginViaApi } from "./support/nexus";
import { selectApplicationTheme } from "./support/theme";

const viewports = [
  { width: 1440, height: 900 }, { width: 1280, height: 720 },
  { width: 768, height: 1024 }, { width: 390, height: 844 },
  { width: 320, height: 700 }, { width: 667, height: 375 },
];
const destinations = [
  ["Matches", "/matches"], ["Circles", "/circles"], ["Events", "/events"], ["Journeys", "/journeys"],
  ["Kinlume Agent", "/agent"], ["Human Compiler", "/compiler"], ["Constellations", "/constellations"], ["Referrals", "/referrals"],
  ["View plan", "/billing"], ["Settings", "/settings"], ["Help & safety", "/help"],
] as const;

async function expectNoConnectionIndicator(page: Page, menu?: Locator) {
  await expect(page.locator(".engagement-connection-status")).toHaveCount(0);
  await expect(page.getByRole("banner").getByText(/^(Live updates|Updates delayed|Updates paused|Session ended|Connecting|Updates idle)$/)).toHaveCount(0);
  if (menu) {
    await expect(menu.getByRole("status")).toHaveCount(0);
    await expect(menu.getByText(/^(Live updates|Updates delayed|Updates paused|Session ended|Connecting|Updates idle)$/)).toHaveCount(0);
  }
}

async function expectDestinations(menu: Locator, mobile: boolean) {
  const navigation = menu.getByRole("navigation", { name: "Secondary navigation", exact: true });
  await expect(navigation.getByRole("link")).toHaveCount(8);
  for (const group of ["Community", "Tools & teams"]) await expect(navigation.getByRole("group", { name: group, exact: true }).getByRole("link")).toHaveCount(4);
  const links = menu.getByRole("link");
  await expect(links).toHaveCount(mobile ? 12 : 11);
  const hrefs = await links.evaluateAll((items) => items.map((item) => item.getAttribute("href")));
  expect(hrefs.slice(mobile ? 1 : 0)).toEqual(destinations.map(([, path]) => path));
  expect(new Set(hrefs).size).toBe(mobile ? 12 : 11);
  if (mobile) await expect(menu.getByRole("link", { name: "Connection requests", exact: true })).toHaveAttribute("href", "/connections");
  for (const [label, path] of destinations) {
    const link = menu.getByRole("link", { name: label, exact: true });
    await expect(link).toHaveAttribute("href", path);
    await expect(link.locator("svg")).toHaveCount(1);
  }
  for (const path of ["/home", "/discover", "/messages", "/opportunities", "/profile"]) await expect(menu.locator(`a[href="${path}"]`)).toHaveCount(0);
  if (!mobile) await expect(menu.getByRole("link", { name: "Connection requests", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("button", { name: "Log out", exact: true })).toBeVisible();
}

test.describe("compact More application menu", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly covers desktop, tablet, mobile and short landscape.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Login sessions run only against the opted-in disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("More navigation requires the exact guarded nexus_test database.");
    await page.emulateMedia({ reducedMotion: "reduce" });
    page.setDefaultTimeout(12_000);
  });

  test("distinct icon shortcuts stay compact and keyboard accessible in both themes at six sizes", async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    await loginViaApi(page, "founder", testInfo);
    await page.goto(appUrl("/home"));
    await expect(page.locator("#main-content h1")).toBeVisible();
    await expect(page.locator(".loading-state")).toHaveCount(0);
    for (const theme of ["light", "dark"] as const) {
      await selectApplicationTheme(page, theme);
      for (const viewport of viewports) {
        await test.step(`${theme} ${viewport.width}x${viewport.height}`, async () => {
          await page.setViewportSize(viewport);
          await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
          const trigger = page.getByRole("button", { name: "More navigation", exact: true });
          await trigger.focus();
          await page.keyboard.press("Enter");
          const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
          const close = menu.getByRole("button", { name: "Close navigation menu", exact: true });
          await expect(menu).toHaveAttribute("aria-modal", "true");
          await expect(trigger).toHaveAttribute("aria-expanded", "true");
          await expect(close).toBeFocused();
          await expect(menu).toBeInViewport({ ratio: 1 });
          await expect(menu).toHaveCSS("animation-name", "none");
          await expectDestinations(menu, viewport.width <= 600);
          await expectNoConnectionIndicator(page, menu);
          await expect(menu.locator('[aria-current="page"]')).toHaveCount(0);
          const bounds = await menu.boundingBox();
          if (!bounds) throw new Error("More must have a visible bounded panel");
          expect(bounds.width).toBeLessThanOrEqual(440);
          expect(bounds.height).toBeLessThanOrEqual(viewport.height - 64);
          const initialClose = await close.boundingBox();
          const body = menu.getByRole("navigation", { name: "Secondary navigation" }).locator("..");
          await expect(body).toHaveCSS("overflow-y", "auto");
          await expect(body).toHaveCSS("overscroll-behavior-y", "contain");
          await expectTextContrast(menu.getByRole("heading", { name: "More", exact: true }));
          await expectTextContrast(menu.getByRole("heading", { name: "Community", exact: true }));
          await expectTextContrast(menu.getByRole("link", { name: "Matches", exact: true }));
          await expectNoHorizontalOverflow(page);
          await expectControlsWithinViewport(menu);
          await expectNonOverlappingControls(menu);

          // Actual keyboard focus must reach every icon and account action;
          // the heading/close control remains fixed while only the body moves.
          const controls = menu.locator("a[href]:visible, button:not(:disabled):visible");
          for (let index = 0; index < await controls.count(); index += 1) {
            await controls.nth(index).focus();
            await expect(controls.nth(index)).toBeInViewport({ ratio: 1 });
            await expect(close).toBeInViewport({ ratio: 1 });
            expect(await close.boundingBox()).toEqual(initialClose);
          }
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expectTextContrast(menu.getByRole("button", { name: "Log out", exact: true }));
          await expectNonOverlappingControls(menu);
          await page.keyboard.press("Tab");
          await expect(close).toBeFocused();
          await page.keyboard.press("Shift+Tab");
          await expect(menu.getByRole("button", { name: "Log out", exact: true })).toBeFocused();
          if (viewport.height < 480) expect(await body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
          if ([1440, 390, 667].includes(viewport.width)) {
            await page.screenshot({ path: testInfo.outputPath(`more-${theme}-${viewport.width}.png`), animations: "disabled" });
          }
          await page.keyboard.press("Escape");
          await expect(menu).toHaveCount(0);
          await expect(trigger).toBeFocused();
          await expect(trigger).toHaveAttribute("aria-expanded", "false");
          await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
          await expectNoHorizontalOverflow(page);
          expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual({ x: 0, y: 0 });
        });
      }
    }
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("Matches and account shortcuts navigate to real pages and the menu closes predictably", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await loginViaApi(page, "founder", testInfo);
    for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.goto(appUrl("/home"));
      await expect(page.locator("#main-content h1")).toBeVisible();
      const trigger = page.getByRole("button", { name: "More navigation", exact: true });
      for (const [label, path] of [["Matches", "/matches"], ["View plan", "/billing"], ["Settings", "/settings"], ["Help & safety", "/help"]] as const) {
        await trigger.click();
        const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
        await menu.getByRole("link", { name: label, exact: true }).click();
        await expect(page).toHaveURL(appUrl(path));
        await expect(menu).toHaveCount(0);
        await expect(page.locator("#main-content h1")).toBeVisible();
        await expect(trigger).toHaveAttribute("data-active", "true");
        await expectNoConnectionIndicator(page);
        await expectNoHorizontalOverflow(page);
        if (path === "/matches") {
          await trigger.click();
          await expect(menu.getByRole("link", { name: "Matches", exact: true })).toHaveAttribute("aria-current", "page");
          await expect(menu.locator('[aria-current="page"]')).toHaveCount(1);
          await menu.getByRole("button", { name: "Close navigation menu", exact: true }).click();
          await expect(menu).toHaveCount(0);
          await expect(trigger).toBeFocused();
        }
      }
      await trigger.click();
      const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
      await menu.locator("..").click({ position: { x: 4, y: 4 } });
      await expect(menu).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  });
});
