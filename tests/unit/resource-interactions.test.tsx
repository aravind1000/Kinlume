// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
import { EventCard, OpportunityCard } from "@/components/nexus/cards";
import { CircleDetail } from "@/components/nexus/circle-discussions";
import { CirclesExplorer, EventsExplorer, OpportunitiesExplorer } from "@/components/nexus/network-spaces";
import { NexusApiError } from "@/components/nexus/api-client";

describe("resource interactions", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => cleanup());

  it("reports a full event as waitlisted instead of confirming attendance", async () => {
    mocks.request.mockResolvedValue({ attendee: { eventId: "full-event", status: "WAITLISTED" } });
    const onRsvpChange = vi.fn();
    render(<EventCard event={{ id: "full-event", title: "Full event", organizer: "Organizer", day: "20", month: "SEP", time: "10:00", location: "Online", mode: "Online", attendees: 1, capacity: 1, tags: [] }} onRsvpChange={onRsvpChange} />);
    fireEvent.click(screen.getByRole("button", { name: "RSVP" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "On waiting list" })).toBeDefined());
    expect(screen.queryByRole("button", { name: "You're going" })).toBeNull();
    expect(onRsvpChange).toHaveBeenCalledWith("WAITLISTED");
    expect(screen.getByRole("link", { name: "View event" }).getAttribute("href")).toBe("/events/full-event");
  });

  it("loads a linked Circle directly without depending on the first page of Circles", async () => {
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/api/circles/deep-linked-circle") return { circle: { id: "deep-linked-circle", name: "Deep linked Circle", description: "A community beyond the first catalog page.", rules: "Protect private context.", memberCount: 1, tags: [], viewerMembership: { status: "ACTIVE", role: "MEMBER" } } };
      if (url === "/api/circles/deep-linked-circle/posts?limit=50") return { posts: [] };
      throw new Error(`Unexpected lookup: ${url}`);
    });
    render(<CircleDetail circleId="deep-linked-circle" />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Deep linked Circle" })).toBeDefined());
    expect(screen.getByRole("button", { name: "Start discussion" })).toBeDefined();
    fireEvent.click(screen.getByRole("tab", { name: "About" }));
    expect(screen.getByText("Protect private context.")).toBeDefined();
    expect(mocks.request).not.toHaveBeenCalledWith("/api/circles?limit=50");
  });

  it("requests joined Circles from the server while retaining the user's search", async () => {
    mocks.request.mockImplementation(async (url: string) => url === "/api/circles/invitations" ? { invitations: [] } : { circles: [] });
    render(<CirclesExplorer />);
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/circles?limit=30&view=recommended", { signal: expect.any(AbortSignal) }));
    fireEvent.change(screen.getByPlaceholderText("Search Circles, topics, or expertise"), { target: { value: "  Builders  " } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/circles?limit=30&view=recommended&q=Builders", { signal: expect.any(AbortSignal) }));
    fireEvent.click(screen.getByRole("button", { name: "Your Circles" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/circles?limit=30&view=joined&q=Builders", { signal: expect.any(AbortSignal) }));
  });

  it("requests attended and online events separately instead of filtering the global page", async () => {
    mocks.request.mockResolvedValue({ events: [] });
    render(<EventsExplorer />);
    fireEvent.click(screen.getByRole("button", { name: "Attending" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/events?limit=12&view=attending", { signal: expect.any(AbortSignal) }));
    fireEvent.change(screen.getByRole("combobox", { name: "Event format" }), { target: { value: "ONLINE" } });
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("/api/events?limit=12&view=attending&mode=ONLINE", { signal: expect.any(AbortSignal) }));
  });

  it("toggles a saved opportunity off and on through scoped DELETE and POST requests", async () => {
    mocks.request.mockResolvedValue({ saved: false });
    const onSaveChange = vi.fn();
    render(<OpportunityCard opportunity={{ id: "saved-item", title: "Saved listing", organization: "Team", type: "JOB", location: "Remote", mode: "Remote", match: 0, skills: [], deadline: "Open now", description: "A role worth revisiting.", saved: true }} onSaveChange={onSaveChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Unsave opportunity" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save opportunity" }).getAttribute("aria-pressed")).toBe("false"));
    expect(mocks.request).toHaveBeenCalledWith("/api/opportunities/saved-item/save", { method: "DELETE" });
    expect(onSaveChange).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Save opportunity" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Unsave opportunity" }).getAttribute("aria-pressed")).toBe("true"));
    expect(mocks.request).toHaveBeenLastCalledWith("/api/opportunities/saved-item/save", { method: "POST" });
    expect(onSaveChange).toHaveBeenCalledWith(true);
  });

  it("keeps opportunity fields populated and submittable after a plan limit", async () => {
    mocks.request.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/opportunities" && options?.method === "POST") throw new NexusApiError("Listing allowance reached.", 429, "PLAN_LIMIT_REACHED");
      if (url.startsWith("/api/opportunities?")) return { opportunities: [] };
      return { user: { id: "viewer" } };
    });
    render(<OpportunitiesExplorer />);
    fireEvent.click(screen.getByRole("button", { name: "Create opportunity" }));
    const dialog = screen.getByRole("dialog", { name: "Create an opportunity" });
    fireEvent.change(screen.getByPlaceholderText("Founding designer for an AI education product"), { target: { value: "Learning designer" } });
    fireEvent.change(screen.getByPlaceholderText("What is the objective, why does it matter, and what would this person own?"), { target: { value: "Help us build lessons for new developers." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish opportunity" }));
    expect((await within(dialog).findByRole("link", { name: "Compare plans" })).getAttribute("href")).toBe("/billing#compare-plans-title");
    expect(within(dialog).getByRole("alert").textContent).toContain("Listing allowance reached.");
    expect((screen.getByPlaceholderText("Founding designer for an AI education product") as HTMLInputElement).value).toBe("Learning designer");
    expect(within(dialog).getByRole("button", { name: "Publish opportunity" }).hasAttribute("disabled")).toBe(false);
  });

  it("keeps ordinary opportunity validation errors without a plan action", async () => {
    mocks.request.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === "/api/opportunities" && options?.method === "POST") throw new NexusApiError("Description needs more detail.", 400, "VALIDATION_ERROR");
      if (url.startsWith("/api/opportunities?")) return { opportunities: [] };
      return { user: { id: "viewer" } };
    });
    render(<OpportunitiesExplorer />);
    fireEvent.click(screen.getByRole("button", { name: "Create opportunity" }));
    const dialog = screen.getByRole("dialog", { name: "Create an opportunity" });
    fireEvent.change(screen.getByPlaceholderText("Founding designer for an AI education product"), { target: { value: "Learning designer" } });
    fireEvent.change(screen.getByPlaceholderText("What is the objective, why does it matter, and what would this person own?"), { target: { value: "Help us build lessons for new developers." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish opportunity" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("Description needs more detail.");
    expect(within(dialog).queryByRole("link", { name: "Compare plans" })).toBeNull();
  });
});
