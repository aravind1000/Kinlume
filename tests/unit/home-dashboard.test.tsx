// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a> }));

import { HomeDashboard } from "@/components/nexus/home-dashboard";
import { HomeOverview, profileChecklist } from "@/components/nexus/home-overview";
import { NexusApiError } from "@/components/nexus/api-client";

const profile = { user: { id: "me", profile: { firstName: "Alex", lastName: "Member", headline: "Builder", currentFocus: "A useful project" }, skills: [{ skill: { name: "React" } }], goals: [], needs: [], offers: [], journeys: [
  { id: "mine", title: "My real project", description: "Current work", type: "PROJECT", status: "ACTIVE", posts: [] },
  { id: "done", title: "An archived project", description: "Earlier work", type: "PROJECT", status: "ARCHIVED", posts: [] },
] } };

beforeEach(() => { vi.clearAllMocks(); mocks.request.mockImplementation(async (url: string) => url === "/api/me" ? profile : {}); });
afterEach(cleanup);

describe("resilient personal home", () => {
  it("offers Feed beside the agent without replacing the personal dashboard", async () => {
    render(<HomeDashboard />);
    await screen.findByRole("heading", { level: 1, name: /Alex/ });
    const shortcuts = within(screen.getByRole("group", { name: "Home shortcuts" }));
    expect(shortcuts.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/feed", "/agent"]);
    expect(shortcuts.getByRole("link", { name: "Open feed" })).toBeTruthy();
    expect(shortcuts.getByRole("link", { name: "Ask Kinlume" })).toBeTruthy();
    expect(screen.getByText("My real project")).toBeTruthy();
    expect(mocks.request.mock.calls.some(([url]) => url.startsWith("/api/feed"))).toBe(false);
  });

  it("unlocks the personal dashboard while optional feeds remain pending and renders each as it arrives", async () => {
    const pending = new Map<string, (payload: unknown) => void>();
    let signal: AbortSignal | undefined;
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return url === "/api/me" ? Promise.resolve(profile) : new Promise((resolve) => pending.set(url, resolve));
    });
    const view = render(<HomeDashboard />);
    await screen.findByRole("heading", { level: 1, name: /Alex/ });
    expect(screen.getByRole("progressbar", { name: "Profile signals completed" })).toBeTruthy();
    expect(screen.getByText("My real project")).toBeTruthy();
    for (const label of ["Loading recommendations…", "Loading opportunities…", "Loading your Circles…", "Loading your Constellations…", "Loading your upcoming events…"]) expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText("No relevant opportunities right now.")).toBeNull();
    expect(screen.queryByText("No active constellation yet.")).toBeNull();
    expect(screen.queryByText("An interesting room can change your week. Find an event and join the conversation.")).toBeNull();
    await act(async () => { pending.get("/api/opportunities?limit=4")?.({ opportunities: [{ id: "arrived", title: "A live opportunity", description: "A real opportunity that resolved before the other services.", type: "PROJECT", remote: true, status: "OPEN", skills: [] }] }); });
    expect(screen.getByRole("link", { name: "A live opportunity" })).toBeTruthy();
    expect(screen.queryByText("Loading opportunities…")).toBeNull();
    expect(screen.getByText("Loading your upcoming events…")).toBeTruthy();
    await act(async () => { pending.get("/api/events?view=attending&limit=3")?.({ events: [{ id: "future", title: "The next gathering", startsAt: new Date(Date.now() + 86_400_000).toISOString(), attendees: [{ status: "RSVP" }] }] }); });
    expect(screen.getByRole("link", { name: /The next gathering/ })).toBeTruthy();
    expect(screen.queryByText("Loading your upcoming events…")).toBeNull();
    view.unmount();
    expect(signal?.aborted).toBe(true);
  });

  it("aborts a superseded feed request and ignores its late result after retry", async () => {
    let attempt = 0; let finishOldEvents!: (payload: unknown) => void; let oldSignal: AbortSignal | undefined;
    mocks.request.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/me") { attempt += 1; return Promise.resolve(profile); }
      if (url.startsWith("/api/opportunities") && attempt === 1) return Promise.reject(new Error("Unavailable"));
      if (url.startsWith("/api/events") && attempt === 1) { oldSignal = init?.signal ?? undefined; return new Promise((resolve) => { finishOldEvents = resolve; }); }
      return Promise.resolve({});
    });
    render(<HomeDashboard />);
    await screen.findByRole("button", { name: "Retry sections" });
    fireEvent.click(screen.getByRole("button", { name: "Retry sections" }));
    await waitFor(() => expect(screen.queryByText("Loading your upcoming events…")).toBeNull());
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => { finishOldEvents({ events: [{ id: "old", title: "An outdated response", startsAt: new Date(Date.now() + 86_400_000).toISOString() }] }); });
    expect(screen.queryByText("An outdated response")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: /Alex/ })).toBeTruthy();
  });

  it("retains the personal dashboard when an optional service fails and recovers on retry", async () => {
    let offline = true;
    mocks.request.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/opportunities") && offline) throw new Error("Unavailable");
      return url === "/api/me" ? profile : {};
    });
    render(<HomeDashboard />);
    await screen.findByRole("heading", { level: 1, name: /Alex/ });
    expect(screen.getByText("Opportunities couldn’t load.")).toBeTruthy();
    expect(screen.getByText("My real project")).toBeTruthy();
    expect(screen.queryByText("An archived project")).toBeNull();
    expect(mocks.request.mock.calls.some(([url]) => url.startsWith("/api/journeys"))).toBe(false);
    offline = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry sections" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry sections" })).toBeNull());
    expect(screen.getByRole("heading", { level: 1, name: /Alex/ })).toBeTruthy();
  });

  it("does not fabricate a profile when the signed-in member cannot be loaded", async () => {
    mocks.request.mockImplementation(async (url: string) => { if (url === "/api/me") throw new Error("Offline"); return {}; });
    render(<HomeDashboard />);
    await screen.findByText("Your Kinlume is temporarily out of reach.");
    expect(screen.queryByText("Your next move")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("counts active profile signals and leaves archived goals and offers incomplete", () => {
    const checklist = profileChecklist({ user: { ...profile.user, goals: [{ status: "COMPLETED" }], offers: [{ status: "ARCHIVED" }] } });
    expect(checklist.filter((item) => item.done)).toHaveLength(3);
    expect(checklist.find((item) => item.label === "Set a meaningful goal")?.done).toBe(false);
  });

  it("distinguishes a waitlist from attendance and excludes cancelled events", () => {
    const startsAt = new Date(Date.now() + 86_400_000).toISOString();
    render(<HomeOverview profile={profile} events={{ events: [
      { id: "future", title: "Builders meetup", startsAt, attendees: [{ status: "WAITLISTED" }] },
      { id: "cancelled", title: "Cancelled meetup", startsAt, cancelledAt: new Date().toISOString() },
    ] }} eventsUnavailable={false} />);
    expect(screen.getByRole("link", { name: /Builders meetup/ }).getAttribute("href")).toBe("/events/future");
    expect(screen.getByText(/Waitlisted/)).toBeTruthy();
    expect(screen.queryByText("Cancelled meetup")).toBeNull();
    expect(screen.getByRole("link", { name: "Saved people" }).getAttribute("href")).toBe("/matches?view=saved");
  });
});

const recommendations = { matches: [
  { id: "match-designer", score: 87, why: ["Your infrastructure expertise complements their product design."], potentialOutcome: "Validate a useful product together.", candidate: { id: "designer", name: "Taylor Designer", headline: "Product designer", location: "Bengaluru", avatarUrl: "/api/uploads/avatar/taylor", building: "An accessible learning tool", skills: ["Product design"], offers: ["User research"], needs: ["Infrastructure advice"] } },
  { id: "match-engineer", score: 81, why: ["You share a practical learning goal."], candidate: { id: "engineer", name: "Morgan Engineer", headline: "Platform engineer", skills: ["TypeScript"] } },
] };

function serveHome() {
  mocks.request.mockImplementation(async (url: string) => {
    if (url === "/api/me") return profile;
    if (url.startsWith("/api/discover?")) return recommendations;
    return {};
  });
}

describe("today's actionable recommendation", () => {
  it("keeps the real member photo, score, explanation, and destination in the featured card", async () => {
    serveHome();
    const view = render(<HomeDashboard />);
    await screen.findByRole("heading", { name: "Taylor Designer" });
    const today = view.container.querySelector(".today-nexus");
    expect(today).not.toBeNull();
    if (!today) throw new Error("The live recommendation card must be present.");
    const photo = within(today as HTMLElement).getByRole("img", { name: "Taylor Designer's avatar" }).querySelector("img");
    expect(photo?.getAttribute("src")).toBe("/api/uploads/avatar/taylor");
    expect(within(today as HTMLElement).getByLabelText("87 out of 100 match")).toBeTruthy();
    expect(within(today as HTMLElement).getByText(recommendations.matches[0]!.why[0]!)).toBeTruthy();
    expect(within(today as HTMLElement).getByRole("link", { name: "Discover this connection" }).getAttribute("href")).toBe("/matches/match-designer");
    const feature = view.container.querySelector(".home-feature-grid");
    expect(feature?.contains(today)).toBe(true);
    expect(feature?.contains(screen.getByRole("region", { name: "Your next steps" }))).toBe(true);
  });

  it("falls back to member initials when no authorized photo is returned", async () => {
    mocks.request.mockImplementation(async (url: string) => url === "/api/me" ? profile : url.startsWith("/api/discover?") ? { matches: [recommendations.matches[1]] } : {});
    render(<HomeDashboard />);
    const avatar = await screen.findByRole("img", { name: "Morgan Engineer's avatar" });
    expect(avatar.querySelector("img")).toBeNull();
    expect(avatar.textContent).toBe("ME");
  });

  it("replaces a failed recommendation photo with the same member's initials", async () => {
    serveHome();
    render(<HomeDashboard />);
    const avatar = await screen.findByRole("img", { name: "Taylor Designer's avatar" });
    const photo = avatar.querySelector("img");
    expect(photo).not.toBeNull();
    if (!photo) throw new Error("The visible candidate photo should be attempted.");
    fireEvent.error(photo);
    expect(avatar.querySelector("img")).toBeNull();
    expect(avatar.textContent).toBe("TD");
    expect(screen.getByRole("heading", { name: "Taylor Designer" })).toBeTruthy();
  });

  it("disables both mutations while saving and retains the saved state after success", async () => {
    serveHome();
    render(<HomeDashboard />);
    await screen.findByRole("button", { name: "Save for later" });
    let finishSave!: (payload: unknown) => void;
    mocks.request.mockImplementation(() => new Promise((resolve) => { finishSave = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Save for later" }));
    expect(mocks.request).toHaveBeenLastCalledWith("/api/matches/match-designer/save", { method: "POST" });
    expect((screen.getByRole("button", { name: "Saving…" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Pass" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { finishSave({}); });
    expect((screen.getByRole("button", { name: "Saved" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Pass" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("advances to the next real recommendation only after Pass succeeds", async () => {
    serveHome();
    const view = render(<HomeDashboard />);
    await screen.findByRole("button", { name: "Pass" });
    let finishPass!: (payload: unknown) => void;
    mocks.request.mockImplementation(() => new Promise((resolve) => { finishPass = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Pass" }));
    expect(mocks.request).toHaveBeenLastCalledWith("/api/matches/match-designer/decline", { method: "POST" });
    expect((screen.getByRole("button", { name: "Passing…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(view.container.querySelector(".today-nexus h2")?.textContent).toBe("Taylor Designer");
    await act(async () => { finishPass({}); });
    expect(view.container.querySelector(".today-nexus h2")?.textContent).toBe("Morgan Engineer");
    expect(screen.queryByRole("heading", { name: "Taylor Designer" })).toBeNull();
  });

  it.each(["Save for later", "Pass"])("keeps the recommendation and exposes a recoverable error when %s fails", async (buttonName) => {
    serveHome();
    render(<HomeDashboard />);
    await screen.findByRole("button", { name: buttonName });
    mocks.request.mockRejectedValue(new NexusApiError("Please try this action again.", 503));
    fireEvent.click(screen.getByRole("button", { name: buttonName }));
    expect((await screen.findByRole("alert")).textContent).toBe("Please try this action again.");
    expect(screen.getByRole("heading", { name: "Taylor Designer" })).toBeTruthy();
    expect((screen.getByRole("button", { name: buttonName }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Saved" })).toBeNull();
  });
});
