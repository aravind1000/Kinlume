// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { MessagesWorkspace } from "@/components/nexus/messages-workspace";

const conversations = ["One", "Two"].map((name, index) => ({
  id: `chat-${index + 1}`,
  kind: "DIRECT",
  participants: [
    { isViewer: true, user: { id: "me", profile: { firstName: "My", lastName: "Account" } } },
    { isViewer: false, user: { id: `peer-${index + 1}`, profile: { firstName: "Peer", lastName: name } } },
  ],
}));

type Message = { id: string; body: string; senderId: string; createdAt: string; type: string };

function message(id: string, body: string): Message {
  return { id, body, senderId: "peer-1", createdAt: "2026-09-30T10:00:00.000Z", type: "TEXT" };
}

function composer() {
  return screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement;
}

function deletionCalls() {
  return mocks.request.mock.calls.filter(([url, init]) => url === "/api/conversations/chat-1" && init?.method === "DELETE");
}

async function openDeleteDialog() {
  fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete chat" }));
  return screen.findByRole("dialog", { name: "Delete chat?" });
}

async function pollInbox() {
  await act(async () => { window.dispatchEvent(new Event("focus")); });
}

describe("whole-chat deletion UI", () => {
  let listedIds: Set<string>;
  let histories: Map<string, Message[]>;
  let deleteRequest: () => Promise<{ deleted: boolean }>;

  beforeEach(() => {
    vi.clearAllMocks();
    listedIds = new Set(["chat-1", "chat-2"]);
    histories = new Map([
      ["chat-1", [message("message-one", "Original first conversation")]],
      ["chat-2", [message("message-two", "Original second conversation")]],
    ]);
    deleteRequest = async () => {
      listedIds.delete("chat-1");
      histories.set("chat-1", []);
      return { deleted: true };
    };
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/me") return { user: { id: "me" } };
      if (url === "/api/conversations") return { conversations: conversations.filter((item) => listedIds.has(item.id)) };
      if (url === "/api/anonymous-introductions") return { introductions: [] };
      if (url === "/api/conversations/chat-1" && init?.method === "DELETE") return deleteRequest();
      if (/^\/api\/conversations\/chat-[12]$/.test(url)) return { conversation: conversations.find((item) => url.endsWith(item.id)) };
      if (url.includes("/messages?")) {
        const id = url.includes("chat-2") ? "chat-2" : "chat-1";
        return { messages: histories.get(id) ?? [], nextCursor: null };
      }
      return {};
    });
  });

  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

  it("explains viewer-only deletion and lets the user cancel without making a request", async () => {
    render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Original first conversation");
    fireEvent.change(composer(), { target: { value: "Keep this unsent message" } });
    const dialog = await openDeleteDialog();
    expect(dialog.textContent).toContain("Other participants keep their copy");
    expect(dialog.textContent).toContain("cleared history will not return");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep chat" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete chat?" })).toBeNull());
    expect(deletionCalls()).toHaveLength(0);
    expect(screen.getByText("Original first conversation")).toBeDefined();
    expect(composer().value).toBe("Keep this unsent message");
  });

  it("waits for server confirmation, locks duplicate submission, and then removes the chat", async () => {
    let finish!: (result: { deleted: boolean }) => void;
    deleteRequest = () => new Promise((resolve) => { finish = resolve; });
    render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Original first conversation");
    const dialog = await openDeleteDialog();
    const confirm = within(dialog).getByRole("button", { name: "Delete chat for me" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(deletionCalls()).toHaveLength(1);
    expect(screen.getByText("Original first conversation")).toBeDefined();
    expect(within(dialog).getByRole("button", { name: "Keep chat" }).hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Deleting…" }).hasAttribute("disabled")).toBe(true);
    listedIds.delete("chat-1"); histories.set("chat-1", []);
    await act(async () => { finish({ deleted: true }); });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete chat?" })).toBeNull());
    expect(screen.queryByText("Original first conversation")).toBeNull();
    expect(screen.queryByRole("button", { name: /Peer One/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Chat deleted for you");
  });

  it("retains history and draft on failure and reuses the same deletion UUID when retrying", async () => {
    const finishDelete = deleteRequest;
    let attempts = 0;
    deleteRequest = async () => {
      if (++attempts === 1) throw new Error("Your connection was interrupted. Please retry.");
      return finishDelete();
    };
    render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Original first conversation");
    fireEvent.change(composer(), { target: { value: "Do not lose this draft on failure" } });
    const dialog = await openDeleteDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete chat for me" }));
    await within(dialog).findByRole("alert");
    expect(within(dialog).getByRole("alert").textContent).toContain("interrupted");
    expect(screen.getByText("Original first conversation")).toBeDefined();
    expect(composer().value).toBe("Do not lose this draft on failure");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete chat for me" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete chat?" })).toBeNull());
    const bodies = deletionCalls().map(([, init]) => JSON.parse(String(init.body)) as { clientMutationId: string });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.clientMutationId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(bodies[1]?.clientMutationId).toBe(bodies[0]?.clientMutationId);
  });

  it("does not hide a chat when the response does not explicitly confirm deletion", async () => {
    deleteRequest = async () => ({ deleted: false });
    render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Original first conversation");
    const dialog = await openDeleteDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete chat for me" }));
    await within(dialog).findByRole("alert");
    expect(within(dialog).getByRole("alert").textContent).toContain("not confirmed deleted");
    expect(screen.getByText("Original first conversation")).toBeDefined();
    expect(screen.getByRole("button", { name: /Peer One/ })).toBeDefined();
  });

  it("clears only the deleted thread's message and reply drafts when a new incoming message reopens it", async () => {
    render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Original first conversation");
    fireEvent.change(composer(), { target: { value: "Deleted thread draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Message actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Reply to message" }));
    expect(screen.getByRole("button", { name: "Cancel reply" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /Peer Two/ }));
    await screen.findByText("Original second conversation");
    fireEvent.change(composer(), { target: { value: "Unrelated thread draft" } });
    fireEvent.click(screen.getByRole("button", { name: /Peer One/ }));
    await screen.findByText("Original first conversation", { selector: ".message-body" });
    const dialog = await openDeleteDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete chat for me" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete chat?" })).toBeNull());
    listedIds.add("chat-1"); histories.set("chat-1", [message("incoming-after-delete", "A new message after your deletion")]);
    await pollInbox();
    await screen.findByRole("button", { name: /Peer One/ });
    fireEvent.click(screen.getByRole("button", { name: /Peer One/ }));
    await screen.findByText("A new message after your deletion");
    expect(composer().value).toBe("");
    expect(screen.queryByRole("button", { name: "Cancel reply" })).toBeNull();
    expect(screen.queryByText("Original first conversation")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Peer Two/ }));
    await screen.findByText("Original second conversation");
    expect(composer().value).toBe("Unrelated thread draft");
  });

  it("keeps an authorized empty deep link open across polling even when the inbox omits it", async () => {
    listedIds.delete("chat-1"); histories.set("chat-1", []);
    render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Your first meaningful message starts here.");
    expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-1");
    fireEvent.change(composer(), { target: { value: "Start again without old history" } });
    const initialInboxReads = mocks.request.mock.calls.filter(([url]) => url === "/api/conversations").length;
    await pollInbox();
    await waitFor(() => expect(mocks.request.mock.calls.filter(([url]) => url === "/api/conversations").length).toBeGreaterThan(initialInboxReads));
    expect(screen.getByRole("heading", { name: "Peer One" })).toBeDefined();
    expect(composer().value).toBe("Start again without old history");
    expect(screen.queryByText("This conversation isn’t available.")).toBeNull();
    expect(screen.queryByText("Original first conversation")).toBeNull();
  });

  it("does not reopen a deleted initial deep link during polling but accepts a genuinely new inbox message", async () => {
    render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Original first conversation");
    const dialog = await openDeleteDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete chat for me" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete chat?" })).toBeNull());
    mocks.request.mockClear();
    await pollInbox();
    expect(screen.queryByRole("button", { name: /Peer One/ })).toBeNull();
    expect(mocks.request.mock.calls.some(([url, init]) => url === "/api/conversations/chat-1" && init?.method !== "DELETE")).toBe(false);
    listedIds.add("chat-1"); histories.set("chat-1", [message("resurfaced", "New conversation context")]);
    await pollInbox();
    await screen.findByRole("button", { name: /Peer One/ });
    expect(screen.queryByText("Original first conversation")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Peer One/ }));
    await screen.findByText("New conversation context");
  });

  it("purges loaded older pages, reply context, and a cached summary when another tab advances the history cutoff", async () => {
    const normalRequest = mocks.request.getMockImplementation()!;
    let clearedElsewhere = false;
    const older = { ...message("older-before-clear", "Earlier context cleared in another tab"), createdAt: "2026-09-30T09:00:00.000Z" };
    const incoming = { ...message("new-after-clear", "Only the new context may remain"), createdAt: "2026-09-30T11:00:00.000Z" };
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/conversations/chat-1/summary") return { summary: { summary: "A cached summary of the cleared history" } };
      if (url.startsWith("/api/conversations/chat-1/messages?")) {
        if (clearedElsewhere) return { messages: [incoming], nextCursor: null, historyClearedAt: "2026-09-30T10:30:00.000Z" };
        const olderPage = new URL(url, "http://localhost").searchParams.has("cursor");
        return { messages: olderPage ? [older] : histories.get("chat-1"), nextCursor: olderPage ? null : "message-one", historyClearedAt: null };
      }
      return normalRequest(url, init);
    });
    const view = render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Original first conversation");
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    await screen.findByText("Earlier context cleared in another tab");
    const olderRow = view.container.querySelector('[data-message-id="older-before-clear"]');
    if (!(olderRow instanceof HTMLElement)) throw new Error("The older message must be loaded before it is cleared.");
    fireEvent.click(within(olderRow).getByRole("button", { name: "Message actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Reply to message" }));
    fireEvent.change(composer(), { target: { value: "Keep only my unsent words" } });
    fireEvent.click(screen.getByRole("button", { name: "Conversation details" }));
    fireEvent.click(screen.getByRole("button", { name: "Summarize discussion" }));
    await screen.findByText("A cached summary of the cleared history");
    fireEvent.click(screen.getByRole("button", { name: "Close details" }));
    clearedElsewhere = true;
    await pollInbox();
    await screen.findByText("Only the new context may remain");
    expect(screen.queryByText("Earlier context cleared in another tab")).toBeNull();
    expect(screen.queryByText("Original first conversation")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh history" })).toBeNull();
    expect(composer().value).toBe("Keep only my unsent words");
    fireEvent.click(screen.getByRole("button", { name: "Conversation details" }));
    expect(screen.queryByText("A cached summary of the cleared history")).toBeNull();
    expect(screen.getByRole("button", { name: "Summarize discussion" })).toBeDefined();
  });

  it("acknowledges fetched older incoming messages without waiting for viewport visibility", async () => {
    const normalRequest = mocks.request.getMockImplementation()!;
    const older = [
      message("older-incoming", "An older incoming message"),
      { ...message("older-mine", "An older outgoing message"), senderId: "me" },
      { ...message("older-system", "An older system note"), type: "SYSTEM" },
    ];
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/conversations/chat-1/messages?")) {
        const olderPage = new URL(url, "http://localhost").searchParams.has("cursor");
        return { messages: olderPage ? older : histories.get("chat-1"), nextCursor: olderPage ? null : "message-one" };
      }
      return normalRequest(url, init);
    });
    render(<MessagesWorkspace initialConversationId="chat-1" />);
    await screen.findByText("Original first conversation");
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    await screen.findByText("An older incoming message");
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-1/delivered", {
      method: "POST", body: JSON.stringify({ messageIds: ["older-incoming"] }),
    }));
    // jsdom has no visible message rectangles: delivery is not a fabricated read.
    expect(mocks.request.mock.calls.filter(([url, init]) => url === "/api/conversations/chat-1/read" && init?.body && JSON.parse(String(init.body)).messageIds)).toHaveLength(0);
  });
});
