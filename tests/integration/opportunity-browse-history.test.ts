import { afterAll, beforeAll, describe, expect, it } from "vitest";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
    || process.env.DATABASE_URL !== databaseUrl) throw new Error("Opportunity history tests require matching disposable loopback nexus_test URLs.");
}

(databaseUrl ? describe : describe.skip)("opportunity Explore and Applied separation", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let service: typeof import("@/server/services/opportunity-service");
  const suffix = crypto.randomUUID(); const userIds: string[] = []; const opportunityIds: string[] = [];
  let viewer = ""; let owner = ""; let other = "";
  beforeAll(async () => {
    if (process.env.NEXUS_TEST_PROCESS_TREE !== "1") throw new Error("Opportunity history tests require the guarded test process tree.");
    ({ prisma } = await import("@/lib/db/prisma")); service = await import("@/server/services/opportunity-service");
    for (const label of ["viewer", "owner", "other"]) {
      const user = await prisma.user.create({ data: { email: `op-history-${suffix}-${label}@nexus.test`, referralCode: `OH-${suffix}-${label}`,
        emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), adultEligibilityConfirmedAt: new Date(),
        profile: { create: { firstName: "Opportunity", lastName: label } }, preference: { create: { defaultProfileVisibility: "PUBLIC" } } } });
      userIds.push(user.id);
    }
    [viewer, owner, other] = userIds as [string, string, string];
  });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.opportunity.deleteMany({ where: { id: { in: opportunityIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });
  async function listing(label: string) {
    const record = await prisma.opportunity.create({ data: { creatorId: owner, slug: `history-${suffix}-${label}`, title: `${suffix} ${label}`, description: "A real scoped collaboration fixture", type: "COLLABORATION", status: "OPEN", visibility: "PUBLIC" } });
    opportunityIds.push(record.id); return record;
  }
  const browse = (view: "all" | "applied" | "saved", actor = viewer, limit = 20) => service.listOpportunities(actor, { view, q: suffix, limit });

  it("moves a submitted application out of Explore into Applied and preserves every subsequent status including withdrawal", async () => {
    const opportunity = await listing("lifecycle");
    expect((await browse("all")).opportunities.some(({ id }) => id === opportunity.id)).toBe(true);
    await service.saveOpportunity(viewer, opportunity.id);
    const application = await service.applyToOpportunity(viewer, opportunity.id);
    expect((await browse("all")).opportunities.some(({ id }) => id === opportunity.id)).toBe(false);
    const initial = (await browse("applied")).opportunities.find(({ id }) => id === opportunity.id)!;
    expect(initial.applications).toEqual([{ id: application.id, status: application.status }]);
    expect((await browse("saved")).opportunities.some(({ id }) => id === opportunity.id)).toBe(true);
    // Another person's Explore is unaffected by this member's application.
    expect((await browse("all", other)).opportunities.some(({ id }) => id === opportunity.id)).toBe(true);
    for (const status of ["REVIEWING", "SHORTLISTED", "ACCEPTED", "REJECTED"] as const) {
      await service.reviewOpportunityApplication(owner, opportunity.id, application.id, status);
      expect((await browse("applied")).opportunities.find(({ id }) => id === opportunity.id)?.applications).toEqual([{ id: application.id, status }]);
      expect((await browse("all")).opportunities.some(({ id }) => id === opportunity.id)).toBe(false);
    }
    await service.reviewOpportunityApplication(viewer, opportunity.id, application.id, "WITHDRAWN");
    expect((await browse("applied")).opportunities.find(({ id }) => id === opportunity.id)?.applications).toEqual([{ id: application.id, status: "WITHDRAWN" }]);
    expect((await browse("all")).opportunities.some(({ id }) => id === opportunity.id)).toBe(false);
    await expect(service.applyToOpportunity(viewer, opportunity.id)).rejects.toMatchObject({ code: "CONFLICT" });
  }, 30_000);

  it("keeps closed/expired application history but still hides blocked or private listings", async () => {
    const opportunity = await listing("closed");
    const application = await service.applyToOpportunity(viewer, opportunity.id);
    await prisma.opportunity.update({ where: { id: opportunity.id }, data: { status: "CLOSED", deadline: new Date(Date.now() - 60_000) } });
    expect((await browse("applied")).opportunities.find(({ id }) => id === opportunity.id)?.applications).toEqual([{ id: application.id, status: application.status }]);
    expect((await browse("all")).opportunities.some(({ id }) => id === opportunity.id)).toBe(false);
    await prisma.opportunity.update({ where: { id: opportunity.id }, data: { visibility: "PRIVATE" } });
    expect((await browse("applied")).opportunities.some(({ id }) => id === opportunity.id)).toBe(false);
    await prisma.opportunity.update({ where: { id: opportunity.id }, data: { visibility: "PUBLIC" } });
    const block = await prisma.block.create({ data: { blockerId: owner, blockedId: viewer } });
    try { expect((await browse("applied")).opportunities).toEqual([]); }
    finally { await prisma.block.delete({ where: { id: block.id } }); }
    expect(await prisma.opportunityApplication.findUnique({ where: { id: application.id } })).not.toBeNull();
  }, 30_000);

  it("excludes applied listings before the200-row retrieval cap so fresh opportunities are not starved", async () => {
    const available = await listing("older-available");
    await prisma.opportunity.update({ where: { id: available.id }, data: { createdAt: new Date("2020-01-01T00:00:00Z") } });
    const ids = Array.from({ length: 205 }, (_, index) => `op-history-${suffix}-${index}`);
    await prisma.opportunity.createMany({ data: ids.map((id) => ({ id, creatorId: owner, slug: id, title: `${suffix} Already applied`, description: "Existing application history", type: "COLLABORATION", status: "OPEN", visibility: "PUBLIC" })) });
    opportunityIds.push(...ids);
    await prisma.opportunityApplication.createMany({ data: ids.map((opportunityId) => ({ opportunityId, userId: viewer })) });
    const page = await browse("all", viewer, 1);
    expect(page.opportunities.map(({ id }) => id)).toEqual([available.id]);
    expect(page.nextCursor).toBeNull();
  }, 30_000);
});
