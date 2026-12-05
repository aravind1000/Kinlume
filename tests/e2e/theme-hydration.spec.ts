import { expect, test } from "@playwright/test";
import { appUrl, loginViaApi } from "./support/nexus";

test.describe("product theme hydration", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Theme hydration is viewport-independent and runs once in Chromium.");
  });

  test("a saved dark theme hydrates with matching icon and accessible state", async ({ browser }, testInfo) => {
    const context = await browser.newContext();
    await context.addInitScript(() => {
      window.localStorage.setItem("nexus-theme", "dark");
    });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));

    try {
      await loginViaApi(page, "founder", testInfo);
      consoleErrors.length = 0;
      pageErrors.length = 0;

      await page.goto(appUrl("/discover"));
      await expect(page.getByRole("heading", { level: 1, name: "Discover people" })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

      const toggle = page.getByRole("button", { name: "Switch to light theme" });
      await expect(toggle).toBeVisible();
      await expect(toggle.locator("svg.lucide-sun")).toBeVisible();
      await expect(toggle.locator("svg.lucide-moon")).toBeHidden();

      await toggle.click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      const lightThemeToggle = page.getByRole("button", { name: "Switch to dark theme" });
      await expect(lightThemeToggle).toBeVisible();
      await expect(lightThemeToggle.locator("svg.lucide-moon")).toBeVisible();
      await expect(lightThemeToggle.locator("svg.lucide-sun")).toBeHidden();
      await expect.poll(() => page.evaluate(() => window.localStorage.getItem("nexus-theme"))).toBe("light");

      expect(pageErrors, `Uncaught page errors: ${pageErrors.join(" | ")}`).toEqual([]);
      expect(consoleErrors, `Console errors during product hydration: ${consoleErrors.join(" | ")}`).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
