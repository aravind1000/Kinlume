import { expect, test } from "@playwright/test";
import { appUrl, loginViaApi } from "./support/nexus";
import { installCspRecorder } from "./support/csp";

test.describe("strict production content security policy", () => {
  test.skip(process.env.NEXUS_E2E_PRODUCTION !== "1", "Strict nonce behavior is verified against the production artifact.");

  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "The CSP artifact contract is viewport-independent.");
  });

  test("uses a fresh matching nonce only for dynamic HTML documents", async ({ request }) => {
    const first = await request.get(appUrl("/login"));
    const second = await request.get(appUrl("/login"));
    const firstPolicy = first.headers()["content-security-policy"] ?? "";
    const secondPolicy = second.headers()["content-security-policy"] ?? "";
    const firstNonce = firstPolicy.match(/'nonce-([^']+)'/u)?.[1];
    const secondNonce = secondPolicy.match(/'nonce-([^']+)'/u)?.[1];
    const html = await first.text();
    const scriptTags = [...html.matchAll(/<script\b[^>]*>/gu)].map(([tag]) => tag);

    expect(first.status()).toBe(200);
    expect(first.headers()["cache-control"]).toContain("no-store");
    expect(firstPolicy).toContain("style-src-attr 'none'");
    expect(firstPolicy).not.toContain("'unsafe-inline'");
    expect(firstPolicy).not.toContain("'unsafe-eval'");
    expect(firstNonce).toBeTruthy();
    expect(secondNonce).toBeTruthy();
    expect(firstNonce).not.toBe(secondNonce);
    expect(scriptTags.length).toBeGreaterThan(0);
    expect(scriptTags.every((tag) => tag.includes(`nonce="${firstNonce}"`))).toBe(true);

    const health = await request.get(appUrl("/api/health/live"));
    const icon = await request.get(appUrl("/icon.svg"));
    expect(health.headers()["content-security-policy"]).toBeUndefined();
    expect(icon.headers()["content-security-policy"]).toBeUndefined();
  });

  test("hydrates, themes, navigates, and opens dialogs without a CSP violation", async ({ page }, testInfo) => {
    const violations = await installCspRecorder(page, { darkTheme: true });
    const prefetchedRoutes: string[] = [];
    page.on("request", (request) => {
      if (request.headers()["next-router-prefetch"] === "1") prefetchedRoutes.push(new URL(request.url()).pathname);
    });
    await loginViaApi(page, "founder", testInfo);
    prefetchedRoutes.length = 0;
    await page.goto(appUrl("/home"));

    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator(".sidebar")).toHaveCount(0);
    await expect(page.getByRole("banner")).toHaveCSS("position", "fixed");
    await expect(page.getByRole("button", { name: "Switch to light theme" })).toBeVisible();
    await expect.poll(() => prefetchedRoutes.includes("/discover")).toBe(true);
    await page.getByRole("button", { name: "Open search" }).click();
    await expect(page.getByRole("dialog", { name: "Search Kinlume" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "More navigation", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "More navigation", exact: true })).toHaveAttribute("aria-modal", "true");
    await expect(page.getByRole("navigation", { name: "Secondary navigation" })).toBeVisible();
    await page.keyboard.press("Escape");
    if (testInfo.project.name === "mobile") {
      await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Discover" }).click();
    } else {
      await page.getByRole("navigation", { name: "Network shortcuts" }).getByRole("link", { name: "Discover overview" }).click();
    }
    await expect(page).toHaveURL(/\/discover$/u);
    await expect(page.getByRole("heading", { level: 1, name: "Discover people" })).toBeVisible();

    expect(violations).toEqual([]);
  });
});
