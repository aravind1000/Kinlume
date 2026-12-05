// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { DiscoveryExplorer } from "@/components/nexus/discovery-explorer";

describe("saved Matches connection actions", () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it("renders persisted viewer-relative states instead of offering duplicate connection requests", async () => {
    const states = ["OUTGOING_PENDING", "INCOMING_PENDING", "CONNECTED", "AVAILABLE"] as const;
    mocks.request.mockResolvedValue({ matches: states.map((connectionState, index) => ({
      id: `match-${index}`, status: "SAVED", score: 72, connectionState,
      candidate: { id: `peer-${index}`, name: `Member ${index}`, headline: "Product engineer", skills: ["React"], goals: [], needs: [], offers: [] },
      why: ["Complementary capabilities"],
    })) });
    render(<DiscoveryExplorer matchesOnly initialView="saved" />);
    const outgoing = within(await screen.findByRole("article", { name: "Member 0" }));
    expect(outgoing.getByRole("button", { name: "Request sent" })).toBeDisabled();
    const incoming = within(screen.getByRole("article", { name: "Member 1" }));
    expect(incoming.getByRole("link", { name: "Review request" })).toHaveAttribute("href", "/connections");
    expect(within(screen.getByRole("article", { name: "Member 2" })).getByRole("button", { name: "Connected" })).toBeDisabled();
    expect(within(screen.getByRole("article", { name: "Member 3" })).getByRole("button", { name: "Connect" })).toBeEnabled();
    expect(screen.getAllByRole("button", { name: "Connect" })).toHaveLength(1);
    expect(mocks.request).toHaveBeenCalledWith("/api/matches?limit=20&view=saved");
  });
});
