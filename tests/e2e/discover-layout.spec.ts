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

type DiscoveryMatch = {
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

function cardFor(page: Page, match: DiscoveryMatch): Locator {
  return page.locator('article.person-card[data-presentation="discovery"]').filter({
    has: page.getByRole("link", { name: "View match", exact: true }).and(page.locator(`a[href="/matches/${match.id}"]`)),
  });
}

async function waitForDiscovery(page: Page) {
  await expect(page.getByRole("heading", { level: 1, name: "Discover people", exact: true })).toBeVisible();
  await expect(page.locator(".discovery-page .loading-state")).toHaveCount(0);
  await expect(page.locator('article.person-card[data-presentation="discovery"]').first()).toBeVisible();
}

async function expectCompactGrid(page: Page, columns: number) {
  const grid = page.locator(".discovery-page .person-grid");
  const geometry = await grid.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const cards = Array.from(element.querySelectorAll<HTMLElement>('article[data-presentation="discovery"]')).map((card) => {
      const rectangle = card.getBoundingClientRect();
      const actions = card.querySelector("footer")?.getBoundingClientRect();
      return { top: rectangle.top, bottom: rectangle.bottom, left: rectangle.left, right: rectangle.right, height: rectangle.height, actionsTop: actions?.top, actionsBottom: actions?.bottom };
    });
    return { left: bounds.left, right: bounds.right, columns: getComputedStyle(element).gridTemplateColumns.split(/\s+/u).length, cards };
  });
  expect(geometry.columns, "Discovery should use the compact responsive column count").toBe(columns);
  expect(geometry.cards.length, "Geometry must inspect actual database-backed profiles").toBeGreaterThan(0);
  for (const [index, card] of geometry.cards.entries()) {
    expect(card.height, `Card ${index + 1} should remain compact instead of becoming a tall profile panel`).toBeLessThanOrEqual(340);
    expect(card.height, `Card ${index + 1} must retain useful readable content`).toBeGreaterThan(180);
    expect(card.left).toBeGreaterThanOrEqual(geometry.left - 1);
    expect(card.right).toBeLessThanOrEqual(geometry.right + 1);
    expect(card.actionsTop, "Each card must keep its working actions").toBeDefined();
    expect(card.actionsBottom, "Each card must keep its working actions").toBeDefined();
    if (card.actionsTop === undefined || card.actionsBottom === undefined) throw new Error("A discovery card is missing its action row.");
    expect(card.actionsTop, "Actions must stay inside the card").toBeGreaterThanOrEqual(card.top - 1);
    expect(card.actionsBottom, "Actions must stay inside the card").toBeLessThanOrEqual(card.bottom + 1);
    const previous = geometry.cards[index - 1];
    if (previous && index % columns !== 0) {
      expect(Math.abs(card.top - previous.top), "People in a row should have aligned top edges").toBeLessThanOrEqual(1);
      expect(previous.right, "Neighbouring people cards must not overlap").toBeLessThanOrEqual(card.left + 1);
      expect(Math.abs(card.actionsBottom - previous.actionsBottom!), "Action rows should align across each row").toBeLessThanOrEqual(1);
    }
    const above = geometry.cards[index - columns];
    if (above) expect(above.bottom, "Separate card rows must not overlap").toBeLessThanOrEqual(card.top + 1);
  }
}

async function expectMotionSettled(page: Page) {
  await expect.poll(() => page.locator(".discovery-page").evaluate((element) =>
    element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length,
  ), { message: "Discovery transitions should settle without perpetual decorative motion" }).toBe(0);
}

test.describe("compact people discovery", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly covers eight desktop, tablet, and mobile viewport sizes.");
  });

  test("real recommendations stay compact, aligned, and readable in both themes at eight widths", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    const requestedImages = new Set<string>();
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => { if (request.resourceType() === "image") requestedImages.add(request.url()); });
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "designer", testInfo);
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === "/api/discover" && result.request().method() === "GET" && result.ok());
    await page.goto(appUrl("/discover"));
    const payload = ((await (await response).json()) as { data: { matches: DiscoveryMatch[] } }).data;
    expect(payload.matches.length, "The disposable community must produce real recommendations").toBeGreaterThan(0);
    await waitForDiscovery(page);
    await expect(page.locator('article.person-card[data-presentation="discovery"]')).toHaveCount(payload.matches.length);
    for (const match of payload.matches) {
      const card = cardFor(page, match);
      await expect(card.getByRole("link", { name: match.candidate.name, exact: true })).toHaveAttribute("href", `/matches/${match.id}`);
      if (match.candidate.headline) await expect(card).toContainText(match.candidate.headline);
      const reason = [...(match.why ?? []), match.explanation, match.complementaryValue, match.suggestedNextStep].find((value) => typeof value === "string" && value.trim());
      if (reason) await expect(card).toContainText(reason);
      if (match.candidate.avatarUrl) {
        const source = match.candidate.avatarUrl;
        const initials = match.candidate.name.split(/\s+/u).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "NX";
        // Demo photo URLs are external. A network failure may legitimately
        // replace one with initials; it must first attempt the authorized URL.
        await expect.poll(async () => {
          const avatar = await card.getByRole("img", { name: `${match.candidate.name}'s avatar`, exact: true }).evaluate((element) => ({
            source: element.querySelector("img")?.getAttribute("src"),
            fallback: element.textContent?.trim(),
          }));
          return avatar.source === source || (!avatar.source && avatar.fallback === initials && requestedImages.has(source));
        }, { message: "Use the privacy-filtered profile photo, falling back to initials only after attempting its real URL" }).toBe(true);
      } else await expect(card.locator(".avatar-photo")).toHaveCount(0);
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
        await expectControlsWithinViewport(page.locator(".discovery-page"));
        await expectNonOverlappingControls(page.locator(".discovery-page"));
        await expectAccessibleSmoke(page);
        await expectTextContrast(page.getByRole("heading", { level: 1, name: "Discover people", exact: true }));
        await expectTextContrast(page.getByRole("button", { name: "Recommended", exact: true }));
        await expectTextContrast(cardFor(page, payload.matches[0]!).getByRole("link", { name: payload.matches[0]!.candidate.name, exact: true }));
        if ([1440, 840, 390, 320].includes(viewport.width)) await page.screenshot({ path: testInfo.outputPath(`discover-${theme}-${viewport.width}.png`) });
      }
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const firstCard = cardFor(page, payload.matches[0]!);
    await firstCard.hover();
    await expect(firstCard).toHaveCSS("transform", "matrix(1, 0, 0, 1, 0, -1)");
    await page.mouse.move(0, 0);
    await expect(firstCard).toHaveCSS("transform", "none");
    expect(errors, "Discovery must not introduce hydration or browser runtime errors").toEqual([]);
    expect(violations, "Discovery presentation must respect the enforced content security policy").toEqual([]);
  });

  test("keyboard discovery preserves saved people, a cancellable introduction, and live network search", async ({ page }, testInfo) => {
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Bookmark mutations require the explicitly opted-in disposable test database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Discovery mutations require the application and browser test to use the same exact disposable nexus_test database.");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "recruiter", testInfo);
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === "/api/discover" && result.request().method() === "GET" && result.ok());
    await page.goto(appUrl("/discover"));
    const payload = ((await (await response).json()) as { data: { matches: DiscoveryMatch[] } }).data;
    const match = payload.matches.find((item) => item.status !== "SAVED" && (!item.connectionState || item.connectionState === "AVAILABLE"));
    if (!match) throw new Error("A real unsaved, available recommendation is required for the discovery actions journey.");
    await waitForDiscovery(page);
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
      expect(submittedRequests, "Cancelling a connection dialog must not send an introduction").toBe(0);

      await card.getByRole("button", { name: `Save ${match.candidate.name}`, exact: true }).click();
      await expect(card.getByRole("button", { name: `Unsave ${match.candidate.name}`, exact: true })).toHaveAttribute("aria-pressed", "true");
      saved = true;
      await page.getByRole("button", { name: "Saved people", exact: true }).click();
      await expect(page).toHaveURL(/\/discover\?view=saved$/u);
      await expect(card).toBeVisible();
      await page.reload();
      await expect(page.getByRole("button", { name: "Saved people", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(card).toBeVisible();
      await card.getByRole("button", { name: `Unsave ${match.candidate.name}`, exact: true }).click();
      await expect(card).toHaveCount(0);
      saved = false;
      await page.getByRole("button", { name: "Recommended", exact: true }).click();
      await expect(page).toHaveURL(/\/discover$/u);
      await expect(card).toBeVisible();
      await expect(card.getByRole("button", { name: `Save ${match.candidate.name}`, exact: true })).toHaveAttribute("aria-pressed", "false");
      await expectMotionSettled(page);
      await expectNoHorizontalOverflow(page);

      const search = page.getByRole("textbox", { name: "Search the Kinlume network", exact: true });
      const searchButton = page.getByRole("button", { name: "Search network", exact: true });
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
        expect(restored, "The disposable test bookmark should be restored to its initial unsaved state").toBeOK();
      }
    }
  });
});
