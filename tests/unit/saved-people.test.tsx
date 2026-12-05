// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { DiscoveryExplorer } from "@/components/nexus/discovery-explorer";
import { NexusApiError } from "@/components/nexus/api-client";

const match = { id: "saved-match", status: "SAVED", score: 80, candidate: { id: "candidate-1", name: "Sam Builder", headline: "Software engineer", skills: ["React"], goals: [], needs: ["Design review"], offers: ["Frontend help"] }, why: ["Complementary skills"] };

describe("saved people collection", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => cleanup());

  it("loads a saved collection directly and removes an unsaved card without refreshing recommendations", async () => {
    mocks.request.mockImplementation(async (_url: string, options?: RequestInit) => options?.method === "DELETE" ? {} : { matches: [match] });
    render(<DiscoveryExplorer matchesOnly initialView="saved" />);
    const unsave = await screen.findByRole("button", { name: "Unsave Sam Builder" });
    expect(mocks.request).toHaveBeenCalledWith("/api/matches?limit=20&view=saved");
    fireEvent.click(unsave);
    await waitFor(() => expect(screen.getByText("Your saved collection is clear.")).toBeDefined());
    expect(mocks.request).toHaveBeenCalledWith("/api/matches/saved-match/save", { method: "DELETE" });
    expect(mocks.request).not.toHaveBeenCalledWith("/api/matches?limit=20");
  });

  it("preserves the saved card after a failed unsave and persists tab changes in the URL", async () => {
    mocks.request.mockImplementation(async (_url: string, options?: RequestInit) => { if (options?.method === "DELETE") throw new Error("Offline"); return { matches: [match] }; });
    render(<DiscoveryExplorer matchesOnly initialView="saved" />);
    fireEvent.click(await screen.findByRole("button", { name: "Unsave Sam Builder" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
    expect(screen.getByRole("button", { name: "Unsave Sam Builder" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Recommended" }));
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/matches", { scroll: false }));
    fireEvent.click(screen.getByRole("button", { name: "Saved people" }));
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/matches?view=saved", { scroll: false }));
  });

  it("shows a plan limit, clears it while retrying and after success, and keeps 401 redirect separate", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Discovery allowance reached.", 429, "PLAN_LIMIT_REACHED"))
      .mockResolvedValueOnce({ matches: [match] });
    render(<DiscoveryExplorer matchesOnly initialView="saved" />);
    expect((await screen.findByRole("link", { name: "Compare plans" })).getAttribute("href")).toBe("/billing#compare-plans-title");
    expect(screen.getByRole("alert").textContent).toContain("Discovery allowance reached.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.queryByRole("link", { name: "Compare plans" })).toBeNull();
    expect(await screen.findByRole("button", { name: "Unsave Sam Builder" })).toBeDefined();
    expect(mocks.router.replace).not.toHaveBeenCalledWith(expect.stringContaining("/login"));
  });

  it("does not offer plans for a forbidden or network discovery failure", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("Not allowed", 403, "FORBIDDEN"));
    render(<DiscoveryExplorer matchesOnly />);
    expect(await screen.findByText("Matches are temporarily unavailable.")).toBeDefined();
    expect(screen.queryByRole("link", { name: "Compare plans" })).toBeNull();
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });

  it("clears a stale plan limit when changing collections", async () => {
    mocks.request.mockRejectedValueOnce(new NexusApiError("Daily discovery used.", 429, "PLAN_LIMIT_REACHED"))
      .mockResolvedValueOnce({ matches: [] });
    render(<DiscoveryExplorer matchesOnly />);
    await screen.findByRole("link", { name: "Compare plans" });
    fireEvent.click(screen.getByRole("button", { name: "Saved people" }));
    expect(screen.queryByRole("link", { name: "Compare plans" })).toBeNull();
    expect(await screen.findByText("Your saved collection is clear.")).toBeDefined();
  });

  it("redirects only a 401 to login without showing a plan link", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("Sign in", 401, "UNAUTHORIZED"));
    render(<DiscoveryExplorer matchesOnly initialView="saved" />);
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/login?next=%2Fmatches%3Fview%3Dsaved"));
    expect(screen.queryByRole("link", { name: "Compare plans" })).toBeNull();
  });
});
