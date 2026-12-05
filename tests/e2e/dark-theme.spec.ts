import { expect, test } from "@playwright/test";
import { expectControlsWithinViewport, expectNoHorizontalOverflow, expectTextContrast } from "./support/accessibility";
import { appUrl, loginViaApi } from "./support/nexus";
import { selectApplicationTheme } from "./support/theme";

test.describe("neutral dark theme", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly covers desktop, tablet and mobile widths.");
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    await page.addInitScript(() => {
      if (!localStorage.getItem("nexus-theme")) localStorage.setItem("nexus-theme", "dark");
    });
  });

  for (const width of [1440, 768, 390, 320]) {
    test(`public pages and forms remain readable at ${width}px`, async ({ page }, testInfo) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height: 900 });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      for (const route of ["/", "/login", "/signup", "/forgot-password"]) {
        await page.goto(appUrl(route));
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        await expect(page.locator("body")).toHaveCSS("background-color", "rgb(20, 23, 25)");
        await expectTextContrast(page.getByRole("heading", { level: 1 }));
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(page.locator("main"));
        for (const label of await page.locator("label:visible").all()) await expectTextContrast(label);
        for (const action of await page.locator(".button-primary:visible:not(:disabled)").all()) await expectTextContrast(action);
        if (route === "/signup") await expectTextContrast(page.locator('[aria-current="step"] > span'));
        if ([1440, 390].includes(width)) await page.screenshot({ path: testInfo.outputPath(`dark-${route === "/" ? "landing" : route.slice(1)}-${width}.png`), animations: "disabled" });
      }
      expect(errors).toEqual([]);
    });

    test(`product workspaces use consistent dark surfaces at ${width}px`, async ({ page }, testInfo) => {
      test.setTimeout(150_000);
      await page.setViewportSize({ width, height: 900 });
      const account = width === 1440 ? "designer" : width === 768 ? "engineer" : width === 390 ? "founder" : "mentor";
      await loginViaApi(page, account, testInfo);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      for (const route of ["/home", "/discover", "/matches", "/messages", "/opportunities", "/circles", "/events", "/journeys", "/agent", "/profile", "/settings", "/billing", "/notifications"]) {
        await test.step(route, async () => {
          await page.goto(appUrl(route));
          await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
          await expect(page.locator(".loading-state")).toHaveCount(0);
          await expectTextContrast(page.getByRole("heading", { level: 1 }));
          await expect(page.getByRole("banner")).toHaveCSS("background-color", "rgb(27, 31, 35)");
          await expectNoHorizontalOverflow(page);
          await expectControlsWithinViewport(page.getByRole("banner"));
          if ([1440, 390].includes(width) && ["/home", "/discover", "/messages", "/settings"].includes(route)) {
            await page.screenshot({ path: testInfo.outputPath(`dark-${route.slice(1)}-${width}.png`), animations: "disabled" });
          }
        });
      }
      expect(errors).toEqual([]);
    });
  }

  for (const width of [1440, 390]) {
    test(`menus, search, saved appearance and keyboard controls work at ${width}px`, async ({ page }, testInfo) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height: 900 });
      await loginViaApi(page, width === 1440 ? "recruiter" : "creator", testInfo);
      await page.goto(appUrl("/home"));
      await page.getByRole("button", { name: "More navigation", exact: true }).click();
      const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
      await expect(menu).toHaveCSS("background-color", "rgb(36, 40, 45)");
      for (const heading of await menu.getByRole("heading").all()) await expectTextContrast(heading);
      await expectControlsWithinViewport(menu);
      await page.screenshot({ path: testInfo.outputPath(`dark-menu-${width}.png`), animations: "disabled" });
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+k");
      const search = page.getByRole("dialog", { name: "Search Kinlume" });
      await expect(search).toHaveCSS("background-color", "rgb(36, 40, 45)");
      await expect(search.getByRole("combobox")).toBeFocused();
      await expectControlsWithinViewport(search);
      await page.screenshot({ path: testInfo.outputPath(`dark-search-${width}.png`), animations: "disabled" });
      await page.keyboard.press("Escape");
      await selectApplicationTheme(page, "light");
      await expect(page.getByRole("banner")).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      await expect(page.getByRole("banner")).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await selectApplicationTheme(page, "dark");
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    });
  }
});
