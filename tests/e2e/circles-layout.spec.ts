import { expect, test, type Locator, type Page, type Response } from "@playwright/test";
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
import { appUrl, loginViaApi } from "./support/nexus";

type CatalogCircle = {
  id: string;
  name: string;
  description: string;
  visibility: "PUBLIC" | "PRIVATE" | "INVITE_ONLY";
  memberCount: number;
  members: { status: string; invitedAt?: string | null }[];
};

async function responseData<T>(response: Response): Promise<T> {
  expect(response.ok(), `Circle request returned HTTP ${response.status()}`).toBe(true);
  const envelope = await response.json() as { data: T };
  return envelope.data;
}

const viewports = [
  { width: 1440, height: 1000, columns: 3 },
  { width: 1100, height: 900, columns: 3 },
  { width: 1024, height: 768, columns: 2 },
  { width: 768, height: 1024, columns: 2 },
  { width: 640, height: 850, columns: 2 },
  { width: 390, height: 844, columns: 1 },
  { width: 320, height: 800, columns: 1 },
];

function circleCard(page: Page, name: string): Locator {
  return page.locator('.circles-page article.circle-card[data-presentation="compact"]').filter({ has: page.getByRole("heading", { level: 3, name, exact: true }) });
}

async function waitForCircles(page: Page) {
  await expect(page.getByRole("heading", { level: 1, name: "Circles", exact: true })).toBeVisible();
  await expect(page.locator(".circles-page .loading-state")).toHaveCount(0);
  await expect(page.locator('.circles-page article.circle-card[data-presentation="compact"]').first()).toBeVisible();
}

async function expectMotionSettled(page: Page) {
  await expect.poll(() => page.locator(".circles-page").evaluate((element) =>
    element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length,
  ), { message: "Circle motion should settle rather than animate continuously" }).toBe(0);
}

async function expectCompactGrid(page: Page, columns: number) {
  const geometry = await page.locator(".circles-page .circle-grid").evaluate((element) => {
    const grid = element.getBoundingClientRect();
    return {
      left: grid.left, right: grid.right,
      columns: getComputedStyle(element).gridTemplateColumns.split(/\s+/u).length,
      cards: Array.from(element.querySelectorAll<HTMLElement>('article[data-presentation="compact"]')).map((card) => {
        const bounds = card.getBoundingClientRect();
        const footer = card.querySelector("footer")?.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom, height: bounds.height, footerTop: footer?.top, footerBottom: footer?.bottom };
      }),
    };
  });
  expect(geometry.columns, "Circles should use a compact responsive community directory").toBe(columns);
  expect(geometry.cards.length, "Inspect database records, not placeholders").toBeGreaterThan(0);
  for (const [index, card] of geometry.cards.entries()) {
    expect(card.height, `Circle ${index + 1} should not become a large hero card`).toBeLessThanOrEqual(280);
    expect(card.height, `Circle ${index + 1} should retain readable information`).toBeGreaterThan(160);
    expect(card.left).toBeGreaterThanOrEqual(geometry.left - 1);
    expect(card.right).toBeLessThanOrEqual(geometry.right + 1);
    if (card.footerTop === undefined || card.footerBottom === undefined) throw new Error("A Circle card is missing membership and discussion actions.");
    expect(card.footerTop).toBeGreaterThanOrEqual(card.top - 1);
    expect(card.footerBottom).toBeLessThanOrEqual(card.bottom + 1);
    const previous = geometry.cards[index - 1];
    if (previous && index % columns !== 0) {
      expect(Math.abs(card.top - previous.top), "Cards in each row should align").toBeLessThanOrEqual(1);
      expect(previous.right, "Adjacent cards must not overlap").toBeLessThanOrEqual(card.left + 1);
      expect(Math.abs(card.footerBottom - previous.footerBottom!), "Action rows should align").toBeLessThanOrEqual(1);
    }
    const above = geometry.cards[index - columns];
    if (above) expect(above.bottom, "Rows must not overlap").toBeLessThanOrEqual(card.top + 1);
  }
}

test.describe("compact Circle directory", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly covers desktop, tablet, and mobile widths.");
  });

  test("database Circles remain compact and aligned in both themes at seven widths", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "designer", testInfo);
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === "/api/circles" && result.request().method() === "GET" && result.ok());
    await page.goto(appUrl("/circles"));
    const payload = await responseData<{ circles: CatalogCircle[] }>(await response);
    expect(payload.circles.length, "Seeded communities must exist in the actual database").toBeGreaterThan(2);
    await waitForCircles(page);
    await expect(page.getByRole("heading", { level: 2, name: "Explore Circles", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "For you", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Largest", exact: true })).toHaveCount(0);
    await expect(page.locator('.circles-page article.circle-card[data-presentation="compact"]')).toHaveCount(payload.circles.length);
    for (const circle of payload.circles) {
      const card = circleCard(page, circle.name);
      await expect(card).toContainText(circle.description);
      await expect(card.getByRole("link", { name: `View ${circle.name}`, exact: true })).toHaveAttribute("href", `/circles/${circle.id}`);
      if (circle.visibility === "PUBLIC" || circle.members.some((member) => member.status === "ACTIVE")) await expect(card).toContainText(new RegExp(`${circle.memberCount} members?`, "u"));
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
        await expectControlsWithinViewport(page.locator(".circles-page"));
        await expectNonOverlappingControls(page.locator(".circles-page"));
        await expectAccessibleSmoke(page);
        await expectTextContrast(page.getByRole("heading", { level: 1, name: "Circles", exact: true }));
        await expectTextContrast(page.getByRole("button", { name: "For you", exact: true }));
        await expectTextContrast(circleCard(page, payload.circles[0]!.name).getByRole("heading", { level: 3 }));
        if ([1440, 768, 390, 320].includes(viewport.width)) await page.screenshot({ path: testInfo.outputPath(`circles-${theme}-${viewport.width}.png`) });
      }
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expectMotionSettled(page);
    const firstCard = circleCard(page, payload.circles[0]!.name);
    await expect(firstCard).toHaveCSS("animation-name", "none");
    await expect(firstCard).toHaveCSS("transition-property", "none");
    expect(errors, "Circles must not introduce runtime or hydration errors").toEqual([]);
    expect(violations, "Circles must respect the content security policy").toEqual([]);
  });

  test("members generate a discussion brief from an actual joined Circle", async ({ page }, testInfo) => {
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "AI usage mutations require an explicitly opted-in disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Circle brief generation requires exactly the disposable nexus_test database.");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "founder", testInfo);
    const catalogResponse = page.waitForResponse((result) => new URL(result.url()).pathname === "/api/circles" && result.request().method() === "GET" && result.ok());
    await page.goto(appUrl("/circles"));
    const catalog = await responseData<{ circles: CatalogCircle[] }>(await catalogResponse);
    await waitForCircles(page);
    let joined = catalog.circles.find((circle) => circle.members.some((member) => member.status === "ACTIVE"));
    if (!joined) {
      const available = catalog.circles.find((circle) => circle.visibility === "PUBLIC" && !circle.members.some((member) => ["ACTIVE", "PENDING", "REMOVED"].includes(member.status)));
      if (!available) throw new Error("The disposable founder fixture needs an available public Circle for its discussion brief.");
      const joinResponse = page.waitForResponse((result) => new URL(result.url()).pathname === `/api/circles/${available.id}/join` && result.request().method() === "POST");
      await circleCard(page, available.name).getByRole("button", { name: "Join Circle", exact: true }).click();
      const membership = await responseData<{ member: { status: string } }>(await joinResponse);
      expect(membership.member.status, "A real active membership is required before summarizing discussions").toBe("ACTIVE");
      await expect(circleCard(page, available.name).getByRole("button", { name: "Joined", exact: true })).toBeDisabled();
      joined = available;
    }
    await page.locator(".circles-page details > summary").filter({ hasText: "Discussion brief" }).click();
    await page.getByRole("combobox", { name: "Circle to summarize", exact: true }).selectOption(joined.id);
    await expect(page.getByText(`Based on discussions you can access in ${joined.name}.`, { exact: true })).toBeVisible();
    const briefResponse = page.waitForResponse((result) => new URL(result.url()).pathname === `/api/circles/${joined.id}/summary` && result.request().method() === "POST");
    await page.getByRole("button", { name: "Generate brief", exact: true }).click();
    const brief = await responseData<{ summary: { summary: string; themes: string[] } }>(await briefResponse);
    expect(brief.summary.summary.trim(), "The real summary endpoint must return discussion content").not.toBe("");
    await expect(page.getByRole("status").filter({ hasText: brief.summary.summary })).toBeVisible();
    for (const theme of new Set(brief.summary.themes)) await expect(page.getByRole("status").getByText(theme, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh brief", exact: true })).toBeEnabled();
    await expectNoHorizontalOverflow(page);
    await expectControlsWithinViewport(page.locator(".circles-page details"));
    await expectNonOverlappingControls(page.locator(".circles-page details"));
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const briefBounds = await page.locator(".circles-page details").boundingBox();
    const navBounds = await page.locator(".mobile-bottom-nav").boundingBox();
    expect(briefBounds).not.toBeNull();
    expect(navBounds).not.toBeNull();
    if (briefBounds && navBounds) expect(briefBounds.y + briefBounds.height, "The complete brief must scroll above mobile navigation").toBeLessThanOrEqual(navBounds.y);
    await page.locator(".circles-page details").screenshot({ path: testInfo.outputPath("circles-mobile-grounded-brief.png") });
    expect(errors).toEqual([]);
    expect(violations).toEqual([]);
  });

  test("mobile members join a real Circle, reload it, and create a searchable community", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Circle mutations require an explicitly opted-in disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Circle mutations require exactly the disposable nexus_test database in both application and browser environment.");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "mentor", testInfo);
    const response = page.waitForResponse((result) => new URL(result.url()).pathname === "/api/circles" && result.request().method() === "GET" && result.ok());
    await page.goto(appUrl("/circles"));
    const payload = await responseData<{ circles: CatalogCircle[] }>(await response);
    const target = payload.circles.find((circle) => circle.visibility === "PUBLIC" && !circle.members.some((member) => ["ACTIVE", "PENDING", "REMOVED"].includes(member.status)));
    if (!target) throw new Error("The disposable mentor fixture needs an available public Circle.");
    await waitForCircles(page);
    const joinResponse = page.waitForResponse((result) => new URL(result.url()).pathname === `/api/circles/${target.id}/join` && result.request().method() === "POST");
    await circleCard(page, target.name).getByRole("button", { name: "Join Circle", exact: true }).click();
    expect((await joinResponse).ok(), "Joining the selected Circle must succeed on the server").toBe(true);
    await expect(circleCard(page, target.name).getByRole("button", { name: "Joined", exact: true })).toBeDisabled();
    await expect(circleCard(page, target.name)).toContainText(`${target.memberCount + 1} members`);
    await page.getByRole("button", { name: "Your Circles", exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name: "Your communities", exact: true })).toBeVisible();
    await expect(circleCard(page, target.name).getByRole("button", { name: "Joined", exact: true })).toBeDisabled();
    await page.reload();
    await waitForCircles(page);
    await page.getByRole("button", { name: "Your Circles", exact: true }).click();
    await expect(circleCard(page, target.name).getByRole("button", { name: "Joined", exact: true })).toBeDisabled();

    const createTrigger = page.getByRole("button", { name: "Create Circle", exact: true });
    await createTrigger.focus();
    await page.keyboard.press("Enter");
    let dialog = page.getByRole("dialog", { name: "Create a Circle", exact: true });
    await expect(dialog.getByRole("textbox", { name: "Name", exact: true })).toBeFocused();
    await expectControlsWithinViewport(dialog);
    await expectNonOverlappingControls(dialog);
    await dialog.getByRole("button", { name: "Create Circle", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(createTrigger).toBeFocused();
    await createTrigger.click();
    dialog = page.getByRole("dialog", { name: "Create a Circle", exact: true });
    const name = `Compact Circle ${crypto.randomUUID().slice(0, 8)}`;
    await dialog.getByLabel("Name", { exact: true }).fill(name);
    await dialog.getByLabel("Category", { exact: true }).fill("Engineering");
    await dialog.getByLabel("Description", { exact: true }).fill("A practical community for useful reviews, inclusive mentoring and product learning.");
    await dialog.getByLabel("Rules", { exact: true }).fill("Respect every member, protect private context and contribute useful experience.");
    await dialog.getByLabel("Tags", { exact: true }).fill("Engineering, Mentoring");
    const createdResponse = page.waitForResponse((result) => new URL(result.url()).pathname === "/api/circles" && result.request().method() === "POST");
    await dialog.getByRole("button", { name: "Create Circle", exact: true }).click();
    const created = await responseData<{ circle: { id: string } }>(await createdResponse);
    await expect(dialog).toHaveCount(0);
    await expect(circleCard(page, name)).toBeVisible();
    await expect(circleCard(page, name).getByRole("button", { name: "Joined", exact: true })).toBeDisabled();
    const search = page.getByPlaceholder("Search Circles, topics, or expertise");
    await search.fill(name);
    const searched = page.waitForResponse((result) => {
      const url = new URL(result.url());
      return url.pathname === "/api/circles" && url.searchParams.get("q") === name && result.ok();
    });
    await search.press("Enter");
    const searchData = await responseData<{ circles: CatalogCircle[] }>(await searched);
    expect(searchData.circles.map((circle) => circle.id)).toContain(created.circle.id);
    await expect(circleCard(page, name)).toBeVisible();
    await page.getByRole("button", { name: "Clear Circle search", exact: true }).click();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expectMotionSettled(page);
    await expectNoHorizontalOverflow(page);
    await expectControlsWithinViewport(page.locator(".circles-page"));
    await expectNonOverlappingControls(page.locator(".circles-page"));
    await circleCard(page, name).getByRole("link", { name: `View ${name}`, exact: true }).click();
    await expect(page).toHaveURL(appUrl(`/circles/${created.circle.id}`));
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start discussion", exact: true })).toBeVisible();
    expect(errors).toEqual([]);
    expect(violations).toEqual([]);
  });
});
