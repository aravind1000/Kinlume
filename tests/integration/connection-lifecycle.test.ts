import { afterAll, beforeAll, describe, expect, it } from "vitest";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const parsed = new URL(testDatabaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) throw new Error("Connection lifecycle tests require a disposable local nexus_test database.");
}
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("connection lifecycle database invariants", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let connections: typeof import("@/server/services/connection-service");
  let moderation: typeof import("@/server/services/moderation-service");
  const userIds: string[] = [];
  const suffix = crypto.randomUUID().slice(0, 10);

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.AUTH_SECRET = "connection-integration-secret-over-32-characters";
    ({ prisma } = await import("@/lib/db/prisma"));
    connections = await import("@/server/services/connection-service");
    moderation = await import("@/server/services/moderation-service");
  });

  afterAll(async () => {
    if (!prisma) return;
    if (userIds.length) {
      await prisma.conversation.deleteMany({ where: { participants: { some: { userId: { in: userIds } } } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  async function createPerson() {
    const index = userIds.length;
    const user = await prisma.user.create({ data: {
      email: `connection-v2-${suffix}-${index}@nexus.test`, referralCode: `CONNECTION-${suffix}-${index}`,
      emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(),
      profile: { create: { firstName: "Connection", lastName: `${index}` } },
      preference: { create: { defaultProfileVisibility: "PUBLIC", messagingPermission: "REQUESTS" } },
    } });
    userIds.push(user.id);
    return user.id;
  }

  const input = (receiverId: string) => ({ receiverId, relationshipType: "COLLABORATION" as const, reason: "Compare complementary engineering and product goals.", message: "Would you like to choose one small project together?" });

  function expectExactConnection(
    connection: Awaited<ReturnType<typeof connections.acceptConnectionRequest>>,
    expectedPersonId: string,
    feedback: { rating: string; reason: string | null } | null = null,
  ) {
    expect(Object.keys(connection).sort()).toEqual(["connectedAt", "conversation", "id", "introduction", "person", "relationshipType", "viewerFeedback"]);
    expect(connection.person.id).toBe(expectedPersonId);
    expect(Object.keys(connection.person).sort()).toEqual(["id", "profile"]);
    expect(connection.conversation && Object.keys(connection.conversation).sort()).toEqual(["id", "lastMessageAt"]);
    expect(connection.viewerFeedback).toEqual(feedback);
    expect(JSON.stringify(connection)).not.toMatch(/"userAId"|"userBId"|"requestId"|"status"|"endedAt"|"updatedAt"|"relationship"|"positiveFeedback"|"negativeFeedback"|"connectionId"|"userId"/);
  }

  async function connectedPair() {
    const first = await createPerson();
    const second = await createPerson();
    const request = await connections.createConnectionRequest(first, input(second));
    const connection = await connections.acceptConnectionRequest(second, request.id);
    return { first, second, request, connection };
  }

  it("coalesces simultaneous exact retries into one pending request and one notification", async () => {
    const first = await createPerson();
    const second = await createPerson();
    const requests = await Promise.all([connections.createConnectionRequest(first, input(second)), connections.createConnectionRequest(first, input(second))]);
    expect(requests[0]!.id).toBe(requests[1]!.id);
    expect(await prisma.connectionRequest.count({ where: { senderId: first, receiverId: second, status: "PENDING" } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: second, actorId: first, type: "CONNECTION_REQUEST" } })).toBe(1);
  }, 30_000);

  it("keeps crossed requests consent-based and accepts concurrently without duplicate connections", async () => {
    const first = await createPerson();
    const second = await createPerson();
    const results = await Promise.allSettled([connections.createConnectionRequest(first, input(second)), connections.createConnectionRequest(second, input(first))]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason).toMatchObject({ code: "CONFLICT" });
    expect(await prisma.connection.count({ where: { OR: [{ userAId: first }, { userBId: first }] } })).toBe(0);
    const pending = await prisma.connectionRequest.findFirstOrThrow({ where: { status: "PENDING", senderId: { in: [first, second] }, receiverId: { in: [first, second] } } });
    const accepted = await Promise.all([connections.acceptConnectionRequest(pending.receiverId, pending.id), connections.acceptConnectionRequest(pending.receiverId, pending.id)]);
    expect(accepted[0]!.id).toBe(accepted[1]!.id);
    expectExactConnection(accepted[0]!, pending.senderId);
    expectExactConnection(accepted[1]!, pending.senderId);
    expect(await prisma.connection.count({ where: { requestId: pending.id } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: pending.senderId, actorId: pending.receiverId, type: "CONNECTION_ACCEPTED" } })).toBe(1);
    expect(await prisma.message.count({ where: { conversationId: accepted[0]!.conversation!.id } })).toBe(0);
  }, 30_000);

  it("projects exact viewer-private connection and request DTOs", async () => {
    const { first, second, request, connection } = await connectedPair();
    expectExactConnection(connection, first);

    const beforeFeedback = await connections.listConnections(first);
    expect(beforeFeedback.connections).toHaveLength(1);
    expectExactConnection(beforeFeedback.connections[0]!, second);
    expect(beforeFeedback.connections[0]!.viewerFeedback).toBeNull();

    await expect(connections.submitConnectionFeedback(first, connection.id, { rating: "BAD_MATCH", reason: "My private revision" }))
      .resolves.toEqual({ rating: "BAD_MATCH", reason: "My private revision" });
    await expect(connections.submitConnectionFeedback(second, connection.id, { rating: "USEFUL", reason: "Peer private revision" }))
      .resolves.toEqual({ rating: "USEFUL", reason: "Peer private revision" });

    const [firstView, secondView] = await Promise.all([connections.listConnections(first), connections.listConnections(second)]);
    expectExactConnection(firstView.connections[0]!, second, { rating: "BAD_MATCH", reason: "My private revision" });
    expectExactConnection(secondView.connections[0]!, first, { rating: "USEFUL", reason: "Peer private revision" });
    expect(JSON.stringify(firstView)).not.toContain("Peer private revision");
    expect(JSON.stringify(secondView)).not.toContain("My private revision");

    const replay = await connections.acceptConnectionRequest(second, request.id);
    expectExactConnection(replay, first, { rating: "USEFUL", reason: "Peer private revision" });

    const pendingSender = await createPerson();
    const pendingReceiver = await createPerson();
    const pendingRequest = await connections.createConnectionRequest(pendingSender, input(pendingReceiver));
    const [senderList, receiverList] = await Promise.all([
      connections.listConnections(pendingSender),
      connections.listConnections(pendingReceiver),
    ]);
    expect(senderList.outgoing).toHaveLength(1);
    expect(receiverList.incoming).toHaveLength(1);
    expect(Object.keys(senderList.outgoing[0]!).sort()).toEqual(["commonGround", "createdAt", "id", "message", "reason", "receiver", "relationshipType"]);
    expect(Object.keys(receiverList.incoming[0]!).sort()).toEqual(["commonGround", "createdAt", "id", "message", "reason", "relationshipType", "sender"]);
    expect(senderList.outgoing[0]!.id).toBe(pendingRequest.id);
    expect(receiverList.incoming[0]!.id).toBe(pendingRequest.id);
  }, 30_000);

  it("deduplicates concurrent feedback and preserves the rating revision history without double counting", async () => {
    const { first, second, connection } = await connectedPair();
    const duplicates = await Promise.all([connections.submitConnectionFeedback(first, connection.id, { rating: "USEFUL" }), connections.submitConnectionFeedback(first, connection.id, { rating: "USEFUL" })]);
    expect(duplicates).toEqual([{ rating: "USEFUL", reason: null }, { rating: "USEFUL", reason: null }]);
    expect(await prisma.relationship.findUnique({ where: { connectionId: connection.id } })).toMatchObject({ positiveFeedback: 1, negativeFeedback: 0 });
    expect(await prisma.analyticsEvent.count({ where: { userId: first, type: "CONVERSATION_RATED" } })).toBe(1);
    await expect(connections.submitConnectionFeedback(first, connection.id, { rating: "BAD_MATCH", reason: "Our priorities changed after discussing the project." }))
      .resolves.toEqual({ rating: "BAD_MATCH", reason: "Our priorities changed after discussing the project." });
    await expect(connections.submitConnectionFeedback(second, connection.id, { rating: "USEFUL" }))
      .resolves.toEqual({ rating: "USEFUL", reason: null });
    expect(await prisma.relationship.findUnique({ where: { connectionId: connection.id } })).toMatchObject({ positiveFeedback: 1, negativeFeedback: 1 });
    const observations = await prisma.analyticsEvent.findMany({ where: { userId: first, type: "CONVERSATION_RATED" }, orderBy: { createdAt: "asc" } });
    expect(observations).toHaveLength(2);
    expect(observations[0]!.metadata).toMatchObject({ candidateId: second, rating: "USEFUL", previousRating: null });
    expect(observations[1]!.metadata).toMatchObject({ candidateId: second, rating: "BAD_MATCH", previousRating: "USEFUL" });
    const outsider = await createPerson();
    await expect(connections.submitConnectionFeedback(outsider, connection.id, { rating: "USEFUL" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  }, 30_000);

  it("requires new consent after unblocking and reconnects without reviving the old conversation", async () => {
    const { first, second, request, connection } = await connectedPair();
    const oldConversationId = connection.conversation!.id;
    await connections.sendIntroduction(first, connection.id, "Hello, let's compare our engineering and product goals.");
    await moderation.blockUser(first, second, "Testing the user's block boundary");
    await expect(connections.acceptConnectionRequest(second, request.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(connections.sendIntroduction(first, connection.id, "This should never reach the blocked member.")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await moderation.unblockUser(first, second);
    await expect(connections.acceptConnectionRequest(second, request.id)).rejects.toMatchObject({ code: "CONFLICT" });
    const freshRequest = await connections.createConnectionRequest(second, input(first));
    const renewed = await connections.acceptConnectionRequest(first, freshRequest.id);
    expect(renewed.id).toBe(connection.id);
    expect(renewed.conversation!.id).not.toBe(oldConversationId);
    expect(await prisma.conversation.findUnique({ where: { id: oldConversationId } })).toMatchObject({ status: "ARCHIVED", connectionId: null });
    expect(await prisma.message.count({ where: { conversationId: oldConversationId } })).toBe(1);
    expect(await prisma.message.count({ where: { conversationId: renewed.conversation!.id } })).toBe(0);
    expect(await prisma.conversationParticipant.count({ where: { conversationId: renewed.conversation!.id, status: "ACTIVE" } })).toBe(2);
    await expect(connections.acceptConnectionRequest(second, request.id)).rejects.toMatchObject({ code: "CONFLICT" });
  }, 30_000);

  it("rejects acceptance after suspension and leaves the pending request untouched", async () => {
    const first = await createPerson();
    const second = await createPerson();
    const request = await connections.createConnectionRequest(first, input(second));
    await prisma.user.update({ where: { id: first }, data: { status: "SUSPENDED" } });
    await expect(connections.acceptConnectionRequest(second, request.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await prisma.connectionRequest.findUnique({ where: { id: request.id } })).toMatchObject({ status: "PENDING" });
    expect(await prisma.connection.count({ where: { requestId: request.id } })).toBe(0);
  });

  it("sends at most one introduction under concurrent clicks and honors the recipient mute", async () => {
    const { first, second, connection } = await connectedPair();
    await prisma.conversationMute.create({ data: { conversationId: connection.conversation!.id, userId: second } });
    const introduction = "Hello, let's find a useful first project to collaborate on.";
    const results = await Promise.allSettled([connections.sendIntroduction(first, connection.id, introduction), connections.sendIntroduction(first, connection.id, introduction)]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
    expect(await prisma.message.count({ where: { conversationId: connection.conversation!.id, type: "INTRODUCTION" } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: second, actorId: first, type: "MESSAGE" } })).toBe(0);
    await expect(connections.updateIntroductionDraft(second, connection.id, "A revision after sending must not overwrite the original message.")).rejects.toMatchObject({ code: "CONFLICT" });
  }, 30_000);

  it("allows a recipient to retry declining but never lets the sender or an outsider decide", async () => {
    const first = await createPerson();
    const second = await createPerson();
    const request = await connections.createConnectionRequest(first, input(second));
    await expect(connections.declineConnectionRequest(first, request.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(connections.declineConnectionRequest(second, request.id)).resolves.toEqual({ declined: true });
    await expect(connections.declineConnectionRequest(second, request.id)).resolves.toEqual({ declined: true });
    await expect(connections.acceptConnectionRequest(second, request.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("withdraws idempotently, hides the request from both lists and permits fresh consent", async () => {
    const first = await createPerson(); const second = await createPerson(); const outsider = await createPerson();
    const request = await connections.createConnectionRequest(first, input(second));
    for (const actor of [second, outsider]) await expect(connections.withdrawConnectionRequest(actor, request.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(connections.withdrawConnectionRequest(first, request.id)).resolves.toEqual({ withdrawn: true });
    await expect(connections.withdrawConnectionRequest(first, request.id)).resolves.toEqual({ withdrawn: true });
    expect((await connections.listConnections(first)).outgoing).toEqual([]);
    expect((await connections.listConnections(second)).incoming).toEqual([]);
    expect(await prisma.auditLog.count({ where: { actorId: first, entityId: request.id, action: "CONNECTION_REQUEST_WITHDRAWN" } })).toBe(1);
    await expect(connections.acceptConnectionRequest(second, request.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const renewed = await connections.createConnectionRequest(first, input(second));
    expect(renewed.id).not.toBe(request.id);
    const accepted = await connections.acceptConnectionRequest(second, renewed.id);
    expect(accepted.conversation?.id).toBeTruthy();
    await expect(connections.withdrawConnectionRequest(first, renewed.id)).rejects.toMatchObject({ code: "CONFLICT" });
  }, 30_000);

  it("serializes a simultaneous withdrawal and acceptance into one terminal outcome", async () => {
    const first = await createPerson(); const second = await createPerson();
    const request = await connections.createConnectionRequest(first, input(second));
    const results = await Promise.allSettled([
      connections.withdrawConnectionRequest(first, request.id), connections.acceptConnectionRequest(second, request.id),
    ]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    const persisted = await prisma.connectionRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(["ACCEPTED", "CANCELLED"]).toContain(persisted.status);
    expect(await prisma.connection.count({ where: { requestId: request.id, status: "ACTIVE" } })).toBe(persisted.status === "ACCEPTED" ? 1 : 0);
  }, 30_000);

  it("prevents repeat contact during decline cooldown and creates a new lifecycle afterward", async () => {
    const first = await createPerson(); const second = await createPerson();
    const request = await connections.createConnectionRequest(first, input(second));
    await connections.declineConnectionRequest(second, request.id);
    await expect(connections.createConnectionRequest(first, { ...input(second), reason: "Changed text must not bypass a recipient's decision" })).rejects.toMatchObject({ code: "CONFLICT" });
    await prisma.connectionRequest.update({ where: { id: request.id }, data: { respondedAt: new Date(Date.now() - 31 * 86_400_000) } });
    const renewed = await connections.createConnectionRequest(first, input(second));
    expect(renewed.id).not.toBe(request.id);
    expect(renewed.status).toBe("PENDING");
  }, 30_000);
});
