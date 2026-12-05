// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { CircleCard } from "@/components/nexus/cards";
import { NexusApiError } from "@/components/nexus/api-client";
import { adaptCircles } from "@/components/nexus/data-adapters";
import type { CircleSummary } from "@/components/nexus/types";

const circle: CircleSummary = {
  id: "circle/one", name: "Product builders", description: "Share practical advice about building thoughtful products with fellow makers.",
  members: 1234, activeToday: 0, tags: ["Product", "Design", "Research"], accent: "blue", category: "Entrepreneurship", visibility: "PUBLIC",
};

describe("compact Circle cards", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => cleanup());

  it("opts into a compact directory with authorized metadata, bounded topics and real detail links", () => {
    const view = render(<CircleCard circle={circle} presentation="compact" />);
    const card = screen.getByRole("article", { name: circle.name });
    expect(card.getAttribute("data-presentation")).toBe("compact");
    expect(view.container.querySelector("article.circle-card")).toBe(card);
    expect(screen.getByRole("heading", { level: 3, name: circle.name })).toBeDefined();
    expect(screen.getByRole("link", { name: `Open ${circle.name}` }).getAttribute("href")).toBe("/circles/circle%2Fone");
    expect(screen.getByRole("link", { name: `View ${circle.name}` }).getAttribute("href")).toBe("/circles/circle%2Fone");
    expect(screen.getByText(circle.category!)).toBeDefined();
    expect(screen.getByText("Public")).toBeDefined();
    expect(screen.getByText("1,234 members")).toBeDefined();
    expect(screen.getByLabelText("Circle topics").children).toHaveLength(2);
    expect(screen.queryByText("Research")).toBeNull();
    expect(screen.queryByText(/active today/)).toBeNull();
  });

  it("preserves the existing Home card by default", () => {
    const view = render(<CircleCard circle={circle} />);
    expect(view.container.querySelector("article.circle-card:not([data-presentation])")).not.toBeNull();
    expect(view.container.querySelector(".circle-symbol-blue")).not.toBeNull();
    expect(screen.getByText("#research")).toBeDefined();
    expect(screen.getByRole("button", { name: "Join Circle" })).toBeDefined();
  });

  it("does not invent a category, visibility or topics", () => {
    render(<CircleCard circle={{ ...circle, category: undefined, visibility: undefined, tags: [] }} presentation="compact" />);
    expect(screen.queryByText("Public")).toBeNull();
    expect(screen.queryByText("Entrepreneurship")).toBeNull();
    expect(screen.queryByLabelText("Circle topics")).toBeNull();
  });

  it("joins once, only shows success after confirmation and updates the actual count", async () => {
    let resolveJoin: (value: unknown) => void = () => undefined;
    mocks.request.mockReturnValue(new Promise((resolve) => { resolveJoin = resolve; }));
    const changed = vi.fn();
    render(<CircleCard circle={circle} presentation="compact" onMembershipChange={changed} />);
    const join = screen.getByRole("button", { name: "Join Circle" });
    act(() => { fireEvent.click(join); fireEvent.click(join); });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith("/api/circles/circle%2Fone/join", { method: "POST", body: "{}" });
    expect(screen.queryByRole("button", { name: "Joined" })).toBeNull();
    expect(screen.getByRole("button", { name: "Joining…" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("1,234 members")).toBeDefined();
    await act(async () => resolveJoin({ member: { status: "ACTIVE" } }));
    expect(screen.getByRole("button", { name: "Joined" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("1,235 members")).toBeDefined();
    expect(changed).toHaveBeenCalledExactlyOnceWith("ACTIVE");
  });

  it("shows pending without incrementing the member count", async () => {
    mocks.request.mockResolvedValue({ member: { status: "PENDING" } });
    const changed = vi.fn();
    render(<CircleCard circle={circle} presentation="compact" onMembershipChange={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Join Circle" }));
    expect((await screen.findByRole("button", { name: "Request pending" })).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("1,234 members")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Joined" })).toBeNull();
    expect(changed).toHaveBeenCalledExactlyOnceWith("PENDING");
  });

  it("keeps a rejected join retryable and never claims success", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Please sign in again.", 401, "UNAUTHORIZED"));
    mocks.request.mockResolvedValueOnce({ member: { status: "ACTIVE" } });
    const changed = vi.fn();
    render(<CircleCard circle={circle} presentation="compact" onMembershipChange={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Join Circle" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Please sign in again.");
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByText("1,234 members")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Join Circle" }));
    await screen.findByRole("button", { name: "Joined" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(changed).toHaveBeenCalledExactlyOnceWith("ACTIVE");
  });

  it.each([{}, { member: {} }, { member: { status: "REMOVED" } }])("rejects malformed membership responses %j", async (payload) => {
    mocks.request.mockResolvedValue(payload);
    const changed = vi.fn();
    render(<CircleCard circle={circle} presentation="compact" onMembershipChange={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Join Circle" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "Join Circle" }).hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("button", { name: "Request pending" })).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it.each(["PRIVATE", "INVITE_ONLY"] as const)("hides redacted counts for %s invitations and directs explicit review", (visibility) => {
    render(<CircleCard circle={{ ...circle, visibility, members: 0, category: undefined, tags: [], membershipStatus: "PENDING", invited: true }} presentation="compact" />);
    expect(screen.queryByText(/members?$/)).toBeNull();
    expect(screen.getByRole("link", { name: "Review invitation" }).getAttribute("href")).toBe("/circles/circle%2Fone");
    expect(screen.queryByRole("button", { name: "Join Circle" })).toBeNull();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("distinguishes a pending access request from an invitation", () => {
    render(<CircleCard circle={{ ...circle, visibility: "PRIVATE", members: 0, membershipStatus: "PENDING", invited: false }} presentation="compact" />);
    expect(screen.getByRole("button", { name: "Request pending" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("link", { name: "Review invitation" })).toBeNull();
    expect(screen.queryByText("0 members")).toBeNull();
  });

  it("offers a real private access request instead of pretending membership is instant", async () => {
    mocks.request.mockResolvedValue({ member: { status: "PENDING" } });
    render(<CircleCard circle={{ ...circle, visibility: "PRIVATE", members: 0 }} presentation="compact" />);
    fireEvent.click(screen.getByRole("button", { name: "Request to join" }));
    await screen.findByRole("button", { name: "Request pending" });
    expect(screen.queryByText("0 members")).toBeNull();
    expect(screen.queryByRole("button", { name: "Joined" })).toBeNull();
  });

  it.each([
    { membershipStatus: "ACTIVE", joined: true, label: "Joined" },
    { membershipStatus: "REMOVED", joined: false, label: "Unavailable" },
  ])("does not offer a new join for $membershipStatus members", ({ label, ...state }) => {
    render(<CircleCard circle={{ ...circle, ...state }} presentation="compact" />);
    expect(screen.getByRole("button", { name: label }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Join Circle" })).toBeNull();
  });

  it("permits an explicit rejoin after leaving a public Circle", async () => {
    mocks.request.mockResolvedValue({ member: { status: "ACTIVE" } });
    render(<CircleCard circle={{ ...circle, membershipStatus: "LEFT", members: 0 }} presentation="compact" />);
    fireEvent.click(screen.getByRole("button", { name: "Join Circle" }));
    await waitFor(() => expect(screen.getByText("1 member")).toBeDefined());
  });

  it("shows the real count to an active private member without offering another join", () => {
    render(<CircleCard circle={{ ...circle, visibility: "PRIVATE", membershipStatus: "ACTIVE", joined: true }} presentation="compact" />);
    expect(screen.getByText("1,234 members")).toBeDefined();
    expect(screen.getByText("Private")).toBeDefined();
    expect(screen.getByRole("button", { name: "Joined" }).hasAttribute("disabled")).toBe(true);
  });

  it("does not send an invite-only join without an invitation", () => {
    render(<CircleCard circle={{ ...circle, visibility: "INVITE_ONLY" }} presentation="compact" />);
    fireEvent.click(screen.getByRole("button", { name: "Invite only" }));
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("adapts only actual visibility, category and invitation metadata", () => {
    const [invited, unknown] = adaptCircles({ circles: [
      { id: "private", name: "Private builders", description: "Review your invitation.", visibility: "PRIVATE", members: [{ status: "PENDING", invitedAt: "2026-09-30T10:00:00Z" }], memberCount: 0 },
      { id: "unknown", name: "Community", description: "No metadata supplied.", visibility: "UNRECOGNIZED", members: [] },
    ] });
    if (!invited || !unknown) throw new Error("Expected both authorized Circle summaries.");
    expect(invited).toMatchObject({ visibility: "PRIVATE", invited: true, membershipStatus: "PENDING", members: 0 });
    expect(invited.category).toBeUndefined();
    expect(unknown.visibility).toBeUndefined();
    expect(unknown.category).toBeUndefined();
    expect(unknown.invited).toBe(false);
    const [publicCircle] = adaptCircles({ circles: [{ ...circle, members: [], memberCount: circle.members }] });
    expect(publicCircle).toMatchObject({ visibility: "PUBLIC", category: "Entrepreneurship", invited: false, members: 1234 });
  });
});
