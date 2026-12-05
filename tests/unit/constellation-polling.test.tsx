// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const mock = vi.hoisted(() => ({ request: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mock.push }) }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mock.request }));
import { NexusApiError } from "@/components/nexus/api-client";
import { ConstellationDetail } from "@/components/nexus/constellation-collaboration";
import { EngagementStreamContext, type EngagementInvalidationType, type EngagementListener, type EngagementStreamValue } from "@/components/nexus/engagement-stream-context";

const messagePath = "/api/constellations/team1/messages?limit=80";
const message = (id: string, body: string) => ({ id, body, createdAt: "2026-09-10T12:00:00Z", sender: { profile: { firstName: "Peer", lastName: "Member" } } });
let remoteMessages: ReturnType<typeof message>[];
let visibility: DocumentVisibilityState;

function baseline(path: string) {
  if (path === "/api/me") return { user: { id: "me" } };
  if (path === "/api/constellations") return { constellations: [{ id: "team1", creatorId: "me", objective: "Build a launch plan", sharedNotes: "Saved team notes", members: [], tasks: [] }] };
  if (path === messagePath) return { messages: remoteMessages };
  return {};
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  remoteMessages = [message("original", "Original group message")];
  mock.request.mockImplementation(async (path: string) => baseline(path));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

async function finishInitialLoad() {
  // Flush the initial request chain and the effect installing focus listeners
  // before dispatching focus. Finding rendered text alone can finish earlier.
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByText("Original group message")).toBeTruthy();
}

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

describe("constellation group discussion refresh", () => {
  it("receives new messages on focus without changing message, note, or task drafts", async () => {
    render(<ConstellationDetail constellationId="team1" />);
    await finishInitialLoad();
    const draft = screen.getByPlaceholderText("Share useful context with the group…") as HTMLTextAreaElement;
    const notes = screen.getByPlaceholderText("Decisions, links, and working context…") as HTMLTextAreaElement;
    const task = screen.getByPlaceholderText("Add a concrete next step") as HTMLInputElement;
    fireEvent.change(draft, { target: { value: "My unfinished group reply" } });
    fireEvent.change(notes, { target: { value: "My unsaved shared notes" } });
    fireEvent.change(task, { target: { value: "Draft next step" } });
    remoteMessages.push(message("new", "New message from the group"));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByText("New message from the group")).toBeTruthy();
    expect(draft.value).toBe("My unfinished group reply");
    expect(notes.value).toBe("My unsaved shared notes");
    expect(task.value).toBe("Draft next step");
  });

  it("refreshes every five seconds, pauses while hidden, and catches up when visible", async () => {
    render(<ConstellationDetail constellationId="team1" />);
    await finishInitialLoad();
    remoteMessages.push(message("automatic", "Automatically received group message"));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByText("Automatically received group message")).toBeTruthy();
    visibility = "hidden";
    const before = mock.request.mock.calls.length;
    remoteMessages.push(message("hidden", "Message sent while tab was hidden"));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(mock.request.mock.calls.length).toBe(before);
    visibility = "visible";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(screen.getByText("Message sent while tab was hidden")).toBeTruthy();
  });

  it("polls only in fallback and refreshes a healthy stream from constellation invalidations", async () => {
    const listeners = new Map<EngagementInvalidationType, EngagementListener>();
    render(<EngagementStreamContext.Provider value={streamValue(listeners)}><ConstellationDetail constellationId="team1" /></EngagementStreamContext.Provider>);
    await finishInitialLoad();
    mock.request.mockClear();
    remoteMessages.push(message("streamed", "Streamed group message"));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(mock.request).not.toHaveBeenCalled();
    await act(async () => { listeners.get("constellation.changed")?.({ type: "constellation.changed", id: "event-2" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mock.request).toHaveBeenCalledWith(messagePath, expect.anything());
    expect(screen.getByText("Streamed group message")).toBeTruthy();
  });

  it("never overlaps refreshes and aborts an active request on unmount", async () => {
    const view = render(<ConstellationDetail constellationId="team1" />);
    await finishInitialLoad();
    mock.request.mockClear();
    mock.request.mockImplementation(() => new Promise(() => undefined));
    await act(async () => { window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
    expect(mock.request).toHaveBeenCalledTimes(1);
    const signal = mock.request.mock.calls[0]![1].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
  });

  it("does not let an older refresh erase a freshly sent post", async () => {
    render(<ConstellationDetail constellationId="team1" />);
    await finishInitialLoad();
    let finishRefresh!: (payload: unknown) => void;
    const pendingRefresh = new Promise<unknown>((resolve) => { finishRefresh = resolve; });
    mock.request.mockClear();
    mock.request.mockImplementation((path: string, options?: RequestInit) => {
      if (options?.method === "POST") return Promise.resolve({ message: message("sent", "Just sent by me") });
      if (path === messagePath) return pendingRefresh;
      return Promise.resolve(baseline(path));
    });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(mock.request).toHaveBeenCalledExactlyOnceWith(messagePath, expect.objectContaining({ signal: expect.anything() }));
    fireEvent.change(screen.getByPlaceholderText("Share useful context with the group…"), { target: { value: "Just sent by me" } });
    fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("Just sent by me")).toBeTruthy();
    await act(async () => { finishRefresh({ messages: [message("original", "Original group message")] }); });
    expect(screen.getByText("Just sent by me")).toBeTruthy();
  });

  it("preserves a new draft typed while the previous post is sending", async () => {
    render(<ConstellationDetail constellationId="team1" />);
    await finishInitialLoad();
    let finishSend!: (payload: unknown) => void;
    mock.request.mockImplementation((path: string, options?: RequestInit) => options?.method === "POST" ? new Promise((resolve) => { finishSend = resolve; }) : Promise.resolve(baseline(path)));
    const composer = screen.getByPlaceholderText("Share useful context with the group…") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "First message" } });
    fireEvent.click(screen.getByRole("button", { name: /^Send$/ }));
    fireEvent.change(composer, { target: { value: "My next unsent message" } });
    await act(async () => { finishSend({ message: message("sent", "First message") }); });
    expect(composer.value).toBe("My next unsent message");
    expect(screen.getByText("First message")).toBeTruthy();
  });

  it("retains the discussion during transient failures and clears the warning after recovery", async () => {
    render(<ConstellationDetail constellationId="team1" />);
    await finishInitialLoad();
    mock.request.mockRejectedValueOnce(new Error("temporary offline state"));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByRole("alert").textContent).toContain("retry automatically");
    expect(screen.getByText("Original group message")).toBeTruthy();
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stops refreshing and hides shared discussion when access is revoked", async () => {
    render(<ConstellationDetail constellationId="team1" />);
    await finishInitialLoad();
    mock.request.mockRejectedValueOnce(new NexusApiError("Membership removed", 403));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.queryByText("Original group message")).toBeNull();
    expect(screen.queryByPlaceholderText("Share useful context with the group…")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("no longer available");
    const calls = mock.request.mock.calls.length;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(mock.request.mock.calls.length).toBe(calls);
  });

  it("aborts the initial load when the component unmounts", async () => {
    mock.request.mockImplementation(() => new Promise(() => undefined));
    const view = render(<ConstellationDetail constellationId="team1" />);
    const signal = mock.request.mock.calls[0]![1].signal as AbortSignal;
    view.unmount();
    expect(signal.aborted).toBe(true);
  });
});
