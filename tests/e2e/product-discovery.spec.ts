import { expect, test } from "@playwright/test";
import { expectAccessibleSmoke, expectNoHorizontalOverflow } from "./support/accessibility";
import { appUrl, loginViaApi } from "./support/nexus";

type DiscoverPayload = {
  data: {
    matches: Array<{
      id: string;
      score: number;
      candidate: { id: string; name: string; headline: string | null };
    }>;
  };
};

test.describe("home and people discovery", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "The full discovery journey runs once; mobile navigation has a dedicated smoke test.");
  });

  test("incoming AI prompts and team objectives survive navigation without automatic submission", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);
    const prompt = "Find collaborators for my upcoming launch event";
    await page.goto(appUrl(`/agent?prompt=${encodeURIComponent(prompt)}`));
    await expect(page.locator(".agent-composer textarea")).toHaveValue(prompt);
    await expect(page.locator(".agent-turns")).toHaveCount(0);
    await page.goto(appUrl(`/compiler?objective=${encodeURIComponent(prompt)}`));
    await expect(page.locator(".compiler-input textarea")).toHaveValue(prompt);
    await expect(page.locator(".compiler-result")).toHaveCount(0);
  });

  test("a seeded founder moves from today's recommendation to an explained match", async ({ page }, testInfo) => {
    await loginViaApi(page, "founder", testInfo);

    const homeData = page.waitForResponse((response) =>
      response.url().includes("/api/discover") && response.request().method() === "GET" && response.ok(),
    );
    await page.goto(appUrl("/home"));
    const homeResponse = await homeData;
    const homePayload = (await homeResponse.json()) as DiscoverPayload;
    const liveRecommendation = homePayload.data.matches[0];
    expect(liveRecommendation, "The seeded founder must receive a database-backed recommendation").toBeDefined();

    await expect(page.getByRole("heading", { level: 1, name: /^(?:Good (?:morning|afternoon|evening)|Good to see you), Aravind\.$/ })).toBeVisible();
    await expect(page.getByText("Today's Kinlume", { exact: false }).first()).toBeVisible();
    await expect(page.getByText("Why this match?", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: liveRecommendation!.candidate.name })).toBeVisible();
    await expect(page.locator(".today-nexus").getByLabel(`${liveRecommendation!.score} out of 100 match`)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Opportunities for you" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "People you can help" })).toBeVisible();
    await expect(page.getByText("Constellation radar", { exact: false })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.keyboard.press(process.platform === "darwin" ? "Meta+K" : "Control+K");
    const command = page.getByRole("dialog", { name: "Search Kinlume" });
    await expect(command).toBeVisible();
    await expect(command.getByRole("combobox", { name: "Search Kinlume" })).toBeFocused();
    await command.getByRole("combobox", { name: "Search Kinlume" }).fill("messages");
    await expect(command.getByRole("option", { name: "Messages", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(command).toBeHidden();

    const discoverData = page.waitForResponse((response) =>
      response.url().includes("/api/discover") && response.request().method() === "GET" && response.ok(),
    );
    if (testInfo.project.name === "mobile") {
      await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "Discover" }).click();
    } else {
      await page.getByRole("navigation", { name: "Network shortcuts" }).getByRole("link", { name: "Discover overview" }).click();
    }
    const discoverResponse = await discoverData;
    const discoverPayload = (await discoverResponse.json()) as DiscoverPayload;
    expect(discoverPayload.data.matches.length).toBeGreaterThan(0);
    await expect(page).toHaveURL(/\/discover$/);
    await expect(page.getByRole("heading", { level: 1, name: "Discover people", exact: true })).toBeVisible();
    await expect(page.locator("article.person-card")).toHaveCount(discoverPayload.data.matches.length);
    await expect(page.getByText("Why you should meet").first()).toBeVisible();

    const networkSearch = page.getByRole("textbox", { name: "Search the Kinlume network" });
    const networkSearchButton = page.getByRole("button", { name: "Search network" });
    await expect(networkSearchButton).toBeDisabled();
    await networkSearch.fill("Sarah Chen");
    await Promise.all([
      page.waitForURL(/\/search\?q=Sarah(?:%20|\+)Chen$/),
      networkSearchButton.click(),
    ]);
    await expect(page.getByRole("heading", { level: 1, name: "Search", exact: true })).toBeVisible();

    await page.goto(appUrl("/discover"));

    const matchLink = page.locator("article.person-card").first().getByRole("link", { name: "View match" });
    const matchHref = await matchLink.getAttribute("href");
    expect(matchHref).toMatch(/^\/matches\/[a-z0-9-]+$/i);
    const matchData = page.waitForResponse((response) =>
      /\/api\/matches\/[^/]+$/.test(new URL(response.url()).pathname) && response.ok(),
    );
    await matchLink.click();
    await matchData;

    await expect(page.getByRole("heading", { level: 1, name: "A reason to explore." })).toBeVisible();
    const openedMatch = discoverPayload.data.matches.find((match) => match.id === matchHref?.split("/").at(-1));
    expect(openedMatch).toBeDefined();
    await expect(page.getByText(`${openedMatch!.score}/100 compatibility index`)).toBeVisible();
    await expect(page.getByText(/^deterministic-v4 ·/)).toBeVisible();
    await expect(page.getByText("Why Kinlume selected this match")).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "What each of you brings" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Connect with context" })).toBeEnabled();
    await expectAccessibleSmoke(page);
  });
});
