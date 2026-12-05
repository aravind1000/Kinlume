import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { apiData, appUrl, loginViaApi } from "./support/nexus";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";

const viewports = [
  { width: 1440, height: 1000 },
  { width: 1280, height: 900 },
  { width: 1024, height: 900 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 320, height: 800 },
];

function mutationChecksEnabled() {
  if (process.env.NEXUS_E2E_MUTATIONS !== "1" || !process.env.NEXUS_TEST_DATABASE_URL) return false;
  const database = new URL(process.env.NEXUS_TEST_DATABASE_URL);
  return ["localhost", "127.0.0.1", "[::1]"].includes(database.hostname) && database.pathname === "/nexus_test";
}

async function waitForCatalog(page: Page) {
  await expect(page.locator(".opportunities-page h1")).toHaveText("Opportunities");
  await expect(page.locator(".opportunities-page article.opportunity-card").first()).toBeVisible();
  await expect(page.locator(".opportunities-page .loading-state")).toHaveCount(0);
}

async function expectSettled(scope: Locator) {
  await expect.poll(() => scope.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length), { message: "Opportunities should settle after their brief transition, without perpetual decoration" }).toBe(0);
}

async function expectNonOverlappingVisibleControls(scope: Locator) {
  const overlaps = await scope.locator("a[href], button, input:not([type='hidden']), select, textarea").evaluateAll((elements) => {
    // The desktop workspace scrolls each pane independently. Compare only the
    // part of each control that is actually painted through its clipping ancestors.
    const controls = elements.flatMap((element) => {
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      if (style.display === "none" || style.visibility !== "visible" || bounds.width === 0 || bounds.height === 0) return [];
      let left = Math.max(0, bounds.left);
      let right = Math.min(document.documentElement.clientWidth, bounds.right);
      let top = Math.max(0, bounds.top);
      let bottom = Math.min(document.documentElement.clientHeight, bounds.bottom);
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const parentStyle = getComputedStyle(ancestor);
        const parentBounds = ancestor.getBoundingClientRect();
        if (/auto|scroll|hidden|clip/u.test(parentStyle.overflowX)) { left = Math.max(left, parentBounds.left); right = Math.min(right, parentBounds.right); }
        if (/auto|scroll|hidden|clip/u.test(parentStyle.overflowY)) { top = Math.max(top, parentBounds.top); bottom = Math.min(bottom, parentBounds.bottom); }
      }
      return right > left && bottom > top ? [{ element, left, right, top, bottom }] : [];
    });
    return controls.flatMap((first, index) => controls.slice(index + 1).flatMap((second) => {
      if (first.element.contains(second.element) || second.element.contains(first.element)) return [];
      const width = Math.min(first.right, second.right) - Math.max(first.left, second.left);
      const height = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
      return width > 1 && height > 1 ? [{ first: first.element.outerHTML.slice(0, 150), second: second.element.outerHTML.slice(0, 150), width, height }] : [];
    }));
  });
  expect(overlaps, `Visible opportunity controls overlap: ${JSON.stringify(overlaps, null, 2)}`).toEqual([]);
}

async function selectTheme(page: Page, theme: "light" | "dark") {
  await selectApplicationTheme(page, theme);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function catalogAction(page: Page, action: () => Promise<unknown>, expected: Record<string, string | null>) {
  const responsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/opportunities" && response.request().method() === "GET" && Object.entries(expected).every(([key, value]) => url.searchParams.get(key) === value);
  });
  await action();
  const response = await responsePromise;
  expect(response.ok(), "The visible filter must query the authenticated live opportunity service").toBe(true);
  await expect(page.locator(".opportunities-page .loading-state")).toHaveCount(0);
  const payload = await response.json() as { data: { opportunities: { id: string; title: string; remote: boolean; type: string }[] } };
  return payload.data;
}

test.describe("focused opportunities layout", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly exercises six desktop, tablet, and mobile sizes.");
  });

  test("compact live rows and desktop detail remain readable and aligned in both themes at six sizes", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "designer", testInfo);
    const catalog = await apiData<{ opportunities: { id: string; title: string }[] }>(await page.request.get(appUrl("/api/opportunities?limit=24&view=all")));
    expect(catalog.opportunities.length, "The layout must exercise the seeded database, not placeholders").toBeGreaterThan(2);
    await page.goto(appUrl("/opportunities"));
    await waitForCatalog(page);
    const main = page.locator(".opportunities-page");
    const firstCard = main.locator("article.opportunity-card").first();
    await expect(firstCard.locator("h3")).toHaveText(catalog.opportunities[0]!.title);

    for (const theme of ["light", "dark"] as const) {
      await selectTheme(page, theme);
      for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        await page.mouse.move(0, 0);
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await expectSettled(main);
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(main);
        await expectNonOverlappingVisibleControls(main);
        await expectAccessibleSmoke(page);
        await expectTextContrast(main.locator("h1"));
        await expectTextContrast(firstCard.locator("h3 a"));
        await expectTextContrast(firstCard.locator(".opportunity-org"));
        const font = await main.evaluate((element) => getComputedStyle(element).fontFamily);
        await expect(main.locator("h1")).toHaveCSS("font-family", font);
        await expect(firstCard.locator("h3 a")).toHaveCSS("font-family", font);
        await expect(main.getByRole("textbox", { name: "Search opportunities" })).toHaveCSS("font-family", font);
        await expect(main.getByRole("button", { name: "Create opportunity", exact: true })).toHaveCSS("font-family", font);
        const typeSelect = main.getByRole("combobox", { name: "Opportunity type", exact: true });
        if (viewport.width <= 600) {
          await expect(typeSelect).toBeVisible();
          await expect(typeSelect).toHaveValue("All");
        } else {
          await expect(typeSelect).toBeHidden();
          await expect(main.getByRole("button", { name: "Jobs", exact: true })).toBeVisible();
        }
        const cards = await main.locator("article.opportunity-card").evaluateAll((elements) => elements.slice(0, 5).map((element) => {
          const bounds = element.getBoundingClientRect();
          return { x: bounds.x, y: bounds.y, right: bounds.right, bottom: bounds.bottom, width: bounds.width, height: bounds.height };
        }));
        expect(cards.length).toBeGreaterThan(1);
        for (const card of cards) expect(card.height, "Opportunities must be compact scan-friendly rows, not oversized cards").toBeLessThanOrEqual(210);
        for (let index = 1; index < cards.length; index += 1) {
          const current = cards[index]!;
          const previous = cards[index - 1]!;
          expect(Math.abs(current.width - previous.width), "Rows should maintain a consistent list width").toBeLessThanOrEqual(2);
          expect(Math.abs(current.x - previous.x), "Rows should align in a single scan-friendly column").toBeLessThanOrEqual(2);
          expect(current.y, "Opportunity rows must not overlap").toBeGreaterThanOrEqual(previous.bottom - 1);
        }
        const panel = main.getByRole("region", { name: "Opportunity details", exact: true });
        if (viewport.width >= 960) {
          await expect(panel).toBeVisible();
          await expect(panel.getByRole("heading", { level: 2, name: catalog.opportunities[0]!.title, exact: true })).toBeVisible();
          const panelBounds = await panel.boundingBox();
          expect(panelBounds!.x, "Desktop details should sit beside the compact list").toBeGreaterThanOrEqual(cards[0]!.right);
        } else {
          await expect(panel).toHaveCount(0);
        }
        if ([1440, 390, 320].includes(viewport.width)) {
          await page.screenshot({ path: testInfo.outputPath(`opportunities-${theme}-${viewport.width}.png`) });
          if (viewport.width === 1440 || viewport.width === 390) await page.screenshot({ path: testInfo.outputPath(`opportunities-${theme}-${viewport.width}-full.png`), fullPage: true });
        }
      }
    }
    expect(errors, "The redesigned catalog must not introduce hydration or runtime errors").toEqual([]);
    expect(violations, "Opportunity animations must respect the enforced CSP").toEqual([]);
  });

  test("desktop title links select real inline details without leaving the list and support keyboard navigation", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await loginViaApi(page, "designer", testInfo);
    await page.goto(appUrl("/opportunities"));
    await waitForCatalog(page);
    const rows = page.locator("article.opportunity-card");
    const first = rows.nth(0).locator("h3 a");
    const second = rows.nth(1).locator("h3 a");
    const title = (await second.textContent())!.trim();
    const href = await second.getAttribute("href");
    const actual = await apiData<{ opportunity: { title: string; description: string } }>(await page.request.get(appUrl(`/api${href}`)));
    const panel = page.getByRole("region", { name: "Opportunity details", exact: true });
    await expect(first).toHaveAttribute("aria-current", "true");
    await second.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(appUrl("/opportunities"));
    await expect(second).toHaveAttribute("aria-current", "true");
    await expect(first).not.toHaveAttribute("aria-current", "true");
    await expect(panel.getByRole("heading", { level: 2, name: title, exact: true })).toBeVisible();
    await expect(panel.getByText(actual.opportunity.description, { exact: true })).toBeVisible();
    await expect(second).toBeFocused();
    await expectNoHorizontalOverflow(page);
  });

  test("mobile filters query real records and creation and full-page application forms stay usable without submitting", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const mutations: string[] = [];
    page.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/api/opportunities") && request.method() !== "GET") mutations.push(`${request.method()} ${new URL(request.url()).pathname}`); });
    await loginViaApi(page, "designer", testInfo);
    await page.goto(appUrl("/opportunities"));
    await waitForCatalog(page);
    const main = page.locator(".opportunities-page");
    await expectSettled(main);
    await expect(page.locator("html")).toHaveCSS("scroll-behavior", "auto");
    const input = main.getByRole("textbox", { name: "Search opportunities" });
    await input.fill("zzzz-no-opportunity-matches-this-query");
    const empty = await catalogAction(page, () => main.getByRole("button", { name: "Search", exact: true }).click(), { q: "zzzz-no-opportunity-matches-this-query", view: "all" });
    expect(empty.opportunities).toHaveLength(0);
    await expect(main.locator("article.opportunity-card")).toHaveCount(0);
    await catalogAction(page, () => main.getByRole("button", { name: "Clear filters", exact: true }).first().click(), { q: null, type: null, remote: null });
    await waitForCatalog(page);
    await expect(input).toHaveValue("");
    const remote = await catalogAction(page, () => main.getByRole("combobox", { name: "Location mode" }).selectOption("remote"), { remote: "true" });
    expect(remote.opportunities.every((item) => item.remote)).toBe(true);
    const typeSelect = main.getByRole("combobox", { name: "Opportunity type", exact: true });
    await expect(typeSelect).toBeVisible();
    const jobs = await catalogAction(page, () => typeSelect.selectOption("Jobs"), { remote: "true", type: "JOB" });
    expect(jobs.opportunities.every((item) => item.type === "JOB")).toBe(true);
    await catalogAction(page, () => main.getByRole("button", { name: "Clear filters", exact: true }).first().click(), { q: null, type: null, remote: null });
    for (const [name, view] of [["Your listings", "mine"], ["Your applications", "applied"], ["Saved", "saved"], ["Explore", "all"]] as const) {
      await catalogAction(page, () => main.getByRole("button", { name, exact: true }).click(), { view });
      await expect(main.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
      await expectNoHorizontalOverflow(page);
    }
    await waitForCatalog(page);

    for (const viewport of [viewports[4]!, viewports[5]!]) {
      await page.setViewportSize(viewport);
      const create = main.getByRole("button", { name: "Create opportunity", exact: true });
      await create.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Create an opportunity" });
      await expect(dialog).toBeVisible();
      await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      await expectControlsWithinViewport(dialog);
      await expectNonOverlappingControls(dialog);
      await expectNoHorizontalOverflow(page);
      const publish = dialog.getByRole("button", { name: "Publish opportunity" });
      await publish.focus();
      await page.keyboard.press("Tab");
      await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`opportunity-create-${viewport.width}.png`) });
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(create).toBeFocused();

      const titleLink = main.locator("article.opportunity-card").filter({ hasNotText: /Your listing|Applied/ }).first().locator("h3 a");
      const title = (await titleLink.textContent())!.trim();
      const href = await titleLink.getAttribute("href");
      await titleLink.focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(appUrl(href!));
      const application = page.locator(".opportunity-detail-page");
      await expect(application.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expectControlsWithinViewport(application);
      await expectNonOverlappingControls(application);
      await application.getByRole("textbox", { name: "Application message" }).fill("An unsent application draft for layout verification.");
      await expect(application.getByRole("button", { name: "Send application" })).toBeEnabled();
      await page.screenshot({ path: testInfo.outputPath(`opportunity-apply-${viewport.width}.png`) });
      await application.getByRole("link", { name: "All opportunities", exact: true }).click();
      await waitForCatalog(page);
      await expectSettled(main);
    }
    expect(mutations, "Filtering and unsent forms must not create, apply, or save anything").toEqual([]);
  });

  test("a persisted opportunity detail remains responsive in both themes and keeps its application form usable", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "designer", testInfo);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(appUrl("/opportunities"));
    await waitForCatalog(page);
    const card = page.locator("article.opportunity-card").filter({ hasNotText: /Your listing|Applied/ }).first();
    const title = (await card.locator("h3").textContent())!.trim();
    await card.locator("h3 a").click();
    await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
    const detail = page.locator(".opportunity-detail-page");
    await expect(detail).toBeVisible();
    const application = detail.getByRole("textbox", { name: "Application message" });
    await expect(application).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      await selectTheme(page, theme);
      for (const viewport of viewports) {
        await page.setViewportSize(viewport);
        await page.mouse.move(0, 0);
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await expectSettled(detail);
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(detail);
        await expectNonOverlappingControls(detail);
        await expectAccessibleSmoke(page);
        await expectTextContrast(detail.locator("h1"));
        await application.fill("This draft should remain readable and unsent at every screen size.");
        await expect(application).toHaveValue("This draft should remain readable and unsent at every screen size.");
        await expect(detail.getByRole("button", { name: "Send application", exact: true })).toBeEnabled();
        if ([1440, 390, 320].includes(viewport.width)) await page.screenshot({ path: testInfo.outputPath(`opportunity-detail-${theme}-${viewport.width}.png`), fullPage: true });
      }
    }
    await detail.getByRole("link", { name: "All opportunities", exact: true }).click();
    await waitForCatalog(page);
    expect(errors).toEqual([]);
    expect(violations).toEqual([]);
  });

  test("a newly published UI listing connects saved collections, applications, and the owner's review", async ({ browser }, testInfo) => {
    test.skip(!mutationChecksEnabled(), "Writes require the explicitly enabled loopback nexus_test database.");
    assertAnonymousMutationEnvironment(testInfo);
    test.setTimeout(90_000);
    const ownerContext = await browser.newContext();
    const applicantContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const owner = await ownerContext.newPage();
    const applicant = await applicantContext.newPage();
    const title = `Opportunity UI collaboration ${crypto.randomUUID().slice(0, 8)}`;
    const introduction = "I can implement the TypeScript service and validate the experience with your team.";
    let createdId: string | null = null;
    try {
      await loginViaApi(owner, "designer", testInfo);
      await loginViaApi(applicant, "engineer", testInfo);
      await owner.goto(appUrl("/opportunities"));
      await waitForCatalog(owner);
      await owner.getByRole("button", { name: "Create opportunity", exact: true }).click();
      const create = owner.getByRole("dialog", { name: "Create an opportunity" });
      await create.getByRole("textbox", { name: "Title", exact: true }).fill(title);
      await create.getByRole("textbox", { name: "Description", exact: true }).fill("Build a clear, accessible collaboration workflow with a small team of product designers and engineers.");
      const createdResponse = owner.waitForResponse((response) => new URL(response.url()).pathname === "/api/opportunities" && response.request().method() === "POST");
      await create.getByRole("button", { name: "Publish opportunity", exact: true }).click();
      const response = await createdResponse;
      expect(response.ok(), "The UI must persist the newly published opportunity").toBe(true);
      const created = (await response.json() as { data: { opportunity: { id: string } } }).data;
      createdId = created.opportunity.id;
      await expect(create).toHaveCount(0);
      await expect(owner.getByRole("button", { name: "Your listings", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(owner.getByRole("heading", { level: 3, name: title, exact: true })).toBeVisible();

      await applicant.goto(appUrl(`/opportunities?q=${encodeURIComponent(title)}`));
      await waitForCatalog(applicant);
      const listing = applicant.locator("article.opportunity-card").filter({ has: applicant.getByRole("heading", { level: 3, name: title, exact: true }) });
      await expect(listing).toBeVisible();
      await listing.getByRole("button", { name: "Save opportunity", exact: true }).click();
      await expect(listing.getByRole("button", { name: "Unsave opportunity", exact: true })).toBeVisible();
      await catalogAction(applicant, () => applicant.getByRole("button", { name: "Saved", exact: true }).click(), { view: "saved", q: title });
      await expect(listing).toBeVisible();
      const saved = await apiData<{ opportunities: { id: string }[] }>(await applicant.request.get(appUrl(`/api/opportunities?view=saved&q=${encodeURIComponent(title)}`)));
      expect(saved.opportunities.map((item) => item.id)).toContain(created.opportunity.id);

      await listing.locator("h3 a").click();
      const application = applicant.locator(".opportunity-detail-page");
      await expect(application.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
      await application.getByRole("textbox", { name: "Application message" }).fill(introduction);
      await application.getByRole("button", { name: "Send application", exact: true }).click();
      await expect(application.getByRole("heading", { name: "Your application", exact: true })).toBeVisible();
      const exploreAfterApply = await catalogAction(applicant, () => applicant.goto(appUrl(`/opportunities?q=${encodeURIComponent(title)}`)), { view: "all", q: title });
      expect(exploreAfterApply.opportunities.map((item) => item.id)).not.toContain(created.opportunity.id);
      await expect(listing).toHaveCount(0);
      await expect(applicant.getByRole("heading", { name: "No opportunities match these filters.", exact: true })).toBeVisible();
      await catalogAction(applicant, () => applicant.getByRole("button", { name: "Your applications", exact: true }).click(), { view: "applied", q: title });
      await expect(listing.getByText("Applied", { exact: true })).toBeVisible();
      await listing.locator("h3 a").click();
      await expect(applicant.getByRole("heading", { name: "Your application", exact: true })).toBeVisible();
      await expect(applicant.getByText(introduction, { exact: true })).toBeVisible();
      await applicant.reload();
      await expect(applicant.getByText(introduction, { exact: true })).toBeVisible();

      const exploreAfterReload = await catalogAction(applicant, () => applicant.goto(appUrl(`/opportunities?q=${encodeURIComponent(title)}`)), { view: "all", q: title });
      expect(exploreAfterReload.opportunities.map((item) => item.id)).not.toContain(created.opportunity.id);
      await expect(listing).toHaveCount(0);
      await expect(applicant.getByRole("heading", { name: "No opportunities match these filters.", exact: true })).toBeVisible();
      const savedAfterApply = await catalogAction(applicant, () => applicant.getByRole("button", { name: "Saved", exact: true }).click(), { view: "saved", q: title });
      expect(savedAfterApply.opportunities.map((item) => item.id)).toContain(created.opportunity.id);
      await expect(listing.getByText("Applied", { exact: true })).toBeVisible();
      await listing.getByRole("button", { name: "Unsave opportunity", exact: true }).click();
      await expect(listing).toHaveCount(0);
      const unsaved = await apiData<{ opportunities: { id: string }[] }>(await applicant.request.get(appUrl(`/api/opportunities?view=saved&q=${encodeURIComponent(title)}`)));
      expect(unsaved.opportunities).toHaveLength(0);

      await owner.goto(appUrl(`/opportunities/${created.opportunity.id}`));
      await expect(owner.getByRole("heading", { name: "Applications (1)", exact: true })).toBeVisible();
      await expect(owner.getByText(introduction, { exact: true })).toBeVisible();
      await expect(owner.getByRole("combobox", { name: /Status for Dev/u })).toBeVisible();
    } finally {
      await Promise.allSettled([ownerContext.close(), applicantContext.close()]);
      if (createdId) {
        assertAnonymousMutationEnvironment(testInfo);
        const { PrismaClient } = await import("@prisma/client");
        const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL });
        try {
          // Exact test-owned record only; applications and saves cascade.
          await prisma.opportunity.deleteMany({ where: { id: createdId, title } });
        } finally { await prisma.$disconnect(); }
      }
    }
  });
});
