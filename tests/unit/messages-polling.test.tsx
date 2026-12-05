// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));

import { MessagesWorkspace } from "@/components/nexus/messages-workspace";
import { EngagementStreamContext, type EngagementInvalidationType, type EngagementListener, type EngagementStreamValue } from "@/components/nexus/engagement-stream-context";

function streamValue(listeners: Map<EngagementInvalidationType, EngagementListener>): EngagementStreamValue {
  return {
    status: "live",
    fallbackActive: false,
    typingIndicators: [],
    onlineUserIds: new Set(),
    setConversationScope: vi.fn(),
    refreshPresence: vi.fn().mockResolvedValue(undefined),
    subscribe: (type, next) => { listeners.set(type, next); return () => { if (listeners.get(type) === next) listeners.delete(type); }; },
  };
}

describe("message synchronization", () => {
  let messageBodies: string[];
  let muted: boolean;
  beforeEach(() => {
    vi.clearAllMocks();
    messageBodies = ["Original message"];
    muted = false;
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/me") return { user: { id: "me" } };
      if (url === "/api/conversations") return { conversations: [{ id: "chat-one", kind: "DIRECT", muted, participants: [{ user: { id: "me", profile: { firstName: "My", lastName: "Account" } } }, { user: { id: "peer", profile: { firstName: "Peer", lastName: "Member" } } }] }] };
      if (url.endsWith("/mute")) { muted = init?.method !== "DELETE"; return { mute: { muted, mutedUntil: null } }; }
      if (url.includes("/messages?")) return { messages: messageBodies.map((body, index) => ({ id: `message-${index}`, body, senderId: "peer", createdAt: "2026-01-01T10:00:00Z" })) };
      return {};
    });
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("receives new messages without a reload and preserves the unsent draft", async () => {
    render(<MessagesWorkspace />);
    await waitFor(() => expect(screen.getByText("Original message")).toBeTruthy());
    const composer = screen.getByPlaceholderText("Message Peer Member…") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "My unsent reply" } });
    messageBodies.push("New incoming message");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.getByText("New incoming message")).toBeTruthy());
    expect(composer.value).toBe("My unsent reply");
  });

  it("sends JSON watermark reads and preserves a queued visible-ID receipt if the watermark fails", async () => {
    let failWatermark!: (reason: unknown) => void;
    const watermark = new Promise<unknown>((_resolve, reject) => { failWatermark = reject; });
    const original = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (url.endsWith("/read") && init?.body === "{}") return watermark;
      return original(url, init);
    });
    const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const height = this.classList.contains("message-stream") ? 300 : 40;
      return { top: 20, bottom: 20 + height, left: 0, right: 300, width: 300, height, x: 0, y: 20, toJSON: () => ({}) };
    });
    try {
      render(<MessagesWorkspace />);
      await screen.findByText("Original message");
      await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-one/read", expect.objectContaining({ method: "POST", body: "{}" })));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      await act(async () => failWatermark(new Error("Temporary watermark failure")));
      await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-one/read", expect.objectContaining({ method: "POST", body: JSON.stringify({ messageIds: ["message-0"] }) })));
    } finally { geometry.mockRestore(); }
  });

  it("does not overlap refreshes and aborts an active refresh on unmount", async () => {
    vi.useFakeTimers();
    const view = render(<MessagesWorkspace />);
    // Flush the effect installing polling listeners before replacing requests
    // with unresolved promises. Rendered message text can appear first.
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("Original message")).toBeTruthy();
    mocks.request.mockClear();
    mocks.request.mockImplementation(() => new Promise(() => undefined));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    const calls = mocks.request.mock.calls.filter(([url, init]) => url === "/api/conversations" && init?.signal);
    expect(calls).toHaveLength(1);
    const signal = calls[0]![1].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
  });

  it("reloads current history after a delayed reset inbox response and preserves its draft", async () => {
    const listeners = new Map<EngagementInvalidationType, EngagementListener>();
    render(<EngagementStreamContext.Provider value={streamValue(listeners)}><MessagesWorkspace /></EngagementStreamContext.Provider>);
    await screen.findByText("Original message");
    const composer = screen.getByPlaceholderText(/Message Peer Member/) as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "Keep this reply through reconnect" } });
    const normalRequest = mocks.request.getMockImplementation()!;
    let inboxReads = 0;
    let finishInbox!: (value: unknown) => void;
    const pendingInbox = new Promise<unknown>((resolve) => { finishInbox = resolve; });
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      // The invalidation poll starts immediately; the explicit inbox reload
      // waits for /api/me first. Delay that second inbox result until after
      // the first history refresh has settled.
      if (url === "/api/conversations" && ++inboxReads === 2) return pendingInbox;
      return normalRequest(url, init);
    });
    await act(async () => { listeners.get("reset")?.({ type: "reset", id: "delayed-reset" }); });
    await waitFor(() => expect(inboxReads).toBe(2));
    expect(screen.getByText("Original message")).toBeDefined();
    messageBodies.push("Persisted while the inbox was reloading");
    await act(async () => { finishInbox(await normalRequest("/api/conversations")); });
    await screen.findByText("Persisted while the inbox was reloading");
    expect(screen.queryByText("Loading this conversation…")).toBeNull();
    expect(composer.value).toBe("Keep this reply through reconnect");
    expect(screen.getByRole("button", { name: "Send message" }).hasAttribute("disabled")).toBe(false);
  });

  it("refreshes automatically after five seconds without a focus event", async () => {
    vi.useFakeTimers();
    render(<MessagesWorkspace />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("Original message")).toBeTruthy();
    messageBodies.push("Automatically received message");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByText("Automatically received message")).toBeTruthy();
  });

  it("disables five-second polling while the stream is healthy and refreshes from an invalidation", async () => {
    vi.useFakeTimers();
    const listeners = new Map<EngagementInvalidationType, EngagementListener>();
    render(<EngagementStreamContext.Provider value={streamValue(listeners)}><MessagesWorkspace /></EngagementStreamContext.Provider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("Original message")).toBeTruthy();
    mocks.request.mockClear();
    messageBodies.push("Stream-delivered message");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(mocks.request).not.toHaveBeenCalled();
    await act(async () => { listeners.get("conversation.changed")?.({ type: "conversation.changed", id: "event-1" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-one/messages?limit=60", expect.anything());
    expect(screen.getByText("Stream-delivered message")).toBeTruthy();
  });

  it("announces privacy-filtered presence and typing from the active stream", async () => {
    const listeners = new Map<EngagementInvalidationType, EngagementListener>();
    const value = {
      ...streamValue(listeners),
      typingIndicators: ["Peer Member"],
      onlineUserIds: new Set(["peer"]),
    } satisfies EngagementStreamValue;
    render(<EngagementStreamContext.Provider value={value}><MessagesWorkspace /></EngagementStreamContext.Provider>);
    await waitFor(() => expect(screen.getByText("Original message")).toBeTruthy());
    expect(screen.getByText("Online now")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Peer Member is typing");
  });

  it("loads a persisted mute and lets the member unmute and mute again across reload", async () => {
    muted = true;
    const view = render(<MessagesWorkspace />);
    await waitFor(() => expect(screen.getByText("Original message")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unmute conversation" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-one/mute", { method: "DELETE" }));
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Mute conversation" })).toBeTruthy());
    fireEvent.click(screen.getByRole("menuitem", { name: "Mute conversation" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/conversations/chat-one/mute", { method: "POST", body: JSON.stringify({ mutedUntil: null }) }));
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Unmute conversation" })).toBeTruthy());
    view.unmount();
    render(<MessagesWorkspace />);
    await waitFor(() => expect(screen.getByText("Original message")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    expect(screen.getByRole("menuitem", { name: "Unmute conversation" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Mute conversation" })).toBeNull();
  });

  it("does not claim a preference change when the server rejects it", async () => {
    render(<MessagesWorkspace />);
    await waitFor(() => expect(screen.getByText("Original message")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    mocks.request.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Mute conversation" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("notification preference could not be changed"));
    fireEvent.click(screen.getByRole("button", { name: "More conversation actions" }));
    expect(screen.getByRole("menuitem", { name: "Mute conversation" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Unmute conversation" })).toBeNull();
  });
});
