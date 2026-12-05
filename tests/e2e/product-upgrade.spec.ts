import { expect, test } from "@playwright/test";
import { expectAccessibleSmoke, expectNoHorizontalOverflow } from "./support/accessibility";
import {
  APP_ORIGIN,
  appUrl,
  loginViaApi,
  openCrossSiteInvitedSignup,
  openInvitedSignup,
} from "./support/nexus";

const MUTATIONS_ENABLED = process.env.NEXUS_E2E_MUTATIONS === "1" && Boolean(process.env.NEXUS_TEST_DATABASE_URL);

test.describe("home overview resilience", () => {
  test("the personal dashboard renders before a delayed optional event feed finishes", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);
    let releaseEvents!: () => void;
    const delayedEvents = new Promise<void>((resolve) => { releaseEvents = resolve; });
    await page.route("**/api/events?**", async (route) => {
      if (new URL(route.request().url()).searchParams.get("view") === "attending") await delayedEvents;
      await route.continue();
    });
    try {
      await page.goto(appUrl("/home"));
      await expect(page.getByRole("heading", { level: 1, name: /, Aravind\.$/ })).toBeVisible();
      await expect(page.getByRole("progressbar", { name: "Profile signals completed", exact: true })).toBeVisible();
      const eventReady = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/events" && response.ok());
      releaseEvents();
      await eventReady;
      await expectNoHorizontalOverflow(page);
    } finally { releaseEvents(); }
  });

  test("profile overview stays usable when the optional event request fails and recovers on retry", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);
    let failEvents = true;
    let eventReads = 0;
    await page.route("**/api/events?**", async (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() === "GET" && url.searchParams.get("view") === "attending") {
        eventReads += 1;
        if (failEvents) { await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "UNAVAILABLE", message: "Calendar temporarily unavailable" } }) }); return; }
      }
      await route.continue();
    });
    const profileRead = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/me" && response.ok());
    await page.goto(appUrl("/home"));
    await profileRead;
    await expect(page.getByRole("heading", { level: 1, name: /, Aravind\.$/ })).toBeVisible();
    const overview = page.getByRole("region", { name: "Your next steps", exact: true });
    await expect(overview.getByRole("heading", { name: "Your next move", exact: true })).toBeVisible();
    const progress = overview.getByRole("progressbar", { name: "Profile signals completed", exact: true });
    await expect(progress).toHaveAttribute("max", "5");
    const completed = Number(await progress.getAttribute("value"));
    expect(completed).toBeGreaterThanOrEqual(0); expect(completed).toBeLessThanOrEqual(5);
    await expect(overview.getByText("Your calendar couldn’t load. Open Events to try again.", { exact: true })).toBeVisible();
    await expect(overview.getByRole("link", { name: "Saved people", exact: true })).toHaveAttribute("href", "/matches?view=saved");
    await expect(page.getByRole("heading", { name: "Opportunities for you", exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectAccessibleSmoke(page);

    failEvents = false;
    const eventRecovery = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/events" && new URL(response.url()).searchParams.get("view") === "attending" && response.ok());
    await page.getByRole("button", { name: "Retry sections", exact: true }).click();
    await eventRecovery;
    await expect(overview.getByText("Your calendar couldn’t load. Open Events to try again.", { exact: true })).toHaveCount(0);
    expect(eventReads).toBeGreaterThanOrEqual(2);
    await expectNoHorizontalOverflow(page);
    await overview.getByRole("link", { name: "Saved people", exact: true }).click();
    await expect(page).toHaveURL(/\/matches\?view=saved$/);
    await expect(page.getByRole("heading", { level: 1, name: "Your matches", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "People you saved", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Saved people", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("referral acquisition journey", () => {
  test.skip(!MUTATIONS_ENABLED, "Requires the explicitly enabled disposable nexus_test database.");
  test.describe.configure({ mode: "serial" });
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "State-changing referral coverage runs once against the deterministic seed.");
  });

  test("member navigates to referrals, copies the link, and sends a private invitation", async ({ page }, testInfo) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP_ORIGIN });
    await loginViaApi(page, "founder", testInfo);
    await page.goto(appUrl("/home"));
    await page.getByRole("button", { name: "More navigation", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "More navigation", exact: true })).toBeVisible();
    const secondaryNavigation = page.getByRole("navigation", { name: "Secondary navigation" });
    await secondaryNavigation.getByRole("link", { name: "Referrals", exact: true }).click();
    await expect(page).toHaveURL(/\/referrals$/);
    await expect(page.getByRole("heading", { name: "Referrals.", exact: true })).toBeVisible();

    const referralField = page.getByLabel("Your referral link", { exact: true });
    const referralUrl = await referralField.inputValue();
    await page.getByRole("button", { name: "Copy link", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Referral link copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(referralUrl);

    const progress = page.getByRole("region", { name: "Referral summary", exact: true });
    await expect(progress).toBeVisible();
    const initialInvites = Number(await progress.locator("strong").first().textContent());
    const inviteEmail = "referral-acquisition-e2e@nexus.test";
    await page.getByLabel("Email address", { exact: true }).fill(inviteEmail);
    const invitationCreated = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/referrals" && response.request().method() === "POST");
    await page.getByRole("button", { name: "Send invitation", exact: true }).click();
    expect((await invitationCreated).ok()).toBe(true);
    await expect(page.getByRole("status").filter({ hasText: "Invitation request accepted" })).toBeVisible();
    await expect(progress.locator("strong").first()).toHaveText(String(initialInvites + 1));
    await expect(page.getByText(inviteEmail, { exact: false })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });

  test("invalid referral attribution stays unconfirmed and preserves the signup form", async ({ page }) => {
    await openInvitedSignup(page, " bad code ");
    expect(new URL(page.url()).searchParams.get("ref")).toBe(" bad code ");
    expect(new URL(page.url()).searchParams.has("invite")).toBe(false);
    await expect(page.getByRole("status").filter({
      hasText: "Referral code will be checked when you create your account",
    })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue without a referral", exact: true })).toBeVisible();
    await page.getByLabel("First name", { exact: true }).fill("Referral");
    await page.getByLabel("Last name", { exact: true }).fill("Validation");
    await page.getByLabel("Email address", { exact: true }).fill("invalid-referral-attribution@nexus.test");
    await page.getByLabel("Create password", { exact: true }).fill("StrongReferral123!");
    await page.getByRole("checkbox", { name: /at least 18 years old/i }).check();
    await page.getByRole("checkbox", { name: /accept the current Terms of Use/i }).check();
    const registrationRejected = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/register" && response.request().method() === "POST");
    await page.getByRole("button", { name: "Start discovering", exact: false }).click();
    expect((await registrationRejected).status()).toBe(400);
    await expect(page.getByRole("alert").filter({ hasText: "Referral code is invalid or unavailable" })).toBeVisible();
    await expect(page.getByLabel("First name", { exact: true })).toHaveValue("Referral");
  });

  test("a cross-site invitation click preserves the secure bearer and valid referral", async ({ page }) => {
    await openCrossSiteInvitedSignup(page, "NEXUS-ARAVIND-001");
    expect(new URL(page.url()).searchParams.get("ref")).toBe("NEXUS-ARAVIND-001");
    expect(new URL(page.url()).searchParams.has("invite")).toBe(false);
    await expect(page.getByRole("status").filter({ hasText: "invitation will be checked securely" })).toBeVisible();

    const registerCookies = await page.context().cookies(appUrl("/api/auth/register"));
    expect(registerCookies.find(({ name }) => name === "nexion_launch_invitation")?.sameSite).toBe("Strict");
    expect(registerCookies.find(({ name }) => name === "nexion_launch_invitation_present")?.sameSite).toBe("Lax");

    await page.getByLabel("First name", { exact: true }).fill("Cross-site");
    await page.getByLabel("Last name", { exact: true }).fill("Invitation");
    await page.getByLabel("Email address", { exact: true }).fill("cross-site-invitation@nexus.test");
    await page.getByLabel("Create password", { exact: true }).fill("CrossSiteLaunch123!");
    await page.getByRole("checkbox", { name: /at least 18 years old/i }).check();
    await page.getByRole("checkbox", { name: /accept the current Terms of Use/i }).check();
    const registered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/register" && response.request().method() === "POST");
    await page.getByRole("button", { name: "Start discovering", exact: false }).click();
    expect((await registered).status()).toBe(201);
    await page.waitForURL((url) => url.pathname === "/verify-email");
  });

  test("an unknown launch invitation is scrubbed and rejected without losing form input", async ({ page }) => {
    await page.goto(appUrl(`/signup?invite=${"Z".repeat(43)}`));
    await page.waitForURL((url) => url.pathname === "/signup" && !url.searchParams.has("invite"));
    await page.getByLabel("First name", { exact: true }).fill("Launch");
    await page.getByLabel("Last name", { exact: true }).fill("Validation");
    await page.getByLabel("Email address", { exact: true }).fill("unknown-launch-invitation@nexus.test");
    await page.getByLabel("Create password", { exact: true }).fill("StrongLaunch123!");
    await page.getByRole("checkbox", { name: /at least 18 years old/i }).check();
    await page.getByRole("checkbox", { name: /accept the current Terms of Use/i }).check();
    const registrationRejected = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/register" && response.request().method() === "POST");
    await page.getByRole("button", { name: "Start discovering", exact: false }).click();
    const response = await registrationRejected;
    expect(response.status()).toBe(400);
    await expect(page.getByRole("alert").filter({ hasText: "Registration is unavailable or this invitation cannot be used" })).toBeVisible();
    await expect(page.getByLabel("First name", { exact: true })).toHaveValue("Launch");
    expect(new URL(page.url()).searchParams.has("invite")).toBe(false);
  });

  test("admin sees aggregate referral activation only", async ({ page }, testInfo) => {
    const inviteEmail = "referral-acquisition-e2e@nexus.test";
    await loginViaApi(page, "admin", testInfo);
    const metricsResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/admin/metrics" && response.ok());
    await page.goto(appUrl("/admin"));
    const metricsPayload = await (await metricsResponse).json() as { data: { referrals: Record<string, unknown> } };
    expect(Object.keys(metricsPayload.data.referrals).sort()).toEqual(["activated", "activationRate", "onboarded", "registered", "rewarded"]);
    expect(JSON.stringify(metricsPayload.data.referrals)).not.toContain("@");
    const adminFunnel = page.getByRole("region", { name: "Referral activation", exact: true });
    await expect(adminFunnel.getByText("Registered", { exact: true })).toBeVisible();
    await expect(adminFunnel.getByText("First connection", { exact: true })).toBeVisible();
    await expect(page.getByText(inviteEmail, { exact: false })).toHaveCount(0);
    await expectAccessibleSmoke(page);
    await expectNoHorizontalOverflow(page);
  });
});
