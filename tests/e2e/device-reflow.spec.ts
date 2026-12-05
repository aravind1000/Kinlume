import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectControlsWithinViewport, expectNoHorizontalOverflow, expectNonOverlappingControls } from "./support/accessibility";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { installCspRecorder } from "./support/csp";
import { apiData, appUrl, loginViaApi } from "./support/nexus";

test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

// These transitions exercise mounted forms and drafts, not another route-width
// catalog matrix. Short heights represent reflow, not a native software keyboard.
const rotations = [
  { width: 320, height: 568 },
  { width: 667, height: 375 },
  { width: 844, height: 390 },
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 320, height: 568 },
];

async function settled(page: Page) {
  await expect(page.locator(".standalone-state, .loading-state")).toHaveCount(0);
  await expect(page.locator("main").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function touchTarget(locator: Locator) {
  await expect(locator).toBeVisible();
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error("Expected a measurable touch control");
  expect(bounds.width, "Primary touch controls need a 44px-wide target").toBeGreaterThanOrEqual(44);
  expect(bounds.height, "Primary touch controls need a 44px-high target").toBeGreaterThanOrEqual(44);
  const hit = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const target = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return { reachable: target === element || (target !== null && element.contains(target)),
      viewport: { width: innerWidth, height: innerHeight }, rect: rect.toJSON(),
      coveredBy: target?.outerHTML.slice(0, 300) ?? null };
  });
  expect(hit.reachable, `The center of a touch target must remain reachable: ${JSON.stringify(hit)}`).toBe(true);
}

async function readableInputs(scope: Locator) {
  const samples = await scope.locator("input:not([type='checkbox']):not([type='radio']):not([type='hidden']):not([type='file']), select, textarea").evaluateAll((elements) => elements.flatMap((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none"
      ? [{ control: element.getAttribute("aria-label") ?? element.tagName, fontSize: Number.parseFloat(style.fontSize) }]
      : [];
  }));
  expect(samples.length, "The real form must contain editable controls").toBeGreaterThan(0);
  for (const sample of samples) expect(sample.fontSize, `${sample.control} stays readable on touch devices without focus zoom`).toBeGreaterThanOrEqual(16);
}

function watchUnwantedWrites(page: Page) {
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    const resource = /^\/api\/(?:circles|events|journeys|opportunities|constellations)(?:\/|$)/u.test(path);
    const message = /^\/api\/conversations\/[^/]+\/(?:messages|attachments)$/u.test(path);
    if ((resource || message) && !["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(`${request.method()} ${path}`);
  });
  return writes;
}

test.describe("device rotation and short-screen controls", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "One real touch context covers the explicit rotation matrix.");
    test.skip(process.env.NEXUS_E2E_MUTATIONS !== "1", "Session and activity writes require the disposable database.");
    assertAnonymousMutationEnvironment(testInfo);
    if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Device reflow checks require the exact guarded nexus_test database.");
    page.setDefaultTimeout(12_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
  });

  const creationForms = [
    { path: "/events", collection: "events", trigger: "Create event", dialog: "Create an event", field: "Event title", submit: "Create event" },
    { path: "/circles", collection: "circles", trigger: "Create Circle", dialog: "Create a Circle", field: "Name", submit: "Create Circle" },
    { path: "/journeys", collection: "journeys", trigger: "Start a journey", dialog: "Start a Journey", field: "Journey title", submit: "Create Journey" },
    { path: "/opportunities", collection: "opportunities", trigger: "Create opportunity", dialog: "Create an opportunity", field: "Title", submit: "Publish opportunity" },
  ] as const;

  for (const form of creationForms) {
    test(`${form.collection} creation keeps its mounted draft, close action and submit reachable through rotation`, async ({ page }, testInfo) => {
      test.setTimeout(90_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const csp = await installCspRecorder(page);
      const writes = watchUnwantedWrites(page);
      await loginViaApi(page, "founder", testInfo);
      const live = await apiData<Record<string, { id: string }[]>>(await page.request.get(appUrl(`/api${form.path}?limit=1`)));
      expect(live[form.collection]?.[0]?.id, "Creation opens from a live seeded catalog, not fabricated cards").toBeTruthy();
      await page.goto(appUrl(form.path));
      await settled(page);
      const trigger = page.getByRole("button", { name: form.trigger, exact: true }).first();
      await touchTarget(trigger);
      await trigger.tap();
      const dialog = page.getByRole("dialog", { name: form.dialog, exact: true });
      const input = dialog.getByRole("textbox", { name: form.field, exact: true });
      const draft = `Unsent ${form.collection} rotation draft`;
      await input.fill(draft);
      await dialog.getByRole("textbox", { name: "Description", exact: true }).fill("A useful description kept locally while this form changes between phone and tablet layouts.");
      const originalInput = await input.elementHandle();
      if (!originalInput) throw new Error("The real creation input must be mounted");
      const close = dialog.getByRole("button", { name: "Close", exact: true });
      const submit = dialog.getByRole("button", { name: form.submit, exact: true });

      for (const [index, viewport] of rotations.entries()) {
        await test.step(`Mounted ${form.collection} dialog at ${viewport.width}x${viewport.height}`, async () => {
          await page.setViewportSize(viewport);
          await expect(dialog).toBeInViewport({ ratio: 1 });
          await expect(input).toHaveValue(draft);
          expect(await originalInput.evaluate((element) => element.isConnected), "Rotation must not remount and reset the form").toBe(true);
          await readableInputs(dialog);
          await expectNoHorizontalOverflow(page);
          await expectControlsWithinViewport(dialog);
          await submit.scrollIntoViewIfNeeded();
          await expect(submit).toBeInViewport({ ratio: 1 });
          await touchTarget(submit);
          await expect(close, "A long form must keep its close control reachable while its body scrolls").toBeInViewport({ ratio: 1 });
          await touchTarget(close);
          await expectNonOverlappingControls(dialog);
          await submit.focus();
          await page.keyboard.press("Tab");
          await expect(close).toBeFocused();
          await page.keyboard.press("Shift+Tab");
          await expect(submit).toBeFocused();
          if ([0, 2, 3].includes(index)) await page.screenshot({ path: testInfo.outputPath(`${form.collection}-dialog-${viewport.width}x${viewport.height}.png`), animations: "disabled" });
        });
      }
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(await page.evaluate(() => getComputedStyle(document.body).overflowY)).not.toMatch(/hidden|clip/u);
      expect(writes, "Rotating and cancelling a local draft must not publish anything").toEqual([]);
      expect(errors).toEqual([]);
      expect(csp).toEqual([]);
    });
  }

  test("a real connection's message draft survives phone/tablet rotation with reachable send and attachment controls", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    const writes = watchUnwantedWrites(page);
    await loginViaApi(page, "engineer", testInfo);
    const inbox = await apiData<{ conversations: { id: string; kind: string; status?: string }[] }>(await page.request.get(appUrl("/api/conversations")));
    const conversation = inbox.conversations.find((item) => item.kind === "DIRECT" && item.status !== "ENDED");
    if (!conversation) throw new Error("The seeded engineer needs an active accepted direct conversation");
    await page.goto(appUrl(`/messages?conversation=${encodeURIComponent(conversation.id)}`));
    const editor = page.getByRole("textbox", { name: "Write a message", exact: true });
    await expect(editor).toBeVisible();
    await expect(page.locator(".message-stream .loading-state")).toHaveCount(0);
    const draft = "Keep this unsent conversation context when my device rotates.";
    await editor.fill(draft);
    const originalEditor = await editor.elementHandle();
    if (!originalEditor) throw new Error("Expected a mounted message editor");
    for (const viewport of rotations) {
      await test.step(`Message draft at ${viewport.width}x${viewport.height}`, async () => {
        await page.setViewportSize(viewport);
        await expect(editor).toHaveValue(draft);
        expect(await originalEditor.evaluate((element) => element.isConnected)).toBe(true);
        await editor.focus();
        await editor.scrollIntoViewIfNeeded();
        await expect(editor).toBeInViewport({ ratio: 1 });
        await readableInputs(page.locator(".message-composer"));
        const send = page.getByRole("button", { name: "Send message", exact: true });
        await send.scrollIntoViewIfNeeded();
        await expect(send).toBeInViewport({ ratio: 1 });
        await expect(send).toBeEnabled();
        await touchTarget(send);
        await touchTarget(page.getByRole("button", { name: "Insert emoji", exact: true }));
        await touchTarget(page.locator(".message-image-picker"));
        await expectNoHorizontalOverflow(page);
        await expectControlsWithinViewport(page.locator(".message-composer"));
        await expectNonOverlappingControls(page.locator(".message-composer"));
      });
    }
    expect(writes, "Resizing must not send a draft or start an attachment upload").toEqual([]);
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("an actual opportunity application preserves its draft across landscape and tablet reflow", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    const writes = watchUnwantedWrites(page);
    const viewer = await loginViaApi(page, "designer", testInfo);
    const catalog = await apiData<{ opportunities: { id: string; creatorId: string; status: string; deadline: string | null }[] }>(await page.request.get(appUrl("/api/opportunities?limit=20")));
    const opportunity = catalog.opportunities.find((item) => item.creatorId !== viewer.id && item.status === "OPEN" && (!item.deadline || Date.parse(item.deadline) > Date.now()));
    if (!opportunity) throw new Error("The seeded designer needs a real open, unapplied opportunity");
    await page.goto(appUrl(`/opportunities/${encodeURIComponent(opportunity.id)}`));
    const application = page.getByRole("complementary", { name: "Opportunity application", exact: true });
    const editor = application.getByRole("textbox", { name: "Application message", exact: true });
    const draft = "An unsent introduction with relevant experience and availability, retained through rotation.";
    await editor.fill(draft);
    const originalEditor = await editor.elementHandle();
    if (!originalEditor) throw new Error("Expected the real application editor");
    for (const viewport of rotations) {
      await page.setViewportSize(viewport);
      await expect(editor).toHaveValue(draft);
      expect(await originalEditor.evaluate((element) => element.isConnected)).toBe(true);
      await editor.focus();
      await editor.scrollIntoViewIfNeeded();
      await expect(editor).toBeInViewport({ ratio: 1 });
      await readableInputs(application);
      const submit = application.getByRole("button", { name: "Send application", exact: true });
      // Keyboard navigation should reveal the action above fixed navigation,
      // not merely count its covered rectangle as inside the layout viewport.
      await submit.focus();
      await submit.scrollIntoViewIfNeeded();
      await expect(submit).toBeInViewport({ ratio: 1 });
      await touchTarget(submit);
      await expectNoHorizontalOverflow(page);
      await expectControlsWithinViewport(application);
      await expectNonOverlappingControls(application);
    }
    expect(writes, "Testing layout must not apply to or save the opportunity").toEqual([]);
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });

  test("a real constellation keeps long unsent notes, task and discussion drafts through device rotation", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const csp = await installCspRecorder(page);
    const writes = watchUnwantedWrites(page);
    const viewer = await loginViaApi(page, "founder", testInfo);
    const catalog = await apiData<{ constellations: { id: string; creatorId: string; objective: string }[] }>(await page.request.get(appUrl("/api/constellations")));
    const constellation = catalog.constellations.find((item) => item.creatorId === viewer.id);
    if (!constellation) throw new Error("The deterministic founder needs a real owned constellation");
    await page.goto(appUrl(`/constellations/${encodeURIComponent(constellation.id)}`));
    await expect(page.getByRole("heading", { name: constellation.objective, level: 1, exact: true })).toBeVisible();
    await settled(page);
    const scope = page.locator(".constellation-detail");
    const message = scope.getByRole("textbox", { name: "Group message", exact: true });
    const notes = scope.getByRole("textbox", { name: "Shared notes", exact: true });
    const task = scope.getByRole("textbox", { name: "New task", exact: true });
    const messageDraft = "A local discussion draft with a practical next step. ".repeat(8);
    const notesDraft = `Local-only notes for ${constellation.objective}.\n${"Keep the existing collaboration context while the viewport rotates.\n".repeat(15)}`;
    const taskDraft = `Unsent task ${"responsiveness".repeat(12)}`;
    await message.fill(messageDraft);
    await notes.fill(notesDraft);
    await task.fill(taskDraft);
    for (const viewport of rotations) {
      await page.setViewportSize(viewport);
      await expect(message).toHaveValue(messageDraft);
      await expect(notes).toHaveValue(notesDraft);
      await expect(task).toHaveValue(taskDraft);
      await readableInputs(scope);
      await expectNoHorizontalOverflow(page);
      await expectControlsWithinViewport(scope);
      for (const control of [
        scope.locator(".constellation-discussion").getByRole("button", { name: "Send", exact: true }),
        scope.getByRole("button", { name: "Save shared notes", exact: true }),
        scope.getByRole("button", { name: "Add task", exact: true }),
      ]) {
        await control.scrollIntoViewIfNeeded();
        await expect(control).toBeInViewport({ ratio: 1 });
        await touchTarget(control);
        await expectNonOverlappingControls(scope);
      }
    }
    expect(writes, "Reflow must not send, save, or assign the unsent collaboration drafts").toEqual([]);
    expect(errors).toEqual([]);
    expect(csp).toEqual([]);
  });
});
