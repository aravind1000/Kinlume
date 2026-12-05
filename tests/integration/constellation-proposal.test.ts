import { afterAll, beforeAll, describe, expect, it } from "vitest";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const database = new URL(testDatabaseUrl);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(database.hostname) || database.pathname !== "/nexus_test") {
    throw new Error("Constellation proposal mutations require a loopback disposable nexus_test database.");
  }
}
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("atomic team proposal consumption", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let service: typeof import("@/server/services/constellation-service");
  const suffix = crypto.randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const skillIds: string[] = [];
  const proposalIds: string[] = [];
  const objective = `Launch a secure product ${suffix}`;

  async function newProposal(expiresAt = new Date(Date.now() + 30 * 60_000)) {
    const id = crypto.randomUUID();
    proposalIds.push(id);
    await prisma.auditLog.create({ data: {
      id, actorId: userIds[0]!, action: "TEAM_PROPOSAL_CREATED", entityType: "TeamProposal", entityId: id,
      metadata: {
        objective, algorithmVersion: "grounded-assignment-v2", expiresAt: expiresAt.toISOString(), gaps: [], proposalGaps: [],
        candidates: [
          { role: "Product lead", rationale: "Validate outcomes", requiredSkills: ["Product strategy"], candidate: null },
          { role: "Security lead", rationale: "Protect user data", requiredSkills: ["Security", "Java"], candidate: { id: userIds[1]!, name: "Old public name", skills: ["Security", "Java"] }, roleFit: 100, compatibility: 91 },
        ],
      },
    } });
    return id;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.AUTH_SECRET = "constellation-proposal-integration-secret-over-32-characters";
    ({ prisma } = await import("@/lib/db/prisma"));
    service = await import("@/server/services/constellation-service");
    for (const [index, name] of ["Owner", "Security", "Outsider"].entries()) {
      const user = await prisma.user.create({ data: {
        email: `proposal-${name.toLowerCase()}-${suffix}@nexus.test`, referralCode: `PROP-${suffix}-${index}`, status: "ACTIVE",
        emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), discoverable: true, discoveryMode: "VISIBLE",
        profile: { create: { firstName: name, lastName: "Proposal" } }, preference: { create: { defaultProfileVisibility: "PUBLIC" } },
      } });
      userIds.push(user.id);
    }
    for (const [index, name] of ["Security", "Java"].entries()) {
      const skill = await prisma.skill.create({ data: { slug: `proposal-skill-${suffix}-${index}`, name, category: "Test" } });
      skillIds.push(skill.id);
      await prisma.userSkill.create({ data: { userId: userIds[1]!, skillId: skill.id, visibility: "PUBLIC" } });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    const teams = await prisma.constellation.findMany({ where: { creatorId: { in: userIds } }, select: { id: true, conversation: { select: { id: true } } } });
    const conversationIds = teams.flatMap(({ conversation }) => conversation ? [conversation.id] : []);
    if (conversationIds.length) await prisma.conversation.deleteMany({ where: { id: { in: conversationIds } } });
    await prisma.constellation.deleteMany({ where: { id: { in: teams.map(({ id }) => id) } } });
    await prisma.auditLog.deleteMany({ where: { id: { in: proposalIds } } });
    await prisma.analyticsEvent.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.skill.deleteMany({ where: { id: { in: skillIds } } });
    await prisma.$disconnect();
  });

  it("concurrent saves consume one proposal once, preserve role identity, and do not charge or invite", async () => {
    const id = await newProposal();
    const beforeUsage = await prisma.usageRecord.count({ where: { userId: userIds[0]!, type: "HUMAN_COMPILER" } });
    const results = await Promise.all(Array.from({ length: 2 }, () => service.createConstellation(userIds[0]!, objective, "CONNECTIONS_ONLY", [userIds[1]!], id)));
    expect(results[0]!.constellation.id).toBe(results[1]!.constellation.id);
    expect(results[0]!.constellation.members).toEqual([expect.objectContaining({ userId: userIds[1]!, role: "Security lead", compatibility: 100, status: "PROPOSED" })]);
    expect(results[0]!.constellation.compatibility).toBe(50);
    expect(await prisma.analyticsEvent.count({ where: { userId: userIds[0]!, type: "CONSTELLATION_CREATED" } })).toBe(1);
    expect(await prisma.usageRecord.count({ where: { userId: userIds[0]!, type: "HUMAN_COMPILER" } })).toBe(beforeUsage);
    expect(await prisma.notification.count({ where: { userId: userIds[1]!, type: "CONSTELLATION_INVITE" } })).toBe(0);
    const conversation = results[0]!.constellation.conversation!;
    expect(await prisma.conversationParticipant.findMany({ where: { conversationId: conversation.id }, select: { userId: true } })).toEqual([{ userId: userIds[0]! }]);
  });

  it("rejects another owner's proposal and unsupported candidate substitution", async () => {
    const id = await newProposal();
    await expect(service.createConstellation(userIds[2]!, objective, "PRIVATE", undefined, id)).rejects.toMatchObject({ status: 404 });
    await expect(service.createConstellation(userIds[0]!, objective, "PRIVATE", [userIds[2]!], id)).rejects.toMatchObject({ status: 400 });
  });

  it("rechecks matching-only skill changes at save and leaves the unsupported role open", async () => {
    const id = await newProposal();
    await prisma.userSkill.updateMany({ where: { userId: userIds[1]! }, data: { visibility: "MATCHING_ONLY" } });
    try {
      const result = await service.createConstellation(userIds[0]!, objective, "PRIVATE", undefined, id);
      expect(result.constellation.members).toEqual([]);
      expect(result.gaps.join(" ")).toContain("no longer has enough public skill evidence");
    } finally {
      await prisma.userSkill.updateMany({ where: { userId: userIds[1]! }, data: { visibility: "PUBLIC" } });
    }
  });

  it("rechecks safety changes made after compiling", async () => {
    const id = await newProposal();
    const block = await prisma.block.create({ data: { blockerId: userIds[1]!, blockedId: userIds[0]! } });
    try {
      const result = await service.createConstellation(userIds[0]!, objective, "PRIVATE", undefined, id);
      expect(result.constellation.members).toEqual([]);
      expect(result.gaps.join(" ")).toContain("no longer available");
    } finally {
      await prisma.block.delete({ where: { id: block.id } });
    }
  });

  it("rejects expired unconsumed proposals without creating a constellation", async () => {
    const id = await newProposal(new Date(Date.now() - 1_000));
    const before = await prisma.constellation.count({ where: { creatorId: userIds[0]! } });
    await expect(service.createConstellation(userIds[0]!, objective, "PRIVATE", undefined, id)).rejects.toMatchObject({ status: 409 });
    expect(await prisma.constellation.count({ where: { creatorId: userIds[0]! } })).toBe(before);
  });
});
