import { expect, test, type Page } from "@playwright/test";
import { expectAccessibleSmoke, expectNoHorizontalOverflow } from "./support/accessibility";
import { appUrl, isolatedClientIp, loginViaApi, loginViaUi, openInvitedSignup, trustedBrowserHeaders } from "./support/nexus";
import { resetFounderPresenceHeartbeatBucket } from "./support/presence-fixture";

function publicPlanCard(page: Page, name: "Free" | "Pro" | "Elite" | "Business") {
  return page.getByRole("heading", { level: 3, name, exact: true }).locator("xpath=ancestor::article");
}

test.describe("marketing and authentication", () => {
  test("production health probes reflect the running database and current schema", async ({ request }) => {
    const live = await request.get(appUrl("/api/health/live"));
    expect(live).toBeOK();
    expect(await live.json()).toMatchObject({ data: { status: "alive" } });
    const ready = await request.get(appUrl("/api/health/ready"));
    expect(ready).toBeOK();
    expect(ready.headers()["cache-control"]).toContain("no-store");
    expect(await ready.json()).toMatchObject({ data: { status: "ready", checks: { database: "up", schema: "current" } } });
  });
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Functional auth coverage runs once; mobile shell coverage has a dedicated suite.");
  });

  test("marketing page communicates the product and exposes working auth entry points", async ({ page }) => {
    await page.goto(appUrl("/"));

    await expect(page.getByRole("heading", { level: 1 })).toContainText("Meet the people you");
    await expect(page.getByRole("navigation", { name: "Marketing navigation" })).toBeVisible();
    const signupLink = page.getByRole("link", { name: "Find your people", exact: true });
    await expect(signupLink).toBeVisible();
    await expect(signupLink).toHaveAttribute("href", "/signup");
    await expect(page.getByText("Your network should work for you.")).toBeVisible();

    const initialTheme = await page.locator("html").getAttribute("data-theme");
    await page.getByRole("button", { name: /Switch to (?:dark|light) theme/ }).click();
    await expect.poll(() => page.locator("html").getAttribute("data-theme")).not.toBe(initialTheme);

    await expectAccessibleSmoke(page);
    await expectNoHorizontalOverflow(page);

    await signupLink.click();
    await expect(page).toHaveURL(/\/signup$/);
    await expect(page.getByLabel("First name")).toBeVisible();
    await expect(page.getByLabel("Email address")).toBeVisible();
    await expect(page.locator("form").getByRole("alert").filter({ hasText: "A launch invitation is required" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start discovering" })).toBeDisabled();
    await page.goto(appUrl("/"));

    await page.getByRole("link", { name: "Log in" }).first().click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { level: 1, name: "Continue your Kinlume." })).toBeVisible();
  });

  test("public pricing exposes four truthful responsive plans without direct checkout", async ({ page }) => {
    await page.goto(appUrl("/#pricing"));
    await expect(page.getByRole("heading", { level: 2, name: "Choose the room you need to grow." })).toBeVisible();

    const free = publicPlanCard(page, "Free");
    const pro = publicPlanCard(page, "Pro");
    const elite = publicPlanCard(page, "Elite");
    const business = publicPlanCard(page, "Business");
    await expect(free.getByRole("link", { name: "Start with Free" })).toHaveAttribute("href", "/signup");
    await expect(pro.getByRole("link", { name: "Start free to explore Pro" })).toHaveAttribute("href", "/signup");
    await expect(elite.getByRole("link", { name: "Start free to explore Elite" })).toHaveAttribute("href", "/signup");
    await expect(business.getByText("Single account", { exact: true })).toBeVisible();
    await expect(business.getByRole("link", { name: "Start free to explore Business", exact: true })).toHaveAttribute("href", "/signup");
    await expect(page.locator("#pricing a[href*='checkout'], #pricing a[href*='billing']")).toHaveCount(0);

    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await expect(free).toBeVisible();
      await expect(pro).toBeVisible();
      await expect(elite).toBeVisible();
      await expect(business).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }
  });

  test("public pricing fails safely without inventing paid prices", async ({ page }) => {
    await page.route("**/api/plans?*", async (route) => route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "PROVIDER_ERROR", message: "Private provider detail" } }),
    }));
    await page.goto(appUrl("/#pricing"));

    await expect(page.getByText("Live pricing is unavailable right now. Sign up for Free or check back for paid plan prices.", { exact: true })).toBeVisible();
    await expect(publicPlanCard(page, "Free").getByRole("link", { name: "Start with Free" })).toHaveAttribute("href", "/signup");
    await expect(publicPlanCard(page, "Pro").getByText("Price unavailable", { exact: true })).toBeVisible();
    await expect(publicPlanCard(page, "Elite").getByText("Price unavailable", { exact: true })).toBeVisible();
    await expect(publicPlanCard(page, "Business").getByText("Price unavailable", { exact: true })).toBeVisible();
    await expect(page.getByText("Private provider detail")).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalOverflow(page);
  });

  test("billing checkout failure is recoverable without changing entitlements", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);
    await page.route("**/api/billing/checkout", async (route) => route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "PROVIDER_ERROR", message: "Billing is temporarily unavailable." } }),
    }));
    await page.goto(appUrl("/billing?tab=compare"));

    const tryElite = page.getByRole("button", { name: "Try Elite", exact: true });
    await expect(tryElite).toBeEnabled();
    await tryElite.click();
    await page.getByRole("dialog", { name: "Review Elite plan" }).getByRole("button", { name: "Activate test plan", exact: true }).click();
    const billingError = page.locator(".billing-page").getByRole("alert");
    await expect(billingError).toContainText("Billing is temporarily unavailable.");
    await expect(tryElite).toBeDisabled();
    await billingError.getByRole("button", { name: "Refresh plan", exact: true }).click();
    await expect(tryElite).toBeEnabled();
    const business = page.getByRole("heading", { level: 3, name: "Business", exact: true }).locator("xpath=ancestor::article");
    await expect(business.getByRole("button", { name: "Try Business", exact: true })).toBeEnabled();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(tryElite).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("protected product routes redirect an anonymous visitor to login", async ({ page }) => {
    await page.goto(appUrl("/discover"));
    await expect(page).toHaveURL(/\/login(?:\?|$)/);
    await expect(page.getByRole("button", { name: "Enter Kinlume" })).toBeVisible();
  });

  test("sign-up enforces consent and strong-password guidance before registration", async ({ page }) => {
    await openInvitedSignup(page);
    await page.getByLabel("First name").fill("Test");
    await page.getByLabel("Last name").fill("Explorer");
    await page.getByLabel("Email address").fill("qa-signup@nexus.test");
    await page.getByLabel("Create password").fill("NexusTest123!");

    await expect(page.getByLabel("Password strength 4 of 4")).toBeVisible();
    const submit = page.getByRole("button", { name: "Start discovering" });
    await expect(submit).toBeDisabled();
    await page.getByRole("checkbox", { name: /at least 18 years old/i }).check();
    await expect(submit).toBeDisabled();
    await page.getByRole("checkbox", { name: /accept the current Terms of Use/i }).check();
    await expect(submit).toBeEnabled();
    await expect(page).toHaveURL(/\/signup$/);
  });

  test("account recovery and verification surfaces are safe and usable", async ({ page }, testInfo) => {
    await page.context().setExtraHTTPHeaders(trustedBrowserHeaders(isolatedClientIp(testInfo, "recovery")));
    await page.goto(appUrl("/login"));
    await page.getByRole("link", { name: "Forgot password?" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Reset your password." })).toBeVisible();

    const missingEmail = `qa-missing-${crypto.randomUUID()}@nexus.test`;
    await page.getByLabel("Email address").fill(missingEmail);
    const recoveryPromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/auth/forgot-password") && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Send reset link" }).click();
    const recovery = await recoveryPromise;
    expect(recovery.ok(), `Recovery returned HTTP ${recovery.status()}`).toBe(true);
    await expect(page.getByRole("heading", { level: 2, name: "Check your inbox" })).toBeVisible();
    await expect(page.getByText(`If an account exists for ${missingEmail}`, { exact: false })).toBeVisible();

    await page.goto(appUrl("/reset-password"));
    await page.getByLabel("New password").fill("NexusReset123!");
    await page.getByLabel("Confirm password").fill("NexusMismatch123!");
    await page.getByRole("button", { name: "Update password" }).click();
    await expect(page.locator(".form-notice[role='alert']")).toContainText("The passwords do not match.");

    await page.goto(appUrl("/verify-email"));
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { level: 1, name: "Continue your Kinlume." })).toBeVisible();
    await expect(page.getByRole("button", { name: "Resend verification email" })).toHaveCount(0);
    await expectAccessibleSmoke(page);
    await expectNoHorizontalOverflow(page);
  });

  test("the seeded founder can sign in through the real form and persist a session", async ({ page }, testInfo) => {
    await resetFounderPresenceHeartbeatBucket();
    const clientErrors: string[] = [];
    page.on("pageerror", (error) => clientErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") clientErrors.push(message.text());
    });
    page.on("response", (response) => {
      if (response.status() >= 400) clientErrors.push(`${response.status()} ${response.url()}`);
    });
    await page.context().setExtraHTTPHeaders(trustedBrowserHeaders(isolatedClientIp(testInfo, "ui-founder")));
    await page.goto(appUrl("/login"));
    await expect(page.getByRole("button", { name: "Use founder demo account" })).toHaveCount(0);
    await expect(page.getByLabel("Email address")).toHaveValue("");
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");

    await loginViaUi(page, "founder");
    await expect(page.getByRole("heading", { level: 1, name: /^(?:Good (?:morning|afternoon|evening)|Good to see you), Aravind\.$/ })).toBeVisible();

    const sessionResponse = await page.request.get(appUrl("/api/auth/session"));
    expect(sessionResponse).toBeOK();
    await page.getByRole("button", { name: "More navigation", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "More navigation", exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Secondary navigation" })).toBeVisible();
    expect(clientErrors).toEqual([]);
  });
});
