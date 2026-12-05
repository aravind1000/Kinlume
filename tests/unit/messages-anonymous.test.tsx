// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request,
}));

import { MessagesWorkspace } from "@/components/nexus/messages-workspace";
import { NexusApiError } from "@/components/nexus/api-client";

function anonymousConversation(overrides: Record<string, unknown> = {}) {
  return {
    id: "anonymous-conversation", kind: "ANONYMOUS", status: "ACTIVE", title: "Discuss a responsible education launch.",
    anonymousExpiresAt: "2099-10-01T12:00:00.000Z", identityRevealedAt: null, lastMessageAt: "2026-09-29T10:00:00.000Z",
    createdAt: "2026-09-29T09:55:00.000Z", muted: false, mutedUntil: null, lastReadAt: null, unread: false,
    participants: [
      { isViewer: true, anonymousLabel: "Azure Falcon", revealConsented: false },
      { isViewer: false, anonymousLabel: "Amber Cedar" },
    ],
    lastMessage: { id: "message-preview", conversationId: "anonymous-conversation", type: "TEXT", body: "Safe context only", createdAt: "2026-09-29T10:00:00.000Z", editedAt: null, replyToId: null, mine: false, reactions: [], attachments: [] },
    ...overrides,
  };
}

function install(conversation = anonymousConversation(), introductionFailure = false) {
  mocks.request.mockImplementation(async (url: string) => {
    if (url === "/api/me") return { user: { id: "viewer" } };
    if (url === "/api/conversations") return { conversations: [conversation] };
    if (url === "/api/anonymous-introductions") {
      if (introductionFailure) throw new Error("offline");
      return { introductions: [{ id: "intro", status: "ACCEPTED", relationshipType: "COLLABORATION", sharedContext: "Discuss a responsible education launch.", durationMinutes: 10, requestExpiresAt: "2026-10-01T12:00:00.000Z", direction: "RECEIVED", conversationId: "anonymous-conversation" }] };
    }
    if (url.includes("/messages?")) return { messages: [{ id: "message-1", conversationId: "anonymous-conversation", type: "TEXT", body: "A bounded anonymous note", createdAt: "2026-09-29T10:00:00.000Z", editedAt: null, replyToId: null, mine: true, reactions: [], attachments: [] }], nextCursor: null };
    if (url.endsWith("/read")) return { readAt: "2026-09-29T10:00:01.000Z" };
    return {};
  });
}

describe("anonymous-origin messaging", () => {
  beforeEach(() => { vi.clearAllMocks(); install(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("selects an authorized query conversation and shows only the pre-reveal projection", async () => {
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    expect(await screen.findByRole("heading", { level: 1, name: "Messages" })).toBeDefined();
    expect(await screen.findByText("A bounded anonymous note")).toBeDefined();
    expect(screen.getAllByText("Amber Cedar").length).toBeGreaterThan(0);
    expect(screen.getByText("Discuss a responsible education launch.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Reveal identity" })).toBeDefined();
    expect(screen.getByRole("button", { name: "End conversation" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Block anonymous participant" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Report anonymous conversation" }).getAttribute("href")).toBe("/report?conversation=anonymous-conversation");
    expect(document.body.textContent).not.toMatch(/hidden-peer|viewer-id|peer-id/);
    expect(screen.getByPlaceholderText("Message Amber Cedar…")).not.toHaveProperty("disabled", true);
  });

  it("keeps anonymous-origin End, Block, and Report after reveal while removing Reveal", async () => {
    install(anonymousConversation({
      anonymousExpiresAt: null,
      identityRevealedAt: "2026-09-29T10:05:00.000Z",
      participants: [
        { isViewer: true, anonymousLabel: "Azure Falcon", revealConsented: true, user: { id: "viewer", name: "Viewer Name", avatarUrl: null, headline: "Founder" } },
        { isViewer: false, anonymousLabel: "Amber Cedar", revealConsented: true, user: { id: "peer", name: "Revealed Person", avatarUrl: "/avatar.png", headline: "Product designer" } },
      ],
    }));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    expect((await screen.findAllByText("Revealed Person")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Product designer").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Reveal identity" })).toBeNull();
    expect(screen.getByRole("button", { name: "End conversation" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Block anonymous participant" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Report anonymous conversation" })).toBeDefined();
  });

  it("shows truthful terminal state for a revealed anonymous-origin conversation", async () => {
    install(anonymousConversation({
      status: "ENDED",
      anonymousExpiresAt: null,
      identityRevealedAt: "2026-09-29T10:05:00.000Z",
      participants: [
        { isViewer: true, anonymousLabel: "Azure Falcon", revealConsented: true, user: { id: "viewer", name: "Viewer Name", avatarUrl: null, headline: "Founder" } },
        { isViewer: false, anonymousLabel: "Amber Cedar", revealConsented: true, user: { id: "peer", name: "Revealed Person", avatarUrl: null, headline: "Product designer" } },
      ],
    }));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    const composer = await screen.findByPlaceholderText("Message Revealed Person…") as HTMLTextAreaElement;
    expect(composer.disabled).toBe(true);
    expect(screen.getByText(/conversation has ended/i)).toBeDefined();
    expect(screen.getByRole("button", { name: "End conversation" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Block anonymous participant" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Report anonymous conversation" })).toBeDefined();
  });

  it("fails hidden messaging and reveal closed without an accepted request association", async () => {
    install(anonymousConversation(), true);
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    const composer = await screen.findByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement;
    await screen.findByText("A bounded anonymous note");
    expect(composer.disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Reveal identity" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/could not verify this anonymous conversation/i)).toBeDefined();
    expect(screen.getByRole("button", { name: "End conversation" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Block anonymous participant" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Report anonymous conversation" })).toBeDefined();
    fireEvent.change(composer, { target: { value: "Must not send" } });
    fireEvent.submit(composer.closest("form")!);
    expect(mocks.request.mock.calls.some(([url, init]) => url === "/api/conversations/anonymous-conversation/messages" && init?.method === "POST")).toBe(false);
  });

  it("records one-sided reveal consent only after the strict response", async () => {
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url.endsWith("/reveal")
      ? Promise.resolve({ consented: true, revealed: false })
      : base!(url, init));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    const reveal = await screen.findByRole("button", { name: "Reveal identity" });
    fireEvent.click(reveal);
    fireEvent.click(reveal);
    await waitFor(() => expect(screen.getByRole("button", { name: "Reveal identity" }).textContent).toMatch(/requested/i));
    expect(mocks.request.mock.calls.filter(([url]) => String(url).endsWith("/reveal"))).toHaveLength(1);
    expect(screen.getAllByText("Amber Cedar").length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain("Revealed Person");
  });

  it("rejects a malformed reveal response and keeps identity hidden", async () => {
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url.endsWith("/reveal")
      ? Promise.resolve({ consented: "yes", revealed: false })
      : base!(url, init));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    fireEvent.click(await screen.findByRole("button", { name: "Reveal identity" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/unexpected response/i));
    expect(screen.getByRole("button", { name: "Reveal identity" }).textContent).toMatch(/reveal identity/i);
  });

  it("marks the anonymous thread terminal when reveal receives an authoritative state rejection", async () => {
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url.endsWith("/reveal")
      ? Promise.reject(new NexusApiError("This conversation expired.", 409, "CONVERSATION_EXPIRED"))
      : base!(url, init));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    fireEvent.click(await screen.findByRole("button", { name: "Reveal identity" }));
    await waitFor(() => expect((screen.getByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement).disabled).toBe(true));
    expect(screen.queryByRole("button", { name: "Reveal identity" })).toBeNull();
    expect(screen.getByText(/conversation is no longer active/i)).toBeDefined();
  });

  it("marks the anonymous thread terminal when send receives an authoritative access rejection", async () => {
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url === "/api/conversations/anonymous-conversation/messages" && init?.method === "POST"
      ? Promise.reject(new NexusApiError("Conversation access ended.", 403, "FORBIDDEN"))
      : base!(url, init));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    const composer = await screen.findByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement;
    // The thread shell appears before its message history is ready. Submitting
    // during that interval is correctly ignored, so wait for the real send gate.
    await screen.findByText("A bounded anonymous note");
    fireEvent.change(composer, { target: { value: "Will be rejected" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send message" })).toHaveProperty("disabled", false));
    fireEvent.submit(composer.closest("form")!);
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/conversations/anonymous-conversation/messages", expect.objectContaining({ method: "POST" })));
    await waitFor(() => expect(composer.disabled).toBe(true));
    expect(screen.getByText(/conversation is no longer active/i)).toBeDefined();
    expect(screen.getByRole("link", { name: "Report anonymous conversation" })).toBeDefined();
  });

  it("does not let an older active poll restore messaging after an authoritative send rejection", async () => {
    let conversationCalls = 0;
    let resolvePoll!: (value: unknown) => void;
    const stalePoll = new Promise((resolve) => { resolvePoll = resolve; });
    const conversation = anonymousConversation();
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/conversations") {
        conversationCalls += 1;
        return conversationCalls === 1 ? Promise.resolve({ conversations: [conversation] }) : stalePoll;
      }
      if (url === "/api/conversations/anonymous-conversation/messages" && init?.method === "POST") {
        return Promise.reject(new NexusApiError("Conversation access ended.", 403, "FORBIDDEN"));
      }
      return base!(url, init);
    });
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    await screen.findByText("A bounded anonymous note");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(conversationCalls).toBe(2));
    const composer = screen.getByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "Rejected during an older poll" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Send message" })).toHaveProperty("disabled", false));
    fireEvent.submit(composer.closest("form")!);
    await waitFor(() => expect(composer.disabled).toBe(true));
    await act(async () => { resolvePoll({ conversations: [conversation] }); await stalePoll; });
    expect(composer.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Reveal identity" })).toBeNull();
    expect(screen.getByRole("link", { name: "Report anonymous conversation" })).toBeDefined();
  });

  it("keeps a revealed legacy active conversation writable without the request list", async () => {
    install(anonymousConversation({
      anonymousExpiresAt: null,
      identityRevealedAt: "2026-09-29T10:05:00.000Z",
      participants: [
        { isViewer: true, anonymousLabel: "Azure Falcon", revealConsented: true, user: { id: "viewer", name: "Viewer", avatarUrl: null, headline: "Founder" } },
        { isViewer: false, anonymousLabel: "Amber Cedar", revealConsented: true, user: { id: "peer", name: "Revealed Person", avatarUrl: null, headline: "Designer" } },
      ],
    }), true);
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url === "/api/conversations/anonymous-conversation/messages" && init?.method === "POST"
      ? Promise.resolve({ message: { id: "sent", conversationId: "anonymous-conversation", type: "TEXT", body: "Hello after reveal", createdAt: "2026-09-29T10:06:00.000Z", editedAt: null, replyToId: null, mine: true, reactions: [], attachments: [] } })
      : base!(url, init));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    const composer = await screen.findByPlaceholderText("Message Revealed Person…") as HTMLTextAreaElement;
    expect(composer.disabled).toBe(false);
    fireEvent.change(composer, { target: { value: "Hello after reveal" } });
    await waitFor(() => expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.submit(composer.closest("form")!);
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/conversations/anonymous-conversation/messages", expect.objectContaining({ method: "POST" })));
  });

  it("rejects an older-page message projected for another anonymous conversation", async () => {
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("cursor=older-cursor")) return Promise.resolve({ messages: [{
        id: "cross-thread-older", conversationId: "anonymous-two", type: "TEXT", body: "Cross-thread older message",
        createdAt: "2026-09-29T09:59:00.000Z", editedAt: null, replyToId: null, mine: false, reactions: [], attachments: [],
      }], nextCursor: null });
      if (url.includes("/messages?")) return Promise.resolve({ messages: [{
        id: "message-1", conversationId: "anonymous-conversation", type: "TEXT", body: "A bounded anonymous note",
        createdAt: "2026-09-29T10:00:00.000Z", editedAt: null, replyToId: null, mine: true, reactions: [], attachments: [],
      }], nextCursor: "older-cursor" });
      return base!(url, init);
    });
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    await screen.findByText("A bounded anonymous note");
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    await waitFor(() => expect(mocks.request.mock.calls.some(([url]) => String(url).includes("cursor=older-cursor"))).toBe(true));
    expect(screen.queryByText("Cross-thread older message")).toBeNull();
    expect(screen.getByText("A bounded anonymous note")).toBeDefined();
  });

  it("rejects an edited-message response projected for another anonymous conversation", async () => {
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url === "/api/messages/message-1" && init?.method === "PATCH"
      ? Promise.resolve({ message: {
        id: "message-1", conversationId: "anonymous-two", type: "TEXT", body: "Cross-thread edited message",
        createdAt: "2026-09-29T10:00:00.000Z", editedAt: "2026-09-29T10:01:00.000Z", replyToId: null, mine: true, reactions: [], attachments: [],
      } })
      : base!(url, init));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    await screen.findByText("A bounded anonymous note");
    fireEvent.click(screen.getByRole("button", { name: "Message actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit message" }));
    fireEvent.change(screen.getByLabelText("Message text"), { target: { value: "Edited bounded note" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/did not return the updated message/i));
    expect(screen.queryByText("Cross-thread edited message")).toBeNull();
    expect(screen.getByText("A bounded anonymous note")).toBeDefined();
  });

  it("disables an active anonymous composer when its expiry clock elapses", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-29T10:00:00.000Z"));
    install(anonymousConversation({ anonymousExpiresAt: "2026-09-29T10:00:01.000Z" }));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const composer = screen.getByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement;
    expect(composer.disabled).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_001); });
    expect(composer.disabled).toBe(true);
    expect(screen.getByText(/conversation has ended/i)).toBeDefined();
  });

  it("fails a hidden active conversation closed when its expiry is null", async () => {
    install(anonymousConversation({ anonymousExpiresAt: null }));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    const composer = await screen.findByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement;
    await screen.findByText("A bounded anonymous note");
    expect(composer.disabled).toBe(true);
    expect(screen.getByRole("button", { name: "Reveal identity" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/no verifiable active time window/i)).toBeDefined();
    expect(screen.getByRole("button", { name: "End conversation" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Block anonymous participant" })).toBeDefined();
  });

  it("refreshes anonymous authorization across sessions and fails closed when acceptance expires", async () => {
    let truthStatus = "PENDING";
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url === "/api/anonymous-introductions"
      ? Promise.resolve({ introductions: [{ id: "intro", status: truthStatus, relationshipType: "COLLABORATION", sharedContext: "Discuss a responsible education launch.", durationMinutes: 10, requestExpiresAt: "2099-10-01T12:00:00.000Z", direction: "RECEIVED", conversationId: "anonymous-conversation" }] })
      : base!(url, init));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    const composer = await screen.findByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement;
    expect(composer.disabled).toBe(true);
    truthStatus = "ACCEPTED";
    await screen.findByText("A bounded anonymous note");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(composer.disabled).toBe(false));
    truthStatus = "EXPIRED";
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(composer.disabled).toBe(true));
    expect(screen.getByText(/no accepted request association/i)).toBeDefined();
  });

  it("keeps a local terminal result when an older active poll resolves late", async () => {
    let conversationCalls = 0;
    let resolvePoll!: (value: unknown) => void;
    const stalePoll = new Promise((resolve) => { resolvePoll = resolve; });
    const conversation = anonymousConversation();
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/conversations") {
        conversationCalls += 1;
        return conversationCalls === 1 ? Promise.resolve({ conversations: [conversation] }) : stalePoll;
      }
      if (url.endsWith("/end")) return Promise.resolve({ ended: true });
      return base!(url, init);
    });
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    await screen.findByText("A bounded anonymous note");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(conversationCalls).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "End conversation" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm end conversation" }));
    await waitFor(() => expect(screen.getAllByText(/conversation has ended/i).length).toBeGreaterThan(0));
    await act(async () => { resolvePoll({ conversations: [conversation] }); await stalePoll; });
    expect((screen.getByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.getAllByText(/conversation has ended/i).length).toBeGreaterThan(0);
  });

  it("does not apply a delayed reveal notice to a newly selected thread", async () => {
    let resolveFirstReveal!: (value: unknown) => void;
    const firstReveal = new Promise((resolve) => { resolveFirstReveal = resolve; });
    const first = anonymousConversation();
    const second = anonymousConversation({
      id: "anonymous-two",
      title: "Discuss a second bounded topic.",
      participants: [
        { isViewer: true, anonymousLabel: "Indigo Finch", revealConsented: false },
        { isViewer: false, anonymousLabel: "Silver Pine" },
      ],
      lastMessage: { id: "preview-two", conversationId: "anonymous-two", type: "TEXT", body: "Second safe context", createdAt: "2026-09-29T10:00:00.000Z", editedAt: null, replyToId: null, mine: false, reactions: [], attachments: [] },
    });
    let revealCalls = 0;
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/me") return { user: { id: "viewer" } };
      if (url === "/api/conversations") return { conversations: [first, second] };
      if (url === "/api/anonymous-introductions") return { introductions: [
        { id: "intro-one", status: "ACCEPTED", relationshipType: "COLLABORATION", sharedContext: "Discuss a responsible education launch.", durationMinutes: 10, requestExpiresAt: "2099-10-01T12:00:00.000Z", direction: "RECEIVED", conversationId: "anonymous-conversation" },
        { id: "intro-two", status: "ACCEPTED", relationshipType: "LEARNING", sharedContext: "Discuss a second bounded topic.", durationMinutes: 10, requestExpiresAt: "2099-10-01T12:00:00.000Z", direction: "RECEIVED", conversationId: "anonymous-two" },
      ] };
      if (url.endsWith("/reveal")) { revealCalls += 1; return revealCalls === 1 ? firstReveal : { consented: true, revealed: false }; }
      if (url.includes("/messages?")) {
        const conversationId = url.includes("anonymous-two") ? "anonymous-two" : "anonymous-conversation";
        return { messages: [{ id: `message-${conversationId}`, conversationId, type: "TEXT", body: "Bounded note", createdAt: "2026-09-29T10:00:00.000Z", editedAt: null, replyToId: null, mine: false, reactions: [], attachments: [] }], nextCursor: null };
      }
      if (url.endsWith("/read")) return { readAt: "2026-09-29T10:00:01.000Z" };
      return {};
    });
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    fireEvent.click(await screen.findByRole("button", { name: "Reveal identity" }));
    fireEvent.click(screen.getByRole("button", { name: /Silver Pine/ }));
    expect(await screen.findByPlaceholderText("Message Silver Pine…")).toBeDefined();
    await act(async () => { resolveFirstReveal({ consented: true, revealed: false }); await firstReveal; });
    expect(screen.queryByText(/your reveal choice is recorded/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reveal identity" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Reveal identity" }).textContent).toMatch(/requested/i));
    expect(revealCalls).toBe(2);
  });

  it("makes an unassociated hidden legacy thread read-only and terminal backend state disables its composer", async () => {
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/anonymous-introductions") return { introductions: [] };
      return base!(url, init);
    });
    const view = render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    expect((await screen.findByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.getByText(/legacy anonymous conversation is read-only/i)).toBeDefined();
    view.unmount();

    install(anonymousConversation({ status: "ENDED", anonymousExpiresAt: "2026-09-28T12:00:00.000Z" }));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    expect((await screen.findByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.getByText(/conversation has ended/i)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Reveal identity" })).toBeNull();
  });

  it("uses accessible confirmation dialogs instead of window.confirm for terminal actions", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockImplementation(() => { throw new Error("window.confirm must not be used"); });
    try {
      render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
      // Controls appear before the history request finishes. Wait for the
      // complete conversation so its pending updates do not outlive the test.
      await screen.findByText("A bounded anonymous note");
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "End conversation" })); });
      expect(screen.getByRole("dialog", { name: "End anonymous conversation?" })).toBeDefined();
      expect(confirmSpy).not.toHaveBeenCalled();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(mocks.request.mock.calls.some(([url]) => String(url).endsWith("/end"))).toBe(false);
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it("requires strict terminal responses and locks same-tick end submissions", async () => {
    let resolveEnd!: (value: unknown) => void;
    const end = new Promise((resolve) => { resolveEnd = resolve; });
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url.endsWith("/end") ? end : base!(url, init));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    fireEvent.click(await screen.findByRole("button", { name: "End conversation" }));
    const confirm = screen.getByRole("button", { name: "Confirm end conversation" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(mocks.request.mock.calls.filter(([url]) => String(url).endsWith("/end"))).toHaveLength(1);
    resolveEnd({ ended: false });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/unexpected response/i));
    expect((screen.getByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement).disabled).toBe(false);
  });

  it("keeps block confirmation accessible and ends only after a strict blocked response", async () => {
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url.endsWith("/block")
      ? Promise.resolve({ blocked: true })
      : base!(url, init));
    render(<MessagesWorkspace initialConversationId="anonymous-conversation" />);
    const trigger = await screen.findByRole("button", { name: "Block anonymous participant" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Block anonymous participant?" }).contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    const confirm = screen.getByRole("button", { name: "Confirm block participant" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.getByText(/participant is blocked/i)).toBeDefined());
    expect(mocks.request.mock.calls.filter(([url]) => String(url).endsWith("/block"))).toHaveLength(1);
    expect((screen.getByPlaceholderText("Message Amber Cedar…") as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.getByRole("link", { name: "Report anonymous conversation" })).toBeDefined();
  });

  it("shows a recoverable unavailable state for an unauthorized query ID", async () => {
    render(<MessagesWorkspace initialConversationId="not-authorized" />);
    expect(await screen.findByText("This conversation isn’t available.")).toBeDefined();
    expect(screen.getByText(/choose another conversation/i)).toBeDefined();
    expect(document.body.textContent).not.toContain("not-authorized");
  });
});
