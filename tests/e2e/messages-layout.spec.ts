import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import {
  expectAccessibleSmoke,
  expectControlsWithinViewport,
  expectNoHorizontalOverflow,
  expectNonOverlappingControls,
  expectTextContrast,
} from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { selectApplicationTheme } from "./support/theme";
import { apiData, appUrl, loginViaApi } from "./support/nexus";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { conversationAction } from "./support/message-actions";

const messageViewports = [
  { width: 1440, height: 1000 },
  { width: 1280, height: 900 },
  { width: 1260, height: 560 },
  { width: 1024, height: 900 },
  { width: 800, height: 560 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 320, height: 800 },
];

const mutations = process.env.NEXUS_E2E_MUTATIONS === "1" && Boolean(process.env.NEXUS_TEST_DATABASE_URL);

async function waitForThread(page: Page) {
  await expect(page.locator(".chat-header h2")).toBeVisible();
  await expect(page.locator(".message-stream .loading-state")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Write a message", exact: true })).toBeVisible();
}

async function expectMotionSettled(page: Page) {
  await expect.poll(() => page.locator(".messages-page").evaluate((element) =>
    element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length,
  ), { message: "Conversation transitions should settle without perpetual decorative animation" }).toBe(0);
}

async function expectBoundedConversation(page: Page) {
  const chat = page.locator(".chat-panel");
  const stream = chat.locator(".message-stream");
  const composer = chat.locator(".message-composer");
  const bounds = await chat.boundingBox();
  const streamBounds = await stream.boundingBox();
  const composerBounds = await composer.boundingBox();
  const viewport = page.viewportSize();
  expect(bounds).not.toBeNull();
  expect(streamBounds).not.toBeNull();
  expect(composerBounds).not.toBeNull();
  if (!bounds || !streamBounds || !composerBounds || !viewport) throw new Error("The chat, history, and composer must remain visible.");
  expect(streamBounds.height, "The message history must retain useful space").toBeGreaterThan(100);
  expect(streamBounds.y + streamBounds.height, "Message history must not overlap the composer").toBeLessThanOrEqual(composerBounds.y + 1);
  expect(composerBounds.y + composerBounds.height, "The complete composer must fit in the viewport").toBeLessThanOrEqual(viewport.height + 1);
  const bottomNavigation = page.locator(".mobile-bottom-nav");
  if (await bottomNavigation.isVisible()) {
    const navigationBounds = await bottomNavigation.boundingBox();
    if (navigationBounds) expect(composerBounds.y + composerBounds.height, "The composer must stay above mobile navigation").toBeLessThanOrEqual(navigationBounds.y + 1);
  }
  await expect(stream).toHaveCSS("overflow-y", /auto|scroll/u);
  await expectControlsWithinViewport(chat);
  await expectNonOverlappingControls(chat);
  const composerInput = chat.getByRole("textbox", { name: "Write a message", exact: true });
  const inputBounds = await composerInput.boundingBox();
  const toolbarBounds = await chat.locator(".composer-toolbar").boundingBox();
  if (!inputBounds || !toolbarBounds) throw new Error("The message editor and toolbar must have visible bounds.");
  expect(inputBounds.y + inputBounds.height, "The composition tools should sit beneath the message editor").toBeLessThanOrEqual(toolbarBounds.y + 1);
}

async function expectUncompressedTranscript(page: Page) {
  const geometry = await page.locator(".message-stream").evaluate((stream) => {
    const rows = Array.from(stream.querySelectorAll<HTMLElement>(".message-row"));
    return rows.map((row, index) => {
      const bounds = row.getBoundingClientRect();
      const byline = row.querySelector(".message-byline")?.getBoundingClientRect();
      const content = row.querySelector(".message-content")?.getBoundingClientRect();
      const next = rows[index + 1]?.getBoundingClientRect();
      return {
        id: row.dataset.messageId,
        top: bounds.top,
        bottom: bounds.bottom,
        bylineTop: byline?.top,
        bylineBottom: byline?.bottom,
        contentBottom: content?.bottom,
        nextTop: next?.top,
      };
    });
  });
  expect(geometry.length, "The transcript check must inspect actual message rows").toBeGreaterThan(0);
  for (const row of geometry) {
    expect(row.bylineTop, `Message ${row.id} needs a sender byline`).toBeDefined();
    expect(row.bylineBottom, `Message ${row.id} needs a sender byline`).toBeDefined();
    expect(row.contentBottom, `Message ${row.id} needs content`).toBeDefined();
    if (row.bylineTop === undefined || row.bylineBottom === undefined || row.contentBottom === undefined) throw new Error("A rendered message is missing its timeline content.");
    expect(row.bylineTop, `Message ${row.id} sender must remain inside its own row`).toBeGreaterThanOrEqual(row.top - 1);
    expect(row.bylineBottom, `Message ${row.id} sender must remain inside its own row`).toBeLessThanOrEqual(row.bottom + 1);
    expect(row.contentBottom, `Message ${row.id} must expand to contain all text, reactions, and actions`).toBeLessThanOrEqual(row.bottom + 1);
    if (row.nextTop !== undefined) expect(row.bottom, `Message ${row.id} must not overlap the next message, including outside the scroll viewport`).toBeLessThanOrEqual(row.nextTop + 1);
  }
}

test.describe("focused messages layout", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "This suite explicitly covers eight desktop, tablet, and mobile viewport sizes.");
  });

  test("live conversations remain aligned and bounded in both themes across eight viewports", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const violations = await installCspRecorder(page);
    await loginViaApi(page, "engineer", testInfo);
    const inbox = await apiData<{ conversations: { id: string; kind: string }[] }>(await page.request.get(appUrl("/api/conversations")));
    const conversation = inbox.conversations.find((item) => item.kind === "DIRECT");
    expect(conversation, "The seeded engineer and mentor have a real accepted conversation").toBeDefined();
    if (!conversation) throw new Error("No seeded direct conversation is available.");
    const history = await apiData<{ messages: { id: string }[] }>(await page.request.get(appUrl(`/api/conversations/${conversation.id}/messages?limit=60`)));
    expect(history.messages.length, "The layout must exercise real persisted messages").toBeGreaterThan(0);

    for (const theme of ["light", "dark"] as const) {
      await page.goto(appUrl("/messages"));
      await selectApplicationTheme(page, theme);
      for (const viewport of messageViewports) {
        await page.setViewportSize(viewport);
        await page.goto(appUrl(`/messages?conversation=${conversation.id}`));
        await waitForThread(page);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await page.mouse.move(0, 0);
        await expectMotionSettled(page);
        await expectNoHorizontalOverflow(page);
        await expectAccessibleSmoke(page);
        await expectBoundedConversation(page);
        await expectUncompressedTranscript(page);
        if (viewport.width > 700) {
          const composerBounds = await page.locator(".message-composer").boundingBox();
          expect(composerBounds?.height, "An empty desktop composer must leave room for conversation history").toBeLessThanOrEqual(155);
        }
        await expect(page.locator(".conversation-details")).toHaveCount(0);
        await expect(page.locator(".message-row, .system-message").first()).toBeAttached();
        await expectTextContrast(page.locator(".chat-header h2"));
        await expectTextContrast(page.locator(".chat-header h2 + span"));
        const workspaceFont = await page.locator(".messages-page").evaluate((element) => getComputedStyle(element).fontFamily);
        await expect(page.locator(".chat-header h2")).toHaveCSS("font-family", workspaceFont);
        await expect(page.getByRole("textbox", { name: "Write a message", exact: true })).toHaveCSS("font-family", workspaceFont);
        await expect(page.getByRole("button", { name: "Send message", exact: true })).toContainText("Send");

        const list = page.locator(".conversation-list");
        if (viewport.width > 700) {
          await expect(list).toBeVisible();
          await expectControlsWithinViewport(list);
          await expectNonOverlappingControls(list);
          await expectTextContrast(list.getByRole("heading", { level: 2, name: "Messages" }));
          const listBounds = await list.boundingBox();
          const chatBounds = await page.locator(".chat-panel").boundingBox();
          if (!listBounds || !chatBounds) throw new Error("Desktop messaging requires both panels.");
          expect(Math.abs(listBounds.y - chatBounds.y), "Inbox and chat should align along their top edges").toBeLessThanOrEqual(1);
          expect(listBounds.x + listBounds.width, "Inbox and chat panels must not overlap").toBeLessThanOrEqual(chatBounds.x + 1);
        } else {
          await expect(list).toBeHidden();
          await expect(page.getByRole("button", { name: "Back to conversations" })).toBeVisible();
        }

        const stream = page.locator(".message-stream");
        await stream.evaluate((element) => { element.scrollTop = element.scrollHeight; });
        await expect.poll(() => stream.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(2);
        if ([1440, 1260, 800, 390, 320].includes(viewport.width)) {
          await page.screenshot({ path: testInfo.outputPath(`messages-${theme}-${viewport.width}.png`) });
        }

        const detailsTrigger = await conversationAction(page, "Conversation details");
        const details = page.locator(".conversation-details");
        await expect(details).toBeVisible();
        await expect(details.getByRole("button", { name: "Close details" })).toBeFocused();
        await expectMotionSettled(page);
        await expectControlsWithinViewport(details);
        await expectNonOverlappingControls(details);
        await expectNoHorizontalOverflow(page);
        if (viewport.width < 1150) await expect(page.locator(".chat-panel")).toBeHidden();
        else await expectBoundedConversation(page);
        if ([1440, 390].includes(viewport.width)) await page.screenshot({ path: testInfo.outputPath(`messages-details-${theme}-${viewport.width}.png`) });
        await page.keyboard.press("Escape");
        await expect(details).toHaveCount(0);
        await expect(detailsTrigger).toBeFocused();
        await expectBoundedConversation(page);
      }
    }
    expect(pageErrors, "Messages must not introduce hydration or browser runtime errors").toEqual([]);
    expect(violations, "Message layout and animations must respect the enforced CSP").toEqual([]);
  });

  test("long persisted messages and quoted replies keep natural row heights in short viewports", async ({ page }, testInfo) => {
    test.skip(!mutations, "Creates messages only in the explicitly opted-in disposable test database.");
    test.setTimeout(90_000);
    assertAnonymousMutationEnvironment(testInfo);
    const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
    if (!databaseUrl || process.env.DATABASE_URL !== databaseUrl) throw new Error("The layout fixture requires the application and browser test to use the same exact disposable nexus_test database.");
    const viewer = await loginViaApi(page, "engineer", testInfo);
    const inbox = await apiData<{ conversations: { id: string; kind: string }[] }>(await page.request.get(appUrl("/api/conversations")));
    const conversation = inbox.conversations.find((item) => item.kind === "DIRECT");
    if (!conversation) throw new Error("A real accepted conversation is required for the overflow regression.");
    const createdIds: string[] = [];
    const headers = { origin: new URL(appUrl("/")).origin };
    const longBody = `${"Architecture review notes: separate concerns, make the interface accessible, and verify the complete collaboration workflow. ".repeat(60).slice(0, 4999)}.`;
    expect(longBody).toHaveLength(5000);
    const contextTitle = "We connected to turn a practical AI product idea into a focused pilot. Bring product-design feedback, backend architecture experience, and a plan for accessibility, privacy, and deployment. We will compare what each person can contribute, agree on one small milestone, and decide whether a longer collaboration would be useful. ".repeat(3).trim();
    const { PrismaClient } = await import("@prisma/client");
    const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
    let previousContext: { title: string | null; updatedAt: Date } | null = null;
    try {
      // Seeded direct chats have no title. Persist realistic context on this
      // authorized disposable fixture rather than injecting markup or bypassing
      // the API that projects the actual conversation into the workspace.
      previousContext = await prisma.conversation.findFirstOrThrow({
        where: { id: conversation.id, kind: "DIRECT", participants: { some: { userId: viewer.id, status: "ACTIVE" } } },
        select: { title: true, updatedAt: true },
      });
      await prisma.conversation.update({ where: { id: conversation.id }, data: { title: contextTitle } });
      for (const input of [
        { body: longBody },
        { body: "I will bring the deployment checklist to our review.", reply: true },
        { body: "Thanks. Let us confirm the next step tomorrow." },
      ]) {
        const data = await apiData<{ message: { id: string } }>(await page.request.post(appUrl(`/api/conversations/${conversation.id}/messages`), {
          headers,
          data: { body: input.body, clientMutationId: randomUUID(), ...(input.reply ? { replyToId: createdIds[0] } : {}) },
        }));
        createdIds.push(data.message.id);
      }

      for (const viewport of [{ width: 1260, height: 560 }, { width: 800, height: 560 }]) {
        await page.setViewportSize(viewport);
        await page.goto(appUrl(`/messages?conversation=${conversation.id}`));
        await waitForThread(page);
        await expectMotionSettled(page);
        const firstRow = page.locator(`[data-message-id="${createdIds[0]}"]`);
        const replyRow = page.locator(`[data-message-id="${createdIds[1]}"]`);
        const lastRow = page.locator(`[data-message-id="${createdIds[2]}"]`);
        await expect(firstRow.locator(".message-body")).toHaveText(longBody);
        await expect(replyRow.locator(".message-reply-context p")).toHaveText(longBody);
        await expectUncompressedTranscript(page);
        await expectBoundedConversation(page);
        const stream = page.locator(".message-stream");
        const dimensions = await stream.evaluate((element) => ({ content: element.scrollHeight, viewport: element.clientHeight }));
        expect(dimensions.content, "Long messages must overflow through scrolling rather than compressed rows").toBeGreaterThan(dimensions.viewport * 2);
        await stream.evaluate((element) => { element.scrollTop = 0; });
        const context = stream.locator("details.introduction-context");
        await expect(context).toBeVisible();
        await expect(context).not.toHaveAttribute("open", "");
        await context.locator("summary").click();
        await expect(context).toHaveAttribute("open", "");
        await expect(context.locator("p")).toBeVisible();
        await expect(context.locator("p")).toHaveText(contextTitle);
        await expectUncompressedTranscript(page);
        await stream.evaluate((element) => { element.scrollTop = element.scrollHeight; });
        await expect.poll(() => stream.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(2);
        const finalByline = await lastRow.locator(".message-byline").boundingBox();
        const streamBounds = await stream.boundingBox();
        if (!finalByline || !streamBounds) throw new Error("The final message byline and transcript must have bounds.");
        expect(finalByline.y, "The last sender name must not be hidden beneath the context or header").toBeGreaterThanOrEqual(streamBounds.y - 1);
        expect(finalByline.y + finalByline.height, "The last sender name must remain in the transcript").toBeLessThanOrEqual(streamBounds.y + streamBounds.height + 1);
        await expectNoHorizontalOverflow(page);
        await page.screenshot({ path: testInfo.outputPath(`messages-long-history-${viewport.width}x${viewport.height}.png`) });
      }
    } finally {
      try {
        for (const id of createdIds.reverse()) {
          const removed = await page.request.delete(appUrl(`/api/messages/${id}`), { headers });
          expect(removed, "Layout fixtures must be deleted without changing existing messages").toBeOK();
        }
      } finally {
        try {
          if (previousContext) await prisma.conversation.update({ where: { id: conversation.id }, data: previousContext });
        } finally { await prisma.$disconnect(); }
      }
    }
  });

  test("mobile inbox, draft return, search, and keyboard details work with reduced motion", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await loginViaApi(page, "engineer", testInfo);
    await page.goto(appUrl("/messages"));
    const inbox = page.locator(".conversation-list");
    await expect(inbox).toBeVisible();
    await expect(page.locator(".chat-panel")).toBeHidden();
    await expect(inbox.getByRole("heading", { level: 2, name: "Messages" })).toBeVisible();
    const firstConversation = inbox.locator(".conversation-items > button").first();
    await expect(firstConversation).toBeVisible();
    const name = (await firstConversation.locator("strong").textContent())?.trim();
    if (!name) throw new Error("The real inbox must expose a named participant.");
    const chosenConversation = inbox.locator(".conversation-items > button").filter({ has: page.locator("strong", { hasText: name }) }).first();
    await expectControlsWithinViewport(inbox);
    await expectNonOverlappingControls(inbox);
    await expectMotionSettled(page);
    await page.screenshot({ path: testInfo.outputPath("messages-mobile-inbox-reduced-motion.png") });
    await firstConversation.click();
    await waitForThread(page);
    await expectMotionSettled(page);
    const composer = page.getByRole("textbox", { name: "Write a message", exact: true });
    await composer.fill("An unsent draft stays with this conversation.");
    await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Back to conversations" }).click();
    await expect(inbox).toBeVisible();
    await expect(chosenConversation).toBeFocused();
    await chosenConversation.click();
    await waitForThread(page);
    await expect(composer).toHaveValue("An unsent draft stays with this conversation.");
    await composer.fill("");

    const detailsTrigger = page.getByRole("button", { name: "More conversation actions", exact: true });
    await detailsTrigger.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Conversation details", exact: true }).click();
    await expect(page.getByRole("button", { name: "Close details" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(detailsTrigger).toBeFocused();
    await conversationAction(page, "Search this conversation");
    await expect(page.getByRole("textbox", { name: "Search this conversation", exact: true })).toBeFocused();
    await expectBoundedConversation(page);
    await page.getByRole("button", { name: "Close message search" }).click();
    await expect(page.getByRole("textbox", { name: "Search this conversation", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Back to conversations" }).click();
    await page.getByRole("textbox", { name: "Search conversations", exact: true }).fill("No matching conversation anywhere");
    await expect(inbox.getByRole("status")).toContainText("No conversations match");
    await page.getByRole("button", { name: "Clear conversation search" }).click();
    await expect(page.getByRole("textbox", { name: "Search conversations", exact: true })).toHaveValue("");
    await expect(chosenConversation).toBeVisible();
    await expectMotionSettled(page);
    await expectNoHorizontalOverflow(page);
  });
});
