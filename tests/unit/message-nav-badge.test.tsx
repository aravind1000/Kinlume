// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ request: vi.fn(), router: { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() } }));
vi.mock("next/navigation", () => ({ usePathname: () => "/home", useRouter: () => mocks.router }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("@/components/nexus/use-engagement-stream", () => ({ EngagementStreamProvider: ({ children }: { children: React.ReactNode }) => children, clearEngagementStreamSession: vi.fn() }));
vi.mock("@/components/nexus/message-alerts", () => ({ MessageAlerts: () => null }));
import { AppShell } from "@/components/nexus/app-shell";
import { NEXION_MESSAGES_CHANGED_EVENT } from "@/components/nexus/notification-events";
let count: number;
beforeEach(() => { count = 3; vi.resetAllMocks(); mocks.request.mockImplementation((path: string) => Promise.resolve(path === "/api/me" ? { user: { id: "viewer", profile: { firstName: "Alex" } } } : path === "/api/conversations/unread-count" ? { unreadConversationCount: count } : { unreadCount: 0 })); });
afterEach(cleanup);
describe("independent message navigation badge", () => {
  it("renders numbered desktop and mobile badges without adding to the notification bell", async () => {
    render(<AppShell><h1>Home</h1></AppShell>);
    await waitFor(() => expect(screen.getAllByRole("link", { name: "Messages, 3 unread conversations" })).toHaveLength(2));
    expect(screen.getByRole("link", { name: "Notifications, 0 unread" })).toBeDefined();
    for (const link of screen.getAllByRole("link", { name: "Messages, 3 unread conversations" })) expect(link.querySelector("small")?.textContent).toBe("3");
    count = 1;
    await act(async () => { window.dispatchEvent(new Event(NEXION_MESSAGES_CHANGED_EVENT)); });
    expect(screen.getAllByRole("link", { name: "Messages, 1 unread conversations" })).toHaveLength(2);
    count = 0;
    await act(async () => { window.dispatchEvent(new Event(NEXION_MESSAGES_CHANGED_EVENT)); });
    for (const link of screen.getAllByRole("link", { name: "Messages, 0 unread conversations" })) expect(link.querySelector("small")).toBeNull();
  });
  it("caps visual counts but preserves full accessible count", async () => {
    count = 125;
    render(<AppShell><h1>Home</h1></AppShell>);
    await waitFor(() => expect(screen.getAllByRole("link", { name: "Messages, 125 unread conversations" })).toHaveLength(2));
    for (const link of screen.getAllByRole("link", { name: "Messages, 125 unread conversations" })) expect(link.querySelector("small")?.textContent).toBe("99+");
  });
});
