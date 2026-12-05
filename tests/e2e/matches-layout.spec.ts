import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  expectAccessibleSmoke,
  expectControlsWithinViewport,
  expectNoHorizontalOverflow,
  expectNonOverlappingControls,
  expectTextContrast,
} from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { APP_ORIGIN, appUrl, loginViaApi } from "./support/nexus";

type ScoredMatch = {
  id: string;
  status?: string;
  score: number;
  why?: string[];
  explanation?: string;
  complementaryValue?: string;
  suggestedNextStep?: string;
  connectionState?: string;
  candidate: { id: string; name: string; headline?: string | null; avatarUrl?: string | null };
};

const viewports = [
  { width: 1440, height: 1000, columns: 4 },
  { width: 1280, height: 900, columns: 4 },
  { width: 1024, height: 768, columns: 3 },
  { width: 840, height: 780, columns: 3 },
  { width: 768, height: 1024, columns: 2 },
  { width: 560, height: 800, columns: 2 },
  { width: 390, height: 844, columns: 1 },
  { width: 320, height: 800, columns: 1 },
];

function cardFor(page: Page, match: ScoredMatch): Locator {
  return page.locator('.matches-page article.person-card[data-presentation="discovery"]').filter({
    has: page.getByRole("link", { name: "View match", exact: true }).and(page.locator(`a[href="/matches/${match.id}"]`)),
  });
}

async function waitForMatches(page: Page) {
  await expect(page.getByRole("heading", { level: 1, name: "Your matches", exact: true })).toBeVisible();
  await expect(page.locator(".matches-page .loading-state")).toHaveCount(0);
  await expect(page.locator('.matches-page article.person-card[data-presentation="discovery"]').first()).toBeVisible();
}

async function expectCompactGrid(page: Page, columns: number) {
  const geometry = await page.locator(".matches-page .person-grid").evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const cards = Array.from(element.querySelectorAll<HTMLElement>('article[data-presentation="discovery"]')).map((card) => {
      const rectangle = card.getBoundingClientRect();
      const footer = card.querySelector("footer")?.getBoundingClientRect();
      return { top: rectangle.top, bottom: rectangle.bottom, left: rectangle.left, right: rectangle.right, height: rectangle.height, footerTop: footer?.top, footerBottom: footer?.bottom };
    });
    return { left: bounds.left, right: bounds.right, columns: getComputedStyle(element).gridTemplateColumns.split(/\s+/u).length, cards };
  });
  expect(geometry.columns, "Matches should use the compact responsive column count").toBe(columns);
  expect(geometry.cards.length, "Inspect actual scored profiles rather than empty placeholders").toBeGreaterThan(0);
  for (const [index, card] of geometry.cards.entries()) {
    expect(card.height, `Match ${index + 1} should not become a tall profile panel`).toBeLessThanOrEqual(340);
    expect(card.height, `Match ${index + 1} should retain readable content`).toBeGreaterThan(180);
    expect(card.left).toBeGreaterThanOrEqual(geometry.left - 1);
    expect(card.right).toBeLessThanOrEqual(geometry.right + 1);
    expect(card.footerTop, "Keep the actual connection and detail actions").toBeDefined();
    expect(card.footerBottom, "Keep the actual connection and detail actions").toBeDefined();
    if (card.footerTop === undefined || card.footerBottom === undefined) throw new Error("A match card is missing its action row.");
    expect(card.footerTop).toBeGreaterThanOrEqual(card.top - 1);
    expect(card.footerBottom).toBeLessThanOrEqual(card.bottom + 1);
    const previous = geometry.cards[index - 1];
    if (previous && index % columns !== 0) {
      expect(Math.abs(card.top - previous.top), "Cards in one row should align").toBeLessThanOrEqual(1);
      expect(previous.right, "Neighbouring match cards must not overlap").toBeLessThanOrEqual(card.left + 1);
      expect(Math.abs(card.footerBottom - previous.footerBottom!), "Actions should align across a row").toBeLessThanOrEqual(1);
    }
    const above = geometry.cards[index - columns];
    if (above) expect(above.bottom, "Card rows should not overlap").toBeLessThanOrEqual(card.top + 1);
  }
}

async function expectMotionSettled(page: Page) {
  await expect.poll(() => page.locator(".matches-page").evaluate((element) =>
    element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length,
  ), { message: "Matches should settle without perpetual decorative motion" }).toBe(0);
}

test.describe("compact scored matches", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly covers eight desktop, tablet, and mobile viewport sizes.");
  });

  test("database-backed matches have compact aligned cards in both themes at eight widths", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    const discoveryRequests: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/discover") discoveryRequests.push(request.url()); });
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "designer", testInfo);
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === "/api/matches" && result.request().method() === "GET" && result.ok());
    await page.goto(appUrl("/matches"));
    const payload = ((await (await response).json()) as { data: { matches: ScoredMatch[] } }).data;
    expect(payload.matches.length, "Seeded users must have actual scored matches").toBeGreaterThan(0);
    await waitForMatches(page);
    await expect(page.getByRole("heading", { level: 2, name: "Matches worth a conversation", exact: true })).toBeVisible();
    await expect(page.locator(".matches-page").getByRole("link", { name: "View connections", exact: true })).toHaveAttribute("href", "/connections");
    await expect(page.locator('.matches-page article[data-presentation="discovery"]')).toHaveCount(payload.matches.length);
    await expect(page.locator(".matches-page").getByRole("status")).toHaveText(`${payload.matches.length} ${payload.matches.length === 1 ? "person" : "people"}`);
    for (const match of payload.matches) {
      const card = cardFor(page, match);
      await expect(card.getByRole("link", { name: match.candidate.name, exact: true })).toHaveAttribute("href", `/matches/${match.id}`);
      if (match.candidate.headline) await expect(card).toContainText(match.candidate.headline);
      const reason = [...(match.why ?? []), match.explanation, match.complementaryValue, match.suggestedNextStep].find((value) => typeof value === "string" && value.trim());
      if (reason) await expect(card).toContainText(reason);
      await expect(card.getByRole("link", { name: `Report ${match.candidate.name}`, exact: true })).toHaveAttribute("href", `/report?user=${encodeURIComponent(match.candidate.id)}`);
    }

    for (const theme of ["light", "dark"] as const) {
      await selectApplicationTheme(page, theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const viewport of viewports) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.mouse.move(0, 0);
        await expectMotionSettled(page);
        await expectCompactGrid(page, viewport.columns);
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(page.locator(".matches-page"));
        await expectNonOverlappingControls(page.locator(".matches-page"));
        await expectAccessibleSmoke(page);
        await expectTextContrast(page.getByRole("heading", { level: 1, name: "Your matches", exact: true }));
        await expectTextContrast(page.getByRole("button", { name: "Recommended", exact: true }));
        await expectTextContrast(cardFor(page, payload.matches[0]!).getByRole("link", { name: payload.matches[0]!.candidate.name, exact: true }));
        if ([1440, 840, 390, 320].includes(viewport.width)) await page.screenshot({ path: testInfo.outputPath(`matches-${theme}-${viewport.width}.png`) });
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const firstCard = cardFor(page, payload.matches[0]!);
    await firstCard.hover();
    await expect(firstCard).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, -1)");
    await page.mouse.move(0, 0);
    await expect(firstCard).toHaveCSS("transform", "none");
    expect(discoveryRequests, "Matches must use its existing scored-match endpoint, not generate a Discover batch").toEqual([]);
    expect(errors, "Matches must not introduce hydration or browser runtime errors").toEqual([]);
    expect(violations, "Matches must respect content security policy").toEqual([]);
  });

  test("mobile Matches keeps keyboard consent, saved collection persistence, and network search working", async ({ page }, testInfo) => {
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Bookmark mutations require the explicitly opted-in disposable test database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Matches mutations require the application and browser test to use the same exact disposable nexus_test database.");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "recruiter", testInfo);
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === "/api/matches" && result.request().method() === "GET" && result.ok());
    await page.goto(appUrl("/matches"));
    const payload = ((await (await response).json()) as { data: { matches: ScoredMatch[] } }).data;
    const match = payload.matches.find((item) => item.status !== "SAVED" && (!item.connectionState || item.connectionState === "AVAILABLE"));
    if (!match) throw new Error("An actual unsaved, available match is required for the Matches actions journey.");
    await waitForMatches(page);
    await expectMotionSettled(page);
    await expect(cardFor(page, match)).toHaveCSS("animation-name", "none");
    await expect(cardFor(page, match)).toHaveCSS("transition-property", "none");
    let saved = false;
    try {
      const card = cardFor(page, match);
      const trigger = card.getByRole("button", { name: "Connect", exact: true });
      let submittedRequests = 0;
      page.on("request", (request) => { if (request.method() === "POST" && new URL(request.url()).pathname === `/api/matches/${match.id}/accept`) submittedRequests += 1; });
      await trigger.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: `Connect with ${match.candidate.name}`, exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("combobox", { name: "Relationship type" })).toBeFocused();
      await expectControlsWithinViewport(dialog);
      await expectNonOverlappingControls(dialog);
      await dialog.getByRole("button", { name: "Send request", exact: true }).focus();
      await page.keyboard.press("Tab");
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(dialog.getByRole("button", { name: "Send request", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(submittedRequests, "Cancelling must not send a connection request").toBe(0);

      await card.getByRole("button", { name: `Save ${match.candidate.name}`, exact: true }).click();
      await expect(card.getByRole("button", { name: `Unsave ${match.candidate.name}`, exact: true })).toHaveAttribute("aria-pressed", "true");
      saved = true;
      await page.getByRole("button", { name: "Saved people", exact: true }).click();
      await expect(page).toHaveURL(/\/matches\?view=saved$/u);
      await expect(page.getByRole("heading", { level: 2, name: "People you saved", exact: true })).toBeVisible();
      await expect(card).toBeVisible();
      await page.reload();
      await expect(page.getByRole("button", { name: "Saved people", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(card).toBeVisible();
      await card.getByRole("button", { name: `Unsave ${match.candidate.name}`, exact: true }).click();
      await expect(card).toHaveCount(0);
      saved = false;
      await page.getByRole("button", { name: "Recommended", exact: true }).click();
      await expect(page).toHaveURL(/\/matches$/u);
      await expect(card).toBeVisible();
      await expect(card.getByRole("button", { name: `Save ${match.candidate.name}`, exact: true })).toHaveAttribute("aria-pressed", "false");
      await expectMotionSettled(page);
      await expectNoHorizontalOverflow(page);

      const search = page.getByRole("textbox", { name: "Search the Kinlume network", exact: true });
      const searchButton = page.getByRole("button", { name: "Search network", exact: true });
      await expect(searchButton).toBeDisabled();
      await search.fill(match.candidate.name);
      await page.getByRole("button", { name: "Clear people search", exact: true }).click();
      await expect(search).toHaveValue("");
      await expect(search).toBeFocused();
      await expect(searchButton).toBeDisabled();
      await search.fill(match.candidate.name);
      await search.press("Enter");
      await page.waitForURL((url) => url.pathname === "/search" && url.searchParams.get("q") === match.candidate.name);
      await expect(page.getByRole("heading", { level: 1, name: "Search", exact: true })).toBeVisible();
      expect(errors).toEqual([]);
      expect(violations).toEqual([]);
    } finally {
      if (saved) {
        const restored = await page.request.delete(appUrl(`/api/matches/${match.id}/save`), { headers: { origin: APP_ORIGIN } });
        expect(restored, "Restore the disposable bookmark to its initial unsaved state").toBeOK();
      }
    }
  });
});
