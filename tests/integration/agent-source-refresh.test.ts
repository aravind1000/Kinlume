import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
    || process.env.DATABASE_URL !== databaseUrl) throw new Error("Agent source refresh tests require matching disposable loopback nexus_test URLs.");
}
const ai = vi.hoisted(() => ({ answer: vi.fn() }));
vi.mock("@/ai/services/nexus-ai", () => ({ answerAgentQueryAudited: ai.answer, proposeConstellation: vi.fn() }));

(databaseUrl ? describe : describe.skip)("Agent current source authorization across AI latency", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let queryAgent: typeof import("@/server/services/agent-service").queryNexusAgent;
  const suffix = crypto.randomUUID(); const users: string[] = []; const skills: string[] = [];
  const circles: string[] = []; const events: string[] = []; const opportunities: string[] = [];
  beforeAll(async () => {
    if (process.env.NEXUS_TEST_PROCESS_TREE !== "1") throw new Error("Agent source refresh requires the guarded test process tree.");
    ({ prisma } = await import("@/lib/db/prisma"));
    ({ queryNexusAgent: queryAgent } = await import("@/server/services/agent-service"));
  });
  beforeEach(() => { ai.answer.mockReset(); });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.event.deleteMany({ where: { id: { in: events } } });
    await prisma.circle.deleteMany({ where: { id: { in: circles } } });
    await prisma.opportunity.deleteMany({ where: { id: { in: opportunities } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.skill.deleteMany({ where: { id: { in: skills } } });
    await prisma.$disconnect();
  });
  async function fixture() {
    const ids: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const number = users.length;
      const record = await prisma.user.create({ data: {
        email: `agent-refresh-${suffix}-${number}@nexus.test`, referralCode: `AR-${suffix}-${number}`,
        emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), adultEligibilityConfirmedAt: new Date(),
        profile: { create: { firstName: "Agent", lastName: `Refresh${number}`, headline: `HiddenHeadline${suffix}` } },
        preference: { create: { defaultProfileVisibility: "PUBLIC", messagingPermission: "REQUESTS" } },
      } });
      ids.push(record.id); users.push(record.id);
    }
    const [viewer, candidate] = ids as [string, string];
    const topic = `RefreshTopic${crypto.randomUUID().replaceAll("-", "")}`;
    const hiddenSkill = `HiddenCapability${crypto.randomUUID().replaceAll("-", "")}`;
    const records = await Promise.all([topic, hiddenSkill].map((name) => prisma.skill.create({ data: { name, slug: name.toLowerCase(), category: "agent-refresh-test" } })));
    skills.push(...records.map(({ id }) => id));
    await prisma.userSkill.createMany({ data: records.map(({ id }) => ({ userId: candidate, skillId: id, visibility: "PUBLIC" })) });
    return { viewer, candidate, topic, hiddenSkill, hiddenSkillId: records[1]!.id };
  }
  function generatedAfter(change: () => Promise<unknown>) {
    ai.answer.mockImplementation(async (_query: string, sources: { type: string; id: string; label: string; evidence?: string[] }[]) => {
      const answer = `These retrieved public records were used for the recommendation: ${sources.map(({ label, evidence }) => `${label}: ${(evidence ?? []).join("; ")}`).join(". ")}. Review their profiles and confirm interest before connecting.`;
      await change(); // A deterministic simulated provider delay/state change.
      return { response: { answer, action: "SHOW_PEOPLE", sources: sources.map(({ type, id, label }) => ({ type, id, label })), entityIds: sources.map(({ id }) => id), followUps: [] }, provenance: { mode: "AI", provider: "gemini" } };
    });
  }

  it("drops stale model prose even when source IDs are unchanged but a headline and capability become private", async () => {
    const { viewer, candidate, topic, hiddenSkill, hiddenSkillId } = await fixture();
    generatedAfter(async () => {
      await prisma.profileFieldPrivacy.create({ data: { userId: candidate, field: "headline", visibility: "PRIVATE" } });
      await prisma.userSkill.update({ where: { userId_skillId: { userId: candidate, skillId: hiddenSkillId } }, data: { visibility: "PRIVATE" } });
    });
    const result = await queryAgent(viewer, `Find an expert in ${topic}`, "people");
    expect(result.response.entityIds).toEqual([candidate]);
    expect(result.provenance.mode).toBe("FALLBACK");
    expect(JSON.stringify(result)).not.toContain(`HiddenHeadline${suffix}`);
    expect(JSON.stringify(result)).not.toContain(hiddenSkill);
    expect(result.response.answer).toContain(`Public skill: ${topic}`);
    expect(await prisma.usageRecord.count({ where: { userId: viewer, type: "DAILY_DISCOVERY" } })).toBe(0);
    expect((await prisma.usageRecord.findFirstOrThrow({ where: { userId: viewer, type: "AI_QUERY" } })).quantity).toBe(1);
  }, 30_000);

  it.each(["viewer", "candidate"] as const)("revokes all returned personal sources when %s blocks the peer during generation", async (side) => {
    const { viewer, candidate, topic, hiddenSkill } = await fixture();
    generatedAfter(() => prisma.block.create({ data: { blockerId: side === "viewer" ? viewer : candidate, blockedId: side === "viewer" ? candidate : viewer } }));
    const result = await queryAgent(viewer, `Find an expert in ${topic}`, "people");
    expect(result.response.sources).toEqual([]); expect(result.response.entityIds).toEqual([]);
    expect(result.response.answer).toContain("could not find a grounded result");
    expect(JSON.stringify(result)).not.toContain(hiddenSkill);
    expect(ai.answer).toHaveBeenCalledTimes(1);
  }, 30_000);

  it("removes newly private Circles, their inaccessible events and closed opportunities without expanding the original record set", async () => {
    const { viewer, candidate, topic } = await fixture();
    const circle = await prisma.circle.create({ data: { creatorId: candidate, slug: `ar-circle-${topic}`, name: `${topic} Circle`, description: "Private after generation starts", rules: "Respect member privacy.", category: "Engineering", visibility: "PUBLIC" } }); circles.push(circle.id);
    const event = await prisma.event.create({ data: { organizerId: candidate, circleId: circle.id, slug: `ar-event-${topic}`, title: `${topic} workshop`, description: "Circle-only discussion", startsAt: new Date(Date.now() + 86_400_000), timezone: "UTC", mode: "ONLINE" } }); events.push(event.id);
    const opportunity = await prisma.opportunity.create({ data: { creatorId: candidate, slug: `ar-op-${topic}`, title: `${topic} opportunity`, description: "Open before the provider starts", type: "COLLABORATION" } }); opportunities.push(opportunity.id);
    generatedAfter(async () => {
      await prisma.circle.update({ where: { id: circle.id }, data: { visibility: "INVITE_ONLY" } });
      await prisma.opportunity.update({ where: { id: opportunity.id }, data: { status: "CLOSED" } });
    });
    const result = await queryAgent(viewer, topic, "all");
    expect(ai.answer.mock.calls[0]![1]).toHaveLength(4);
    expect(result.response.sources.map(({ id }) => id)).toEqual([candidate]);
    expect(JSON.stringify(result)).not.toMatch(/Private after generation starts|Circle-only discussion|Open before the provider starts/);
    expect(result.provenance.mode).toBe("FALLBACK");
  }, 30_000);
});
