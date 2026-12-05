// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), router: { replace: vi.fn(), push: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { MatchDetail } from "@/components/nexus/match-detail";

describe("matching v2 explanation and consent UI", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  function responses(connectionState: string, anonymousIntroductionAvailable: unknown = false) {
    mocks.request.mockImplementation(async (url: string) => url === "/api/me" ? { user: { profile: { firstName: "Viewer" } } } : { match: {
      id: "match", score: 24, confidence: 0.22, evidenceCount: 1, algorithmVersion: "deterministic-v2", connectionState,
      status: connectionState === "CONNECTED" ? "ACCEPTED" : "VIEWED", why: ["Compatible goals", "Complementary product skills"],
      potentialOutcome: "Explore an education prototype together", anonymousIntroductionAvailable,
      candidate: { id: "peer", name: "Peer Member" },
    } });
  }

  it("describes an index and limited evidence, not a probability", async () => {
    responses("AVAILABLE");
    render(<MatchDetail matchId="match" />);
    expect(await screen.findByText("24/100 compatibility index")).toBeDefined();
    expect(screen.getByText(/deterministic-v2 · 1 of 9 factors available/)).toBeDefined();
    expect(screen.getByText(/not a success probability/)).toBeDefined();
    expect(screen.getByRole("button", { name: "Connect with context" })).toBeDefined();
    expect(screen.getByRole("textbox", { name: "Your reason" })).toBeDefined();
  });

  it.each([
    ["INCOMING_PENDING", "You have an incoming request.", "Review connection request"],
    ["OUTGOING_PENDING", "Request sent thoughtfully.", "View sent requests"],
    ["CONNECTED", "You’re connected.", "Open Connections"],
  ])("routes %s to Connections without another request button", async (state, heading, link) => {
    responses(state!);
    render(<MatchDetail matchId="match" />);
    expect(await screen.findByRole("heading", { name: heading })).toBeDefined();
    expect(screen.getByRole("link", { name: link }).getAttribute("href")).toBe("/connections");
    expect(screen.queryByRole("button", { name: "Connect with context" })).toBeNull();
  });

  it("shows the anonymous CTA only for an exact true availability grant and preserves all existing actions", async () => {
    responses("AVAILABLE", true);
    render(<MatchDetail matchId="match" />);
    expect(await screen.findByRole("button", { name: "Start anonymously" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Connect with context" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Save" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Pass" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Report" })).toBeDefined();
    cleanup();

    responses("AVAILABLE", "true");
    render(<MatchDetail matchId="match" />);
    await screen.findByRole("button", { name: "Connect with context" });
    expect(screen.queryByRole("button", { name: "Start anonymously" })).toBeNull();
  });

  it("collects bounded anonymous purpose, duration, and safe context in an accessible dialog", async () => {
    responses("AVAILABLE", true);
    render(<MatchDetail matchId="match" />);
    const trigger = await screen.findByRole("button", { name: "Start anonymously" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Start an anonymous introduction" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(within(dialog).getByText(/recipient must accept/i)).toBeDefined();
    expect(within(dialog).getByText(/identity remains hidden/i)).toBeDefined();
    expect(within(dialog).getByText(/direct contact details are prohibited/i)).toBeDefined();
    expect(within(dialog).getByText(/clock begins after acceptance/i)).toBeDefined();
    expect(within(dialog).getAllByRole("option").map((option) => option.getAttribute("value"))).toEqual([
      "FRIENDSHIP", "MENTORSHIP", "ENTREPRENEURSHIP", "JOB", "COLLABORATION", "LEARNING", "LOCAL_ACTIVITY", "TRAVEL", "NETWORKING",
      "5", "10", "15", "30",
    ]);
    const context = within(dialog).getByRole("textbox", { name: "Shared context" }) as HTMLTextAreaElement;
    expect(context.value).toContain("Compatible goals");
    expect(context.value).not.toContain("Peer");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("posts the exact anonymous body once and only claims a pending request after a strict response", async () => {
    let resolvePost!: (value: unknown) => void;
    const post = new Promise((resolve) => { resolvePost = resolve; });
    responses("AVAILABLE", true);
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/anonymous-introductions") return post;
      return base!(url, init);
    });
    render(<MatchDetail matchId="match" />);
    fireEvent.click(await screen.findByRole("button", { name: "Start anonymously" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Purpose" }), { target: { value: "MENTORSHIP" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Duration" }), { target: { value: "15" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Shared context" }), { target: { value: "Discuss an education product and complementary product skills." } });
    const submit = screen.getByRole("button", { name: "Send anonymous request" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    fireEvent.submit(screen.getByRole("button", { name: "Connect with context" }).closest("form")!);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Start an anonymous introduction" })).toBeDefined();
    expect(mocks.request.mock.calls.filter(([url]) => url === "/api/anonymous-introductions")).toHaveLength(1);
    expect(mocks.request.mock.calls.filter(([url]) => String(url).endsWith("/accept"))).toHaveLength(0);
    expect(mocks.request).toHaveBeenCalledWith("/api/anonymous-introductions", {
      method: "POST",
      body: JSON.stringify({ matchId: "match", relationshipType: "MENTORSHIP", sharedContext: "Discuss an education product and complementary product skills.", durationMinutes: 15 }),
    });
    resolvePost({ introduction: { id: "intro-1", status: "PENDING" } });
    expect(await screen.findByText("Anonymous request sent.")).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/conversation is ready/i)).toBeNull();
    expect(mocks.router.push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Connect with context" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Pass" }).hasAttribute("disabled")).toBe(true);
  });

  it("keeps the anonymous form editable after a malformed response", async () => {
    responses("AVAILABLE", true);
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url === "/api/anonymous-introductions"
      ? Promise.resolve({ introduction: { id: "intro-1", status: "ACCEPTED" } })
      : base!(url, init));
    render(<MatchDetail matchId="match" />);
    fireEvent.click(await screen.findByRole("button", { name: "Start anonymously" }));
    fireEvent.click(screen.getByRole("button", { name: "Send anonymous request" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/unexpected response/i));
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.getByRole("textbox", { name: "Shared context" })).toBeDefined();
  });

  it("uses a product fallback for network failures instead of exposing raw transport text", async () => {
    responses("AVAILABLE", true);
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => url === "/api/anonymous-introductions"
      ? Promise.reject(new Error("offline socket 101"))
      : base!(url, init));
    render(<MatchDetail matchId="match" />);
    fireEvent.click(await screen.findByRole("button", { name: "Start anonymously" }));
    fireEvent.click(screen.getByRole("button", { name: "Send anonymous request" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/could not be sent/i));
    expect(screen.getByRole("alert").textContent).not.toContain("offline socket 101");
  });

  it("does not open an anonymous request while the identified connection mutation starts in the same tick", async () => {
    let resolveConnect!: (value: unknown) => void;
    const connection = new Promise((resolve) => { resolveConnect = resolve; });
    responses("AVAILABLE", true);
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => String(url).endsWith("/accept")
      ? connection
      : base!(url, init));
    render(<MatchDetail matchId="match" />);
    const connect = await screen.findByRole("button", { name: "Connect with context" });
    const anonymous = screen.getByRole("button", { name: "Start anonymously" });
    await act(async () => {
      connect.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      anonymous.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(mocks.request.mock.calls.filter(([url]) => String(url).endsWith("/accept"))).toHaveLength(1);
    expect(screen.queryByRole("dialog", { name: "Start an anonymous introduction" })).toBeNull();
    await act(async () => { resolveConnect({ connectionRequest: { id: "request" } }); await connection; });
    expect(await screen.findByText("Request sent thoughtfully.")).toBeDefined();
  });

  it("does not open an anonymous request while Pass starts in the same tick", async () => {
    let resolvePass!: (value: unknown) => void;
    const passRequest = new Promise((resolve) => { resolvePass = resolve; });
    responses("AVAILABLE", true);
    const base = mocks.request.getMockImplementation();
    mocks.request.mockImplementation((url: string, init?: RequestInit) => String(url).endsWith("/decline")
      ? passRequest
      : base!(url, init));
    render(<MatchDetail matchId="match" />);
    const pass = await screen.findByRole("button", { name: "Pass" });
    const anonymous = screen.getByRole("button", { name: "Start anonymously" });
    await act(async () => {
      pass.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      anonymous.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(mocks.request.mock.calls.filter(([url]) => String(url).endsWith("/decline"))).toHaveLength(1);
    expect(screen.queryByRole("dialog", { name: "Start an anonymous introduction" })).toBeNull();
    await act(async () => { resolvePass({ match: { id: "match", status: "DECLINED" } }); await passRequest; });
    expect(mocks.router.replace).toHaveBeenCalledWith("/matches");
  });
});
