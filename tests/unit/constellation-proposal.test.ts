import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { constellationCreateSchema } from "@/lib/validation/agent";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(), lock: vi.fn(), viewer: vi.fn(), people: vi.fn(), create: vi.fn(), existing: vi.fn(), audit: vi.fn(), snapshot: vi.fn(), analytics: vi.fn(), compile: vi.fn(), check: vi.fn(),
  restriction: vi.fn(), restrictions: vi.fn(), profiles: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { $transaction: mocks.transaction, auditLog: { findFirst: mocks.snapshot }, contentRestriction: { findFirst: mocks.restriction } } }));
vi.mock("@/server/services/agent-service", () => ({ compileTeam: mocks.compile }));
vi.mock("@/ai/services/nexus-ai", () => ({ summarizeConversation: vi.fn() }));
vi.mock("@/server/providers/moderation", () => ({ getModerationProvider: () => ({ checkText: async () => ({ decision: "ALLOW", labels: [], confidence: 0.99, provider: "test", durationMs: 1, attempts: 1 }) }) }));
import { createConstellation } from "@/server/services/constellation-service";

const proposalId = "11111111-1111-4111-8111-111111111111";
const objective = "Launch a secure product";
function proposal() {
  return {
    objective, algorithmVersion: "grounded-assignment-v2", expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    candidates: [
      { role: "Product lead", rationale: "Validate outcomes", requiredSkills: ["Product strategy"], candidate: null, roleFit: null },
      { role: "Security lead", rationale: "Protect user data", requiredSkills: ["Security", "Java"], candidate: { id: "security", name: "Previously public name", skills: ["Security", "Java"] }, roleFit: 100, compatibility: 99 },
    ],
    gaps: ["No strong grounded candidate found for Product lead. Required skills: Product strategy."], proposalGaps: [],
  };
}
function person(id: string, skills: string[]) { return { id, skills: skills.map((name) => ({ skill: { name } })) }; }

beforeEach(() => {
  vi.clearAllMocks();
  mocks.transaction.mockImplementation(async (operation: (tx: unknown) => Promise<unknown>) => operation({
    $queryRaw: mocks.lock,
    user: { findFirst: mocks.viewer, findMany: mocks.people },
    constellation: { create: mocks.create, findFirst: mocks.existing },
    auditLog: { update: mocks.audit }, analyticsEvent: { create: mocks.analytics },
    moderationCheck: { create: mocks.check },
    contentRestriction: { findFirst: mocks.restriction, findMany: mocks.restrictions }, profile: { findMany: mocks.profiles },
  }));
  mocks.lock.mockResolvedValue([{ metadata: proposal() }]);
  mocks.viewer.mockResolvedValue({ id: "owner" });
  mocks.people.mockResolvedValue([person("security", ["Security", "Java"])]);
  mocks.create.mockImplementation(async ({ data }: { data: unknown }) => ({ id: "constellation", ...data as object }));
  mocks.audit.mockResolvedValue({ id: proposalId });
  mocks.analytics.mockResolvedValue({ id: "analytics" });
  mocks.check.mockResolvedValue({ id: "moderation-check" });
  mocks.snapshot.mockResolvedValue({ metadata: proposal() });
  mocks.restriction.mockResolvedValue(null);
  mocks.restrictions.mockResolvedValue([]);
  mocks.profiles.mockResolvedValue([]);
  mocks.compile.mockResolvedValue({ proposalId, objective });
});

describe("trusted team proposal consumption", () => {
  it.each([
    ["P2034", undefined],
    ["P2010", "40001"],
    ["P2010", "40P01"],
  ])("retries an aborted transaction for %s / %s without recompiling or duplicating a saved proposal", async (code, sqlState) => {
    const error = new Prisma.PrismaClientKnownRequestError("Transaction aborted", { code: code!, clientVersion: "test", meta: sqlState ? { code: sqlState } : undefined });
    mocks.lock.mockRejectedValueOnce(error);
    const result = await createConstellation("owner", objective, "PRIVATE", ["security"], proposalId);
    expect(result.constellation.id).toMatch(/^constellation_[a-f0-9]{64}$/);
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.analytics).toHaveBeenCalledTimes(1);
    expect(mocks.compile).not.toHaveBeenCalled();
  });

  it("stops after three serialization failures and preserves the original error", async () => {
    const error = new Prisma.PrismaClientKnownRequestError("Could not serialize access due to concurrent update", { code: "P2010", clientVersion: "test", meta: { code: "40001" } });
    mocks.lock.mockRejectedValue(error);
    await expect(createConstellation("owner", objective, "PRIVATE", ["security"], proposalId)).rejects.toBe(error);
    expect(mocks.transaction).toHaveBeenCalledTimes(3);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([
    ["P2010", "23505"],
    ["P2010", "42501"],
    ["P2010", undefined],
    ["P2002", undefined],
    ["P2028", undefined],
  ])("does not retry unrelated %s / %s failures", async (code, sqlState) => {
    const error = new Prisma.PrismaClientKnownRequestError("Nonretryable query failure", { code: code!, clientVersion: "test", meta: sqlState ? { code: sqlState } : undefined });
    mocks.lock.mockRejectedValue(error);
    await expect(createConstellation("owner", objective, "PRIVATE", ["security"], proposalId)).rejects.toBe(error);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("does not infer retries from message text or an arbitrary error object", async () => {
    const error = Object.assign(new Error("could not serialize access 40001"), { code: "P2010", meta: { code: "40001" } });
    mocks.lock.mockRejectedValue(error);
    await expect(createConstellation("owner", objective, "PRIVATE", ["security"], proposalId)).rejects.toBe(error);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
  });

  it("maps people by proposal identity despite preceding role gaps and never recompiles on save", async () => {
    const result = await createConstellation("owner", objective, "CONNECTIONS_ONLY", ["security"], proposalId);
    expect(mocks.compile).not.toHaveBeenCalled();
    expect(mocks.create.mock.calls[0]?.[0].data.members.create).toEqual([expect.objectContaining({ userId: "security", role: "Security lead", compatibility: 100, status: "PROPOSED" })]);
    expect(mocks.create.mock.calls[0]?.[0].data.compatibility).toBe(50);
    expect(mocks.create.mock.calls[0]?.[0].data.conversation.create.participants.create).toEqual({ userId: "owner" });
    expect(result.gaps).toContain("No grounded candidate selected for Product lead.");
    expect(JSON.stringify(mocks.create.mock.calls)).not.toContain("Previously public name");
    expect(mocks.transaction.mock.calls[0]?.[1]).toMatchObject({ isolationLevel: "Serializable" });
    expect(mocks.lock.mock.calls[0]?.slice(1)).toEqual([proposalId, "owner"]);
    expect(mocks.lock.mock.calls[0]?.[0].join(" ")).toContain("FOR UPDATE");
  });

  it("recalculates coverage from current public skills rather than stored compatibility", async () => {
    mocks.people.mockResolvedValue([person("security", ["Security"])]);
    const result = await createConstellation("owner", objective, "PRIVATE", undefined, proposalId);
    expect(mocks.create.mock.calls[0]?.[0].data.members.create[0]).toMatchObject({ userId: "security", role: "Security lead", compatibility: 50 });
    expect(result.gaps).toContain("Confirm remaining requirements for Security lead: Java.");
    const query = mocks.people.mock.calls[0]?.[0];
    expect(query.select.skills.where).toEqual({ visibility: "PUBLIC" });
    expect(query.where).toMatchObject({ discoverable: true, discoveryMode: "VISIBLE", status: "ACTIVE", preference: { is: { defaultProfileVisibility: { not: "PRIVATE" } } } });
    expect(query.where.receivedBlocks).toBeDefined();
    expect(query.where.initiatedBlocks).toBeDefined();
    expect(query.where.receivedReports).toBeDefined();
    expect(query.where.submittedReports).toBeDefined();
  });

  it.each([[], [person("security", ["Marketing"])]])("leaves changed eligibility or insufficient public evidence as a gap", async (...people) => {
    mocks.people.mockResolvedValue(people);
    const result = await createConstellation("owner", objective, "PRIVATE", undefined, proposalId);
    expect(mocks.create.mock.calls[0]?.[0].data.members.create).toEqual([]);
    expect(mocks.create.mock.calls[0]?.[0].data.compatibility).toBe(0);
    expect(result.gaps.join(" ")).toMatch(/no longer/);
  });

  it("rejects non-proposed user IDs instead of borrowing another person's role or score", async () => {
    await expect(createConstellation("owner", objective, "PRIVATE", ["unrelated-user"], proposalId)).rejects.toMatchObject({ status: 400 });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.people).not.toHaveBeenCalled();
  });

  it("treats an explicitly empty selection as empty instead of silently restoring candidates", async () => {
    await createConstellation("owner", objective, "PRIVATE", [], proposalId);
    expect(mocks.people).not.toHaveBeenCalled();
    expect(mocks.create.mock.calls[0]?.[0].data.members.create).toEqual([]);
  });

  it("rejects missing, unauthorized, malformed, and expired proposals without compiling", async () => {
    for (const rows of [[], [{ metadata: { objective } }]]) {
      mocks.lock.mockResolvedValueOnce(rows);
      await expect(createConstellation("owner", objective, "PRIVATE", undefined, proposalId)).rejects.toMatchObject({ status: 404 });
    }
    mocks.lock.mockResolvedValueOnce([{ metadata: { ...proposal(), expiresAt: new Date(Date.now() - 1_000).toISOString() } }]);
    await expect(createConstellation("owner", objective, "PRIVATE", undefined, proposalId)).rejects.toMatchObject({ status: 409 });
    expect(mocks.compile).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("rejects objective changes instead of applying an old team's proposal to a new objective", async () => {
    await expect(createConstellation("owner", "An entirely different objective", "PRIVATE", undefined, proposalId)).rejects.toMatchObject({ status: 409 });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("atomically records consumption and returns the same constellation on repeated saves", async () => {
    const first = await createConstellation("owner", objective, "PRIVATE", ["security", "security"], proposalId);
    const metadata = mocks.audit.mock.calls[0]?.[0].data.metadata;
    expect(metadata).toMatchObject({ savedConstellationId: first.constellation.id, savedGaps: first.gaps, savedSelection: { candidateIds: ["security"], visibility: "PRIVATE" } });
    mocks.lock.mockResolvedValue([{ metadata: { ...metadata, expiresAt: new Date(Date.now() - 1_000).toISOString() } }]);
    mocks.snapshot.mockResolvedValue({ metadata });
    mocks.existing.mockResolvedValue(first.constellation);
    expect(await createConstellation("owner", objective, "PRIVATE", ["security"], proposalId)).toEqual(first);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.analytics).toHaveBeenCalledTimes(1);
    expect(mocks.existing).toHaveBeenCalledWith(expect.objectContaining({ where: { id: first.constellation.id, creatorId: "owner" } }));
    await expect(createConstellation("owner", objective, "PUBLIC", ["security"], proposalId)).rejects.toMatchObject({ status: 409 });
  });

  it("keeps the backward-compatible create endpoint to one compilation", async () => {
    await createConstellation("owner", objective, "PRIVATE");
    expect(mocks.compile).toHaveBeenCalledExactlyOnceWith("owner", objective);
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it("rejects a removed proposal before reading or consuming its contents", async () => {
    mocks.restriction.mockResolvedValue({ id: "restriction" });
    await expect(createConstellation("owner", objective, "PRIVATE", ["security"], proposalId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.snapshot).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("rechecks moderation exclusions when consuming a previously visible candidate", async () => {
    mocks.restrictions.mockResolvedValue([{ subjectType: "PROFILE", subjectId: "removed-profile" }]);
    mocks.profiles.mockResolvedValue([{ userId: "security" }]);
    mocks.people.mockResolvedValue([]);
    const result = await createConstellation("owner", objective, "PRIVATE", ["security"], proposalId);
    expect(mocks.people).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { in: ["security"], not: "owner", notIn: ["security"] } }) }));
    expect(mocks.create.mock.calls[0]?.[0].data.members.create).toEqual([]);
    expect(result.gaps.join(" ")).toContain("no longer available");
  });

  it("validates optional proposal identifiers at the HTTP boundary", () => {
    expect(constellationCreateSchema.parse({ objective, proposalId })).toMatchObject({ objective, proposalId });
    expect(constellationCreateSchema.safeParse({ objective, proposalId: "not-an-id" }).success).toBe(false);
    expect(constellationCreateSchema.safeParse({ objective }).success).toBe(true);
  });
});
