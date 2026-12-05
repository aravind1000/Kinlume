import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { appUrl, loginViaApi } from "./support/nexus";
import { installCspRecorder } from "./support/csp";
import { expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls } from "./support/accessibility";
import { selectApplicationTheme } from "./support/theme";

async function touchTarget(locator: Locator) {
  const bounds = await locator.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.height).toBeGreaterThanOrEqual(44);
  expect(bounds!.width).toBeGreaterThanOrEqual(44);
}

async function reflow(page: Page, scope = page.locator("#main-content")) {
  await expectNoHorizontalOverflow(page);
  await expectControlsWithinViewport(scope);
  await expectNonOverlappingControls(scope);
}

test.describe("real workspace reflow and short-screen controls", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium" || process.env.NEXUS_E2E_MUTATIONS !== "1", "Guarded local browser workspace coverage runs once in Chromium.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Workspace fixtures require exactly the isolated nexus_test database.");
  });

  test("short touch search keeps its input and close visible while every result remains reachable", async ({ browser }, testInfo) => {
    test.setTimeout(90_000);
    const context = await browser.newContext({ viewport: { width: 320, height: 320 }, hasTouch: true, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    try {
      await loginViaApi(page, "founder", testInfo);
      await page.goto(appUrl("/home"));
      await expect(page.locator(".loading-state")).toHaveCount(0);
      for (const viewport of [{ width: 320, height: 240 }, { width: 320, height: 320 }, { width: 667, height: 375 }]) {
        await page.setViewportSize(viewport);
        await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
        const trigger = page.getByRole("button", { name: "Open search", exact: true });
        await trigger.focus();
        const scrollBefore = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog", { name: "Search Kinlume", exact: true });
        const input = dialog.getByRole("combobox");
        const close = dialog.getByRole("button", { name: "Close search", exact: true });
        const scrollBody = dialog.locator("[data-search-results]");
        await expect(input).toBeFocused();
        await expect(dialog).toBeInViewport({ ratio: 1 });
        await expect(close).toBeInViewport({ ratio: 1 });
        expect(await input.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
        await touchTarget(close);
        expect(await scrollBody.evaluate((element) => element.clientHeight)).toBeGreaterThan(50);
        await input.fill("search");
        await expect(input).toHaveValue("search");
        await dialog.getByRole("button", { name: "Clear search query", exact: true }).click();
        await expect(input).toBeFocused();
        const options = dialog.getByRole("option");
        const count = await options.count();
        expect(count).toBeGreaterThan(10);
        await page.keyboard.press("Alt+End");
        await expect(input).toHaveAttribute("aria-activedescendant", `nexion-command-${count - 1}`);
        await expect(options.last()).toBeInViewport({ ratio: 1 });
        await expect.poll(() => scrollBody.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
        await expect(close).toBeInViewport({ ratio: 1 });
        await page.keyboard.press("Alt+Home");
        await expect(options.first()).toBeInViewport({ ratio: 1 });
        await reflow(page, dialog);
        expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual(scrollBefore);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();
        expect(await page.evaluate(() => ({ x: scrollX, y: scrollY }))).toEqual(scrollBefore);
      }
      expect(errors).toEqual([]);
      expect(csp).toEqual([]);
    } finally { await context.close(); }
  });

  test("persisted long constellation content and unsent AI drafts survive phone tablet and desktop reflow", async ({ browser }, testInfo) => {
    test.setTimeout(150_000);
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL! });
    const context = await browser.newContext({ viewport: { width: 320, height: 700 }, hasTouch: true, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    const id = `reflow-${randomUUID()}`;
    let ownerId: string | undefined;
    const token = "interdisciplinary_research_".repeat(7);
    const objective = `Validate a learning product with an accessible research team ${token}`;
    const message = `A real saved research note with an unbroken reference:\nhttps://example.org/research/${token}\nKeep the complete context readable on every screen.`;
    const task = `Review ${token}`;
    const notes = `Research decisions\nhttps://example.org/notes/${token}`;
    const savedChanges: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (["POST", "PATCH", "DELETE"].includes(request.method()) && (/^\/api\/constellations(?:\/|$)/.test(path) || /^\/api\/agent\//.test(path))) savedChanges.push(`${request.method()} ${path}`);
    });
    try {
      const owner = await loginViaApi(page, "founder", testInfo);
      ownerId = owner.id;
      await prisma.constellation.create({ data: {
        id, creatorId: owner.id, objective, generatedReason: "Owned layout fixture grounded in a real persisted member and team context.", compatibility: 81,
        status: "ACTIVE", visibility: "PRIVATE", sharedNotes: notes,
        members: { create: { userId: owner.id, role: "Research and product coordination", selectionReason: `Combines the team's product and research context ${token}`, compatibility: 81, status: "ACCEPTED" } },
        tasks: { create: { creatorId: owner.id, title: task, status: "TODO" } },
        messages: { create: { senderId: owner.id, body: message, sanitizedBody: message } },
      } });
      await page.goto(appUrl(`/constellations/${id}`));
      await expect(page.getByRole("heading", { level: 1, name: objective, exact: true })).toBeVisible();
      await expect(page.locator(".constellation-message-stream p")).toHaveText(message);
      const noteInput = page.getByRole("textbox", { name: "Shared notes", exact: true });
      const groupInput = page.getByRole("textbox", { name: "Group message", exact: true });
      const taskInput = page.getByRole("textbox", { name: "New task", exact: true });
      await noteInput.fill(`${notes}\nUnsaved note draft`);
      await groupInput.fill(`Unsent group draft ${token}`);
      await taskInput.fill(`Unsubmitted task ${token}`);
      for (const viewport of [{ width: 320, height: 700 }, { width: 667, height: 375 }, { width: 820, height: 1180 }, { width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
        await page.setViewportSize(viewport);
        for (const theme of ["dark", "light"] as const) {
          await selectApplicationTheme(page, theme);
          await expect(page.locator("html")).not.toHaveAttribute("data-theme-settling");
          await reflow(page);
          const wrapped = await page.locator(".constellation-message-stream p").evaluate((element) => ({ width: element.clientWidth, contentWidth: element.scrollWidth, whitespace: getComputedStyle(element).whiteSpace }));
          expect(wrapped.contentWidth).toBeLessThanOrEqual(wrapped.width + 1);
          expect(wrapped.whitespace).toBe("pre-wrap");
          await expect(noteInput).toHaveValue(`${notes}\nUnsaved note draft`);
          await expect(groupInput).toHaveValue(`Unsent group draft ${token}`);
          await expect(taskInput).toHaveValue(`Unsubmitted task ${token}`);
          for (const editor of [noteInput, groupInput, taskInput]) expect(await editor.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
          await touchTarget(page.getByRole("button", { name: "Save shared notes", exact: true }));
          await touchTarget(page.getByRole("button", { name: "Add task", exact: true }));
        }
      }
      const persisted = await prisma.constellation.findUniqueOrThrow({ where: { id }, include: { tasks: true, messages: true } });
      expect(persisted.sharedNotes).toBe(notes);
      expect(persisted.tasks).toHaveLength(1);
      expect(persisted.messages).toHaveLength(1);
      for (const [route, label] of [["/agent", "Ask Kinlume"], ["/compiler", "Team objective"]] as const) {
        await page.setViewportSize({ width: 320, height: 700 });
        await page.goto(appUrl(route));
        const draft = page.getByRole("textbox", { name: label, exact: true });
        await expect(draft).toBeVisible();
        await draft.fill(`Do not submit this responsive test draft ${token}`);
        for (const viewport of [{ width: 320, height: 700 }, { width: 820, height: 1180 }, { width: 1366, height: 768 }]) {
          await page.setViewportSize(viewport);
          await reflow(page);
          await expect(draft).toHaveValue(`Do not submit this responsive test draft ${token}`);
          expect(await draft.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
          for (const link of await page.getByRole("navigation", { name: "AI tools", exact: true }).getByRole("link").all()) {
            await link.focus();
            const focusedGeometry = await link.evaluate((element) => {
              const rect = (node: Element) => {
                const bounds = node.getBoundingClientRect();
                return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom, width: bounds.width, height: bounds.height };
              };
              const ancestors: { tag: string; classes: string; bounds: ReturnType<typeof rect>; overflowX: string; overflowY: string; clientWidth: number; scrollWidth: number; scrollTop: number; scrollLeft: number }[] = [];
              for (let parent = element.parentElement; parent; parent = parent.parentElement) {
                const style = getComputedStyle(parent);
                ancestors.push({ tag: parent.tagName, classes: parent.className, bounds: rect(parent), overflowX: style.overflowX, overflowY: style.overflowY, clientWidth: parent.clientWidth, scrollWidth: parent.scrollWidth, scrollTop: parent.scrollTop, scrollLeft: parent.scrollLeft });
              }
              return { route: location.pathname, label: element.textContent, target: rect(element), viewport: { width: innerWidth, height: innerHeight, clientWidth: document.documentElement.clientWidth, clientHeight: document.documentElement.clientHeight, scrollX, scrollY }, ancestors };
            });
            await expect(link, `Focused AI navigation must be entirely visible: ${JSON.stringify(focusedGeometry)}`).toBeInViewport({ ratio: 1 });
            await touchTarget(link);
          }
        }
      }
      expect(savedChanges).toEqual([]);
      expect(errors).toEqual([]);
      expect(csp).toEqual([]);
    } finally {
      await context.close();
      try { if (ownerId) await prisma.constellation.deleteMany({ where: { id, creatorId: ownerId } }); }
      finally { await prisma.$disconnect(); }
    }
  });

  test("admin tabs and directory search fit narrow screens without widening the page", async ({ browser }, testInfo) => {
    test.setTimeout(90_000);
    const context = await browser.newContext({ viewport: { width: 320, height: 700 }, hasTouch: true, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    const writes: string[] = [];
    page.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/api/admin/") && request.method() !== "GET") writes.push(request.url()); });
    try {
      await loginViaApi(page, "admin", testInfo);
      await page.goto(appUrl("/admin"));
      await expect(page.getByRole("heading", { level: 1, name: "Kinlume Admin.", exact: true })).toBeVisible();
      await expect(page.locator(".loading-state")).toHaveCount(0);
      for (const viewport of [{ width: 320, height: 700 }, { width: 667, height: 375 }, { width: 820, height: 1180 }]) {
        await page.setViewportSize(viewport);
        for (const tabName of ["Users", "Reports", "Reviews", "Appeals", "Overview"]) {
          const tab = page.getByRole("tab", { name: tabName, exact: true });
          await tab.click();
          await expect(tab).toHaveAttribute("aria-selected", "true");
          await touchTarget(tab);
          await reflow(page);
          if (tabName === "Users") {
            const search = page.getByPlaceholder("Search name or headline", { exact: true });
            const directory = page.getByRole("region", { name: "Scrollable user directory", exact: true });
            const loadedPeople = await directory.locator("tbody tr").evaluateAll((rows) => rows.map((row) => ({
              name: row.querySelector("td:first-child strong")?.textContent?.trim() ?? "",
              headline: row.querySelector("td:first-child small")?.textContent?.trim() ?? "",
            })));
            // The directory intentionally pages results. Select a unique person
            // actually present in this page, not a seed account outside it.
            const candidate = loadedPeople.find(({ name }) => name && loadedPeople.filter((person) => `${person.name} ${person.headline}`.toLowerCase().includes(name.toLowerCase())).length === 1);
            expect(candidate, "The loaded real directory should include a uniquely searchable member").toBeDefined();
            if (!candidate) throw new Error("No unique loaded directory name is available for the search reflow check.");
            await search.fill(candidate.name);
            await expect(directory.getByRole("row")).toHaveCount(2);
            await expect(directory.locator("tbody tr td:first-child strong")).toHaveText(candidate.name);
            expect(await search.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
            await touchTarget(search);
            await reflow(page, page.locator(".admin-table > header"));
            await search.fill("");
          }
        }
      }
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
      expect(csp).toEqual([]);
    } finally { await context.close(); }
  });
});
