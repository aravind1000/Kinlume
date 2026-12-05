import { expect, test, type Page } from "@playwright/test";
import { apiData, appUrl, loginViaApi } from "./support/nexus";
import { expectAccessibleSmoke, expectNoHorizontalOverflow } from "./support/accessibility";
import { messageAction } from "./support/message-actions";

type Inbox = { starred: boolean; archived: boolean; folder: "FOCUSED" | "OTHER"; markedUnread: boolean };
type Conversation = { id: string; kind: string; inbox: Inbox; unread: boolean };
const mutations = process.env.NEXUS_E2E_MUTATIONS === "1" && Boolean(process.env.NEXUS_TEST_DATABASE_URL);

async function ownConversation(page: Page, id: string) {
  const { conversations } = await apiData<{ conversations: Conversation[] }>(await page.request.get(appUrl("/api/conversations")));
  const conversation = conversations.find((item) => item.id === id);
  if (!conversation) throw new Error("The authorized conversation is missing.");
  return conversation;
}

test.describe("organized messaging journeys", () => {
  test.skip(!mutations, "Uses only the explicitly opted-in disposable test database.");
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "Desktop and mobile are covered explicitly."));

  test("star, archive, folder and unread reminder persist through the actual UI", async ({ page }, info) => {
    await loginViaApi(page, "engineer", info);
    const { conversations } = await apiData<{ conversations: Conversation[] }>(await page.request.get(appUrl("/api/conversations")));
    const conversation = conversations.find((item) => item.kind === "DIRECT");
    if (!conversation) throw new Error("A seeded accepted connection is required.");
    try {
    await page.goto(appUrl(`/messages?conversation=${conversation.id}`));
    await page.getByRole("button", { name: "Conversation details", exact: true }).click();
    await page.locator(".conversation-details").getByRole("button", { name: "Star conversation", exact: true }).click();
    await expect(page.locator(".conversation-details").getByRole("button", { name: "Unstar conversation", exact: true })).toBeVisible();
    expect((await ownConversation(page, conversation.id)).inbox.starred).toBe(true);
    await page.reload();
    await page.getByRole("button", { name: "Conversation details", exact: true }).click();
    await expect(page.locator(".conversation-details").getByRole("button", { name: "Unstar conversation", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Archive conversation", exact: true }).click();
    await expect(page.locator(".conversation-list").getByRole("status")).toContainText("archived");
    expect((await ownConversation(page, conversation.id)).inbox.archived).toBe(true);
    await page.getByRole("combobox", { name: "Filter conversations" }).selectOption("archived");
    await page.locator(".conversation-items > button").first().click();
    await page.getByRole("button", { name: "Conversation details", exact: true }).click();
    await page.getByRole("button", { name: "Move to inbox", exact: true }).click();
    await page.locator(".inbox-folders").getByRole("button", { name: /^Focused/ }).click();
    await page.goto(appUrl(`/messages?conversation=${conversation.id}`));
    await page.getByRole("button", { name: "Conversation details", exact: true }).click();
    await page.getByRole("button", { name: "Move to Other", exact: true }).click();
    await expect.poll(async () => (await ownConversation(page, conversation.id)).inbox.folder).toBe("OTHER");
    await page.reload();
    await page.locator(".inbox-folders").getByRole("button", { name: /^Other/ }).click();
    await expect(page.locator(".conversation-items > button")).not.toHaveCount(0);
    await page.getByRole("button", { name: "Conversation details", exact: true }).click();
    await page.getByRole("button", { name: "Mark unread", exact: true }).click();
    await expect(page.locator(".conversation-list").getByRole("status")).toContainText("Marked unread");
    expect((await ownConversation(page, conversation.id)).inbox.markedUnread).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(appUrl("/messages"));
    await page.getByRole("combobox", { name: "Filter conversations" }).selectOption("unread");
    await expect(page.locator(".conversation-list").getByLabel("Unread conversation", { exact: true }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: info.outputPath("organized-mobile-inbox.png") });
    await page.locator(".conversation-items > button").filter({ has: page.getByLabel("Starred", { exact: true }) }).first().click();
    await expect.poll(async () => (await ownConversation(page, conversation.id)).inbox.markedUnread).toBe(false);
    } finally {
      const restored = await page.request.patch(appUrl(`/api/conversations/${conversation.id}/inbox`), {
        headers: { origin: new URL(appUrl("/")).origin }, data: conversation.inbox,
      });
      expect(restored).toBeOK();
    }
  });

  test("new message picker, emoji, quoted replies and reaction removal use real messages", async ({ page }, info) => {
    await loginViaApi(page, "mentor", info);
    await page.goto(appUrl("/messages"));
    await page.getByRole("button", { name: "New message", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "New message" });
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: /Dev/ }).first().click();
    await expect(picker).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Write a message" })).toBeEnabled();
    const original = page.locator(".message-row").filter({ has: page.getByRole("button", { name: "Message actions", exact: true }) }).first();
    const originalId = await original.getAttribute("data-message-id");
    await messageAction(page, original, "Reply to message");
    await expect(page.locator(".reply-preview")).toBeVisible();
    await page.getByRole("textbox", { name: "Write a message" }).fill("Let's discuss the architecture review this week. ");
    await page.getByRole("button", { name: "Insert emoji" }).click();
    const emoji = page.getByRole("dialog", { name: "Choose an emoji" });
    await emoji.getByRole("button", { name: /Thumbs up/ }).click();
    const sent = page.waitForResponse((response) => /\/api\/conversations\/[^/]+\/messages$/.test(response.url()) && response.request().method() === "POST");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    const response = await sent;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON().replyToId).toBe(originalId);
    const payload = await response.json() as { data: { message: { id: string; body: string } } };
    expect(payload.data.message.body).toContain("👍");
    const row = page.locator(`[data-message-id="${payload.data.message.id}"]`);
    await expect(row.locator(".message-reply-context")).toBeVisible();
    await row.hover();
    await row.getByRole("button", { name: "React to message" }).click();
    const reactionPicker = page.getByRole("dialog", { name: "React to message" });
    const pickerBounds = await reactionPicker.boundingBox(); const reactionAnchor = await row.getByRole("button", { name: "React to message", exact: true }).boundingBox();
    expect(pickerBounds!.width).toBeLessThanOrEqual(304);
    expect(pickerBounds!.height).toBeLessThanOrEqual(100);
    expect(Math.abs(pickerBounds!.x + pickerBounds!.width - reactionAnchor!.x - reactionAnchor!.width)).toBeLessThanOrEqual(16);
    await page.screenshot({ path: info.outputPath("anchored-desktop-reactions.png") });
    await reactionPicker.getByRole("button", { name: "Celebrate", exact: true }).click();
    await expect(row.getByRole("button", { name: "Remove Celebrate reaction (1)" })).toBeVisible();
    await page.reload();
    await expect(row.getByRole("button", { name: "Remove Celebrate reaction (1)" })).toBeVisible();
    await row.getByRole("button", { name: "Remove Celebrate reaction (1)" }).click();
    await expect(row.locator(".message-reactions")).toHaveCount(0);
    await expectAccessibleSmoke(page);
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: info.outputPath("professional-message-timeline.png") });
  });
});
