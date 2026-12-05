import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: vi.fn(), activeUser: vi.fn(), audit: vi.fn(), analytics: vi.fn(), usage: vi.fn(), usageTx: vi.fn(),
  evaluate: vi.fn(), moderated: vi.fn(), propose: vi.fn(), answer: vi.fn(), search: vi.fn(), teamCandidates: vi.fn(), matches: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { user: { findUnique: mocks.user }, auditLog: { create: mocks.audit }, analyticsEvent: { create: mocks.analytics } } }));
vi.mock("@/ai/services/nexus-ai", () => ({ proposeConstellation: mocks.propose, answerAgentQueryAudited: async (...args: unknown[]) => ({ response: await mocks.answer(...args), provenance: { mode: "LOCAL", notice: "Local test provider" } }) }));
vi.mock("@/server/services/matching-service", () => ({ findTeamCandidates: mocks.teamCandidates, showMatches: mocks.matches }));
vi.mock("@/server/services/usage-service", () => ({ consumeUsage: mocks.usage, consumeUsageWithClient: mocks.usageTx }));
vi.mock("@/server/services/search-service", () => ({ globalSearch: mocks.search, reprojectSearchSources: async () => ({ people: [{ id: "person", name: "Public person", headline: "Builder" }], opportunities: [], circles: [], events: [], projects: [] }) }));
vi.mock("@/server/services/moderation-policy", () => ({ evaluateContent: mocks.evaluate }));
vi.mock("@/server/services/moderated-mutation-service", () => ({ executeModeratedMutation: mocks.moderated }));
vi.mock("@/server/services/moderation-projection-service", () => ({
  activeRestrictionSet: vi.fn().mockResolvedValue({ has: () => false, ids: () => new Set() }),
  moderationExcludedUserIds: vi.fn().mockResolvedValue(new Set()),
}));

import { compileTeam, queryNexusAgent } from "@/server/services/agent-service";

const roles = [
  { role: "Product lead", rationale: "Validate outcomes", requiredSkills: ["Product strategy", "User research"] },
  { role: "Security lead", rationale: "Protect user data", requiredSkills: ["Security"] },
];
const candidate = (id: string, skills: string[], score = 85) => ({ score, candidate: { id, name: `Person ${id}`, headline: "Public headline", skills } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue({ planCode: "FREE" });
  mocks.activeUser.mockResolvedValue({ planCode: "FREE" });
  mocks.usage.mockResolvedValue({ used: 1, remaining: 2 });
  mocks.usageTx.mockResolvedValue({ used: 1, remaining: 2 });
  mocks.evaluate.mockImplementation(async (input) => ({
    actorId: input.actorId, surface: input.surface, sourceId: input.sourceId, contentHash: "hash",
    decision: "ALLOW", labels: [], confidence: 0, provider: "mock", durationMs: 1, attempts: 1, evaluatedAt: new Date(),
  }));
  mocks.moderated.mockImplementation(async (input) => {
    const evaluation = await input.evaluate();
    const tx = { user: { findFirst: mocks.activeUser }, auditLog: { create: mocks.audit } };
    await input.authorize(tx);
    if (evaluation.decision === "HOLD") throw Object.assign(new Error("held"), { status: 422, code: "CONTENT_HELD" });
    return input.publish(tx);
  });
  mocks.propose.mockResolvedValue({ objective: "Launch a secure product", roles, gaps: [] });
  mocks.teamCandidates.mockResolvedValue([]);
  mocks.audit.mockResolvedValue({ id: "audit" });
  mocks.analytics.mockResolvedValue({ id: "analytics" });
  mocks.search.mockResolvedValue({ people: [], opportunities: [], circles: [], events: [] });
  mocks.answer.mockResolvedValue({ action: "SHOW_PEOPLE", answer: "Grounded results" });
  mocks.matches.mockResolvedValue({ matches: [] });
});

describe("grounded team compiler orchestration", () => {
  it("retrieves candidates for actual proposed skills instead of general top matches", async () => {
    mocks.teamCandidates.mockResolvedValue([candidate("product", ["Product strategy"])]);
    const result = await compileTeam("owner", "Launch a secure product");
    expect(mocks.propose).toHaveBeenCalledWith("Launch a secure product", "owner");
    expect(mocks.teamCandidates).toHaveBeenCalledWith("owner", ["Product strategy", "User research", "Security"], 100);
    expect(mocks.matches).not.toHaveBeenCalled();
    expect(result.candidates[0]).toMatchObject({ role: "Product lead", candidate: { id: "product" }, roleFit: 50, compatibility: 85, missingSkills: ["User research"] });
    expect(result.candidates[1]).toMatchObject({ role: "Security lead", candidate: null, roleFit: null });
    expect(result.gaps.join(" ")).toContain("User research");
    expect(result.gaps.join(" ")).toContain("Security lead");
  });

  it("never surfaces hidden graph fields or uses matching-only skills as role evidence", async () => {
    mocks.teamCandidates.mockResolvedValue([{
      ...candidate("public-person", ["Product strategy"]),
      explanation: "Secret matching-only explanation",
      candidate: {
        ...candidate("public-person", ["Product strategy"]).candidate,
        email: "private-account@example.test", profile: { secret: "private-profile-context" },
        matchingOnlySkills: ["Security"], privateSkills: ["User research"],
      },
    }]);
    const result = await compileTeam("owner", "Launch a secure product");
    expect(result.candidates[0]).toMatchObject({ roleFit: 50, candidate: { id: "public-person", skills: ["Product strategy"] } });
    expect(result.candidates[1]?.candidate).toBeNull();
    const serialized = JSON.stringify({ result, audit: mocks.audit.mock.calls });
    for (const secret of ["private-account@example.test", "private-profile-context", "Secret matching-only explanation", "matchingOnlySkills", "privateSkills"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(Object.keys(result.candidates[0]!.candidate!)).toEqual(["id", "name", "headline", "skills"]);
  });

  it("persists an owner-bound expiring proposal with the exact returned role-person mapping", async () => {
    const start = Date.now();
    mocks.teamCandidates.mockResolvedValue([candidate("security", ["Security"])]);
    const result = await compileTeam("owner", "Launch a secure product");
    expect(result.proposalId).toMatch(/^[a-f\d-]{36}$/);
    expect(Date.parse(result.expiresAt)).toBeGreaterThanOrEqual(start + 30 * 60_000);
    expect(Date.parse(result.expiresAt)).toBeLessThanOrEqual(Date.now() + 30 * 60_000);
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(mocks.audit.mock.calls[0]?.[0]).toEqual({ data: {
      id: result.proposalId, actorId: "owner", action: "TEAM_PROPOSAL_CREATED", entityType: "TeamProposal", entityId: result.proposalId,
      metadata: { objective: result.objective, candidates: result.candidates, gaps: result.gaps, proposalGaps: [], algorithmVersion: "grounded-assignment-v2", expiresAt: result.expiresAt },
    } });
    expect(result.candidates.map(({ candidate: item }) => item?.id ?? null)).toEqual([null, "security"]);
    expect(mocks.usageTx).toHaveBeenCalledExactlyOnceWith(expect.anything(), "owner", "FREE", "HUMAN_COMPILER");
    expect(mocks.moderated).toHaveBeenCalledOnce();
    expect(mocks.moderated.mock.calls[0]?.[0]).toMatchObject({
      subject: { type: "CONSTELLATION", id: result.proposalId },
      evidence: { content: "Launch a secure product" },
    });
    expect(mocks.evaluate).toHaveBeenCalledExactlyOnceWith({
      actorId: "owner", surface: "CONSTELLATION_OBJECTIVE", content: "Launch a secure product", sourceId: result.proposalId,
    });
  });

  it("leaves an empty authorized candidate pool explicit and does not invent people", async () => {
    const result = await compileTeam("owner", "Launch a secure product");
    expect(result.candidates.every(({ candidate: item, roleFit }) => item === null && roleFit === null)).toBe(true);
    expect(result.gaps).toHaveLength(2);
  });

  it("does not charge or generate a proposal for an unknown user", async () => {
    mocks.user.mockResolvedValue(null);
    await expect(compileTeam("missing", "Launch a secure product")).rejects.toMatchObject({ status: 404 });
    expect(mocks.usageTx).not.toHaveBeenCalled();
    expect(mocks.evaluate).not.toHaveBeenCalled();
    expect(mocks.propose).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("records a held objective without charging, invoking AI, retrieving people, or persisting a proposal", async () => {
    mocks.evaluate.mockResolvedValueOnce({
      actorId: "owner", surface: "CONSTELLATION_OBJECTIVE", sourceId: "proposal", contentHash: "hash",
      decision: "HOLD", labels: ["unsafe"], confidence: 0.99, provider: "mock", durationMs: 1, attempts: 1, evaluatedAt: new Date(),
    });
    await expect(compileTeam("owner", "Launch a secure product")).rejects.toMatchObject({ status: 422, code: "CONTENT_HELD" });
    expect(mocks.propose).not.toHaveBeenCalled();
    expect(mocks.teamCandidates).not.toHaveBeenCalled();
    expect(mocks.usageTx).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("does not persist or return an ungrounded fallback when retrieval fails", async () => {
    mocks.teamCandidates.mockRejectedValueOnce(new Error("Candidate retrieval unavailable"));
    await expect(compileTeam("owner", "Launch a secure product")).rejects.toThrow("Candidate retrieval unavailable");
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("meters newly surfaced discovery cards when the agent recommends people", async () => {
    mocks.matches.mockResolvedValue({ matches: [{ candidate: { id: "person", name: "Public person", headline: "Builder" } }] });
    await queryNexusAgent("owner", "Who can help with my product?");
    expect(mocks.matches).toHaveBeenCalledExactlyOnceWith("owner", 6);
    expect(mocks.answer).toHaveBeenCalledWith("Who can help with my product?", [{ type: "user", id: "person", label: "Public person — Builder" }], "owner", expect.objectContaining({ scope: "all" }));
    expect(mocks.usage).toHaveBeenCalledExactlyOnceWith("owner", "FREE", "AI_QUERY");
  });
});
