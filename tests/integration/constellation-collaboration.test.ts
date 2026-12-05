import { afterAll, beforeAll, describe, expect, it } from "vitest";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl && !["/nexus_test", "/nexus_e2e"].includes(new URL(testDatabaseUrl).pathname)) throw new Error("Use a disposable nexus_test or nexus_e2e database.");
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("Constellation collaboration", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let service: typeof import("@/server/services/constellation-service");
  const suffix = crypto.randomUUID().slice(0, 10);
  const userIds: string[] = [];
  let constellationId = "";
  let taskId = "";

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.AUTH_SECRET = "constellation-integration-secret-over-32-characters";
    ({ prisma } = await import("@/lib/db/prisma"));
    service = await import("@/server/services/constellation-service");
    for (const [index, name] of ["Creator", "Member", "Outsider"].entries()) {
      const user = await prisma.user.create({ data: { email: `constellation-${name.toLowerCase()}-${suffix}@nexus.test`, referralCode: `CONST-${suffix}-${index}`, emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), profile: { create: { firstName: name, lastName: "Integration" } }, preference: { create: {} } } });
      userIds.push(user.id);
    }
    const constellation = await prisma.constellation.create({ data: { creatorId: userIds[0]!, objective: `Ship a grounded collaboration ${suffix}`, generatedReason: "Integration verification", compatibility: 88, status: "ACTIVE", members: { create: { userId: userIds[1]!, role: "Design lead", selectionReason: "Complementary delivery context", compatibility: 86, status: "ACCEPTED", joinedAt: new Date() } } } });
    constellationId = constellation.id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.aIRequest.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("authorizes accepted members and keeps outsiders out", async () => {
    const message = await service.postConstellationMessage(userIds[1]!, constellationId, {
      body: "I will prepare the first prototype. Which workflow should we test?",
      clientMutationId: crypto.randomUUID(),
    });
    expect(message.sanitizedBody).toContain("prototype");
    expect(await service.listConstellationMessages(userIds[0]!, constellationId, 20)).toHaveLength(1);
    await expect(service.listConstellationMessages(userIds[2]!, constellationId, 20)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("persists shared tasks and notes", async () => {
    const task = await service.createConstellationTask(userIds[0]!, constellationId, { title: "Validate the first workflow", assigneeId: userIds[1]! });
    taskId = task.id;
    await expect(service.updateConstellationTask(userIds[1]!, constellationId, taskId, { status: "IN_PROGRESS" })).resolves.toMatchObject({ status: "IN_PROGRESS" });
    await expect(service.updateConstellationNotes(userIds[1]!, constellationId, "Decision: test with five users.")).resolves.toMatchObject({ sharedNotes: "Decision: test with five users." });
  });

  it("grounds facilitator output in the group's messages and tasks", async () => {
    const result = await service.facilitateConstellation(userIds[0]!, constellationId);
    expect(result.sourceCounts).toEqual({ messages: 1, tasks: 1 });
    expect(result.summary.unansweredQuestions[0]).toContain("?");
    expect(result.proposedNextStep).toBe("Validate the first workflow");
    expect(await prisma.aIRequest.count({ where: { userId: userIds[0]!, status: "FALLBACK" } })).toBeGreaterThan(0);
  });
});
