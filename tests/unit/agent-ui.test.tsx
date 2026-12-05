// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/components/nexus/api-client", async (original) => ({ ...await original<typeof import("@/components/nexus/api-client")>(), apiRequest: mocks.request }));
import { AgentExperience, HumanCompiler } from "@/components/nexus/agent-experience";
import { NexusApiError } from "@/components/nexus/api-client";

const proposalId = "bc49cdb0-5bba-4fb4-b4de-6e02f8d4fb25";
const proposal = (objective: string) => ({ objective, proposalId, expiresAt: "2099-09-01T10:00:00.000Z", candidates: [], gaps: [] });

describe("AI workflow navigation", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(cleanup);

  it("preserves an incoming prompt without spending a query automatically", () => {
    render(<AgentExperience initialPrompt="Find collaborators for this event" />);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Find collaborators for this event");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("links every grounded source to its actual detail page", async () => {
    mocks.request.mockResolvedValue({ response: { answer: "These records can help.", sources: [
      { type: "user", id: "person-id", label: "Person" },
      { type: "circle", id: "circle-id", label: "Circle" },
      { type: "event", id: "event-id", label: "Event" },
      { type: "opportunity", id: "opening-id", label: "Opening" },
    ] } });
    render(<AgentExperience initialPrompt="Find related records" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("These records can help.")).toBeDefined());
    for (const [label, href] of [["Person", "/profile/person-id"], ["Circle", "/circles/circle-id"], ["Event", "/events/event-id"], ["Opening", "/opportunities/opening-id"]]) {
      expect(within(screen.getByRole("region", { name: "Sources" })).getByRole("link", { name: new RegExp(label!) }).getAttribute("href")).toBe(href);
    }
  });

  it("a newly compiled objective never inherits the previously saved constellation", async () => {
    mocks.request.mockImplementation(async (url: string, options: { body: string }) => url === "/api/constellations"
      ? { constellation: { id: "first-team" } }
      : proposal(JSON.parse(options.body).objective));
    render(<HumanCompiler initialObjective="Build the first customer team" />);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Build the first customer team");
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create Constellation" }));
    expect((await screen.findByRole("link", { name: "View constellation" })).getAttribute("href")).toBe("/constellations/first-team");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Build a different customer team" } });
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    await screen.findByRole("button", { name: "Create Constellation" });
    expect(screen.queryByRole("link", { name: "View constellation" })).toBeNull();
  });

  it("shows actual skill coverage and saves the exact trusted proposal without recompiling", async () => {
    mocks.request.mockImplementation(async (url: string) => url === "/api/constellations"
      ? { constellation: { id: "same-proposal-team" } }
      : { ...proposal("Build a React learning app"), candidates: [{ role: "Engineer", rationale: "Deliver the app", requiredSkills: ["React", "PostgreSQL"], roleFit: 50, compatibility: 24, matchedSkills: ["React"], missingSkills: ["PostgreSQL"], selectionReason: "Public skill evidence: React.", candidate: { id: "engineer-id", name: "Engineer", skills: ["React", "Painting"] } }], gaps: ["Confirm PostgreSQL"] });
    render(<HumanCompiler initialObjective="Build a React learning app" />);
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    expect(await screen.findByText("50% skill coverage")).toBeDefined();
    expect(screen.getByText(/Connection compatibility: 24\/100/)).toBeDefined();
    expect(screen.getByText("Still to confirm: PostgreSQL")).toBeDefined();
    expect(screen.queryByText("Painting")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create Constellation" }));
    await screen.findByRole("link", { name: "View constellation" });
    const calls = mocks.request.mock.calls;
    expect(calls.filter(([url]) => url === "/api/human-compiler")).toHaveLength(1);
    const save = calls.find(([url]) => url === "/api/constellations");
    expect(JSON.parse(save?.[1].body)).toMatchObject({ proposalId, candidateIds: ["engineer-id"], objective: "Build a React learning app" });
  });

  it("shows agent plan recovery without adding a successful turn or clearing the query", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("Agent queries used today.", 429, "PLAN_LIMIT_REACHED"));
    render(<AgentExperience initialPrompt="Find related people" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("link", { name: "Compare plans" })).getAttribute("href")).toBe("/billing#compare-plans-title");
    expect(screen.getByRole("alert").textContent).toContain("Agent queries used today.");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Find related people");
    expect(screen.queryByText("Grounded proposal")).toBeNull();
  });

  it("keeps a non-limit agent API message and offers no plan link", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("Provider unavailable.", 503, "PROVIDER_ERROR"));
    render(<AgentExperience initialPrompt="Find related people" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Provider unavailable.")).toBeDefined();
    expect(screen.queryByRole("link", { name: "Compare plans" })).toBeNull();
  });

  it("shows compiler plan recovery without treating a failed compile as a new result", async () => {
    mocks.request.mockRejectedValue(new NexusApiError("Compiler allowance reached.", 429, "PLAN_LIMIT_REACHED"));
    render(<HumanCompiler initialObjective="Build a new education team" />);
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    expect((await screen.findByRole("link", { name: "Compare plans" })).getAttribute("href")).toBe("/billing#compare-plans-title");
    expect(screen.getByRole("alert").textContent).toContain("Compiler allowance reached.");
    expect(screen.queryByRole("button", { name: "Create Constellation" })).toBeNull();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Build a new education team");
  });

  it("shares compiler save errors while keeping the grounded result available for retry", async () => {
    mocks.request.mockImplementation(async (url: string) => url === "/api/constellations"
      ? Promise.reject(new NexusApiError("Constellation allowance reached.", 429, "PLAN_LIMIT_REACHED"))
      : proposal("Build a new education team"));
    render(<HumanCompiler initialObjective="Build a new education team" />);
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create Constellation" }));
    expect((await screen.findByRole("link", { name: "Compare plans" })).getAttribute("href")).toBe("/billing#compare-plans-title");
    expect(screen.getByRole("button", { name: "Create Constellation" }).hasAttribute("disabled")).toBe(false);
    expect(screen.getByText("Build a new education team", { selector: "h2" })).toBeDefined();
  });

  it("does not add a new agent answer when a later query reaches the limit", async () => {
    mocks.request.mockResolvedValueOnce({ response: { answer: "A grounded first answer.", sources: [] } })
      .mockRejectedValueOnce(new NexusApiError("No agent queries left.", 429, "PLAN_LIMIT_REACHED"));
    render(<AgentExperience initialPrompt="Find a first connection" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("A grounded first answer.");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Find another connection" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("link", { name: "Compare plans" });
    expect(screen.getAllByText("A grounded first answer.")).toHaveLength(1);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Find another connection");
  });

  it("clears an older compiler result when a new compile reaches the limit", async () => {
    mocks.request.mockResolvedValueOnce(proposal("Build the first customer team"))
      .mockRejectedValueOnce(new NexusApiError("No compiler runs left.", 429, "PLAN_LIMIT_REACHED"));
    render(<HumanCompiler initialObjective="Build the first customer team" />);
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    await screen.findByRole("button", { name: "Create Constellation" });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Build a second customer team" } });
    fireEvent.click(screen.getByRole("button", { name: "Compile the team" }));
    await screen.findByRole("link", { name: "Compare plans" });
    expect(screen.queryByRole("button", { name: "Create Constellation" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Build the first customer team" })).toBeNull();
  });
});
