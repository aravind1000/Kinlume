// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { NexusApiError } from "@/components/nexus/api-client";
import { MessagesWorkspace } from "@/components/nexus/messages-workspace";

type Inbox = { folder: "FOCUSED" | "OTHER"; starred: boolean; archived: boolean; markedUnread: boolean };
const defaultInbox: Inbox = { folder: "FOCUSED", starred: false, archived: false, markedUnread: false };
const people = ["One", "Two", "Three", "Four", "Five"];
let inboxes: Record<string, Inbox>;
let reactions: { emoji: string; userId: string }[];
let inboxHandler: ((id: string, body: Partial<Inbox>) => Promise<unknown>) | null;
let sendHandler: ((body: Record<string, unknown>) => Promise<unknown>) | null;

function suppliedConversations() {
  return people.map((name, index) => ({
    id: `chat-${index + 1}`, kind: "DIRECT", inbox: inboxes[`chat-${index + 1}`],
    unread: index === 4,
    participants: [
      { user: { id: "me", profile: { firstName: "My", lastName: "Account" } } },
      { user: { id: `peer-${index + 1}`, profile: { firstName: "Peer", lastName: name, headline: `Product ${name}`, avatarUrl: `/uploads/peer-${index + 1}.webp` } } },
    ],
  }));
}

function message(chat = "chat-1") {
  return { id: `message-${chat}`, conversationId: chat, body: `Original ${chat} message`, senderId: `peer-${chat.slice(-1)}`, sender: { profile: { firstName: "Peer", lastName: people[Number(chat.slice(-1)) - 1] } }, createdAt: "2026-01-01T10:00:00Z", type: "TEXT", reactions, attachments: [] };
}

async function apiImplementation(url: string, init?: RequestInit) {
  if (url === "/api/me") return { user: { id: "me" } };
  if (url === "/api/conversations") return { conversations: suppliedConversations() };
  if (url === "/api/anonymous-introductions") return { introductions: [] };
  if (url.includes("/messages?")) return { messages: [message(url.split("/")[3])], nextCursor: null };
  if (url.endsWith("/inbox") && init?.method === "PATCH") {
    const id = url.split("/")[3];
    if (!id || !inboxes[id]) throw new Error("Unknown conversation inbox fixture");
    const body = JSON.parse(String(init.body)) as Partial<Inbox>;
    if (inboxHandler) return inboxHandler(id, body);
    inboxes[id] = { ...inboxes[id], ...body };
    return { inbox: inboxes[id] };
  }
  if (url.endsWith("/messages") && init?.method === "POST") {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (sendHandler) return sendHandler(body);
    return { message: { ...message(), id: "sent-message", body: body.body, replyToId: body.replyToId, senderId: "me" } };
  }
  if (url.endsWith("/reactions")) {
    const body = JSON.parse(String(init?.body)) as { emoji: string };
    reactions = init?.method === "DELETE" ? [] : [{ emoji: body.emoji, userId: "me" }];
    return {};
  }
  return {};
}

const callsTo = (suffix: string, method: string) => mocks.request.mock.calls.filter(([url, init]) => String(url).endsWith(suffix) && init?.method === method);

async function openConversationActions() {
  await screen.findByText("Original chat-1 message");
  fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
}

function replyToMessage() {
  fireEvent.click(screen.getByRole("button", { name: "Message actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Reply to message" }));
}

describe("persistent messaging inbox and composition controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inboxes = Object.fromEntries(people.map((_, index) => [`chat-${index + 1}`, { ...defaultInbox }]));
    inboxes["chat-2"]!.folder = "OTHER";
    inboxes["chat-3"]!.archived = true;
    inboxes["chat-4"]!.starred = true;
    reactions = [];
    inboxHandler = null;
    sendHandler = null;
    mocks.request.mockImplementation(apiImplementation);
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("separates Focused and Other, archived, starred, and unread conversations", async () => {
    render(<MessagesWorkspace />);
    await screen.findByText("Original chat-1 message");
    expect(screen.getByRole("button", { name: /Peer One/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Peer Two/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Peer Three/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Other/ }));
    expect(screen.getByRole("button", { name: /Peer Two/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Peer One/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Focused/ }));
    const filter = screen.getByLabelText("Filter conversations");
    fireEvent.change(filter, { target: { value: "starred" } });
    expect(screen.getByRole("button", { name: /Peer Four/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Peer One/ })).toBeNull();
    fireEvent.change(filter, { target: { value: "archived" } });
    expect(screen.getByRole("button", { name: /Peer Three/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Peer Four/ })).toBeNull();
    fireEvent.change(filter, { target: { value: "unread" } });
    expect(screen.getByRole("button", { name: /Peer Five/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Peer One/ })).toBeNull();
    expect(callsTo("/inbox", "PATCH")).toHaveLength(0);
  });

  it("filters unsent drafts without sending them or losing the text", async () => {
    render(<MessagesWorkspace />);
    await screen.findByText("Original chat-1 message");
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "A draft worth keeping" } });
    fireEvent.change(screen.getByLabelText("Filter conversations"), { target: { value: "drafts" } });
    expect(screen.getByRole("button", { name: /Peer One/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Peer Four/ })).toBeNull();
    expect((screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement).value).toBe("A draft worth keeping");
    expect(callsTo("/messages", "POST")).toHaveLength(0);
  });

  it("waits for the server before committing a star preference", async () => {
    let resolveInbox!: (value: unknown) => void;
    inboxHandler = () => new Promise((resolve) => { resolveInbox = resolve; });
    render(<MessagesWorkspace />);
    await screen.findByText("Original chat-1 message");
    fireEvent.click(screen.getByRole("button", { name: "Star conversation" }));
    const patch = callsTo("/inbox", "PATCH");
    expect(patch).toHaveLength(1);
    expect(JSON.parse(String(patch[0]![1].body))).toEqual({ starred: true });
    expect(screen.queryByRole("button", { name: "Unstar conversation" })).toBeNull();
    await act(async () => { resolveInbox({ inbox: { ...defaultInbox, starred: true } }); });
    expect(await screen.findByRole("button", { name: "Unstar conversation" })).toBeDefined();
  });

  it("archives and restores a conversation through the persisted inbox endpoint", async () => {
    render(<MessagesWorkspace />);
    await openConversationActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive conversation" }));
    await waitFor(() => expect(inboxes["chat-1"]!.archived).toBe(true));
    expect(JSON.parse(String(callsTo("/inbox", "PATCH")[0]![1].body))).toEqual({ archived: true });
    await waitFor(() => expect(screen.queryByRole("button", { name: /Peer One/ })).toBeNull());
    fireEvent.change(screen.getByLabelText("Filter conversations"), { target: { value: "archived" } });
    fireEvent.click(screen.getByRole("button", { name: /Peer One/ }));
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to inbox" }));
    await waitFor(() => expect(inboxes["chat-1"]!.archived).toBe(false));
    expect(JSON.parse(String(callsTo("/inbox", "PATCH")[1]![1].body))).toEqual({ archived: false });
  });

  it("moves an existing conversation between folders instead of duplicating it", async () => {
    render(<MessagesWorkspace />);
    await openConversationActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to Other" }));
    await waitFor(() => expect(inboxes["chat-1"]!.folder).toBe("OTHER"));
    expect(JSON.parse(String(callsTo("/inbox", "PATCH")[0]![1].body))).toEqual({ folder: "OTHER" });
    await waitFor(() => expect(screen.queryByRole("button", { name: /Peer One/ })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /^Other/ }));
    expect(screen.getAllByRole("button", { name: /Peer One/ })).toHaveLength(1);
  });

  it("preserves the original preference and displays failures rather than pretending success", async () => {
    inboxHandler = async () => { throw new NexusApiError("Inbox preference was not saved. Try again.", 503); };
    render(<MessagesWorkspace />);
    await screen.findByText("Original chat-1 message");
    fireEvent.click(screen.getByRole("button", { name: "Star conversation" }));
    await within(screen.getByRole("complementary", { name: "Conversations" })).findByText("Inbox preference was not saved. Try again.");
    expect(screen.getByRole("button", { name: "Star conversation" }).hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("button", { name: "Unstar conversation" })).toBeNull();
  });

  it("marks a conversation unread through its own endpoint flag", async () => {
    render(<MessagesWorkspace />);
    await openConversationActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Mark unread" }));
    await waitFor(() => expect(inboxes["chat-1"]!.markedUnread).toBe(true));
    expect(JSON.parse(String(callsTo("/inbox", "PATCH")[0]![1].body))).toEqual({ markedUnread: true });
  });

  it("settles an in-flight read before marking unread and does not immediately undo the reminder", async () => {
    let resolveRead!: (value: unknown) => void;
    let readBlocked = true;
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/conversations/chat-1/read" && readBlocked) return new Promise((resolve) => { resolveRead = resolve; });
      return apiImplementation(url, init);
    });
    render(<MessagesWorkspace />);
    await openConversationActions();
    await waitFor(() => expect(callsTo("/read", "POST")).toHaveLength(1));
    fireEvent.click(screen.getByRole("menuitem", { name: "Mark unread" }));
    expect(callsTo("/inbox", "PATCH")).toHaveLength(0);
    await act(async () => { readBlocked = false; resolveRead({}); });
    await waitFor(() => expect(callsTo("/inbox", "PATCH")).toHaveLength(1));
    expect(callsTo("/read", "POST")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Filter conversations"), { target: { value: "unread" } });
    expect(screen.getByRole("button", { name: /Peer One/ })).toBeDefined();
    expect(screen.queryByRole("textbox", { name: "Write a message" })).toBeNull();
  });

  it("opens an authorized recipient through New message and inserts selected emoji into its draft", async () => {
    render(<MessagesWorkspace />);
    await screen.findByText("Original chat-1 message");
    fireEvent.click(screen.getByRole("button", { name: "New message" }));
    const dialog = screen.getByRole("dialog", { name: "New message" });
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search message recipients" }), { target: { value: "Peer Two" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Peer Two/ }));
    await screen.findByText("Original chat-2 message");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "Great work " } });
    fireEvent.click(screen.getByRole("button", { name: "Insert emoji" }));
    fireEvent.click(screen.getByRole("button", { name: "Clapping hands" }));
    expect((screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement).value).toBe("Great work 👏");
    expect(callsTo("/messages", "POST")).toHaveLength(0);
  });

  it("sends the original reply ID with the message and an idempotency key", async () => {
    render(<MessagesWorkspace />);
    await screen.findByText("Original chat-1 message");
    replyToMessage();
    expect(screen.getByRole("button", { name: "Cancel reply" })).toBeDefined();
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "This answers your question" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(callsTo("/messages", "POST")).toHaveLength(1));
    expect(JSON.parse(String(callsTo("/messages", "POST")[0]![1].body))).toEqual(expect.objectContaining({ body: "This answers your question", replyToId: "message-chat-1", clientMutationId: expect.any(String) }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel reply" })).toBeNull());
  });

  it("can cancel a reply without discarding the typed message", async () => {
    render(<MessagesWorkspace />);
    await screen.findByText("Original chat-1 message");
    replyToMessage();
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "Send this without a quote" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel reply" }));
    expect((screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement).value).toBe("Send this without a quote");
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(callsTo("/messages", "POST")).toHaveLength(1));
    expect(JSON.parse(String(callsTo("/messages", "POST")[0]![1].body)).replyToId).toBeUndefined();
  });

  it("keeps the same reply idempotency key when a failed send is retried", async () => {
    sendHandler = async () => { throw new NexusApiError("Connection interrupted. Try again.", 0); };
    render(<MessagesWorkspace />);
    await screen.findByText("Original chat-1 message");
    replyToMessage();
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "A reliable reply" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("Connection interrupted. Try again.");
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(callsTo("/messages", "POST")).toHaveLength(2));
    const bodies = callsTo("/messages", "POST").map(([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>);
    expect(bodies[0]!.clientMutationId).toBe(bodies[1]!.clientMutationId);
    expect(bodies[1]!.replyToId).toBe("message-chat-1");
    expect(screen.getByRole("button", { name: "Cancel reply" })).toBeDefined();
  });

  it("uses a new idempotency key when the reply target changes before retry", async () => {
    sendHandler = async () => { throw new NexusApiError("Connection interrupted. Try again.", 0); };
    render(<MessagesWorkspace />);
    await screen.findByText("Original chat-1 message");
    replyToMessage();
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "Same words, different context" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("Connection interrupted. Try again.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel reply" }));
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(callsTo("/messages", "POST")).toHaveLength(2));
    const bodies = callsTo("/messages", "POST").map(([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>);
    expect(bodies[0]!.clientMutationId).not.toBe(bodies[1]!.clientMutationId);
    expect(bodies[0]!.replyToId).toBe("message-chat-1");
    expect(bodies[1]!.replyToId).toBeUndefined();
  });

  it("adds and removes a message reaction through the real reaction endpoint", async () => {
    render(<MessagesWorkspace />);
    await screen.findByText("Original chat-1 message");
    fireEvent.click(screen.getByRole("button", { name: "React to message" }));
    fireEvent.click(screen.getByRole("button", { name: "Like" }));
    await waitFor(() => expect(callsTo("/reactions", "POST")).toHaveLength(1));
    expect(callsTo("/reactions", "POST")[0]![0]).toBe("/api/messages/message-chat-1/reactions");
    expect(JSON.parse(String(callsTo("/reactions", "POST")[0]![1].body))).toEqual({ emoji: "👍" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "React to message" }));
    fireEvent.click(screen.getByRole("button", { name: "Like" }));
    await waitFor(() => expect(callsTo("/reactions", "DELETE")).toHaveLength(1));
    expect(JSON.parse(String(callsTo("/reactions", "DELETE")[0]![1].body))).toEqual({ emoji: "👍" });
  });
});
