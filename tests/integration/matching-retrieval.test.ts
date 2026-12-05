import { afterAll, beforeAll, describe, expect, it } from "vitest";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) || process.env.DATABASE_URL !== databaseUrl) {
    throw new Error("Matching retrieval tests require matching URLs for the disposable local nexus_test database.");
  }
}

(databaseUrl ? describe : describe.skip)("matching retrieval query invariants", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let graph: typeof import("@/server/services/matching-graph");
  let matching: typeof import("@/server/services/matching-service");
  let retrieval: typeof import("@/server/services/matching-retrieval");
  const userIds: string[] = []; const interestIds: string[] = []; const needIds: string[] = []; const skillIds: string[] = [];
  const suffix = crypto.randomUUID();
  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma"));
    graph = await import("@/server/services/matching-graph");
    matching = await import("@/server/services/matching-service");
    retrieval = await import("@/server/services/matching-retrieval");
  });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.interest.deleteMany({ where: { id: { in: interestIds } } });
    await prisma.need.deleteMany({ where: { id: { in: needIds } } });
    await prisma.skill.deleteMany({ where: { id: { in: skillIds } } });
    await prisma.$disconnect();
  });
  async function person() {
    const index = userIds.length;
    const user = await prisma.user.create({ data: {
      email: `recall-${suffix}-${index}@nexus.test`, referralCode: `RECALL-${suffix}-${index}`,
      emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), adultEligibilityConfirmedAt: new Date(),
      profile: { create: { firstName: "Recall", lastName: String(index) } },
      preference: { create: { defaultProfileVisibility: "PUBLIC", messagingPermission: "REQUESTS" } },
    } });
    userIds.push(user.id); return user.id;
  }
  async function interest(name: string) {
    const record = await prisma.interest.create({ data: { name, slug: `recall-${suffix}-${interestIds.length}`, category: "recall-test" } });
    interestIds.push(record.id); return record.id;
  }

  it("finds an equivalent interest from another catalog entry while honoring field visibility and safety before limits", async () => {
    const viewerId = await person(); const visible = await person(); const matchingOnly = await person();
    const privateField = await person(); const blocked = await person(); const optOut = await person(); const connectionsOnly = await person();
    const originalInterest = await interest("Artificial intelligence"); const equivalentInterest = await interest("AI");
    await prisma.userInterest.create({ data: { userId: viewerId, interestId: originalInterest, visibility: "PUBLIC" } });
    await prisma.userInterest.createMany({ data: [visible, matchingOnly, privateField, blocked, optOut, connectionsOnly].map((userId) => ({
      userId, interestId: equivalentInterest, visibility: userId === matchingOnly ? "MATCHING_ONLY" as const : userId === privateField ? "PRIVATE" as const : "PUBLIC" as const,
    })) });
    await prisma.block.create({ data: { blockerId: blocked, blockedId: viewerId } });
    await prisma.user.update({ where: { id: optOut }, data: { discoveryMode: "OPTED_OUT" } });
    await prisma.userPreference.update({ where: { userId: connectionsOnly }, data: { messagingPermission: "CONNECTIONS" } });
    const viewer = await prisma.user.findUniqueOrThrow({ where: { id: viewerId }, include: graph.matchingGraphInclude });
    const lane = retrieval.matchingRetrievalLanes(viewer, 10).find(({ key }) => key === "interests")!;
    const results = await prisma.user.findMany({ where: { AND: [matching.recommendationCandidateWhere(viewerId), { id: { in: userIds } }, lane.where] }, include: graph.matchingGraphInclude });
    expect(results.map(({ id }) => id).sort()).toEqual([visible, matchingOnly].sort());
    expect(graph.publicMatchingCandidate(results.find(({ id }) => id === matchingOnly)!)).not.toHaveProperty("interests");
  }, 30_000);

  it("retrieves an older specialist for an individual need despite a crowded newer general lane", async () => {
    const viewerId = await person(); const expert = await person();
    const commonNeed = await prisma.need.create({ data: { name: "React", slug: `react-${suffix}`, category: "recall-test" } });
    const specificNeed = await prisma.need.create({ data: { name: "K8s", slug: `k8s-${suffix}`, category: "recall-test" } });
    needIds.push(commonNeed.id, specificNeed.id);
    await prisma.userNeed.createMany({ data: [commonNeed.id, specificNeed.id].map((needId) => ({ userId: viewerId, needId, visibility: "PUBLIC" })) });
    const commonSkill = await prisma.skill.create({ data: { name: "React", slug: `react-${suffix}`, category: "recall-test" } });
    const specificSkill = await prisma.skill.create({ data: { name: "Kubernetes", slug: `k8s-${suffix}`, category: "recall-test" } });
    skillIds.push(commonSkill.id, specificSkill.id);
    await prisma.userSkill.create({ data: { userId: expert, skillId: specificSkill.id } });
    await prisma.user.update({ where: { id: expert }, data: { updatedAt: new Date("2020-01-01T00:00:00Z") } });
    const noise = Array.from({ length: 105 }, (_, index) => `recall-noise-${suffix}-${index}`);
    await prisma.user.createMany({ data: noise.map((id) => ({ id, email: `${id}@nexus.test`, referralCode: id,
      emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), adultEligibilityConfirmedAt: new Date() })) });
    userIds.push(...noise);
    await prisma.userPreference.createMany({ data: noise.map((userId) => ({ userId, defaultProfileVisibility: "PUBLIC", messagingPermission: "REQUESTS" })) });
    await prisma.userSkill.createMany({ data: noise.map((userId) => ({ userId, skillId: commonSkill.id })) });
    const viewer = await prisma.user.findUniqueOrThrow({ where: { id: viewerId }, include: graph.matchingGraphInclude });
    const base = { AND: [matching.recommendationCandidateWhere(viewerId), { id: { in: [expert, ...noise] } }] };
    const focused = retrieval.matchingRetrievalLanes(viewer, 10).find(({ where, focused: narrow }) => narrow && JSON.stringify(where).toLowerCase().includes("kubernetes"))!;
    expect(await prisma.user.count({ where: { AND: [base, focused.where] } })).toBe(1);
    const results = await retrieval.retrieveMatchingCandidates(viewer, base, new Date("2026-10-03T12:00:00Z"));
    expect(results.some(({ id }) => id === expert)).toBe(true);
    expect(new Set(results.map(({ id }) => id)).size).toBe(results.length);
  }, 60_000);
});
