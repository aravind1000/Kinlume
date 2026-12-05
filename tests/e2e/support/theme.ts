import { expect, type Page } from "@playwright/test";

/** Use the actual responsive theme action, wherever the layout exposes it. */
export async function selectApplicationTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  if (await page.locator("html").getAttribute("data-theme") === theme) return;
  const toggle = page.getByRole("button", { name: `Switch to ${theme} theme`, exact: true });
  let openedMore = false;
  if (!await toggle.isVisible()) {
    const menu = page.getByRole("dialog", { name: "More navigation", exact: true });
    if (!await menu.isVisible()) {
      await page.getByRole("button", { name: "More navigation", exact: true }).click();
      openedMore = true;
    }
  }
  await toggle.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  if (openedMore) {
    await page.getByRole("dialog", { name: "More navigation", exact: true })
      .getByRole("button", { name: "Close navigation menu", exact: true }).click();
  }
}
