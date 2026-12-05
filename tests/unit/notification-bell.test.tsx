// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pathname: "/home",
  request: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
}));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.pathname, useRouter: () => mocks.router }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
vi.mock("@/components/nexus/api-client", async (original) => ({
  ...await original<typeof import("@/components/nexus/api-client")>(),
  apiRequest: mocks.request,
}));

import { AppShell } from "@/components/nexus/app-shell";
import { NEXION_NOTIFICATIONS_CHANGED_EVENT } from "@/components/nexus/notification-events";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const viewer = { user: { planCode: "FREE", profile: { firstName: "Navigator", lastName: "Member" } } };
let visibility: DocumentVisibilityState;

async function flush() {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

describe("AppShell unread notification bell", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it("announces checking until the first strict count arrives", async () => {
    const pending = deferred<unknown>();
    mocks.request.mockImplementation((path: string) => path === "/api/me" ? Promise.resolve(viewer) : pending.promise);
    render(<AppShell><h1>Current page</h1></AppShell>);
    await flush();
    expect(within(screen.getByRole("banner")).getByRole("link", { name: "Notifications, checking unread count" })).toBeDefined();
    expect(document.querySelector(".notification-count-badge")).toBeNull();
    await act(async () => { pending.resolve({ notifications: [], unreadCount: 3 }); });
    expect(screen.getByRole("link", { name: "Notifications, 3 unread" })).toBeDefined();
  });

  it.each([
    { count: 0, label: "Notifications, 0 unread", visual: null },
    { count: 7, label: "Notifications, 7 unread", visual: "7" },
    { count: 99, label: "Notifications, 99 unread", visual: "99" },
    { count: 125, label: "Notifications, 125 unread", visual: "99+" },
  ])("renders count $count with its true accessible label", async ({ count, label, visual }) => {
    mocks.request.mockImplementation((path: string) => Promise.resolve(path === "/api/me" ? viewer : { notifications: [], unreadCount: count }));
    render(<AppShell><h1>Current page</h1></AppShell>);
    await flush();
    const link = screen.getByRole("link", { name: label });
    const badge = link.querySelector(".notification-count-badge");
    if (visual === null) expect(badge).toBeNull();
    else {
      expect(badge?.textContent).toBe(visual);
      expect(badge?.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("retains the last valid count through failed and malformed refreshes without blocking navigation", async () => {
    let notificationCall = 0;
    mocks.request.mockImplementation((path: string) => {
      if (path === "/api/me") return Promise.resolve(viewer);
      notificationCall += 1;
      if (notificationCall === 1) return Promise.resolve({ unreadCount: 4 });
      if (notificationCall === 2) return Promise.resolve({ unreadCount: "5" });
      return Promise.reject(new Error("offline"));
    });
    render(<AppShell><h1>Current page</h1></AppShell>);
    await flush();
    expect(screen.getByRole("link", { name: "Notifications, 4 unread" })).toBeDefined();
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByRole("link", { name: "Notifications, 4 unread" })).toBeDefined();
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByRole("link", { name: "Notifications, 4 unread" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "More navigation" }));
    expect(screen.getByRole("navigation", { name: "Secondary navigation" })).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("coalesces focus, visibility, and custom-event bursts into exactly one queued follow-up", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    let notificationCalls = 0;
    mocks.request.mockImplementation((path: string) => {
      if (path === "/api/me") return Promise.resolve(viewer);
      notificationCalls += 1;
      return notificationCalls === 1 ? first.promise : second.promise;
    });
    render(<AppShell><h1>Current page</h1></AppShell>);
    await flush();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event(NEXION_NOTIFICATIONS_CHANGED_EVENT));
      window.dispatchEvent(new Event("focus"));
    });
    expect(notificationCalls).toBe(1);
    await act(async () => { first.resolve({ unreadCount: 5 }); });
    expect(notificationCalls).toBe(2);
    expect(screen.getByRole("link", { name: "Notifications, 5 unread" })).toBeDefined();
    await act(async () => { second.resolve({ unreadCount: 6 }); });
    expect(notificationCalls).toBe(2);
    expect(screen.getByRole("link", { name: "Notifications, 6 unread" })).toBeDefined();
  });

  it("pauses its fallback poll while hidden and refreshes immediately on resume", async () => {
    let notificationCalls = 0;
    mocks.request.mockImplementation((path: string) => {
      if (path === "/api/me") return Promise.resolve(viewer);
      notificationCalls += 1;
      return Promise.resolve({ unreadCount: notificationCalls });
    });
    render(<AppShell><h1>Current page</h1></AppShell>);
    await flush();
    expect(notificationCalls).toBe(1);
    visibility = "hidden";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(90_000); });
    expect(notificationCalls).toBe(1);
    visibility = "visible";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(notificationCalls).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(notificationCalls).toBe(3);
  });

  it("aborts the active bell read and removes every refresh source on unmount", async () => {
    const pending = deferred<unknown>();
    let notificationCalls = 0;
    let signal: AbortSignal | undefined;
    mocks.request.mockImplementation((path: string, init?: RequestInit) => {
      if (path === "/api/me") return Promise.resolve(viewer);
      notificationCalls += 1;
      signal = init?.signal ?? undefined;
      return pending.promise;
    });
    const view = render(<AppShell><h1>Current page</h1></AppShell>);
    await flush();
    expect(signal?.aborted).toBe(false);
    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event(NEXION_NOTIFICATIONS_CHANGED_EVENT));
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(notificationCalls).toBe(1);
  });
});
