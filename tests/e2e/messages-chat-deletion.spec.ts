import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { apiData, appUrl, loginViaApi } from "./support/nexus";
import { expectAccessibleSmoke, expectNoHorizontalOverflow } from "./support/accessibility";
import { conversationAction } from "./support/message-actions";

type Conversation = { id: string; kind: string; participants: { isViewer: boolean; user?: { id: string } }[] };
type Message = { id: string; body: string };
const mutations = process.env.NEXUS_E2E_MUTATIONS === "1" && Boolean(process.env.NEXUS_TEST_DATABASE_URL);

test("delete chat is confirmed, viewer-only, persistent, and safely reopens with new messages", async ({ page, browser }, info) => {
  test.skip(!mutations || info.project.name !== "chromium", "Requires the opted-in disposable database and one Chromium worker.");
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  const mirror = await page.context().newPage();
  try {
    await loginViaApi(page, "engineer", info);
    const peerUser = await loginViaApi(peer, "mentor", info);
    const { conversations } = await apiData<{ conversations: Conversation[] }>(await page.request.get(appUrl("/api/conversations")));
    const conversation = conversations.find((item) => item.kind === "DIRECT" && item.participants.some((participant) => participant.user?.id === peerUser.id));
    if (!conversation) throw new Error("The seeded engineer/mentor connection is required.");
    const url = `/api/conversations/${conversation.id}`;
    const oldBody = `History before viewer deletion ${randomUUID()}`;
    await page.goto(appUrl(`/messages?conversation=${conversation.id}`));
    await page.getByRole("textbox", { name: "Write a message" }).fill(oldBody);
    const sent = page.waitForResponse((response) => response.url().endsWith(`${url}/messages`) && response.request().method() === "POST");
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    const sentResponse = await sent;
    expect(sentResponse.ok()).toBe(true);
    const original = (await sentResponse.json() as { data: { message: Message } }).data;
    await expect(page.locator(`[data-message-id="${original.message.id}"]`)).toBeVisible();
    await mirror.goto(appUrl(`/messages?conversation=${conversation.id}`));
    await expect(mirror.locator(`[data-message-id="${original.message.id}"]`)).toBeVisible();

    await conversationAction(page, "Delete chat");
    const confirmation = page.getByRole("dialog", { name: "Delete chat?" });
    await expect(confirmation).toContainText("Other participants keep their copy");
    await confirmation.getByRole("button", { name: "Keep chat" }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(page.locator(`[data-message-id="${original.message.id}"]`)).toBeVisible();

    await conversationAction(page, "Delete chat");
    const deleted = page.waitForResponse((response) => response.url().endsWith(url) && response.request().method() === "DELETE");
    await confirmation.getByRole("button", { name: "Delete chat for me" }).click();
    const deletion = await deleted;
    expect(deletion.ok()).toBe(true);
    expect((await deletion.json() as { data: { deleted: boolean } }).data).toEqual({ deleted: true });
    const operation = deletion.request().postDataJSON() as { clientMutationId: string };
    await expect(confirmation).toHaveCount(0);
    await expect(page.locator(`[data-message-id="${original.message.id}"]`)).toHaveCount(0);
    await expect(page).toHaveURL(appUrl("/messages"));
    await expect(mirror.locator(`[data-message-id="${original.message.id}"]`)).toHaveCount(0, { timeout: 15_000 });
    await mirror.close();
    const inbox = await apiData<{ conversations: Conversation[] }>(await page.request.get(appUrl("/api/conversations")));
    expect(inbox.conversations.some((item) => item.id === conversation.id)).toBe(false);
    expect((await apiData<{ messages: Message[] }>(await page.request.get(appUrl(`${url}/messages`)))).messages).toEqual([]);
    expect((await apiData<{ messages: Message[] }>(await peer.request.get(appUrl(`${url}/messages`)))).messages.some((item) => item.id === original.message.id)).toBe(true);
    await page.reload();
    await expect(page.locator(".messages-page")).toBeVisible();
    await expect(page.getByText(oldBody, { exact: true })).toHaveCount(0);

    // Reopening from Connections must remain usable even while absent from the inbox.
    await page.goto(appUrl(`/messages?conversation=${conversation.id}`));
    await expect(page.getByRole("textbox", { name: "Write a message" })).toBeEnabled();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("textbox", { name: "Write a message" })).toBeEnabled();
    const newBody = `New history after viewer deletion ${randomUUID()}`;
    const incoming = await apiData<{ message: Message }>(await peer.request.post(appUrl(`${url}/messages`), {
      headers: { origin: new URL(appUrl("/")).origin }, data: { body: newBody, clientMutationId: randomUUID() },
    }));
    await expect(page.locator(`[data-message-id="${incoming.message.id}"]`)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(oldBody, { exact: true })).toHaveCount(0);

    // A retry of the previous request cannot delete messages that arrived later.
    expect(await apiData(await page.request.delete(appUrl(url), { headers: { origin: new URL(appUrl("/")).origin }, data: operation }))).toEqual({ deleted: true });
    await page.reload();
    await expect(page.locator(`[data-message-id="${incoming.message.id}"]`)).toBeVisible();
    await expect(page.getByText(oldBody, { exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalOverflow(page);
    await expectAccessibleSmoke(page);
    await page.screenshot({ path: info.outputPath("chat-after-private-deletion.png") });
  } finally { if (!mirror.isClosed()) await mirror.close(); await peerContext.close(); }
});
