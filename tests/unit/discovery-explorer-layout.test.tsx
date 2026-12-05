// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { DiscoveryExplorer } from "@/components/nexus/discovery-explorer";
import { NexusApiError } from "@/components/nexus/api-client";

const person = { id: "match-one", score: 78, candidate: { id: "peer-one", name: "Ada Builder", headline: "Software engineer", skills: ["React", "Product design"], goals: [], needs: ["Design review"], offers: ["Frontend help"] }, why: ["Complementary skills for your next project"] };

describe("compact people collections", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.request.mockResolvedValue({ matches: [person] }); });
  afterEach(cleanup);

  it("gives Discover its own heading and displays the actual loaded count", async () => {
    const view = render(<DiscoveryExplorer />);
    await screen.findByRole("link", { name: "Ada Builder" });
    expect(screen.getByRole("heading", { level: 1, name: "Discover people" })).toBeDefined();
    expect(screen.getByRole("heading", { level: 2, name: "People you may want to meet" })).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe("1 person");
    expect(view.container.querySelectorAll('article.person-card[data-presentation="discovery"]')).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Refine your profile" }).getAttribute("href")).toBe("/profile?edit=focus");
    expect(mocks.request).toHaveBeenCalledWith("/api/discover?limit=24");
    expect(screen.queryByText("Discover someone unexpected.")).toBeNull();
  });

  it.each([false, true])("distinguishes an exhausted allowance from weak matches (matchesOnly=%s)", async (matchesOnly) => {
    mocks.request.mockResolvedValue({ matches: [], usage: { used: 5, remaining: 0, limit: 5 } });
    render(<DiscoveryExplorer matchesOnly={matchesOnly} />);
    await screen.findByText("You have reached today's discovery limit.");
    expect(screen.getByText(/used 5 of 5 discoveries/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "View plans" }).getAttribute("href")).toBe("/billing");
    expect(screen.queryByRole("button", { name: "Improve my signals" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View saved people" }));
    await screen.findByText("Your saved collection is clear.");
    expect(screen.queryByRole("link", { name: "View plans" })).toBeNull();
  });

  it.each([{ used: 0, remaining: 5, limit: 5 }, { used: 50, remaining: null, limit: null }, { used: "5", remaining: 0, limit: 5 }])("does not present upgrades for non-exhausted or malformed usage %j", async (usage) => {
    mocks.request.mockResolvedValue({ matches: [], usage }); render(<DiscoveryExplorer />);
    await screen.findByRole("button", { name: "Improve my signals" });
    expect(screen.queryByRole("link", { name: "View plans" })).toBeNull();
  });

  it("gives Matches compact cards and distinct context while preserving its scored-match API", async () => {
    const view = render(<DiscoveryExplorer matchesOnly />);
    await screen.findByRole("link", { name: "Ada Builder" });
    expect(screen.getByRole("heading", { level: 1, name: "Your matches" })).toBeDefined();
    expect(screen.getByText("People selected for your goals. Find a reason to connect.")).toBeDefined();
    expect(screen.getByRole("heading", { level: 2, name: "Matches worth a conversation" })).toBeDefined();
    expect(screen.getByRole("link", { name: "View connections" }).getAttribute("href")).toBe("/connections");
    expect(screen.getByRole("status").textContent).toBe("1 person");
    expect(view.container.querySelectorAll('.matches-page article.person-card[data-presentation="discovery"]')).toHaveLength(1);
    expect(view.container.querySelector(".discovery-page")).toBeNull();
    expect(mocks.request).toHaveBeenCalledWith("/api/matches?limit=20");
    expect(mocks.request).not.toHaveBeenCalledWith(expect.stringContaining("/api/discover"));
  });

  it("uses the existing network search and returns keyboard focus when the query is cleared", async () => {
    render(<DiscoveryExplorer />);
    await screen.findByRole("link", { name: "Ada Builder" });
    const input = screen.getByRole("textbox", { name: "Search the Kinlume network" }) as HTMLInputElement;
    expect(input.maxLength).toBe(160);
    expect(screen.getByRole("button", { name: "Search network" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(input, { target: { value: "  Product design  " } });
    fireEvent.submit(screen.getByRole("search", { name: "Search people" }));
    expect(mocks.router.push).toHaveBeenCalledWith("/search?q=Product%20design");
    fireEvent.click(screen.getByRole("button", { name: "Clear people search" }));
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("button", { name: "Clear people search" })).toBeNull();
  });

  it("does not invent counts or profiles while loading or when there is no match", async () => {
    let finish!: (value: unknown) => void;
    mocks.request.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const view = render(<DiscoveryExplorer />);
    expect(screen.getByRole("region", { name: "Recommended people" }).getAttribute("aria-busy")).toBe("true");
    expect(view.container.querySelector("article.person-card")).toBeNull();
    await act(async () => finish({ matches: [] }));
    expect(await screen.findByText("I don’t have a strong match yet.")).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe("0 people");
    expect(screen.getByRole("region", { name: "Recommended people" }).getAttribute("aria-busy")).toBe("false");
  });

  it.each([false, true])("does not send oversized queries into global search (matchesOnly=%s)", async (matchesOnly) => {
    render(<DiscoveryExplorer matchesOnly={matchesOnly} />);
    await screen.findByRole("link", { name: "Ada Builder" });
    fireEvent.change(screen.getByRole("textbox", { name: "Search the Kinlume network" }), { target: { value: "x".repeat(161) } });
    expect(screen.getByRole("button", { name: "Search network" }).hasAttribute("disabled")).toBe(true);
    fireEvent.submit(screen.getByRole("search", { name: "Search people" }));
    expect(mocks.router.push).not.toHaveBeenCalled();
  });

  it("preserves saved collection navigation and removes an unsaved card from the live count", async () => {
    mocks.request.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "DELETE" ? {} : { matches: [{ ...person, status: "SAVED" }] });
    render(<DiscoveryExplorer initialView="saved" />);
    fireEvent.click(await screen.findByRole("button", { name: "Unsave Ada Builder" }));
    expect(await screen.findByText("Your saved collection is clear.")).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe("0 people");
    fireEvent.click(screen.getByRole("button", { name: "Explore recommendations" }));
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/discover", { scroll: false }));
  });

  it("rejects a late response from the previous collection", async () => {
    let finishRecommended!: (value: unknown) => void;
    mocks.request.mockImplementation((url: string) => url.includes("view=saved") ? Promise.resolve({ matches: [] }) : new Promise((resolve) => { finishRecommended = resolve; }));
    render(<DiscoveryExplorer />);
    fireEvent.click(screen.getByRole("button", { name: "Saved people" }));
    await screen.findByText("Your saved collection is clear.");
    await act(async () => finishRecommended({ matches: [person] }));
    expect(screen.queryByRole("link", { name: "Ada Builder" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("0 people");
  });

  it("keeps Matches saved people compact, updates the actual count after unsaving, and restores the Matches URL", async () => {
    mocks.request.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "DELETE" ? {} : { matches: [{ ...person, status: "SAVED" }] });
    const view = render(<DiscoveryExplorer matchesOnly initialView="saved" />);
    const unsave = await screen.findByRole("button", { name: "Unsave Ada Builder" });
    expect(screen.getByRole("heading", { level: 1, name: "Your matches" })).toBeDefined();
    expect(screen.getByRole("heading", { level: 2, name: "People you saved" })).toBeDefined();
    expect(view.container.querySelectorAll('.matches-page article[data-presentation="discovery"]')).toHaveLength(1);
    expect(mocks.request).toHaveBeenCalledWith("/api/matches?limit=20&view=saved");
    fireEvent.click(unsave);
    expect(await screen.findByText("Your saved collection is clear.")).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe("0 people");
    expect(mocks.request).toHaveBeenCalledWith("/api/matches/match-one/save", { method: "DELETE" });
    fireEvent.click(screen.getByRole("button", { name: "Explore recommendations" }));
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/matches", { scroll: false }));
    await screen.findByRole("link", { name: "Ada Builder" });
    fireEvent.click(screen.getByRole("button", { name: "Saved people" }));
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/matches?view=saved", { scroll: false }));
  });

  it("removes a hidden match from its grid and count through the real decline action", async () => {
    mocks.request.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "POST" ? {} : { matches: [person] });
    render(<DiscoveryExplorer matchesOnly />);
    fireEvent.click(await screen.findByRole("button", { name: "Hide Ada Builder" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Ada Builder" })).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("0 people");
    expect(mocks.request).toHaveBeenCalledWith("/api/matches/match-one/decline", { method: "POST" });
    fireEvent.click(screen.getByRole("button", { name: "Improve my signals" }));
    expect(mocks.router.push).toHaveBeenCalledWith("/profile?edit=focus");
  });

  it("shows a Matches-specific failure without fabricated counts and recovers in the same collection", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("The service is unavailable.", 503, "SERVICE_UNAVAILABLE"))
      .mockResolvedValueOnce({ matches: [person] });
    const view = render(<DiscoveryExplorer matchesOnly />);
    await screen.findByText("Matches are temporarily unavailable.");
    expect(screen.queryByRole("status")).toBeNull();
    expect(view.container.querySelector("article.person-card")).toBeNull();
    expect(screen.queryByRole("link", { name: "Compare plans" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("link", { name: "Ada Builder" });
    expect(screen.getByRole("status").textContent).toBe("1 person");
    expect(mocks.request).toHaveBeenNthCalledWith(2, "/api/matches?limit=20");
  });

  it("keeps Matches network search intentional and clears the query with keyboard focus", async () => {
    render(<DiscoveryExplorer matchesOnly />);
    await screen.findByRole("link", { name: "Ada Builder" });
    const input = screen.getByRole("textbox", { name: "Search the Kinlume network" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: " a " } });
    fireEvent.submit(screen.getByRole("search", { name: "Search people" }));
    expect(mocks.router.push).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "  AI & design  " } });
    fireEvent.submit(screen.getByRole("search", { name: "Search people" }));
    expect(mocks.router.push).toHaveBeenCalledWith("/search?q=AI%20%26%20design");
    fireEvent.click(screen.getByRole("button", { name: "Clear people search" }));
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("button", { name: "Search network" }).hasAttribute("disabled")).toBe(true);
  });
});
