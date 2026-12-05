import { expect, test, type Page, type Response, type TestInfo } from "@playwright/test";
import { expectAccessibleSmoke, expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls, expectTextContrast } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { apiData, appUrl, loginViaApi } from "./support/nexus";

type JourneyRow = { id: string; title: string; status: string; completedAt: string | null; type: string; isOwner: boolean; posts: { id: string; sanitizedBody: string; progress: number | null }[]; _count: { posts: number; followers: number } };
type JourneyPage = { journeys: JourneyRow[]; nextCursor: string | null };
async function responseData<T>(response: Response): Promise<T> {
  expect(response.ok(), `Journey request returned HTTP ${response.status()}`).toBe(true);
  return (await response.json() as { data: T }).data;
}
const mutation = (page: Page, path: string, method: string) => page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === method);
const listing = (page: Page, match: (query: URLSearchParams) => boolean) => page.waitForResponse((response) => new URL(response.url()).pathname === "/api/journeys" && response.request().method() === "GET" && match(new URL(response.url()).searchParams));
const card = (page: Page, id: string) => page.locator("article.journey-card").filter({ has: page.locator(`a[href="/journeys/${id}"]`) });
async function theme(page: Page, value: "light" | "dark") {
  await selectApplicationTheme(page, value);
  await expect(page.locator("html")).toHaveAttribute("data-theme", value);
}
async function geometry(page: Page, selector: string) {
  await page.evaluate(() => window.scrollTo(0, 0)); await page.mouse.move(0, 0);
  await expect.poll(() => page.locator(selector).evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBe(0);
  await expectNoHorizontalOverflow(page); await expectControlsWithinViewport(page.locator(selector));
  await expectNonOverlappingControls(page.locator(selector)); await expectAccessibleSmoke(page);
}
function recordDiagnostics(page: Page, actor: string, diagnostics: string[]) {
  page.setDefaultTimeout(12_000); page.setDefaultNavigationTimeout(20_000);
  const append = (message: string) => { diagnostics.push(`${actor}: ${message}`); if (diagnostics.length > 80) diagnostics.shift(); };
  page.on("console", (message) => { if (["warning", "error"].includes(message.type())) append(`${message.type()} ${message.text().slice(0, 1500)}`); });
  page.on("requestfailed", (request) => append(`${request.method()} ${new URL(request.url()).pathname}: ${request.failure()?.errorText ?? "request failed"}`));
  page.on("response", (response) => { if (response.status() >= 400) append(`HTTP ${response.status()} ${new URL(response.url()).pathname}`); });
}
async function failureDiagnostics(testInfo: TestInfo, pages: Page[], stage: string, cause: unknown, diagnostics: string[]) {
  await testInfo.attach("journey-failure-diagnostics", { contentType: "application/json", body: JSON.stringify({ stage, error: cause instanceof Error ? cause.stack ?? cause.message : String(cause), console: diagnostics }, null, 2) });
  await Promise.allSettled(pages.map(async (page, index) => {
    if (page.isClosed()) return;
    await page.screenshot({ path: testInfo.outputPath(`journey-failure-${index}.png`), timeout: 3_000 });
    const dialogs = await page.locator('[role="dialog"]').evaluateAll((nodes) => nodes.map((node) => ({
      label: node.getAttribute("aria-label"), labelledBy: node.getAttribute("aria-labelledby"),
      describedBy: node.getAttribute("aria-describedby"),
      referencedLabels: (node.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => ({ id, text: document.getElementById(id)?.textContent ?? null })),
      headings: [...node.querySelectorAll("h1,h2,h3")].map((heading) => ({ id: heading.id, text: heading.textContent })),
      fields: [...node.querySelectorAll("input,select,textarea")].map((field) => ({ tag: field.tagName, label: field.getAttribute("aria-label"), wrappingLabel: field.closest("label")?.textContent?.slice(0, 200) })),
    })));
    await testInfo.attach(`journey-dialogs-${index}`, { contentType: "application/json", body: JSON.stringify(dialogs, null, 2) });
    console.info("Journey dialog diagnostics", JSON.stringify({ index, dialogs,
      namedDialogs: await page.getByRole("dialog", { name: "Start a Journey", exact: true }).count(),
      labelledTypes: await page.getByRole("dialog").getByLabel("Journey type", { exact: true }).count(),
      namedTypes: await page.getByRole("dialog").getByRole("combobox", { name: "Journey type", exact: true }).count(),
    }));
  }));
}
async function reportCleanup(testInfo: TestInfo, results: PromiseSettledResult<unknown>[], failed: boolean) {
  const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : []);
  if (!errors.length) return;
  if (!failed) throw new Error(`Journey fixture cleanup failed: ${errors.join("; ")}`);
  await testInfo.attach("journey-cleanup-diagnostics", { contentType: "application/json", body: JSON.stringify(errors) }).catch(() => undefined);
}

test.describe("compact connected Journeys", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "Explicit responsive coverage runs once in Chromium.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Journey mutations require an opted-in disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Journey tests require exactly the guarded nexus_test database.");
  });

  test("directory search, type, status and cursor pages stay compact at every breakpoint", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
    const diagnostics: string[] = []; recordDiagnostics(page, "directory", diagnostics); let failed = false;
    const violations = await installCspRecorder(page);
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! });
    const ownedIds: string[] = []; const marker = `Fieldnotes ${crypto.randomUUID().slice(0, 8)}`;
    try {
      const owner = await loginViaApi(page, "founder", testInfo);
      const records = Array.from({ length: 13 }, (_, index) => ({
        id: `journey-layout-${crypto.randomUUID()}`, slug: `journey-layout-${crypto.randomUUID()}`, userId: owner.id,
        title: `${marker} practical project ${index + 1}`, description: "Useful lessons from building a small product with clear weekly progress.",
        type: index % 2 ? "LEARNING" as const : "PROJECT" as const,
        createdAt: new Date(Date.now() - index * 60_000),
      }));
      const completed = { ...records[0]!, id: `journey-layout-${crypto.randomUUID()}`, slug: `journey-layout-${crypto.randomUUID()}`, title: `${marker} completed project`, status: "COMPLETED" as const, completedAt: new Date() };
      ownedIds.push(...records.map(({ id }) => id), completed.id);
      // Exact owned rows exercise real keyset pagination without bypassing or
      // increasing the application's per-user public creation abuse limits.
      await prisma.journey.createMany({ data: [...records, completed] });
      await page.goto(appUrl("/journeys"));
      await expect(page.getByRole("heading", { name: "Journeys", level: 1, exact: true })).toBeVisible();
      await page.getByLabel("Search journeys", { exact: true }).fill(marker);
      const firstRequest = listing(page, (query) => query.get("q") === marker && !query.has("cursor"));
      await page.getByLabel("Search journeys", { exact: true }).press("Enter");
      const first = await responseData<JourneyPage>(await firstRequest);
      expect(first.journeys).toHaveLength(12); expect(first.nextCursor).toBeTruthy();
      const nextRequest = listing(page, (query) => query.get("cursor") === first.nextCursor);
      await page.getByRole("button", { name: "Load more journeys", exact: true }).click();
      const next = await responseData<JourneyPage>(await nextRequest);
      expect(next.journeys).toHaveLength(2); expect(next.nextCursor).toBeNull();
      expect(new Set([...first.journeys, ...next.journeys].map(({ id }) => id)).size).toBe(14);
      await expect(page.locator("article.journey-card")).toHaveCount(14);
      for (const appearance of ["light", "dark"] as const) {
        await theme(page, appearance);
        for (const width of [1440, 768, 390, 320]) {
          await page.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          await geometry(page, ".journeys-page");
          const heights = await page.locator("article.journey-card").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
          for (const height of heights) expect(height, "Normal Journey cards should remain compact").toBeLessThanOrEqual(width < 640 ? 310 : 280);
          await expectTextContrast(page.getByRole("heading", { name: "Journeys", level: 1, exact: true }));
          await expectTextContrast(page.getByRole("button", { name: "Search", exact: true }));
          await page.screenshot({ path: testInfo.outputPath(`journeys-directory-${appearance}-${width}.png`) });
        }
      }
      await page.emulateMedia({ reducedMotion: "reduce" });
      expect(await page.locator("article.journey-card").first().evaluate((element) => {
        const style = getComputedStyle(element); return style.animationName === "none" && style.transitionDuration.split(",").every((part) => Number.parseFloat(part) <= 0.0001);
      })).toBe(true);
      const typeRequest = listing(page, (query) => query.get("q") === marker && query.get("type") === "LEARNING");
      await page.getByRole("combobox", { name: "Journey type", exact: true }).selectOption("LEARNING");
      expect((await responseData<JourneyPage>(await typeRequest)).journeys.map(({ id }) => id).sort()).toEqual(records.filter(({ type }) => type === "LEARNING").map(({ id }) => id).sort());
      const completedRequest = listing(page, (query) => query.get("status") === "completed" && query.get("type") === "LEARNING");
      await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("completed");
      expect((await responseData<JourneyPage>(await completedRequest)).journeys).toEqual([]);
      const allTypes = listing(page, (query) => query.get("status") === "completed" && !query.has("type"));
      await page.getByRole("combobox", { name: "Journey type", exact: true }).selectOption("all");
      expect((await responseData<JourneyPage>(await allTypes)).journeys.map(({ id }) => id)).toEqual([completed.id]);
      const mine = listing(page, (query) => query.get("view") === "mine" && query.get("q") === marker);
      await page.getByRole("button", { name: "Your journeys", exact: true }).click();
      expect((await responseData<JourneyPage>(await mine)).journeys.every((journey) => journey.isOwner)).toBe(true);
      await expect(card(page, completed.id)).toBeVisible();
      const cleared = listing(page, (query) => query.get("view") === "mine" && !query.has("q") && !query.has("type") && (!query.has("status") || query.get("status") === "all"));
      await page.getByRole("button", { name: "Clear filters", exact: true }).first().click();
      await responseData(await cleared);
      await expect(page.getByLabel("Search journeys", { exact: true })).toHaveValue("");
      const historyJourney = records[0]!;
      const history = Array.from({ length: 21 }, (_, index) => ({ id: `journey-update-${crypto.randomUUID()}`, journeyId: historyJourney.id, authorId: owner.id, body: `Grounded progress note ${index + 1}: tested one practical learning assumption.`, sanitizedBody: `Grounded progress note ${index + 1}: tested one practical learning assumption.`, createdAt: new Date(Date.now() - index * 60_000) }));
      await prisma.journeyPost.createMany({ data: history });
      await page.goto(appUrl(`/journeys/${historyJourney.id}`));
      await expect(page.locator("article[data-post-id]")).toHaveCount(20);
      const finalPage = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/journeys/${historyJourney.id}/posts` && response.request().method() === "GET" && new URL(response.url()).searchParams.has("cursor"));
      await page.getByRole("button", { name: "Load more updates", exact: true }).click();
      const updates = await responseData<{ posts: { id: string }[]; nextCursor: string | null }>(await finalPage);
      expect(updates.posts).toHaveLength(1); expect(updates.nextCursor).toBeNull();
      await expect(page.locator("article[data-post-id]")).toHaveCount(21);
      expect((await page.locator("article[data-post-id]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-post-id")))).sort()).toEqual(history.map(({ id }) => id).sort());
      expect(errors).toEqual([]); expect(violations).toEqual([]);
    } catch (cause) { failed = true; await failureDiagnostics(testInfo, [page], "Directory filters, layout and pagination", cause, diagnostics).catch(() => undefined); throw cause; }
    finally {
      const cleanup = await Promise.allSettled([(async () => { try { if (ownedIds.length) await prisma.journey.deleteMany({ where: { id: { in: ownedIds } } }); } finally { await prisma.$disconnect(); } })()]);
      await reportCleanup(testInfo, cleanup, failed);
    }
  });

  test("a real Journey can be created, updated, followed, completed and reopened", async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    const followerContext = await browser.newContext({ viewport: { width: 320, height: 800 }, reducedMotion: "reduce" });
    const owner = await ownerContext.newPage(); const follower = await followerContext.newPage();
    const diagnostics: string[] = []; recordDiagnostics(owner, "owner", diagnostics); recordDiagnostics(follower, "follower", diagnostics);
    let stage = "Authenticate actors"; let failed = false;
    const errors: string[] = []; for (const page of [owner, follower]) page.on("pageerror", (error) => errors.push(error.message));
    const violations = await Promise.all([owner, follower].map((page) => installCspRecorder(page)));
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! });
    let journeyId: string | undefined;
    try {
      const creator = await loginViaApi(owner, "creator", testInfo); const reader = await loginViaApi(follower, "mentor", testInfo);
      const title = `Practical product journal ${crypto.randomUUID().slice(0, 8)}`;
      stage = "Open creation dialog";
      await owner.goto(appUrl("/journeys")); await owner.getByRole("button", { name: "Start a journey", exact: true }).click();
      const create = owner.getByRole("dialog", { name: "Start a Journey", exact: true });
      stage = "Fill Journey title";
      await create.getByRole("textbox", { name: "Journey title", exact: true }).fill(title);
      stage = "Fill Journey description";
      await create.getByRole("textbox", { name: "Description", exact: true }).fill("Building a useful learning tool with clear weekly experiments and honest progress notes.");
      stage = "Select Journey type";
      await create.getByRole("combobox", { name: "Journey type", exact: true }).selectOption("PROJECT");
      stage = "Check mobile creation layout";
      await expectControlsWithinViewport(create); await expectNonOverlappingControls(create);
      await create.screenshot({ path: testInfo.outputPath("journeys-mobile-create.png") });
      const creation = mutation(owner, "/api/journeys", "POST");
      stage = "Submit Journey creation";
      await create.getByRole("button", { name: "Create Journey", exact: true }).click();
      journeyId = (await responseData<{ journey: JourneyRow }>(await creation)).journey.id;
      await expect(create).toBeHidden(); await owner.goto(appUrl(`/journeys/${journeyId}`));
      stage = "Follow Journey from another account";
      await expect(owner.getByRole("heading", { name: title, level: 1, exact: true })).toBeVisible();
      await follower.goto(appUrl(`/journeys/${journeyId}`));
      await expect(follower.getByRole("button", { name: "Edit Journey", exact: true })).toHaveCount(0);
      await expect(follower.getByRole("button", { name: "Post progress", exact: true })).toHaveCount(0);
      const follow = mutation(follower, `/api/journeys/${journeyId}/follow`, "POST");
      await follower.getByRole("button", { name: "Follow Journey", exact: true }).click();
      expect(await responseData(await follow)).toMatchObject({ follower: { journeyId, userId: reader.id } });
      await expect(follower.getByRole("button", { name: "Unfollow Journey", exact: true })).toBeVisible();
      await follower.goto(appUrl("/journeys"));
      const following = listing(follower, (query) => query.get("view") === "following");
      await follower.getByRole("button", { name: "Following", exact: true }).click(); await responseData(await following);
      await expect(card(follower, journeyId)).toBeVisible();
      stage = "Publish progress";
      await owner.locator(".journey-detail-card").getByRole("button", { name: "Post progress", exact: true }).click();
      const progress = owner.getByRole("dialog", { name: "Share progress", exact: true });
      const body = "Interviewed five learners and chose one small experiment for next week.";
      await progress.getByRole("textbox", { name: "Progress update", exact: true }).fill(body);
      await progress.getByRole("spinbutton", { name: "Progress percentage (optional)", exact: true }).fill("25");
      const publishing = mutation(owner, `/api/journeys/${journeyId}/posts`, "POST");
      await progress.getByRole("button", { name: "Publish update", exact: true }).click();
      const post = (await responseData<{ post: { id: string; journeyId: string; sanitizedBody: string } }>(await publishing)).post;
      expect(post).toMatchObject({ journeyId, sanitizedBody: body }); await expect(progress).toBeHidden();
      const update = owner.locator(`article[data-post-id="${post.id}"]`);
      await expect(update.getByText(body, { exact: true })).toBeVisible();
      stage = "Edit Journey metadata";
      await owner.getByRole("button", { name: "Edit Journey", exact: true }).click();
      const editor = owner.getByRole("dialog", { name: "Edit Journey", exact: true }); const revised = `${title} refined`;
      await editor.getByRole("textbox", { name: "Journey title", exact: true }).fill(revised);
      const editing = mutation(owner, `/api/journeys/${journeyId}`, "PATCH");
      await editor.getByRole("button", { name: "Save Journey", exact: true }).click();
      expect(await responseData(await editing)).toMatchObject({ journey: { id: journeyId, title: revised } }); await expect(editor).toBeHidden();
      stage = "Edit existing progress";
      await update.getByRole("button", { name: "Edit progress", exact: true }).click();
      const editProgress = owner.getByRole("dialog", { name: "Edit progress", exact: true }); const revisedBody = `${body} The first prototype is ready for feedback.`;
      await editProgress.getByRole("textbox", { name: "Progress update", exact: true }).fill(revisedBody);
      await editProgress.getByRole("spinbutton", { name: "Progress percentage (optional)", exact: true }).fill("40");
      const postEditing = owner.waitForResponse((response) => response.request().method() === "PATCH" && new URL(response.url()).pathname.endsWith(`/${post.id}`));
      await editProgress.getByRole("button", { name: "Save update", exact: true }).click();
      expect(await responseData(await postEditing)).toMatchObject({ post: { id: post.id, journeyId, sanitizedBody: revisedBody, progress: 40 } });
      await expect(update.getByText(revisedBody, { exact: true })).toBeVisible();
      for (const appearance of ["light", "dark"] as const) {
        await theme(owner, appearance);
        for (const width of [1440, 768, 390, 320]) {
          stage = `Inspect Journey detail ${appearance} ${width}px`;
          await owner.setViewportSize({ width, height: width >= 768 ? 1000 : 844 });
          await geometry(owner, ".journey-detail-page");
          await expectTextContrast(owner.getByRole("heading", { name: revised, level: 1, exact: true }));
          expect((await owner.locator(".journey-detail-card").boundingBox())?.height).toBeLessThanOrEqual(width < 640 ? 360 : 280);
          await expect(owner.locator(".journey-detail-card")).toHaveCSS("animation-name", "none");
          expect(await owner.getByRole("heading", { name: revised, level: 1, exact: true }).evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))).toBeLessThanOrEqual(28);
          expect((await update.boundingBox())?.height).toBeLessThanOrEqual(width < 640 ? 380 : 280);
          await owner.screenshot({ path: testInfo.outputPath(`journeys-detail-${appearance}-${width}.png`) });
        }
      }
      const completion = mutation(owner, `/api/journeys/${journeyId}`, "PATCH");
      stage = "Complete and reopen Journey";
      await owner.getByRole("button", { name: "Mark complete", exact: true }).click();
      expect(await responseData(await completion)).toMatchObject({ journey: { id: journeyId, status: "COMPLETED", completedAt: expect.any(String) } });
      await expect(owner.getByRole("button", { name: "Post progress", exact: true })).toHaveCount(0);
      const reopening = mutation(owner, `/api/journeys/${journeyId}`, "PATCH");
      await owner.getByRole("button", { name: "Reopen Journey", exact: true }).click();
      expect(await responseData(await reopening)).toMatchObject({ journey: { id: journeyId, status: "ACTIVE", completedAt: null } });
      await expect(owner.getByRole("button", { name: "Post progress", exact: true })).toBeVisible();
      stage = "Confirm progress deletion";
      await update.getByRole("button", { name: "Delete progress", exact: true }).click();
      await owner.getByRole("button", { name: "Keep update", exact: true }).click(); await expect(update).toBeVisible();
      expect(await prisma.journeyPost.findUnique({ where: { id: post.id } })).not.toBeNull();
      await update.getByRole("button", { name: "Delete progress", exact: true }).click();
      const deleting = owner.waitForResponse((response) => response.request().method() === "DELETE" && new URL(response.url()).pathname.endsWith(`/${post.id}`));
      await owner.getByRole("button", { name: "Confirm delete", exact: true }).click();
      expect(await responseData(await deleting)).toMatchObject({ deleted: true, id: post.id }); await expect(update).toHaveCount(0);
      expect(await prisma.journeyPost.findUnique({ where: { id: post.id } })).toBeNull();
      stage = "Unfollow and verify persistence";
      await follower.goto(appUrl(`/journeys/${journeyId}`));
      const unfollow = mutation(follower, `/api/journeys/${journeyId}/follow`, "DELETE");
      await follower.getByRole("button", { name: "Unfollow Journey", exact: true }).click();
      expect(await responseData(await unfollow)).toEqual({ following: false });
      await expect(follower.getByRole("button", { name: "Follow Journey", exact: true })).toBeVisible();
      expect(await prisma.journeyFollower.findUnique({ where: { journeyId_userId: { journeyId, userId: reader.id } } })).toBeNull();
      const persisted = (await apiData<{ journey: JourneyRow }>(await owner.request.get(appUrl(`/api/journeys/${journeyId}`)))).journey;
      expect(persisted).toMatchObject({ id: journeyId, title: revised, status: "ACTIVE", isOwner: true, _count: { posts: 0, followers: 0 } });
      expect(await prisma.journey.findUnique({ where: { id: journeyId } })).toMatchObject({ userId: creator.id, title: revised });
      stage = "Share public Journey URL";
      await ownerContext.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(appUrl("/")).origin });
      await owner.getByRole("button", { name: "Share Journey", exact: true }).click();
      await expect(owner.getByText("Journey link copied. Its visibility settings still apply.", { exact: true })).toBeVisible();
      expect(await owner.evaluate(() => navigator.clipboard.readText())).toBe(appUrl(`/journeys/${journeyId}`));
      expect(errors).toEqual([]); for (const recorded of violations) expect(recorded).toEqual([]);
    } catch (cause) { failed = true; await failureDiagnostics(testInfo, [owner, follower], stage, cause, diagnostics).catch(() => undefined); throw cause; }
    finally {
      const cleanup = await Promise.allSettled([ownerContext.close(), followerContext.close(), (async () => { try { if (journeyId) await prisma.journey.deleteMany({ where: { id: journeyId } }); } finally { await prisma.$disconnect(); } })()]);
      await reportCleanup(testInfo, cleanup, failed);
    }
  });
});
