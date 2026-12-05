import { expect, test, type Page } from "@playwright/test";
import {
  expectAccessibleSmoke,
  expectControlsWithinViewport,
  expectNoHorizontalOverflow,
  expectNonOverlappingControls,
  expectTextContrast,
} from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { appUrl, loginViaApi } from "./support/nexus";

const homeViewports = [
  { width: 1440, height: 1000 },
  { width: 1280, height: 900 },
  { width: 1024, height: 900 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 320, height: 800 },
];

async function waitForHome(page: Page) {
  await page.goto(appUrl("/home"));
  await expect(page.locator(".home-dashboard h1")).toBeVisible();
  await expect(page.locator(".home-dashboard .loading-state")).toHaveCount(0);
  await expect(page.locator(".today-nexus")).toBeVisible();
}

async function expectHomeMotionSettled(page: Page) {
  await expect.poll(() => page.locator(".home-dashboard").evaluate((element) =>
    element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length,
  ), { message: "Home should settle after its brief entrance, without perpetual decorative motion" }).toBe(0);
}

test.describe("focused home layout", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly exercises six desktop, tablet, and mobile viewport sizes.");
  });

  test("live Home remains aligned, readable, and actionable at every breakpoint in both themes", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "designer", testInfo);
    await waitForHome(page);
    const main = page.locator(".home-dashboard");
    const today = main.locator(".today-nexus");
    const overview = main.getByRole("region", { name: "Your next steps" });

    for (const theme of ["light", "dark"] as const) {
      await selectApplicationTheme(page, theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

      for (const viewport of homeViewports) {
        await page.setViewportSize(viewport);
        await page.mouse.move(0, 0);
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await expectHomeMotionSettled(page);
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(main);
        await expectNonOverlappingControls(main);
        await expectAccessibleSmoke(page);
        await expect(main.locator(".today-topline .eyebrow")).toBeVisible();
        await expect(today.getByRole("link", { name: "Discover this connection" })).toHaveAttribute("href", /\/matches\/[^/]+$/u);
        await expectTextContrast(main.locator("h1"));
        await expectTextContrast(today.locator(".today-person-head h2"));
        await expectTextContrast(today.locator(".today-person-head p"));
        await expectTextContrast(today.getByRole("link", { name: "Discover this connection" }));
        const homeFont = await main.evaluate((element) => getComputedStyle(element).fontFamily);
        await expect(main.locator("h1")).toHaveCSS("font-family", homeFont);
        const actionFonts = await main.locator(".home-welcome .button, .today-actions .button").evaluateAll((elements) =>
          elements.map((element) => getComputedStyle(element).fontFamily),
        );
        expect(actionFonts.length).toBeGreaterThanOrEqual(4);
        expect(actionFonts, "Home headings and actions should use the same configured display font").toEqual(actionFonts.map(() => homeFont));

        const featureBounds = await main.locator(".home-feature-grid").boundingBox();
        const todayBounds = await today.boundingBox();
        const overviewBounds = await overview.boundingBox();
        expect(featureBounds).not.toBeNull();
        expect(todayBounds).not.toBeNull();
        expect(overviewBounds).not.toBeNull();
        if (!featureBounds || !todayBounds || !overviewBounds) throw new Error("Home's connected panels must have visible bounds.");
        expect(featureBounds.width).toBeLessThanOrEqual(1241);
        if (viewport.width > 1050) {
          expect(Math.abs(todayBounds.y - overviewBounds.y), "The featured recommendation and next steps should share a top edge").toBeLessThanOrEqual(2);
          expect(overviewBounds.x, "The next steps should sit beside the recommendation on desktop").toBeGreaterThanOrEqual(todayBounds.x + todayBounds.width);
        } else {
          expect(overviewBounds.y, "The next steps should follow the recommendation on compact screens").toBeGreaterThanOrEqual(todayBounds.y + todayBounds.height);
          expect(Math.abs(todayBounds.x - overviewBounds.x), "Stacked panels should share their left edge").toBeLessThanOrEqual(2);
        }

        if ([390, 1440].includes(viewport.width)) {
          await page.screenshot({ path: testInfo.outputPath(`home-${theme}-${viewport.width}.png`), fullPage: true });
          await page.screenshot({ path: testInfo.outputPath(`home-${theme}-${viewport.width}-viewport.png`) });
        }
      }
    }
    expect(pageErrors, "Home must not introduce hydration or browser runtime errors").toEqual([]);
    expect(violations, "Home's animations and layout must respect the enforced CSP").toEqual([]);
  });

  test("reduced motion leaves Home static and all recommendation actions keyboard accessible", async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await loginViaApi(page, "engineer", testInfo);
    await waitForHome(page);
    await expectHomeMotionSettled(page);
    await expect(page.locator("html")).toHaveCSS("scroll-behavior", "auto");
    const actions = page.locator(".today-actions");
    const discover = actions.getByRole("link", { name: "Discover this connection" });
    const save = actions.getByRole("button", { name: "Save for later", exact: true });
    const pass = actions.getByRole("button", { name: "Pass", exact: true });
    await discover.focus();
    await expect(discover).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(save).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(pass).toBeFocused();
    for (const viewport of [homeViewports[0]!, homeViewports[4]!]) {
      await page.setViewportSize(viewport);
      await expectHomeMotionSettled(page);
      await expectNoHorizontalOverflow(page);
      await expectControlsWithinViewport(actions);
      await expectNonOverlappingControls(actions);
    }
  });
});
