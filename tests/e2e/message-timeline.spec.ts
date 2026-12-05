import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { APP_ORIGIN, apiData, appUrl, isolatedClientIp, trustedBrowserHeaders, loginViaApi } from "./support/nexus";
import { assertAnonymousMutationEnvironment } from "./support/anonymous";
import { currentLegalAcceptanceData } from "./support/legal-fixture";
import { expectNoHorizontalOverflow } from "./support/accessibility";
import { installCspRecorder } from "./support/csp";
import { messageAction, conversationAction } from "./support/message-actions";
import { selectApplicationTheme } from "./support/theme";

async function login(page: Page, email: string, password: string, info: TestInfo) {
  const headers = trustedBrowserHeaders(isolatedClientIp(info, email), APP_ORIGIN);
  await page.context().setExtraHTTPHeaders(headers);
  expect(await page.request.post(appUrl("/api/auth/login"), { data: { email, password }, headers: { ...headers, origin: APP_ORIGIN } })).toBeOK();
  // Normalize the production Secure cookie for the wrapper's local HTTP origin.
  const session = (await page.context().cookies()).find((cookie) => cookie.name === "nexus_session");
  if (!session) throw new Error("The isolated timeline actor has no session");
  await page.context().addCookies([{ name: session.name, value: session.value, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax", secure: false }]);
}

test("compact timeline menus, persisted star and incoming-message scroll stay usable", async ({ browser }, info) => {
  test.skip(info.project.name !== "chromium" || process.env.NEXUS_E2E_MUTATIONS !== "1", "Requires the guarded Chromium mutation harness");
  assertAnonymousMutationEnvironment(info);
  if (process.env.DATABASE_URL !== process.env.NEXUS_TEST_DATABASE_URL) throw new Error("Timeline mutations require exactly nexus_test");
  test.setTimeout(150_000);
  const { PrismaClient } = await import("@prisma/client");
  const { hash } = await import("bcryptjs");
  const prisma = new PrismaClient({ datasourceUrl: process.env.NEXUS_TEST_DATABASE_URL });
  const users: string[] = []; const chats: string[] = [];
  const contexts = [await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ["clipboard-read", "clipboard-write"] }), await browser.newContext()];
  const page = await contexts[0]!.newPage(); const peer = await contexts[1]!.newPage();
  const violations = await installCspRecorder(page, { darkTheme: true });
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  try {
    const marker = crypto.randomUUID().slice(0, 8); const password = "TimelineJourney123!";
    const passwordHash = await hash(password, 12); const legal = await currentLegalAcceptanceData(prisma);
    const emails = [`timeline-viewer-${marker}@nexus.test`, `timeline-peer-${marker}@nexus.test`];
    for (const [index, email] of emails.entries()) {
      const user = await prisma.user.create({ data: { email, passwordHash, ...legal, referralCode: `TL-${marker}-${index}`,
        emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(),
        profile: { create: { firstName: index ? "Morgan" : "Alex", lastName: "Rivera", headline: index ? "Product designer exploring accessible collaboration" : "Engineering useful human connections" } },
        preference: { create: { readReceipts: true, defaultProfileVisibility: "PUBLIC" } }, notificationSetting: { create: {} },
      } }); users.push(user.id);
    }
    const ordered = [...users].sort();
    const connection = await prisma.connection.create({ data: { userAId: ordered[0]!, userBId: ordered[1]!, relationshipType: "COLLABORATION" } });
    const chat = await prisma.conversation.create({ data: { kind: "DIRECT", status: "ACTIVE", connectionId: connection.id,
      participants: { create: users.map((userId) => ({ userId, status: "ACTIVE" })) },
    } }); chats.push(chat.id);
    const history = Array.from({ length: 70 }, (_, index) => ({ id: `timeline-${marker}-${String(index).padStart(3, "0")}`, conversationId: chat.id,
      senderId: users[index % 2]!, body: `Review ${index + 1}: ${index % 2 ? "Let's make the collaboration flow clear and accessible, then test it with our team." : "Agreed. I will share the architecture notes and a small working prototype."}`,
      createdAt: new Date(Date.now() - (71 - index) * 60_000),
    }));
    await prisma.message.createMany({ data: history.map((message) => ({ ...message, sanitizedBody: message.body })) });
    await prisma.conversation.update({ where: { id: chat.id }, data: { lastMessageAt: history.at(-1)!.createdAt } });
    await login(page, emails[0]!, password, info); await login(peer, emails[1]!, password, info);
    await page.goto(appUrl(`/messages?conversation=${chat.id}`));
    await expect(page.getByRole("textbox", { name: "Write a message" })).toBeEnabled();
    const stream = page.locator(".message-stream");
    await expect.poll(() => stream.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThanOrEqual(2);
    await expect(page.locator(".message-byline strong").filter({ hasText: "Alex Rivera" }).first()).toBeAttached();
    await expect(page.getByRole("button", { name: "Edit message", exact: true })).toHaveCount(0);
    await page.locator(".chat-header").getByRole("button", { name: "Star conversation", exact: true }).click();
    await expect.poll(async () => {
      const result = await apiData<{ conversations: { id: string; inbox: { starred: boolean } }[] }>(await page.request.get(appUrl("/api/conversations")));
      return result.conversations.find((item) => item.id === chat.id)?.inbox.starred;
    }).toBe(true);
    await page.reload();
    await expect(page.locator(".chat-header").getByRole("button", { name: "Unstar conversation", exact: true })).toBeVisible();

    const mine = page.locator(`[data-message-id="${history[68]!.id}"]`);
    await mine.scrollIntoViewIfNeeded();
    const trigger = mine.getByRole("button", { name: "Message actions", exact: true });
    await trigger.focus(); await page.keyboard.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "Message actions", exact: true });
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("End"); await expect(menu.getByRole("menuitem").last()).toBeFocused();
    await page.keyboard.press("Home"); await expect(menu.getByRole("menuitem").first()).toBeFocused();
    const menuBounds = await menu.boundingBox(); const triggerBounds = await trigger.boundingBox();
    expect(menuBounds!.width).toBeLessThanOrEqual(240);
    expect(menuBounds!.y).toBeGreaterThanOrEqual(8);
    expect(menuBounds!.y + menuBounds!.height).toBeLessThanOrEqual(992);
    expect(Math.abs(menuBounds!.x + menuBounds!.width - triggerBounds!.x - triggerBounds!.width)).toBeLessThanOrEqual(16);
    await expect(mine.locator(".message-toolbar")).toHaveCSS("opacity", "1");
    await expect(mine.locator(".message-toolbar")).toHaveCSS("pointer-events", "auto");
    await page.screenshot({ path: info.outputPath("anchored-desktop-actions.png") });
    await page.keyboard.press("Escape"); await expect(trigger).toBeFocused(); await expect(menu).toHaveCount(0);
    await messageAction(page, mine, "Copy message text");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(history[68]!.body);
    await messageAction(page, mine, "Edit message");
    const edit = page.getByRole("dialog", { name: "Edit message", exact: true });
    await edit.getByRole("textbox", { name: "Message text" }).fill("Updated plan: build the prototype, review accessibility, and meet on Friday.");
    await edit.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(mine.locator(".message-body")).toContainText("Updated plan:");
    await expect(mine.locator(".message-edited")).toHaveText("(Edited)");
    await expect.poll(async () => (await prisma.message.findUnique({ where: { id: history[68]!.id } }))?.body).toContain("Updated plan:");
    await page.screenshot({ path: info.outputPath("compact-dark-timeline.png") });

    await page.setViewportSize({ width: 800, height: 480 });
    await mine.scrollIntoViewIfNeeded(); await mine.hover(); await trigger.click();
    await expect(menu).not.toHaveAttribute("data-side", "sheet");
    const shortBounds = await menu.boundingBox(); const shortTrigger = await trigger.boundingBox();
    expect(shortBounds!.y).toBeGreaterThanOrEqual(8);
    expect(shortBounds!.y + shortBounds!.height).toBeLessThanOrEqual(472);
    expect(Math.abs(shortBounds!.x + shortBounds!.width - shortTrigger!.x - shortTrigger!.width)).toBeLessThanOrEqual(16);
    await expect(menu.getByRole("menuitem", { name: "Delete message", exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath("compact-short-viewport-menu.png") });
    await page.keyboard.press("Escape"); await expect(trigger).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 1000 });

    await stream.evaluate((node) => { node.scrollTop = 0; });
    await expect(page.getByRole("button", { name: "Jump to latest", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Load older messages", exact: true }).click();
    await expect(page.locator(".message-row")).toHaveCount(70);
    await expect(page.locator(".chat-new-message-count")).toHaveCount(0);
    await stream.evaluate((node) => { node.scrollTop = 0; });
    const initialTop = await stream.evaluate((node) => node.scrollTop);
    const received = await apiData<{ message: { id: string } }>(await peer.request.post(appUrl(`/api/conversations/${chat.id}/messages`), {
      headers: { origin: APP_ORIGIN }, data: { body: "The accessible prototype is ready for your review.", clientMutationId: crypto.randomUUID() },
    }));
    await expect(page.locator(`[data-message-id="${received.message.id}"]`)).toBeAttached({ timeout: 40_000 });
    expect(Math.abs(await stream.evaluate((node) => node.scrollTop) - initialTop)).toBeLessThanOrEqual(2);
    await expect(page.locator(".chat-new-message-count")).toHaveText("1 new message");
    await page.getByRole("button", { name: "Jump to latest", exact: true }).click();
    await expect.poll(() => stream.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThanOrEqual(2);
    await expect(page.locator(".chat-new-message-count")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Jump to latest", exact: true })).toHaveCount(0);

    for (const theme of ["dark", "light"] as const) {
      await selectApplicationTheme(page, theme);
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expectNoHorizontalOverflow(page);
        await expect(page.locator(".chat-header").getByRole("button", { name: "Unstar conversation", exact: true })).toBeVisible();
        const detailsTrigger = await conversationAction(page, "Conversation details");
        await expect(page.locator(".conversation-details")).toBeVisible();
        await page.keyboard.press("Escape"); await expect(detailsTrigger).toBeFocused();
        await stream.evaluate((node) => { node.scrollTop = node.scrollHeight; });
        await page.screenshot({ path: info.outputPath(`compact-${theme}-${width}.png`) });
      }
    }
    expect(errors).toEqual([]); expect(violations).toEqual([]);
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
    await prisma.conversation.deleteMany({ where: { id: { in: chats } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  }
});

test("touch screens expose tappable message actions without requiring hover", async ({ browser }, info) => {
  test.skip(info.project.name !== "chromium" || process.env.NEXUS_E2E_MUTATIONS !== "1", "Requires the guarded disposable browser environment");
  assertAnonymousMutationEnvironment(info);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const violations = await installCspRecorder(page, { darkTheme: true });
  try {
    await loginViaApi(page, "engineer", info);
    const inbox = await apiData<{ conversations: { id: string; kind: string }[] }>(await page.request.get(appUrl("/api/conversations")));
    const chat = inbox.conversations.find((item) => item.kind === "DIRECT");
    if (!chat) throw new Error("The isolated seed needs an accepted conversation");
    await page.goto(appUrl(`/messages?conversation=${chat.id}`));
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const row = page.locator(".message-row").filter({ has: page.getByRole("button", { name: "Message actions", exact: true }) }).last();
      await row.scrollIntoViewIfNeeded();
      await expect(row.locator(".message-toolbar")).toHaveCSS("opacity", "1");
      const trigger = row.getByRole("button", { name: "Message actions", exact: true });
      const bounds = await trigger.boundingBox(); expect(bounds!.width).toBeGreaterThanOrEqual(44); expect(bounds!.height).toBeGreaterThanOrEqual(44);
      await trigger.tap();
      await page.getByRole("menuitem", { name: "Reply to message", exact: true }).tap();
      await expect(page.locator(".reply-preview")).toBeVisible();
      await page.getByRole("button", { name: "Cancel reply", exact: true }).tap();
      await page.getByRole("textbox", { name: "Write a message" }).blur();
      const react = row.getByRole("button", { name: "React to message", exact: true });
      await react.tap();
      const picker = page.getByRole("dialog", { name: "React to message", exact: true });
      await expect(picker).toBeVisible();
      const pickerBounds = await picker.boundingBox(); const anchorBounds = await react.boundingBox();
      expect(pickerBounds!.width).toBeLessThanOrEqual(304);
      expect(pickerBounds!.height).toBeLessThanOrEqual(100);
      expect(pickerBounds!.x).toBeGreaterThanOrEqual(8);
      expect(pickerBounds!.x + pickerBounds!.width).toBeLessThanOrEqual(width - 8);
      expect(Math.min(Math.abs(pickerBounds!.y + pickerBounds!.height - anchorBounds!.y), Math.abs(pickerBounds!.y - anchorBounds!.y - anchorBounds!.height))).toBeLessThanOrEqual(12);
      await expect(picker.getByRole("button", { name: "Celebrate", exact: true })).toBeInViewport();
      await page.screenshot({ path: info.outputPath(`touch-reactions-${width}.png`) });
      await page.keyboard.press("Escape");
      await expect(picker).toHaveCount(0); await expect(react).toBeFocused();
      await expectNoHorizontalOverflow(page);
      await page.screenshot({ path: info.outputPath(`touch-timeline-${width}.png`) });
    }
    expect(violations).toEqual([]);
  } finally { await context.close(); }
});
