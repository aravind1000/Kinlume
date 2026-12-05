// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { MessagesWorkspace } from "@/components/nexus/messages-workspace";
import { EngagementStreamContext, type EngagementInvalidationType, type EngagementListener, type EngagementStreamValue } from "@/components/nexus/engagement-stream-context";

const conversations = ["One", "Two"].map((name, index) => ({
  id: `chat-${index + 1}`,
  kind: "DIRECT",
  participants: [
    { user: { id: "me", profile: { firstName: "My", lastName: "Account" } } },
    { user: { id: `peer-${index + 1}`, profile: { firstName: "Peer", lastName: name, avatarUrl: `/uploads/peer-${index + 1}.webp` } } },
  ],
}));

describe("accessible message workspace layout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/me") return { user: { id: "me" } };
      if (url === "/api/conversations") return { conversations };
      if (url === "/api/anonymous-introductions") return { introductions: [] };
      if (url.includes("/messages?")) return {
        messages: [{ id: `message-${url.includes("chat-2") ? "two" : "one"}`, body: url.includes("chat-2") ? "Second conversation" : "First conversation", senderId: "peer-1", createdAt: "2026-01-01T10:00:00Z", type: "TEXT" }],
        nextCursor: null,
      };
      return {};
    });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("starts in the mobile inbox while retaining an active desktop conversation", async () => {
    const view = render(<MessagesWorkspace />);
    await screen.findByText("First conversation");
    const workspace = view.container.querySelector(".messages-page");
    expect(workspace?.classList.contains("has-conversation")).toBe(true);
    expect(workspace?.classList.contains("thread-open")).toBe(false);
    expect(screen.getByRole("heading", { level: 2, name: "Messages" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /Peer One/ }));
    expect(workspace?.classList.contains("thread-open")).toBe(true);
  });

  it("opens explicit conversation links immediately", async () => {
    const view = render(<MessagesWorkspace initialConversationId="chat-2" />);
    await screen.findByText("Second conversation");
    expect(view.container.querySelector(".messages-page")?.classList.contains("thread-open")).toBe(true);
    expect((screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement).placeholder).toContain("Peer Two");
  });

  it("does not mark a hidden mobile thread as read until the user opens it", async () => {
    vi.stubGlobal("matchMedia", vi.fn((query: string): MediaQueryList => ({
      matches: query.includes("max-width") && query.includes("700px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    })));
    render(<MessagesWorkspace />);
    await screen.findByText("First conversation");
    expect(mocks.request.mock.calls.some(([url, init]) => String(url).endsWith("/read") && init?.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /Peer One/ }));
    await waitFor(() => expect(mocks.request.mock.calls.some(([url, init]) => url === "/api/conversations/chat-1/read" && init?.method === "POST")).toBe(true));
  });

  it("finishes reloading the unchanged active thread after a stream reset", async () => {
    const listeners = new Map<EngagementInvalidationType, EngagementListener>();
    const stream: EngagementStreamValue = {
      status: "live",
      fallbackActive: false,
      typingIndicators: [],
      onlineUserIds: new Set(),
      setConversationScope: vi.fn(),
      refreshPresence: vi.fn().mockResolvedValue(undefined),
      subscribe: (type, listener) => {
        listeners.set(type, listener);
        return () => { if (listeners.get(type) === listener) listeners.delete(type); };
      },
    };
    render(<EngagementStreamContext.Provider value={stream}><MessagesWorkspace initialConversationId="chat-1" /></EngagementStreamContext.Provider>);
    await screen.findByText("First conversation");
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "Keep this draft through reconnect" } });
    mocks.request.mockClear();
    await act(async () => { listeners.get("reset")?.({ type: "reset", id: "reconnected-stream" }); });
    await waitFor(() => expect(mocks.request.mock.calls.some(([url]) => url === "/api/me")).toBe(true));
    await waitFor(() => expect(screen.queryByText("Loading this conversation…")).toBeNull());
    expect(screen.getByText("First conversation")).toBeDefined();
    expect((screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement).value).toBe("Keep this draft through reconnect");
    expect(screen.getByRole("button", { name: "Send message" }).hasAttribute("disabled")).toBe(false);
  });

  it("returns to the inbox without sending or losing separate conversation drafts", async () => {
    const view = render(<MessagesWorkspace />);
    await screen.findByText("First conversation");
    fireEvent.click(screen.getByRole("button", { name: /Peer One/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "First unsent draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Back to conversations" }));
    expect(view.container.querySelector(".messages-page")?.classList.contains("thread-open")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /Peer Two/ }));
    await screen.findByText("Second conversation");
    expect((screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "Second unsent draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Back to conversations" }));
    fireEvent.click(screen.getByRole("button", { name: /Peer One/ }));
    await screen.findByText("First conversation");
    expect((screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement).value).toBe("First unsent draft");
    expect(mocks.request.mock.calls.some(([url, init]) => String(url).endsWith("/messages") && init?.method === "POST")).toBe(false);
  });

  it("unmounts closed details and returns keyboard focus after Escape", async () => {
    const view = render(<MessagesWorkspace />);
    await screen.findByText("First conversation");
    expect(view.container.querySelector(".conversation-details")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mute conversation" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "Conversation details" });
    trigger.focus();
    fireEvent.click(trigger);
    const close = screen.getByRole("button", { name: "Close details" });
    await waitFor(() => expect(document.activeElement).toBe(close));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(close, { key: "Escape" });
    await waitFor(() => expect(view.container.querySelector(".conversation-details")).toBeNull());
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("returns focus after closing details with its visible close button", async () => {
    render(<MessagesWorkspace />);
    await screen.findByText("First conversation");
    const trigger = screen.getByRole("button", { name: "Conversation details" });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Close details" }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(screen.queryByRole("button", { name: "Mute conversation" })).toBeNull();
  });

  it("labels and clears inbox search without changing the active draft", async () => {
    render(<MessagesWorkspace />);
    await screen.findByText("First conversation");
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "Keep this draft" } });
    const inboxSearch = screen.getByRole("textbox", { name: "Search conversations" }) as HTMLInputElement;
    fireEvent.change(inboxSearch, { target: { value: "No matching person" } });
    expect(screen.getByRole("status").textContent).toContain("No conversations match");
    expect(screen.queryByRole("button", { name: /Peer One/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear conversation search" }));
    expect(inboxSearch.value).toBe("");
    expect(screen.getByRole("button", { name: /Peer One/ })).toBeDefined();
    expect((screen.getByRole("textbox", { name: "Write a message" }) as HTMLTextAreaElement).value).toBe("Keep this draft");
  });

  it("exposes named message search and a visible Send label next to composition tools", async () => {
    const view = render(<MessagesWorkspace />);
    await screen.findByText("First conversation");
    fireEvent.click(screen.getByRole("button", { name: "Search this conversation" }));
    expect(screen.getByRole("textbox", { name: "Search this conversation" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Send message" }).textContent).toContain("Send");
    expect(view.container.querySelector(".composer-toolbar")?.contains(screen.getByRole("button", { name: "Insert emoji" }))).toBe(true);
    expect(view.container.querySelector(".composer-toolbar")?.contains(screen.getByRole("textbox", { name: "Write a message" }))).toBe(false);
  });

  it.each([true, false])("reveals the focused composer only in a short natural-flow viewport (%s)", async (shortScreen) => {
    vi.stubGlobal("matchMedia", vi.fn((query: string): MediaQueryList => ({
      matches: query === "(max-height: 480px)" && shortScreen,
      media: query,
      onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    })));
    render(<MessagesWorkspace />);
    await screen.findByText("First conversation");
    const input = screen.getByRole("textbox", { name: "Write a message" });
    const scroll = vi.fn();
    Object.defineProperty(input, "scrollIntoView", { configurable: true, value: scroll });
    expect(scroll).not.toHaveBeenCalled();
    fireEvent.focus(input);
    if (shortScreen) expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "nearest", inline: "nearest", behavior: "instant" });
    else expect(scroll).not.toHaveBeenCalled();
  });
});
