import { expect, test } from "@playwright/test";
import { expectAccessibleSmoke, expectNoHorizontalOverflow } from "./support/accessibility";
import { appUrl, loginViaApi } from "./support/nexus";

test.describe("responsive application shell", () => {
  test("connection requests stay accessible without duplicating visible secondary navigation", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);
    await page.goto(appUrl("/home"));
    await expect(page.getByRole("banner").getByRole("img", { name: "Aravind's avatar", exact: true })).toBeVisible();

    const phone = (page.viewportSize()?.width ?? 1280) <= 600;
    if (phone) await page.getByRole("button", { name: "More navigation", exact: true }).click();
    const requestsLink = page.getByRole("link", { name: "Connection requests", exact: true });
    await expect(requestsLink).toBeVisible();
    await expect(requestsLink).toHaveAttribute("href", "/connections");
    await requestsLink.click();
    await expect(page).toHaveURL(/\/connections$/);
    await expect(page.getByRole("heading", { level: 1, name: "Connections.", exact: true })).toBeVisible();
    await expect(page.locator(".loading-state")).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    await page.goto(appUrl("/home"));
    await expect(page.getByRole("banner").getByRole("img", { name: "Aravind's avatar", exact: true })).toBeVisible();
    const isMobileProject = testInfo.project.name === "mobile";
    const secondaryNavigation = page.getByRole("navigation", { name: "Secondary navigation" });
    const moreNavigation = page.getByRole("button", { name: "More navigation", exact: true });
    const navigationMenu = page.getByRole("dialog", { name: "More navigation", exact: true });
    if (isMobileProject) {
      await expect(page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link")).toHaveCount(5);
    }
    await moreNavigation.click();
    await expect(moreNavigation).toHaveAttribute("aria-expanded", "true");
    await expect(navigationMenu).toBeVisible();
    await expect(navigationMenu).toHaveAttribute("aria-modal", "true");
    await expect(secondaryNavigation.getByRole("link")).toHaveCount(8);
    await expect(navigationMenu.getByRole("link", { name: "Connection requests", exact: true })).toHaveCount(phone ? 1 : 0);
    await page.screenshot({ path: testInfo.outputPath("connections-navigation.png"), fullPage: true });
    await page.keyboard.press("Escape");
    await expect(moreNavigation).toBeFocused();
    if (phone) await moreNavigation.click();
    await requestsLink.click();
    await expect(page).toHaveURL(/\/connections$/);
    await expect(page.getByRole("heading", { level: 1, name: "Connections.", exact: true })).toBeVisible();
    await expect(secondaryNavigation).toBeHidden();
    await expect(navigationMenu).toBeHidden();
    await expect(moreNavigation).toHaveAttribute("aria-expanded", "false");
    if (phone) await moreNavigation.click();
    await expect(requestsLink).toHaveAttribute("aria-current", "page");
    if (phone) await page.keyboard.press("Escape");
    await expectAccessibleSmoke(page);
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("connections-page.png"), fullPage: true });
  });

  test("billing and account editors fit desktop and mobile", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);
    for (const pathname of ["/billing", "/referrals", "/profile/edit", "/settings?tab=account#account"]) {
      await page.goto(appUrl(pathname));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator(".loading-state")).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      await expectAccessibleSmoke(page);
      await page.screenshot({ path: testInfo.outputPath(`${pathname.split("?")[0]!.replaceAll("/", "-").slice(1)}.png`), fullPage: true });
    }
  });
  test("desktop and mobile navigation remain usable without overflow", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);
    await page.goto(appUrl("/profile"));
    await expect(page.getByRole("heading", { level: 1, name: "Aravind Rao" })).toBeVisible();

    const isMobileProject = testInfo.project.name === "mobile";
    const secondaryNavigation = page.getByRole("navigation", { name: "Secondary navigation" });
    const mobileNavigation = page.getByRole("navigation", { name: "Mobile navigation" });
    const moreNavigation = page.getByRole("button", { name: "More navigation", exact: true });
    const navigationMenu = page.getByRole("dialog", { name: "More navigation", exact: true });

    await expect(page.locator(".sidebar")).toHaveCount(0);
    await expect(secondaryNavigation).toBeHidden();
    await moreNavigation.click();
    await expect(navigationMenu).toBeVisible();
    await expect(secondaryNavigation).toBeVisible();
    await expect(navigationMenu.locator('a[href="/profile"]')).toHaveCount(0);
    await expect(secondaryNavigation.getByRole("link", { name: "Events", exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.getByRole("button", { name: "Close navigation menu", exact: true }).click();
    await expect(navigationMenu).toBeHidden();
    await expect(secondaryNavigation).toBeHidden();
    await expect(moreNavigation).toBeFocused();

    if (isMobileProject) {
      await expect(mobileNavigation).toBeVisible();
      await expect(mobileNavigation.getByRole("link")).toHaveCount(5);
      await expect(mobileNavigation.getByRole("link", { name: "Profile" })).toHaveAttribute("aria-current", "page");
      await mobileNavigation.getByRole("link", { name: "Discover" }).click();
      await expect(page).toHaveURL(/\/discover$/);
      await expect(mobileNavigation.getByRole("link", { name: "Discover" })).toHaveAttribute("aria-current", "page");
    } else {
      await expect(mobileNavigation).toBeHidden();
    }

    await expectAccessibleSmoke(page);
    await expectNoHorizontalOverflow(page);
  });
});
