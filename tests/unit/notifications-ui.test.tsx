// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({
  default: ({ children, onClick, ...props }: React.ComponentProps<"a">) => (
    <a {...props} onClick={(event) => { event.preventDefault(); onClick?.(event); }}>{children}</a>
  ),
}));

import { NotificationsExperience, notificationDestination } from "@/components/nexus/notifications-experience";
import { NEXION_NOTIFICATIONS_CHANGED_EVENT } from "@/components/nexus/notification-events";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function notification(id: string, title: string) {
  return {
    id,
    type: "SYSTEM",
    title,
    body: `${title} body`,
    actionUrl: `/messages/${id}`,
    readAt: null,
    createdAt: "2026-09-29T10:00:00.000Z",
  };
}

async function renderNotifications(items = [notification("one", "First update")]) {
  mocks.request.mockResolvedValueOnce({ notifications: items, unreadCount: items.length });
  const view = render(<NotificationsExperience />);
  await screen.findByText(items[0]!.title);
  return view;
}

describe("notification mutation synchronization", () => {
  beforeEach(() => mocks.request.mockReset());
  afterEach(cleanup);

  it("locks a mark-one mutation synchronously and emits only after persistence succeeds", async () => {
    const pending = deferred<unknown>();
    await renderNotifications();
    mocks.request.mockReturnValue(pending.promise);
    const changed = vi.fn();
    window.addEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
    const row = screen.getByRole("link", { name: /First update/ });
    fireEvent.click(row);
    fireEvent.click(row);
    expect(mocks.request).toHaveBeenCalledTimes(2); // one GET plus one PATCH
    expect(mocks.request).toHaveBeenLastCalledWith("/api/notifications", { method: "PATCH", body: JSON.stringify({ ids: ["one"] }) });
    expect(changed).not.toHaveBeenCalled();
    await act(async () => { pending.resolve({ updated: 1 }); });
    expect(changed).toHaveBeenCalledOnce();
    window.removeEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
  });

  it("rolls back only the failed item and emits nothing on failure", async () => {
    await renderNotifications();
    mocks.request.mockRejectedValueOnce(new Error("offline"));
    const changed = vi.fn();
    window.addEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
    fireEvent.click(screen.getByRole("link", { name: /First update/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be marked as read");
    expect(screen.getByRole("button", { name: "Mark all read" }).hasAttribute("disabled")).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    window.removeEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
  });

  it("waits for pending item work before mark-all and lets the later success win", async () => {
    const item = deferred<unknown>();
    const all = deferred<unknown>();
    await renderNotifications([notification("one", "First update"), notification("two", "Second update")]);
    mocks.request.mockReturnValueOnce(item.promise).mockReturnValueOnce(all.promise);
    const changed = vi.fn();
    window.addEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
    fireEvent.click(screen.getByRole("link", { name: /First update/ }));
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    fireEvent.click(screen.getByRole("link", { name: /Second update/ }));
    expect(mocks.request).toHaveBeenCalledTimes(2); // GET + first item; mark-all is waiting and second item is blocked

    await act(async () => { item.reject(new Error("late item failure")); });
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(3));
    expect(mocks.request).toHaveBeenLastCalledWith("/api/notifications", { method: "PATCH", body: JSON.stringify({ all: true }) });
    expect(changed).not.toHaveBeenCalled();
    await act(async () => { all.resolve({ updated: 2 }); });
    expect(changed).toHaveBeenCalledOnce();
    expect(document.querySelectorAll('li[data-read="false"]')).toHaveLength(0);
    window.removeEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
  });

  it("preserves settled item state and emits no extra event when mark-all fails", async () => {
    const item = deferred<unknown>();
    await renderNotifications([notification("one", "First update"), notification("two", "Second update")]);
    mocks.request
      .mockReturnValueOnce(item.promise)
      .mockRejectedValueOnce(new Error("mark all failed"));
    const changed = vi.fn();
    window.addEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
    fireEvent.click(screen.getByRole("link", { name: /First update/ }));
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    await act(async () => { item.resolve({ updated: 1 }); });
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Notifications could not be updated.");
    expect(changed).toHaveBeenCalledOnce(); // successful item only
    expect(screen.getByRole("button", { name: "Mark all read" }).hasAttribute("disabled")).toBe(false);
    window.removeEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
  });

  it("keeps a user mutation alive across unmount and still informs the shell", async () => {
    const pending = deferred<unknown>();
    const view = await renderNotifications();
    mocks.request.mockReturnValue(pending.promise);
    const changed = vi.fn();
    window.addEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
    fireEvent.click(screen.getByRole("link", { name: /First update/ }));
    view.unmount();
    await act(async () => { pending.resolve({ updated: 1 }); });
    expect(changed).toHaveBeenCalledOnce();
    window.removeEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
  });

  it("restores mounted mutation handling after the StrictMode effect probe", async () => {
    mocks.request.mockResolvedValue({ notifications: [notification("one", "First update")], unreadCount: 1 });
    render(<React.StrictMode><NotificationsExperience /></React.StrictMode>);
    await screen.findByText("First update");
    mocks.request.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("link", { name: /First update/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be marked as read");
  });

  it("can mark a notification without a destination read and then unread", async () => {
    mocks.request.mockResolvedValueOnce({ notifications: [{ ...notification("one", "Account update"), actionUrl: null }], unreadCount: 1 });
    render(<NotificationsExperience />);
    await screen.findByText("Account update");
    expect(screen.queryByRole("link", { name: /Account update/ })).toBeNull();
    mocks.request.mockResolvedValue({ updated: 1 });
    fireEvent.click(screen.getByRole("button", { name: /Mark “Account update” as read/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Mark “Account update” as unread/ }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: /Mark “Account update” as unread/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Mark “Account update” as read/ }).hasAttribute("disabled")).toBe(false));
    expect(mocks.request).toHaveBeenLastCalledWith("/api/notifications", { method: "PATCH", body: JSON.stringify({ ids: ["one"], read: false }) });
    expect(screen.getByRole("button", { name: "Unread 1" })).toBeTruthy();
  });

  it("does not confirm a malformed mutation response or emit a badge refresh", async () => {
    await renderNotifications();
    mocks.request.mockResolvedValueOnce({ ok: true });
    const changed = vi.fn();
    window.addEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
    fireEvent.click(screen.getByRole("button", { name: /First update.*as read/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be marked as read");
    expect(document.querySelectorAll('li[data-read="false"]')).toHaveLength(1);
    expect(changed).not.toHaveBeenCalled();
    window.removeEventListener(NEXION_NOTIFICATIONS_CHANGED_EVENT, changed);
  });

  it("keeps filter and refresh reads from racing a pending write", async () => {
    const pending = deferred<unknown>();
    await renderNotifications();
    mocks.request.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: /First update.*as read/ }));
    expect(screen.getByRole("combobox", { name: "Notification category" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /Unread 0/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Refresh notifications" }).hasAttribute("disabled")).toBe(true);
    await act(async () => pending.resolve({ updated: 1 }));
    expect(screen.getByRole("combobox", { name: "Notification category" }).hasAttribute("disabled")).toBe(false);
  });

  it("allows mark-all to settle after the last unread item is optimistically marked", async () => {
    const pending = deferred<unknown>();
    await renderNotifications();
    mocks.request.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ updated: 0 });
    fireEvent.click(screen.getByRole("button", { name: /First update.*as read/ }));
    expect(screen.getByRole("button", { name: "Mark all read" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    expect(mocks.request).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve({ updated: 1 }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("button", { name: "Unread 0" })).toBeTruthy();
  });

  it("offers resynchronization instead of claiming a verified count when no row changed", async () => {
    await renderNotifications();
    mocks.request.mockResolvedValueOnce({ updated: 0 });
    fireEvent.click(screen.getByRole("button", { name: /First update.*as read/ }));
    await screen.findByText("Updates available");
    expect(screen.getByRole("button", { name: "Unread" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh inbox" }).hasAttribute("disabled")).toBe(false);
  });
});

describe("notification inbox loading and filters", () => {
  beforeEach(() => mocks.request.mockReset());
  afterEach(cleanup);

  it("uses server-side read and category filters while showing the global unread count", async () => {
    await renderNotifications();
    mocks.request.mockResolvedValueOnce({ notifications: [notification("two", "Unread invitation")], unreadCount: 8, nextCursor: null });
    fireEvent.click(screen.getByRole("button", { name: "Unread 1" }));
    await screen.findByText("Unread invitation");
    expect(mocks.request).toHaveBeenLastCalledWith("/api/notifications?limit=30&read=unread&category=all", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    mocks.request.mockResolvedValueOnce({ notifications: [], unreadCount: 8, nextCursor: null });
    fireEvent.change(screen.getByRole("combobox", { name: "Notification category" }), { target: { value: "events" } });
    await screen.findByText("You’re all caught up.");
    expect(mocks.request).toHaveBeenLastCalledWith("/api/notifications?limit=30&read=unread&category=events", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.getByRole("button", { name: "Unread 8" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mark all read" }).hasAttribute("disabled")).toBe(false);
    mocks.request.mockResolvedValueOnce({ updated: 8 });
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Unread 0" })).toBeTruthy());
    expect(mocks.request).toHaveBeenLastCalledWith("/api/notifications", { method: "PATCH", body: JSON.stringify({ all: true }) });
  });

  it("clears both filters when returning to all notifications", async () => {
    await renderNotifications();
    mocks.request.mockResolvedValue({ notifications: [], unreadCount: 0, nextCursor: null });
    fireEvent.change(screen.getByRole("combobox", { name: "Notification category" }), { target: { value: "connections" } });
    await screen.findByText("No updates in this category.");
    fireEvent.click(screen.getByRole("button", { name: "Show all notifications" }));
    await screen.findByText("Nothing needs your attention.");
    expect(mocks.request).toHaveBeenLastCalledWith("/api/notifications?limit=30&read=all&category=all", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.getByRole("combobox", { name: "Notification category" })).toHaveProperty("value", "all");
  });

  it("aborts and ignores a stale response after changing categories", async () => {
    const earlier = deferred<unknown>();
    mocks.request.mockReturnValueOnce(earlier.promise);
    render(<NotificationsExperience />);
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
    const earlierSignal = (mocks.request.mock.calls[0]![1] as RequestInit).signal!;
    mocks.request.mockResolvedValueOnce({ notifications: [notification("two", "Event reminder")], unreadCount: 2 });
    fireEvent.change(screen.getByRole("combobox", { name: "Notification category" }), { target: { value: "events" } });
    await screen.findByText("Event reminder");
    expect(earlierSignal.aborted).toBe(true);
    await act(async () => earlier.resolve({ notifications: [notification("one", "Stale message")], unreadCount: 99 }));
    expect(screen.queryByText("Stale message")).toBeNull();
    expect(screen.getByRole("button", { name: "Unread 2" })).toBeTruthy();
  });

  it("appends pages without replacing earlier records or repeating overlapping rows", async () => {
    mocks.request.mockResolvedValueOnce({ notifications: [notification("one", "First update")], unreadCount: 3, nextCursor: "page-two" });
    render(<NotificationsExperience />);
    await screen.findByText("First update");
    mocks.request.mockResolvedValueOnce({ notifications: [notification("one", "First update"), notification("two", "Second update")], unreadCount: 3, nextCursor: null });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("Second update");
    expect(screen.getAllByText("First update")).toHaveLength(1);
    expect(mocks.request).toHaveBeenLastCalledWith("/api/notifications?limit=30&read=all&category=all&cursor=page-two", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.getByText("2 notifications shown")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("preserves the loaded list when another page fails and offers a real retry", async () => {
    mocks.request.mockResolvedValueOnce({ notifications: [notification("one", "First update")], unreadCount: 2, nextCursor: "page-two" });
    render(<NotificationsExperience />);
    await screen.findByText("First update");
    mocks.request.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByRole("alert");
    expect(screen.getByText("First update")).toBeTruthy();
    mocks.request.mockResolvedValueOnce({ notifications: [notification("two", "Second update")], unreadCount: 2, nextCursor: null });
    fireEvent.click(screen.getByRole("button", { name: "Try loading more" }));
    await screen.findByText("Second update");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("rejects a repeated next-page cursor instead of creating an endless load-more loop", async () => {
    mocks.request.mockResolvedValueOnce({ notifications: [notification("one", "First update")], unreadCount: 2, nextCursor: "page-two" });
    render(<NotificationsExperience />);
    await screen.findByText("First update");
    mocks.request.mockResolvedValueOnce({ notifications: [notification("two", "Invalid page")], unreadCount: 2, nextCursor: "page-two" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByRole("alert");
    expect(screen.queryByText("Invalid page")).toBeNull();
    expect(screen.getByText("First update")).toBeTruthy();
  });

  it.each([
    null,
    { notifications: "bad", unreadCount: 0 },
    { notifications: [notification("one", "Bad count")], unreadCount: -1 },
    { notifications: [{ ...notification("one", "Bad date"), createdAt: "not a date" }], unreadCount: 1 },
    { notifications: [notification("one", "Duplicate"), notification("one", "Duplicate")], unreadCount: 2 },
  ])("rejects malformed list payloads without silently claiming an empty inbox (%#)", async (payload) => {
    mocks.request.mockResolvedValueOnce(payload);
    render(<NotificationsExperience />);
    await screen.findByText("Notifications are unavailable.");
    expect(screen.queryByText("Nothing needs your attention.")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("removes a read item from Unread only after persistence succeeds", async () => {
    await renderNotifications();
    mocks.request.mockResolvedValueOnce({ notifications: [notification("one", "First update")], unreadCount: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Unread 1" }));
    await screen.findByRole("heading", { name: "Unread notifications" });
    await screen.findByText("First update");
    const pending = deferred<unknown>();
    mocks.request.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: /First update.*as read/ }));
    expect(screen.getByText("First update")).toBeTruthy();
    await act(async () => pending.resolve({ updated: 1 }));
    expect(screen.queryByText("First update")).toBeNull();
    expect(screen.getByText("You’re all caught up.")).toBeTruthy();
  });

  it("reloads the first page on refresh and links to the actual email preference section", async () => {
    await renderNotifications();
    mocks.request.mockResolvedValueOnce({ notifications: [notification("two", "Refreshed update")], unreadCount: 5, nextCursor: null });
    fireEvent.click(screen.getByRole("button", { name: "Refresh notifications" }));
    await screen.findByText("Refreshed update");
    expect(screen.queryByText("First update")).toBeNull();
    expect(screen.getByRole("link", { name: "Email preferences" }).getAttribute("href")).toBe("/settings?tab=notifications#notifications");
  });

  it("offers nonintrusive refresh for external events without looping on its own mutation event", async () => {
    await renderNotifications();
    mocks.request.mockResolvedValueOnce({ updated: 1 });
    fireEvent.click(screen.getByRole("button", { name: /First update.*as read/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /First update.*as unread/ }).hasAttribute("disabled")).toBe(false));
    expect(screen.queryByText("Updates available")).toBeNull();
    act(() => window.dispatchEvent(new Event(NEXION_NOTIFICATIONS_CHANGED_EVENT)));
    expect(screen.getByText("Updates available")).toBeTruthy();
    expect(mocks.request).toHaveBeenCalledTimes(2);
    mocks.request.mockResolvedValueOnce({ notifications: [notification("two", "New live update")], unreadCount: 1, nextCursor: null });
    fireEvent.click(screen.getByRole("button", { name: "Refresh inbox" }));
    await screen.findByText("New live update");
    expect(screen.queryByText("Updates available")).toBeNull();
  });

  it("clears the unread-page cursor after marking all unread pages read", async () => {
    await renderNotifications();
    mocks.request.mockResolvedValueOnce({ notifications: [notification("one", "First update")], unreadCount: 40, nextCursor: "older-unread" });
    fireEvent.click(screen.getByRole("button", { name: "Unread 1" }));
    await screen.findByRole("button", { name: "Load more" });
    mocks.request.mockResolvedValueOnce({ updated: 40 });
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    await screen.findByText("You’re all caught up.");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });
});

describe("notification navigation safety", () => {
  it.each([
    ["/matches/today", "/matches"],
    ["/matches/today?source=daily#intro", "/matches?source=daily#intro"],
    ["/messages?conversationId=one", "/messages?conversationId=one"],
    ["https://external.example/path", undefined],
    ["//external.example/path", undefined],
    ["/\\external.example/path", undefined],
    ["/%5cexternal.example/path", undefined],
    ["/%2fexternal.example/path", undefined],
    ["/\n/external.example/path", undefined],
    ["/path%0a", undefined],
    ["javascript:alert(1)", undefined],
    [null, undefined],
  ])("handles %s safely", (input, expected) => {
    expect(notificationDestination(input)).toBe(expected);
  });
});
