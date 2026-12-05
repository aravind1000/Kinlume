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
import { AnonymousRequestsPanel } from "@/components/nexus/anonymous-requests-panel";
import type { AnonymousIntroductionSummary } from "@/components/nexus/types";

const received: AnonymousIntroductionSummary & { peerId: string; matchId: string; name: string } = {
  id: "intro-received", status: "PENDING", relationshipType: "MENTORSHIP", sharedContext: "Discuss a responsible launch plan.",
  durationMinutes: 10, requestExpiresAt: "2026-10-01T12:00:00.000Z", direction: "RECEIVED",
  peerId: "hidden-peer-id", matchId: "hidden-match-id", name: "Hidden Person",
};

function install(introductions: unknown[] = [received]) {
  mocks.request.mockImplementation(async (url: string) => {
    if (url === "/api/me") return { user: { id: "viewer" } };
    if (url === "/api/conversations") return { conversations: [] };
    if (url === "/api/anonymous-introductions") return { introductions };
    return {};
  });
}

describe("anonymous request inbox", () => {
  beforeEach(() => { vi.clearAllMocks(); install(); });
  afterEach(cleanup);

  it("renders a redacted received request and opens report without a peer identifier", async () => {
    const { container } = render(<MessagesWorkspace initialAnonymousIntroductionId="intro-received" />);
    expect(await screen.findByText("Discuss a responsible launch plan.")).toBeDefined();
    expect(screen.getByText("Mentorship")).toBeDefined();
    expect(screen.getByText(/10 minute/i)).toBeDefined();
    expect(screen.getByText(/request expires/i)).toBeDefined();
    expect(screen.getByRole("button", { name: "Accept anonymous request" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Decline anonymous request" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Block anonymous request" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Report anonymous request" }).getAttribute("href")).toBe("/report?anonymousIntroduction=intro-received");
    expect(document.body.textContent).not.toMatch(/Hidden Person|hidden-peer-id|hidden-match-id/);
    expect(container.querySelector(".messages-page.request-view .message-workspace-tabs")).not.toBeNull();
    expect(container.querySelector(".anonymous-requests-panel .anonymous-request-card")).not.toBeNull();
    expect(screen.getByRole("group", { name: "Messages views" })).toBeDefined();
    expect(screen.getByRole("button", { name: /Anonymous requests/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("accepts once and navigates only after a strict accepted response with a conversation ID", async () => {
    let resolveAccept!: (value: unknown) => void;
    const pending = new Promise((resolve) => { resolveAccept = resolve; });
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url.endsWith("/accept") ? pending : base!(url, init));
    render(<MessagesWorkspace initialAnonymousIntroductionId="intro-received" />);
    const accept = await screen.findByRole("button", { name: "Accept anonymous request" });
    fireEvent.click(accept);
    fireEvent.click(accept);
    expect(mocks.request.mock.calls.filter(([url]) => String(url).endsWith("/accept"))).toHaveLength(1);
    resolveAccept({ introduction: { id: "intro-received", status: "ACCEPTED", conversationId: "conversation-1" } });
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith("/messages?conversation=conversation-1"));
  });

  it("keeps a request actionable after malformed accept or failed decline responses", async () => {
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (url.endsWith("/accept")) return Promise.resolve({ introduction: { id: "intro-received", status: "ACCEPTED" } });
      if (url.endsWith("/decline")) return Promise.reject(new Error("offline"));
      return base!(url, init);
    });
    render(<MessagesWorkspace initialAnonymousIntroductionId="intro-received" />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept anonymous request" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/unexpected response/i));
    expect(mocks.router.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Decline anonymous request" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/could not be declined/i));
    expect(screen.getByText("Discuss a responsible launch plan.")).toBeDefined();
  });

  it("uses an accessible confirmation before blocking and shows neutral sent states", async () => {
    install([received, {
      id: "intro-sent", status: "ACCEPTED", relationshipType: "COLLABORATION", sharedContext: "Explore a public research topic.",
      durationMinutes: 5, requestExpiresAt: "2026-10-01T12:00:00.000Z", direction: "SENT", conversationId: "conversation-sent",
    }]);
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url.endsWith("/block")
      ? Promise.resolve({ introduction: { id: "intro-received", status: "BLOCKED" } })
      : base!(url, init));
    render(<MessagesWorkspace initialAnonymousIntroductionId="intro-received" />);
    fireEvent.click(await screen.findByRole("button", { name: "Block anonymous request" }));
    expect(screen.getByRole("dialog", { name: "Block anonymous request?" })).toBeDefined();
    expect(mocks.request.mock.calls.some(([url]) => String(url).endsWith("/block"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Confirm block" }));
    await waitFor(() => expect(screen.queryByText("Discuss a responsible launch plan.")).toBeNull());
    expect(screen.getByText("Accepted")).toBeDefined();
    expect(screen.getByRole("link", { name: "Open anonymous conversation" }).getAttribute("href")).toBe("/messages?conversation=conversation-sent");
  });

  it("treats an idempotent revealed accept as success and accepts a strict decline once", async () => {
    const onResolve = vi.fn();
    mocks.request.mockResolvedValueOnce({ introduction: { id: received.id, status: "REVEALED", conversationId: "conversation-revealed" } });
    const { rerender } = render(<AnonymousRequestsPanel introductions={[received]} loading={false} error="" revision={1} onRetry={vi.fn()} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: "Accept anonymous request" }));
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith("/messages?conversation=conversation-revealed"));
    expect(onResolve.mock.calls[0]?.[1]).toMatchObject({ status: "REVEALED", conversationId: "conversation-revealed" });

    mocks.request.mockResolvedValueOnce({ introduction: { id: received.id, status: "DECLINED" } });
    rerender(<AnonymousRequestsPanel introductions={[received]} loading={false} error="" revision={2} onRetry={vi.fn()} onResolve={onResolve} />);
    const decline = screen.getByRole("button", { name: "Decline anonymous request" });
    fireEvent.click(decline);
    fireEvent.click(decline);
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith(received.id, null));
    expect(mocks.request.mock.calls.filter(([url]) => String(url).endsWith("/decline"))).toHaveLength(1);
  });

  it("rejects malformed decline and neutralized block responses without removing the request", async () => {
    const onResolve = vi.fn();
    mocks.request.mockResolvedValueOnce({ introduction: { id: received.id, status: "ENDED" } });
    render(<AnonymousRequestsPanel introductions={[received]} loading={false} error="" revision={1} onRetry={vi.fn()} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: "Decline anonymous request" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/unexpected response/i));
    expect(onResolve).not.toHaveBeenCalled();

    mocks.request.mockResolvedValueOnce({ introduction: { id: received.id, status: "ENDED" } });
    const trigger = screen.getByRole("button", { name: "Block anonymous request" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Block anonymous request?" }).contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    const confirm = screen.getByRole("button", { name: "Confirm block" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/unexpected response/i));
    expect(mocks.request.mock.calls.filter(([url]) => String(url).endsWith("/block"))).toHaveLength(1);
    expect(onResolve).not.toHaveBeenCalled();
  });

  it("navigates after acceptance even when a benign pending refresh finishes first", async () => {
    let resolveAccept!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((resolve) => { resolveAccept = resolve; }));
    const onResolve = vi.fn();
    const view = render(<AnonymousRequestsPanel introductions={[received]} loading={false} error="" revision={1} onRetry={vi.fn()} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: "Accept anonymous request" }));
    view.rerender(<AnonymousRequestsPanel introductions={[received]} loading={false} error="" revision={2} onRetry={vi.fn()} onResolve={onResolve} />);
    resolveAccept({ introduction: { id: received.id, status: "ACCEPTED", conversationId: "late-conversation" } });
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith("/messages?conversation=late-conversation"));
    expect(onResolve).toHaveBeenCalledWith(received.id, expect.objectContaining({ status: "ACCEPTED", conversationId: "late-conversation" }));
  });

  it.each(["ACCEPTED", "REVEALED"] as const)("navigates when SSE confirms %s before the acceptance response without downgrading newer state", async (status) => {
    let resolveAccept!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((resolve) => { resolveAccept = resolve; }));
    const onResolve = vi.fn();
    const view = render(<AnonymousRequestsPanel introductions={[received]} loading={false} error="" revision={1} onRetry={vi.fn()} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: "Accept anonymous request" }));
    view.rerender(<AnonymousRequestsPanel introductions={[{ ...received, status, conversationId: "live-conversation" }]} loading={false} error="" revision={2} onRetry={vi.fn()} onResolve={onResolve} />);
    await act(async () => { resolveAccept({ introduction: { id: received.id, status: "ACCEPTED", conversationId: "live-conversation" } }); });
    expect(mocks.router.push).toHaveBeenCalledWith("/messages?conversation=live-conversation");
    expect(onResolve).toHaveBeenCalledWith(received.id, expect.objectContaining({ status, conversationId: "live-conversation" }));
  });

  it.each(["DECLINED", "EXPIRED", "ENDED"] as const)("does not resurrect a late acceptance after newer %s truth", async (status) => {
    let resolveAccept!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((resolve) => { resolveAccept = resolve; }));
    const onResolve = vi.fn();
    const view = render(<AnonymousRequestsPanel introductions={[received]} loading={false} error="" revision={1} onRetry={vi.fn()} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: "Accept anonymous request" }));
    view.rerender(<AnonymousRequestsPanel introductions={[{ ...received, status }]} loading={false} error="" revision={2} onRetry={vi.fn()} onResolve={onResolve} />);
    await act(async () => { resolveAccept({ introduction: { id: received.id, status: "ACCEPTED", conversationId: "late-conversation" } }); });
    expect(onResolve).not.toHaveBeenCalled();
    expect(mocks.router.push).not.toHaveBeenCalled();
  });

  it.each(["removed", "different-conversation", "changed-selection", "unmounted"] as const)("does not navigate from a late acceptance after the request is %s", async (change) => {
    let resolveAccept!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((resolve) => { resolveAccept = resolve; }));
    const onResolve = vi.fn();
    const view = render(<AnonymousRequestsPanel introductions={[received]} loading={false} error="" revision={1} initialRequestId={received.id} onRetry={vi.fn()} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: "Accept anonymous request" }));
    if (change === "unmounted") view.unmount();
    else view.rerender(<AnonymousRequestsPanel introductions={change === "removed" ? [] : change === "different-conversation" ? [{ ...received, status: "ACCEPTED", conversationId: "different-conversation" }] : [received]} loading={false} error="" revision={2} initialRequestId={change === "changed-selection" ? "other-request" : received.id} onRetry={vi.fn()} onResolve={onResolve} />);
    await act(async () => { resolveAccept({ introduction: { id: received.id, status: "ACCEPTED", conversationId: "late-conversation" } }); });
    expect(onResolve).not.toHaveBeenCalled();
    expect(mocks.router.push).not.toHaveBeenCalled();
  });

  it("releases busy controls and reports a failed action after a benign refresh", async () => {
    let rejectAccept!: (error: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectAccept = reject; }));
    const onResolve = vi.fn();
    const view = render(<AnonymousRequestsPanel introductions={[received]} loading={false} error="" revision={1} onRetry={vi.fn()} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: "Accept anonymous request" }));
    view.rerender(<AnonymousRequestsPanel introductions={[received]} loading={false} error="" revision={2} onRetry={vi.fn()} onResolve={onResolve} />);
    await act(async () => { rejectAccept(new Error("offline")); });
    expect(screen.getByRole("alert").textContent).toContain("could not be accepted");
    expect(screen.getByRole("button", { name: "Accept anonymous request" }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Decline anonymous request" }).hasAttribute("disabled")).toBe(false);
  });

  it("keeps sent terminal cards identity-free and opens both accepted and revealed conversations", async () => {
    install([
      { ...received, id: "sent-declined", direction: "SENT", status: "DECLINED", sharedContext: "A declined public topic." },
      { ...received, id: "sent-expired", direction: "SENT", status: "EXPIRED", sharedContext: "An expired public topic." },
      { ...received, id: "sent-revealed", direction: "SENT", status: "REVEALED", sharedContext: "A revealed public topic.", conversationId: "conversation-revealed" },
    ]);
    render(<MessagesWorkspace initialAnonymousIntroductionId="sent-revealed" />);
    expect(await screen.findByText("A declined public topic.")).toBeDefined();
    expect(screen.getByText("An expired public topic.")).toBeDefined();
    expect(screen.getByText("Expired")).toBeDefined();
    expect(screen.getByText("Revealed")).toBeDefined();
    expect(screen.getByRole("link", { name: "Open anonymous conversation" }).getAttribute("href")).toBe("/messages?conversation=conversation-revealed");
    expect(document.body.textContent).not.toMatch(/Hidden Person|hidden-peer-id|hidden-match-id/);
  });

  it("keeps a declined received request dismissed after a fresh inbox load", async () => {
    install([{ ...received, status: "DECLINED" }]);
    const { container } = render(<MessagesWorkspace initialAnonymousIntroductionId={received.id} />);
    expect(await screen.findByText("No anonymous requests yet.")).toBeDefined();
    expect(screen.queryByText(received.sharedContext)).toBeNull();
    expect(container.querySelector(".anonymous-request-card")).toBeNull();
  });

  it("does not restore a received declined card when terminal server history refreshes the panel", async () => {
    const onResolve = vi.fn();
    const sent = { ...received, id: "sent-declined", direction: "SENT" as const, status: "DECLINED" as const, sharedContext: "A sent declined public topic." };
    mocks.request.mockResolvedValueOnce({ introduction: { id: received.id, status: "DECLINED" } });
    const view = render(<AnonymousRequestsPanel introductions={[received, sent]} loading={false} error="" revision={1} onRetry={vi.fn()} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: "Decline anonymous request" }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith(received.id, null));

    view.rerender(<AnonymousRequestsPanel introductions={[{ ...received, status: "DECLINED" }, sent]} loading={false} error="" revision={2} onRetry={vi.fn()} onResolve={onResolve} />);
    expect(screen.queryByText(received.sharedContext)).toBeNull();
    expect(screen.queryByRole("button", { name: "Accept anonymous request" })).toBeNull();
    expect(screen.getByText(sent.sharedContext)).toBeDefined();
    expect(document.body.textContent).not.toMatch(/Hidden Person|hidden-peer-id|hidden-match-id/);
  });

  it("does not let an older list poll overwrite a successful accept", async () => {
    let listCalls = 0;
    let resolvePoll!: (value: unknown) => void;
    const staleList = new Promise((resolve) => { resolvePoll = resolve; });
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/anonymous-introductions") {
        listCalls += 1;
        return listCalls === 1 ? Promise.resolve({ introductions: [received] }) : staleList;
      }
      if (url.endsWith("/accept")) return Promise.resolve({ introduction: { id: received.id, status: "ACCEPTED", conversationId: "accepted-conversation" } });
      return base!(url, init);
    });
    render(<MessagesWorkspace initialAnonymousIntroductionId={received.id} />);
    await screen.findByText(received.sharedContext);
    await waitFor(() => expect(screen.getByRole("button", { name: "Accept anonymous request" })).toBeDefined());
    await waitFor(() => expect(listCalls).toBe(1));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(listCalls).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Accept anonymous request" }));
    await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith("/messages?conversation=accepted-conversation"));
    fireEvent.click(screen.getByRole("button", { name: /Anonymous requests/ }));
    expect(await screen.findByText("Accepted")).toBeDefined();
    await act(async () => { resolvePoll({ introductions: [received] }); await staleList; });
    expect(screen.queryByRole("button", { name: "Accept anonymous request" })).toBeNull();
    expect(screen.getByText("Accepted")).toBeDefined();
  });
});
