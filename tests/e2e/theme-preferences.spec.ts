import { expect, test, type Page } from "@playwright/test";
import { appUrl } from "./support/nexus";
import { installCspRecorder } from "./support/csp";

async function appearance(page: Page, theme: "dark" | "light") {
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", theme === "dark" ? "#141719" : "#f3f2ef");
}

test.describe("resilient theme preferences", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Browser preference handling runs once; responsive dark mode has its own matrix.");
  });

  test("an invalid saved preference falls back to the system without hydration or CSP errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(() => localStorage.setItem("nexus-theme", "unexpected-value"));
    await page.goto(appUrl("/login"));
    await appearance(page, "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await appearance(page, "light");
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("a manual choice survives system changes and reloads, and updates another open tab", async ({ context, page }) => {
    const second = await context.newPage();
    try {
      await page.emulateMedia({ colorScheme: "dark" });
      await second.emulateMedia({ colorScheme: "dark" });
      await page.goto(appUrl("/"));
      await second.goto(appUrl("/login"));
      await appearance(page, "dark");
      await appearance(second, "dark");
      await page.getByRole("button", { name: "Switch to light theme", exact: true }).click();
      await appearance(page, "light");
      await appearance(second, "light");
      await page.emulateMedia({ colorScheme: "light" });
      await page.emulateMedia({ colorScheme: "dark" });
      await appearance(page, "light");
      await page.reload();
      await appearance(page, "light");
      // Removing the preference in another tab returns to that tab's OS preference.
      await page.evaluate(() => localStorage.removeItem("nexus-theme"));
      await appearance(second, "dark");
    } finally { await second.close(); }
  });

  test("blocked storage still follows the system initially and permits a tab-local override", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.emulateMedia({ colorScheme: "dark" });
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("Storage blocked", "SecurityError"); } });
    });
    await page.goto(appUrl("/"));
    await appearance(page, "dark");
    await page.getByRole("button", { name: "Switch to light theme", exact: true }).click();
    await appearance(page, "light");
    await page.emulateMedia({ colorScheme: "light" });
    await page.emulateMedia({ colorScheme: "dark" });
    await appearance(page, "light");
    expect(errors).toEqual([]);
  });
});
