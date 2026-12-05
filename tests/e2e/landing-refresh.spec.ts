import { expect, test, type Page } from "@playwright/test";
import {
  expectAccessibleSmoke,
  expectControlsWithinViewport,
  expectNoHorizontalOverflow,
  expectNonOverlappingControls,
  expectTextContrast,
} from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { appUrl } from "./support/nexus";

const widths = [1440, 1024, 768, 390, 320];
const pricingFailure = "Live pricing is unavailable right now. Sign up for Free or check back for paid plan prices.";
const productPaths = ["/discover", "/opportunities", "/circles", "/events", "/compiler", "/journeys"];

async function setTheme(page: Page, theme: "light" | "dark") {
  if (await page.locator("html").getAttribute("data-theme") !== theme) {
    await page.getByRole("button", { name: `Switch to ${theme} theme`, exact: true }).click();
  }
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

function planCard(page: Page, name: "Free" | "Pro" | "Elite" | "Business") {
  return page.getByRole("heading", { level: 3, name, exact: true }).locator("xpath=ancestor::article");
}

test.describe("compact public landing page", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This read-only suite has its own five-viewport matrix.");
    await page.emulateMedia({ reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
  });

  test("desktop, tablet and mobile layouts remain aligned in both persistent themes", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    await page.goto(appUrl("/"));
    const shell = page.locator(".marketing-shell");
    const header = shell.locator("header").first();
    const title = page.getByRole("heading", { level: 1 });

    for (const theme of ["light", "dark"] as const) {
      await setTheme(page, theme);
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 1000 });
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect(title).toHaveCount(1);
        await expect(title).toContainText("Meet the people you");
        await expect(page.getByRole("navigation", { name: "Marketing navigation" })).toBeVisible();
        await expect(header.getByRole("link", { name: "Kinlume home", exact: true })).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(shell);
        await expectNonOverlappingControls(shell);
        await expectAccessibleSmoke(page);
        await expectTextContrast(title);
        await expectTextContrast(page.getByRole("link", { name: "Find your people", exact: true }));
        expect(await title.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeLessThanOrEqual(50);
        const headerBounds = await header.boundingBox();
        expect(headerBounds).not.toBeNull();
        expect(headerBounds!.height).toBeLessThanOrEqual(112);

        // Inspect controls after scrolling, not just the first screen. This
        // catches collisions in the compact feature, plan and FAQ sections.
        for (const id of ["how-it-works", "possibilities", "pricing", "trust", "questions"]) {
          await page.locator(`#${id}`).scrollIntoViewIfNeeded();
          await expectNoHorizontalOverflow(page);
          await expectControlsWithinViewport(shell);
          await expectNonOverlappingControls(shell);
        }
        if (width === 1440 || width === 390) {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({ path: testInfo.outputPath(`landing-${theme}-${width}.png`), fullPage: true, animations: "disabled" });
          await page.screenshot({ path: testInfo.outputPath(`landing-${theme}-${width}-viewport.png`), animations: "disabled" });
        }
      }
    }
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("connection examples and expandable answers work with a keyboard", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    await page.goto(appUrl("/"));
    const picker = page.locator(".hero-goal-picker");
    const example = page.locator("section[aria-label='A connection example']");
    await expect(example).toContainText("Example");
    for (const [label, first, second] of [
      ["Find collaborators", "Backend systems", "Product strategy"],
      ["Grow my career", "Growing engineer", "Engineering mentor"],
      ["Build a team", "Startup founder", "Design partner"],
    ] as const) {
      const choice = picker.getByRole("button", { name: label, exact: true });
      await choice.focus();
      await page.keyboard.press("Enter");
      await expect(choice).toHaveAttribute("aria-pressed", "true");
      await expect(picker.locator("button[aria-pressed='true']")).toHaveCount(1);
      await expect(example).toContainText(first);
      await expect(example).toContainText(second);
    }

    const questions = page.locator("#questions");
    for (const question of [
      "Is Kinlume free to join?",
      "How do introductions work?",
      "What can other people see?",
      "Who is Kinlume for?",
    ]) {
      const summary = questions.locator("summary").filter({ hasText: question });
      const answer = summary.locator("..");
      await expect(summary).toHaveCount(1);
      await expect(answer).not.toHaveAttribute("open");
      await summary.focus();
      await page.keyboard.press("Enter");
      await expect(answer).toHaveAttribute("open", "");
      await expect(answer.locator("p").first()).toBeVisible();
      await expectControlsWithinViewport(questions);
      await expectNonOverlappingControls(questions);
      await page.keyboard.press("Space");
      await expect(answer).not.toHaveAttribute("open");
    }
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("product shortcuts and authentication calls to action lead to real routes", async ({ page }) => {
    await page.goto(appUrl("/"));
    const navigation = page.getByRole("navigation", { name: "Marketing navigation" });
    const anchors = await navigation.locator("a[href^='#']").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
    expect(anchors.length).toBeGreaterThanOrEqual(3);
    for (const href of anchors) {
      expect(href).toMatch(/^#[a-z-]+$/u);
      await expect(page.locator(href!)).toHaveCount(1);
    }
    for (const pathname of productPaths) {
      await expect(page.locator(`#possibilities a[href='${pathname}']`)).toHaveCount(1);
    }

    await page.locator("#possibilities a[href='/discover']").click();
    await expect(page).toHaveURL(/\/login(?:\?|$)/u);
    await expect(page.getByRole("button", { name: "Enter Kinlume", exact: true })).toBeVisible();
    await page.goto(appUrl("/"));
    await page.getByRole("link", { name: "Find your people", exact: true }).click();
    await expect(page).toHaveURL(/\/signup$/u);
    await expect(page.getByLabel("First name")).toBeVisible();
    await expect(page.getByLabel("Email address")).toBeVisible();
    await page.goto(appUrl("/"));
    await page.locator(".marketing-shell header").getByRole("link", { name: "Log in", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/u);
    await expect(page.getByRole("button", { name: "Enter Kinlume", exact: true })).toBeVisible();
  });

  for (const failure of ["provider error", "malformed catalog"] as const) {
    test(`pricing recovers from ${failure} without fabricated prices or direct checkout`, async ({ page, request }) => {
      const response = await request.get(appUrl("/api/plans"));
      expect(response).toBeOK();
      const validCatalog = await response.text();
      let recover = false;
      let requests = 0;
      await page.route("**/api/plans?*", async (route) => {
        requests += 1;
        await route.fulfill({
          status: recover || failure === "malformed catalog" ? 200 : 503,
          contentType: "application/json",
          body: recover ? validCatalog : failure === "provider error"
            ? JSON.stringify({ error: { code: "PROVIDER_ERROR", message: "Private provider detail" } })
            : JSON.stringify({ data: { provider: "mock", plans: [{ code: "PRO", price: "Invented price" }] } }),
        });
      });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const csp = await installCspRecorder(page);
      await page.setViewportSize({ width: 320, height: 900 });
      await page.goto(appUrl("/#pricing"));
      await expect(page.getByText(pricingFailure, { exact: true })).toBeVisible();
      await expect(planCard(page, "Free").getByRole("link", { name: "Start with Free", exact: true })).toHaveAttribute("href", "/signup");
      await expect(planCard(page, "Pro").getByText("Price unavailable", { exact: true })).toBeVisible();
      await expect(planCard(page, "Elite").getByText("Price unavailable", { exact: true })).toBeVisible();
      await expect(planCard(page, "Business").getByText("Price unavailable", { exact: true })).toBeVisible();
      await expect(page.getByText("Private provider detail", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Invented price", { exact: true })).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      await expectControlsWithinViewport(page.locator("#pricing"));
      const beforeRetry = requests;
      recover = true;
      await page.getByRole("button", { name: "Retry pricing", exact: true }).click();
      await expect.poll(() => requests).toBeGreaterThan(beforeRetry);
      await expect(page.getByText(pricingFailure, { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Retry pricing", exact: true })).toHaveCount(0);
      await expect(page.getByText("Checking current plan prices…", { exact: true })).toHaveCount(0);
      for (const name of ["Free", "Pro", "Elite", "Business"] as const) await expect(planCard(page, name)).toBeVisible();
      await expect(planCard(page, "Business").getByRole("link", { name: "Start free to explore Business", exact: true })).toHaveAttribute("href", "/signup");
      await expect(page.locator("#pricing a[href*='checkout'], #pricing a[href*='billing']")).toHaveCount(0);
      expect(errors).toEqual([]);
      expect(csp).toEqual([]);
    });
  }

  test("the decorative network stays fixed under the pointer and respects reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const csp = await installCspRecorder(page);
    await page.goto(appUrl("/"));
    const orbit = page.locator("[data-network-orbit]").first();
    const stage = orbit.locator("[data-orbit-stage]");
    await expect(orbit).toBeVisible();
    await expect(stage).toHaveAttribute("aria-hidden", "true");
    await expect(orbit.locator("button")).toHaveCount(0);
    const bounds = await stage.boundingBox();
    expect(bounds).not.toBeNull();
    if (!bounds) throw new Error("The decorative network should have visible bounds.");
    await page.mouse.move(bounds.x + bounds.width * 0.9, bounds.y + bounds.height * 0.2);
    await expect(stage).toHaveAttribute("data-tilt-x", "0");
    await expect(stage).toHaveAttribute("data-tilt-y", "0");
    await expect(orbit.locator("[data-orbit-scene]")).toHaveCSS("transform", "none");
    await page.mouse.move(0, 0);
    await expect(stage).toHaveAttribute("data-tilt-x", "0");
    await expect(stage).toHaveAttribute("data-tilt-y", "0");
    await expect.poll(async () => orbit.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBeGreaterThan(0);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(orbit.locator("[data-orbit-scene]")).toHaveCSS("transform", "none");
    await expect.poll(async () => orbit.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBe(0);
    await page.mouse.move(bounds.x + bounds.width * 0.9, bounds.y + bounds.height * 0.2);
    await expect(stage).toHaveAttribute("data-tilt-x", "0");
    await expect(stage).toHaveAttribute("data-tilt-y", "0");
    await expect(page.locator("html")).toHaveCSS("scroll-behavior", "auto");
    await expect(page.getByRole("link", { name: "Find your people", exact: true })).toBeVisible();
    expect(csp).toEqual([]);
  });
});
