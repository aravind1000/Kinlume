import { expect, test } from "@playwright/test";
import {
  expectAccessibleSmoke,
  expectControlsWithinViewport,
  expectNoHorizontalOverflow,
  expectNonOverlappingControls,
  expectTextContrast,
} from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { appUrl, loginViaApi } from "./support/nexus";

const alignmentViewports = [
  { width: 320, height: 800 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1280, height: 900 },
  { width: 1440, height: 1000 },
];

test.describe("polished responsive interface", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly covers five narrow-to-wide viewports; touch navigation also has mobile coverage.");
  });

  test("public pages and authentication forms align from 320px to 1440px", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    for (const pathname of ["/", "/login", "/signup", "/forgot-password"]) {
      await page.goto(appUrl(pathname));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      for (const viewport of alignmentViewports) {
        await page.setViewportSize(viewport);
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(page.locator("main"));
        await expectAccessibleSmoke(page);
        if (pathname === "/" || pathname === "/login") {
          await page.screenshot({ path: testInfo.outputPath(`${pathname === "/" ? "landing" : "login"}-${viewport.width}.png`), fullPage: true });
        }
      }
    }
  });

  test("home, discovery, and profile forms fit all five viewport sizes", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await loginViaApi(page, "designer", testInfo);
    for (const pathname of ["/home", "/discover", "/profile/edit"]) {
      await page.goto(appUrl(pathname));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator(".loading-state")).toHaveCount(0);
      for (const viewport of alignmentViewports) {
        await page.setViewportSize(viewport);
        await expectNoHorizontalOverflow(page);
        await expect(page.getByRole("banner")).toHaveCSS("height", "56px");
        await expectControlsWithinViewport(page.getByRole("banner"));
        await expectNonOverlappingControls(page.getByRole("banner"));
        await expectControlsWithinViewport(page.locator("main"));
        if (pathname === "/home") await expect(page.locator(".today-topline .eyebrow")).toBeVisible();
        await expectAccessibleSmoke(page);
        await page.screenshot({ path: testInfo.outputPath(`${pathname.replaceAll("/", "-").slice(1)}-${viewport.width}.png`), fullPage: true });
        if ((pathname === "/home" || pathname === "/discover") && [390, 1440].includes(viewport.width)) {
          await page.screenshot({ path: testInfo.outputPath(`${pathname.slice(1)}-${viewport.width}-viewport.png`) });
        }
      }
      await page.getByRole("button", { name: "Switch to dark theme" }).click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await expectTextContrast(page.getByRole("heading", { level: 1 }));
      for (const viewport of [alignmentViewports[4]!, alignmentViewports[1]!]) {
        await page.setViewportSize(viewport);
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(page.getByRole("banner"));
        await page.screenshot({ path: testInfo.outputPath(`${pathname.replaceAll("/", "-").slice(1)}-dark-${viewport.width}.png`), fullPage: true });
        if (pathname === "/home" || pathname === "/discover") {
          await page.screenshot({ path: testInfo.outputPath(`${pathname.slice(1)}-dark-${viewport.width}-viewport.png`) });
        }
      }
      await page.getByRole("button", { name: "Switch to light theme" }).click();
    }
    for (const width of [901, 1150]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.getByRole("banner")).toHaveCSS("height", "56px");
      await expect(page.locator(".sidebar")).toHaveCount(0);
      await expect(page.locator(".app-column")).toHaveCSS("margin-left", "0px");
      await expectControlsWithinViewport(page.getByRole("banner"));
      await expectNonOverlappingControls(page.getByRole("banner"));
    }
  });

  test("primary text, form labels, and calls to action retain readable contrast in both themes", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(appUrl("/"));
    for (const theme of ["light", "dark"] as const) {
      if (await page.locator("html").getAttribute("data-theme") !== theme) {
        await page.getByRole("button", { name: `Switch to ${theme} theme` }).click();
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expectTextContrast(page.locator(".hero-copy h1"));
      await expectTextContrast(page.locator(".hero-copy > p"));
      await expectTextContrast(page.getByRole("link", { name: "Find your people", exact: true }));
      await page.screenshot({ path: testInfo.outputPath(`landing-${theme}-1440.png`), fullPage: true });
      await page.goto(appUrl("/login"));
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expectTextContrast(page.getByRole("heading", { level: 1 }));
      await expectTextContrast(page.locator("label").filter({ hasText: "Email address" }));
      await expectTextContrast(page.getByRole("button", { name: "Enter Kinlume", exact: true }));
      await page.screenshot({ path: testInfo.outputPath(`login-${theme}-1440.png`), fullPage: true });
      await page.goto(appUrl("/"));
    }
  });

  test("keyboard users can skip content and open, operate, and dismiss search", async ({ page }, testInfo) => {
    await loginViaApi(page, "engineer", testInfo);
    await page.goto(appUrl("/home"));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content", exact: true })).toBeFocused();
    await expect(page.getByRole("link", { name: "Skip to content", exact: true })).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, 0)");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main-content$/u);

    const searchButton = page.getByRole("button", { name: "Open search", exact: true });
    await searchButton.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Search Kinlume" });
    const query = dialog.getByRole("combobox");
    await expect(query).toBeFocused();
    await query.fill("Circles");
    await page.keyboard.press("ArrowDown");
    await expect(query).toHaveAttribute("aria-activedescendant", /nexion-command-\d+/u);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(searchButton).toBeFocused();

    await page.keyboard.press("ControlOrMeta+k");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox").fill("Circles");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/circles$/u);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("the 3D illustration stays fixed under the pointer without pause controls and obeys production CSP", async ({ page }) => {
    const violations = await installCspRecorder(page);
    await page.goto(appUrl("/"));
    const orbit = page.locator("[data-network-orbit]").first();
    const stage = orbit.locator("[data-orbit-stage]");
    await expect(orbit).toBeVisible();
    const bounds = await stage.boundingBox();
    expect(bounds).not.toBeNull();
    if (!bounds) throw new Error("The network illustration has no visible bounds.");
    await page.mouse.move(bounds.x + bounds.width * 0.9, bounds.y + bounds.height * 0.2);
    await expect(stage).toHaveAttribute("data-tilt-x", "0");
    await expect(stage).toHaveAttribute("data-tilt-y", "0");
    await expect(orbit.locator("[data-orbit-scene]")).toHaveCSS("transform", "none");
    await page.mouse.move(0, 0);
    await expect(stage).toHaveAttribute("data-tilt-x", "0");
    await expect(stage).toHaveAttribute("data-tilt-y", "0");

    await expect(orbit.getByRole("button", { name: /pause|resume/iu })).toHaveCount(0);
    await page.mouse.move(bounds.x + bounds.width * 0.9, bounds.y + bounds.height * 0.2);
    await expect(stage).toHaveAttribute("data-tilt-x", "0");
    await expect.poll(async () => orbit.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  test("reduced-motion preference makes illustrations static without hiding their meaning", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(appUrl("/"));
    const orbit = page.locator("[data-network-orbit]").first();
    await expect(orbit).toBeVisible();
    await expect(orbit.locator("[data-orbit-scene]")).toHaveCSS("transform", "none");
    await expect(orbit.getByRole("button", { name: /illustration motion/u })).toHaveCount(0);
    await expect.poll(async () => orbit.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBe(0);
    await expect(page.getByRole("link", { name: "Find your people", exact: true })).toBeVisible();
    await expect(page.locator("html")).toHaveCSS("scroll-behavior", "auto");
    await expectAccessibleSmoke(page);
  });
});
