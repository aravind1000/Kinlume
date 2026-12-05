import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentScope } from "@/lib/validation/agent";
import { agentQuerySchema } from "@/lib/validation/agent";
import { ApiError } from "@/lib/http/errors";

const mocks = vi.hoisted(() => ({ user: vi.fn(), usage: vi.fn(), search: vi.fn(), reproject: vi.fn(), matches: vi.fn(), answer: vi.fn(), analytics: vi.fn(), restrictions: vi.fn(), excluded: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { user: { findUnique: mocks.user }, analyticsEvent: { create: mocks.analytics } } }));
vi.mock("@/ai/services/nexus-ai", () => ({ answerAgentQueryAudited: async (...args: unknown[]) => ({ response: await mocks.answer(...args), provenance: { mode: "AI", provider: "gemini" } }), proposeConstellation: vi.fn() }));
vi.mock("@/server/services/search-service", () => ({ globalSearch: mocks.search, reprojectSearchSources: mocks.reproject }));
vi.mock("@/server/services/matching-service", () => ({ showMatches: mocks.matches, findTeamCandidates: vi.fn() }));
vi.mock("@/server/services/usage-service", () => ({ consumeUsage: mocks.usage, consumeUsageWithClient: vi.fn() }));
vi.mock("@/server/services/moderation-projection-service", () => ({ activeRestrictionSet: mocks.restrictions, moderationExcludedUserIds: mocks.excluded }));
vi.mock("@/server/services/moderation-policy", () => ({ evaluateContent: vi.fn() }));
vi.mock("@/server/services/moderated-mutation-service", () => ({ executeModeratedMutation: vi.fn() }));

import { queryNexusAgent } from "@/server/services/agent-service";
type Source = { type: string; id: string; label: string };
const empty = () => ({ people: [], opportunities: [], circles: [], events: [], projects: [] });
const searchResults = () => ({ people: [{ id: "person", name: "Public person", headline: "Public headline", skills: ["Kubernetes"], privateGoals: ["Never forward this"] }], opportunities: [{ id: "opportunity", title: "Kubernetes project", privateBudget: 90 }], circles: [{ id: "circle", name: "Kubernetes practitioners", description: "Not needed by the model" }], events: [{ id: "event", title: "Kubernetes workshop", meetingUrl: "https://private.invalid" }], projects: [{ id: "project", title: "Ignored project" }] });
const unrestricted = () => ({ has: () => false, ids: () => new Set<string>() });
const generatedAnswer = "These are the supplied public records. Review the linked profiles and confirm availability with each person before planning a collaboration.";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue({ planCode: "FREE" }); mocks.usage.mockResolvedValue({ used: 1, remaining: 9 });
  mocks.search.mockResolvedValue(searchResults()); mocks.matches.mockResolvedValue({ matches: [] });
  mocks.restrictions.mockResolvedValue(unrestricted()); mocks.excluded.mockResolvedValue(new Set());
  mocks.reproject.mockImplementation(async (_userId: string, sources: Source[]) => {
    const result = await mocks.search.mock.results.at(-1)?.value ?? empty();
    const recommended = await mocks.matches.mock.results.at(-1)?.value;
    const restrictions = await mocks.restrictions(); const excluded: Set<string> = await mocks.excluded();
    const requested = new Set(sources.map(({ id }) => id));
    return { ...result,
      people: [...result.people, ...(recommended?.matches ?? []).map(({ candidate }: { candidate: { id: string; name: string; headline: string } }) => candidate)].filter((row) => requested.has(row.id) && !excluded.has(row.id)),
      opportunities: result.opportunities.filter((row: { id: string }) => requested.has(row.id) && !restrictions.has("OPPORTUNITY", row.id)),
      circles: result.circles.filter((row: { id: string }) => requested.has(row.id) && !restrictions.has("CIRCLE", row.id)),
      events: result.events.filter((row: { id: string }) => requested.has(row.id) && !restrictions.has("EVENT", row.id)),
    };
  });
  mocks.answer.mockImplementation(async (_query: string, sources: Source[]) => ({ answer: generatedAnswer, action: "SHOW_PEOPLE", sources, entityIds: sources.map(({ id }) => id), followUps: ["Should I draft an introduction?"] }));
});

describe("Agent scoped grounding", () => {
  it.each([
    ["people", "user", "SHOW_PEOPLE"], ["opportunities", "opportunity", "SHOW_OPPORTUNITIES"], ["circles", "circle", "SHOW_CIRCLES"], ["events", "event", "SHOW_EVENTS"],
  ] as const)("restricts %s retrieval evidence and response actions", async (scope, type, action) => {
    const result = await queryNexusAgent("viewer", "Find someone who understands Kubernetes", scope);
    expect(mocks.search).toHaveBeenCalledExactlyOnceWith("viewer", "Kubernetes", 6, { type: scope, offset: 0 });
    expect(mocks.matches).not.toHaveBeenCalled();
    const submitted = mocks.answer.mock.calls[0]![1] as Source[];
    expect(submitted).toHaveLength(1); expect(submitted[0]?.type).toBe(type);
    expect(result.scope).toBe(scope); expect(result.response.action).toBe(action);
    expect(result.response.sources).toEqual(submitted.map(({ type, id, label }) => ({ type, id, label }))); expect(result.response.entityIds).toEqual([submitted[0]!.id]);
    expect(result.response.followUps).toHaveLength(1);
    expect(result.response.answer).toBe(generatedAnswer);
    expect(result.provenance.mode).toBe("AI");
    expect(JSON.stringify(submitted)).not.toMatch(/Never forward|privateBudget|meetingUrl/);
    expect(mocks.usage).toHaveBeenCalledExactlyOnceWith("viewer", "FREE", "AI_QUERY");
  });

  it("keeps the old two-argument API and meters generic newly surfaced people", async () => {
    mocks.search.mockResolvedValue(empty());
    mocks.matches.mockResolvedValue({ matches: [{ candidate: { id: "recommended", name: "Public person", headline: "Builder", privateNeeds: ["Hidden context"] } }] });
    const result = await queryNexusAgent("viewer", "Who can help with my product?");
    expect(result.scope).toBe("all"); expect(mocks.matches).toHaveBeenCalledExactlyOnceWith("viewer", 6);
    expect(mocks.answer).toHaveBeenCalledWith("Who can help with my product?", [{ type: "user", id: "recommended", label: "Public person — Builder" }], "viewer", expect.objectContaining({ scope: "all" }));
  });

  it("does not pad a specific expertise search with arbitrary recommendation cards", async () => {
    mocks.search.mockResolvedValue(empty());
    mocks.matches.mockResolvedValue({ matches: [{ candidate: { id: "irrelevant", name: "Unrelated person" } }] });
    const result = await queryNexusAgent("viewer", "Find an expert in distributed systems", "people");
    expect(mocks.search).toHaveBeenCalledWith("viewer", expect.stringContaining("distributed systems"), 6, { type: "people", offset: 0 });
    expect(mocks.matches).not.toHaveBeenCalled(); expect(result.response.sources).toEqual([]);
    expect(result.response.answer).toContain("could not find a grounded result");
  });

  it("preserves quoted search phrases and normalizes a basic product-designer request", async () => {
    await queryNexusAgent("viewer", 'Find someone who knows "C++"', "people");
    expect(mocks.search).toHaveBeenLastCalledWith("viewer", "C++", 6, { type: "people", offset: 0, exactPhrase: true });
    await queryNexusAgent("viewer", "I need a product designer for my startup", "people");
    expect(mocks.search).toHaveBeenLastCalledWith("viewer", "product design", 6, { type: "people", offset: 0 });
  });

  it("never charges discovery for non-people scopes even if a prompt asks who to meet", async () => {
    await queryNexusAgent("viewer", "Who should I meet this week?", "events");
    expect(mocks.matches).not.toHaveBeenCalled(); expect(mocks.usage).toHaveBeenCalledTimes(1);
  });

  it("removes restricted entities before AI and newly restricted sources after AI", async () => {
    mocks.excluded.mockResolvedValue(new Set(["person"]));
    mocks.restrictions.mockResolvedValueOnce({ has: (type: string, id: string) => type === "CIRCLE" && id === "circle", ids: () => new Set() }).mockResolvedValueOnce({ has: (type: string, id: string) => type === "EVENT" && id === "event", ids: () => new Set() });
    const result = await queryNexusAgent("viewer", "Kubernetes");
    expect((mocks.answer.mock.calls[0]![1] as Source[]).map(({ id }) => id)).toEqual(["opportunity", "event"]);
    expect(result.response.sources.map(({ id }) => id)).toEqual(["opportunity"]);
    expect(result.response.answer).not.toBe(generatedAnswer);
    expect(result.response.entityIds).toEqual(["opportunity"]);
  });

  it("replaces fabricated or out-of-scope references and labels with canonical facts", async () => {
    mocks.answer.mockResolvedValue({ answer: "A secret person is guaranteed to solve your startup.", action: "SHOW_CIRCLES", sources: [{ type: "user", id: "person", label: "Invented private qualification" }, { type: "circle", id: "circle", label: "Wrong scope" }], entityIds: ["person", "fabricated"], followUps: ["Tell me their private details"] });
    const result = await queryNexusAgent("viewer", "Kubernetes", "people");
    expect(result.response).toMatchObject({ action: "SHOW_PEOPLE", sources: [{ type: "user", id: "person", label: "Public person — Public headline" }], entityIds: ["person"] });
    expect(result.response.answer).not.toMatch(/secret|guaranteed|startup/);
  });

  it("does not retain model claims when no authorized evidence exists", async () => {
    mocks.search.mockResolvedValue(empty());
    mocks.answer.mockResolvedValue({ answer: "I found someone privately matching your request.", action: "SHOW_PEOPLE", entityIds: [], sources: [], followUps: [] });
    const result = await queryNexusAgent("viewer", "Kubernetes", "people");
    expect(result.response.sources).toEqual([]); expect(result.response.answer).toContain("could not find a grounded result");
  });

  it.each(["", "  ", "Found someone."])("replaces missing or inadequate replies with useful authorized evidence: %j", async (answer) => {
    mocks.answer.mockResolvedValue({ answer, action: "SHOW_PEOPLE", entityIds: ["person"], sources: [{ type: "user", id: "person", label: "Public person — Public headline" }], followUps: [] });
    const result = await queryNexusAgent("viewer", "Kubernetes", "people");
    expect(result.response.answer.length).toBeGreaterThan(400);
    expect(result.response.answer).toContain("Public skill: Kubernetes");
    expect(result.provenance.mode).toBe("FALLBACK");
  });

  it("does not discard a validated answer when only analytics persistence fails", async () => {
    mocks.analytics.mockRejectedValueOnce(new Error("Synthetic metrics unavailable"));
    const result = await queryNexusAgent("viewer", "Kubernetes", "people");
    expect(result.response.answer).toBe(generatedAnswer);
  });

  it("discards generated prose when the same source ID loses a public headline or skill during generation", async () => {
    mocks.reproject.mockResolvedValueOnce(searchResults()).mockResolvedValueOnce({ ...empty(), people: [{ id: "person", name: "Public person", headline: null, skills: [] }] });
    mocks.answer.mockResolvedValue({ answer: "Public person has Public headline and Public skill: Kubernetes. This formerly public detail must no longer appear in the final answer after privacy changes.", action: "SHOW_PEOPLE", sources: [{ type: "user", id: "person", label: "Public person — Public headline" }], entityIds: ["person"], followUps: [] });
    const result = await queryNexusAgent("viewer", "Find a Kubernetes expert", "people");
    expect(result.response.sources).toEqual([{ type: "user", id: "person", label: "Public person" }]);
    expect(result.response.answer).not.toMatch(/Public headline|Public skill: Kubernetes|formerly public detail/);
    expect(result.provenance.mode).toBe("FALLBACK");
    expect(mocks.usage).toHaveBeenCalledTimes(1); expect(mocks.matches).not.toHaveBeenCalled();
  });

  it("does not imply a reconnection or introduction tool was run", async () => {
    mocks.answer.mockResolvedValue({ answer: "I reviewed your conversations and drafted an introduction.", action: "RECONNECT", sources: [], entityIds: [], followUps: ["Send it?"] });
    const result = await queryNexusAgent("viewer", "Who should I reconnect with?");
    expect(mocks.matches).not.toHaveBeenCalled(); expect(result.response.action).toBe("NONE");
    expect(result.response.answer).not.toContain("reviewed your conversations"); expect(result.response.followUps.join(" ")).not.toContain("Send it?");
  });

  it("filters explicit scopes before the twelve-source cap and removes duplicate source IDs", async () => {
    mocks.search.mockResolvedValue({ ...searchResults(), people: Array.from({ length: 15 }, (_, index) => ({ id: `person${index}`, name: `Person ${index}` })), events: [{ id: "event", title: "Workshop" }, { id: "event", title: "Workshop" }] });
    const result = await queryNexusAgent("viewer", "Kubernetes", "events");
    expect(result.response.sources).toEqual([{ type: "event", id: "event", label: "Workshop" }]);
    await queryNexusAgent("viewer", "Kubernetes");
    expect((mocks.answer.mock.calls[1]![1] as Source[])).toHaveLength(12);
  });

  it("validates query bounds, unknown scopes and unexpected fields before consuming credits", async () => {
    expect(agentQuerySchema.parse({ query: " React " })).toEqual({ query: "React", scope: "all" });
    for (const body of [{ query: "ab" }, { query: "x".repeat(2001) }, { query: "React", scope: "private" }, { query: "React", userId: "another-member" }]) expect(agentQuerySchema.safeParse(body).success).toBe(false);
    await expect(queryNexusAgent("viewer", "React", "private" as AgentScope)).rejects.toMatchObject({ status: 400 });
    expect(mocks.user).not.toHaveBeenCalled(); expect(mocks.usage).not.toHaveBeenCalled();
  });

  it("stops retrieval and provider work at the plan limit", async () => {
    mocks.usage.mockRejectedValueOnce(new ApiError(403, "PLAN_LIMIT_REACHED", "AI query allowance reached"));
    await expect(queryNexusAgent("viewer", "Kubernetes", "people")).rejects.toMatchObject({ code: "PLAN_LIMIT_REACHED" });
    expect(mocks.search).not.toHaveBeenCalled(); expect(mocks.answer).not.toHaveBeenCalled(); expect(mocks.analytics).not.toHaveBeenCalled();
  });

  it("does not fabricate results after search failure and stores no query or private source text in analytics", async () => {
    mocks.search.mockRejectedValueOnce(new Error("Search unavailable"));
    await expect(queryNexusAgent("viewer", "Kubernetes", "people")).rejects.toThrow("Search unavailable");
    expect(mocks.answer).not.toHaveBeenCalled(); expect(mocks.analytics).not.toHaveBeenCalled();
    await queryNexusAgent("viewer", "Kubernetes", "people");
    expect(mocks.analytics).toHaveBeenCalledWith({ data: { userId: "viewer", type: "AGENT_QUERY", metadata: { action: "SHOW_PEOPLE", sourceCount: 1, scope: "people" } } });
  });
});
