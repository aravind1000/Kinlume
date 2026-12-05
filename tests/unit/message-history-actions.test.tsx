// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { MessagesWorkspace } from "@/components/nexus/messages-workspace";
import { NexusApiError } from "@/components/nexus/api-client";

type Message = { id: string; body: string; senderId: string; createdAt: string; type: string; editedAt?: string };
const message = (id: string, body: string, hour: number, senderId = "peer"): Message => ({ id, body, senderId, createdAt: `2030-01-01T${String(hour).padStart(2, "0")}:00:00Z`, type: "TEXT" });
const conversations = ["One", "Two"].map((label, index) => ({ id: `chat-${index + 1}`, kind: "DIRECT", participants: [{ user: { id: "me", profile: { firstName: "My", lastName: "Account" } } }, { user: { id: `peer-${index + 1}`, profile: { firstName: "Peer", lastName: label } } }] }));

function openMessageActions(id = "own") {
  const row = document.querySelector(`[data-message-id="${id}"]`);
  if (!(row instanceof HTMLElement)) throw new Error(`Missing message row ${id}`);
  fireEvent.click(within(row).getByRole("button", { name: "Message actions" }));
}

function chooseMessageAction(name: string) {
  openMessageActions();
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

describe("message history and own-message actions", () => {
  let latest: Message[];
  let older: Message[];
  let hasOlder: boolean;
  beforeEach(() => {
    vi.clearAllMocks();
    latest = [message("own", "Own message", 10, "me"), message("peer", "Peer message", 11)];
    older = [message("older", "Earlier context", 9)]; hasOlder = true;
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/me") return { user: { id: "me" } };
      if (url === "/api/conversations") return { conversations };
      if (url.startsWith("/api/conversations/chat-2/messages?")) return { messages: [message("second", "Second conversation", 12)], nextCursor: null };
      if (url.startsWith("/api/conversations/chat-1/messages?")) {
        const params = new URL(url, "http://localhost").searchParams;
        const rows = params.has("cursor") ? older : latest;
        const filtered = params.has("q") ? rows.filter((item) => item.body.toLowerCase().includes(params.get("q")!.toLowerCase())) : rows;
        return { messages: filtered, nextCursor: !params.has("cursor") && hasOlder ? "own" : null };
      }
      if (url === "/api/messages/own" && init?.method === "PATCH") {
        const body = (JSON.parse(String(init.body)) as { body: string }).body;
        latest = latest.map((item) => item.id === "own" ? { ...item, body, editedAt: "2030-01-01T12:00:00Z" } : item);
        return { message: latest.find((item) => item.id === "own") };
      }
      if (url === "/api/messages/own" && init?.method === "DELETE") { latest = latest.filter((item) => item.id !== "own"); hasOlder = false; return { deleted: true }; }
      return {};
    });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("prepends older messages once and preserves them and the draft during bounded polling", async () => {
    render(<MessagesWorkspace />);
    await screen.findByText("Own message");
    const composer = screen.getByPlaceholderText(/Message Peer One/) as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "Unsent draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    await screen.findByText("Earlier context");
    expect(screen.getAllByText("Own message")).toHaveLength(1);
    expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-1/messages?limit=60&cursor=own");
    mocks.request.mockClear(); latest.push(message("incoming", "Newest incoming message", 12));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await screen.findByText("Newest incoming message");
    expect(screen.getByText("Earlier context")).toBeDefined();
    expect(composer.value).toBe("Unsent draft");
    expect(mocks.request.mock.calls.filter(([url]) => String(url).includes("/messages?"))).toHaveLength(1);
    expect(mocks.request.mock.calls.some(([url]) => String(url).includes("cursor="))).toBe(false);
  });

  it("exposes edit/delete only on own text, saves edits, and keeps composer drafts", async () => {
    latest.push({ ...message("intro", "Shared introduction", 8, "me"), type: "INTRODUCTION" });
    render(<MessagesWorkspace />); await screen.findByText("Own message");
    openMessageActions("peer");
    expect(screen.queryByRole("menuitem", { name: "Edit message" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete message" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    const introduction = screen.getByText("Shared introduction").closest(".system-message");
    if (!(introduction instanceof HTMLElement)) throw new Error("Missing introduction");
    expect(within(introduction).queryByRole("button", { name: "Message actions" })).toBeNull();
    openMessageActions();
    expect(screen.getAllByRole("menuitem", { name: "Edit message" })).toHaveLength(1);
    expect(screen.getAllByRole("menuitem", { name: "Delete message" })).toHaveLength(1);
    const composer = screen.getByPlaceholderText(/Message Peer One/) as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "Keep my new reply" } });
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit message" }));
    const dialog = screen.getByRole("dialog", { name: "Edit message" });
    fireEvent.change(within(dialog).getByLabelText("Message text"), { target: { value: "Corrected message" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByText("Corrected message");
    expect(screen.getByText(/Edited/)).toBeDefined();
    expect(composer.value).toBe("Keep my new reply");
    expect(mocks.request).toHaveBeenCalledWith("/api/messages/own", { method: "PATCH", body: JSON.stringify({ body: "Corrected message" }) });
  });

  it("keeps a failed edit draft for retry and never claims success", async () => {
    render(<MessagesWorkspace />); await screen.findByText("Own message");
    chooseMessageAction("Edit message");
    fireEvent.change(screen.getByLabelText("Message text"), { target: { value: "Preserve this correction" } });
    mocks.request.mockRejectedValueOnce(new NexusApiError("Message is no longer editable", 409));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("Message is no longer editable");
    expect((screen.getByLabelText("Message text") as HTMLTextAreaElement).value).toBe("Preserve this correction");
    expect(screen.getByText("Own message")).toBeDefined();
    expect(screen.queryByText("Message updated.")).toBeNull();
  });

  it("requires delete confirmation, supports cancellation, and preserves text on a failed delete", async () => {
    render(<MessagesWorkspace />); await screen.findByText("Own message");
    chooseMessageAction("Delete message");
    fireEvent.click(screen.getByRole("button", { name: "Keep message" }));
    expect(mocks.request.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    chooseMessageAction("Delete message");
    mocks.request.mockRejectedValueOnce(new Error("Network unavailable"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete message" }));
    await screen.findByText("Network unavailable");
    expect(screen.getAllByText("Own message")).toHaveLength(2);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete message" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Own message")).toBeNull();
    expect(screen.getByText("Message deleted.")).toBeDefined();
  });

  it("ignores a late history response after switching conversations and keeps separate drafts", async () => {
    render(<MessagesWorkspace />); await screen.findByText("Own message");
    fireEvent.change(screen.getByPlaceholderText(/Message Peer One/), { target: { value: "Draft for one" } });
    let finishOlder!: (value: unknown) => void;
    mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finishOlder = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    fireEvent.click(screen.getByRole("button", { name: /Peer Two/ }));
    await screen.findByText("Second conversation");
    expect((screen.getByPlaceholderText(/Message Peer Two/) as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(screen.getByPlaceholderText(/Message Peer Two/), { target: { value: "Draft for two" } });
    await act(async () => { finishOlder({ messages: older, nextCursor: null }); });
    expect(screen.queryByText("Earlier context")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Peer One/ }));
    await screen.findByText("Own message");
    expect((screen.getByPlaceholderText(/Message Peer One/) as HTMLTextAreaElement).value).toBe("Draft for one");
  });

  it("repeats the same message search without leaving a loading state", async () => {
    render(<MessagesWorkspace />); await screen.findByText("Own message");
    fireEvent.click(screen.getByRole("button", { name: "Search this conversation" }));
    fireEvent.change(screen.getByPlaceholderText("Search this conversation"), { target: { value: "Own" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("Own message");
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("Own message");
    expect(screen.queryByText("Loading this conversation…")).toBeNull();
    expect(mocks.request.mock.calls.filter(([url]) => url === "/api/conversations/chat-1/messages?limit=60&q=Own")).toHaveLength(2);
  });

  it("retains the current thread and cursor when older history fails, then retries", async () => {
    render(<MessagesWorkspace />); await screen.findByText("Own message");
    mocks.request.mockRejectedValueOnce(new Error("Offline"));
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    await screen.findByText("Older messages could not be loaded. Try again.");
    expect(screen.getByText("Own message")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    await screen.findByText("Earlier context");
    expect(screen.queryByText("Older messages could not be loaded. Try again.")).toBeNull();
  });

  it("discards a late send failure after navigation and preserves its original draft", async () => {
    render(<MessagesWorkspace />); await screen.findByText("Own message");
    fireEvent.change(screen.getByPlaceholderText(/Message Peer One/), { target: { value: "Reply for first conversation" } });
    let failSend!: (reason: unknown) => void;
    mocks.request.mockImplementationOnce(() => new Promise((_resolve, reject) => { failSend = reject; }));
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    fireEvent.click(screen.getByRole("button", { name: /Peer Two/ }));
    await screen.findByText("Second conversation");
    await act(async () => { failSend(new NexusApiError("First conversation unavailable", 404)); });
    expect(screen.queryByText("First conversation unavailable")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Peer One/ }));
    await screen.findByText("Own message");
    expect((screen.getByPlaceholderText(/Message Peer One/) as HTMLTextAreaElement).value).toBe("Reply for first conversation");
  });

  it("clears message content and an open editor when polling reports access revocation", async () => {
    render(<MessagesWorkspace />); await screen.findByText("Own message");
    chooseMessageAction("Edit message");
    mocks.request.mockRejectedValue(new NexusApiError("Conversation unavailable", 403));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Own message")).toBeNull();
    expect(screen.getByText("This conversation isn’t available.")).toBeDefined();
  });
});
