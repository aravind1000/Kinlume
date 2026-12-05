import { afterAll, beforeAll, describe, expect, it } from "vitest";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
    || process.env.DATABASE_URL !== databaseUrl) {
    throw new Error("Connection removal tests require matching DATABASE_URL and NEXUS_TEST_DATABASE_URL for the disposable local nexus_test database.");
  }
}

(databaseUrl ? describe : describe.skip)("connection removal database invariants", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let connections: typeof import("@/server/services/connection-service");
  let removeConnection: typeof import("@/server/services/connection-removal-service").removeConnection;
  let sendMessage: typeof import("@/server/services/messaging-service").sendMessage;
  const userIds: string[] = [];
  const suffix = crypto.randomUUID();

  beforeAll(async () => {
    ({ prisma } = await import("@/lib/db/prisma"));
    connections = await import("@/server/services/connection-service");
    ({ removeConnection } = await import("@/server/services/connection-removal-service"));
    ({ sendMessage } = await import("@/server/services/messaging-service"));
  });

  afterAll(async () => {
    if (!prisma) return;
    if (userIds.length) {
      await prisma.auditLog.deleteMany({ where: { actorId: { in: userIds } } });
      await prisma.conversation.deleteMany({ where: { participants: { some: { userId: { in: userIds } } } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  async function person() {
    const index = userIds.length;
    const user = await prisma.user.create({ data: {
      email: `remove-${suffix}-${index}@nexus.test`, referralCode: `REMOVE-${suffix}-${index}`,
      emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), adultEligibilityConfirmedAt: new Date(),
      profile: { create: { firstName: "Removal", lastName: `${index}` } },
      preference: { create: { defaultProfileVisibility: "PUBLIC", messagingPermission: "REQUESTS" } },
    } });
    userIds.push(user.id);
    return user.id;
  }
  const requestInput = (receiverId: string) => ({ receiverId, relationshipType: "COLLABORATION" as const, reason: "Compare complementary engineering and product goals." });
  async function pair() {
    const first = await person(); const second = await person();
    const request = await connections.createConnectionRequest(first, requestInput(second));
    const connection = await connections.acceptConnectionRequest(second, request.id);
    return { first, second, request, connection, confirmation: { connectedAt: connection.connectedAt.toISOString() } };
  }

  it("ends either participant's consent without deleting history or blocking, and immediately denies new messages", async () => {
    const { first, second, connection, confirmation } = await pair();
    const outsider = await person();
    const conversationId = connection.conversation!.id;
    await connections.sendIntroduction(first, connection.id, "Hello, let's compare one concrete next step together.");
    await connections.submitConnectionFeedback(first, connection.id, { rating: "USEFUL", reason: "Useful first introduction." });
    await expect(removeConnection(outsider, connection.id, confirmation)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(removeConnection(second, connection.id, confirmation)).resolves.toEqual({ removed: true, connectionId: connection.id });
    expect(await prisma.connection.findUnique({ where: { id: connection.id } })).toMatchObject({ status: "ENDED", endedAt: expect.any(Date) });
    expect(await prisma.conversation.findUnique({ where: { id: conversationId } })).toMatchObject({ status: "ENDED", connectionId: null });
    expect(await prisma.message.count({ where: { conversationId } })).toBe(1);
    expect(await prisma.connectionFeedback.count({ where: { connectionId: connection.id } })).toBe(1);
    expect(await prisma.relationship.findUnique({ where: { connectionId: connection.id } })).toMatchObject({ positiveFeedback: 1 });
    expect(await prisma.block.count({ where: { blockerId: { in: [first, second] }, blockedId: { in: [first, second] } } })).toBe(0);
    expect((await connections.listConnections(first)).connections).toEqual([]);
    for (const actor of [first, second]) {
      await expect(sendMessage(actor, conversationId, { body: "This must not be delivered.", clientMutationId: crypto.randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  }, 30_000);

  it("requires fresh mutual consent, creates a new chat, and rejects stale removal confirmations", async () => {
    const { first, second, request, connection, confirmation } = await pair();
    await removeConnection(first, connection.id, confirmation);
    await expect(connections.acceptConnectionRequest(second, request.id)).rejects.toMatchObject({ code: "CONFLICT" });
    const fresh = await connections.createConnectionRequest(second, requestInput(first));
    // Retrying the old removal must not cancel this genuinely new request.
    await removeConnection(first, connection.id, confirmation);
    expect(await prisma.connectionRequest.findUnique({ where: { id: fresh.id } })).toMatchObject({ status: "PENDING" });
    const renewed = await connections.acceptConnectionRequest(first, fresh.id);
    expect(renewed.id).toBe(connection.id);
    expect(renewed.conversation!.id).not.toBe(connection.conversation!.id);
    await expect(removeConnection(first, connection.id, confirmation)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.connection.findUnique({ where: { id: connection.id } })).toMatchObject({ status: "ACTIVE", requestId: fresh.id });
    expect(await prisma.conversation.findUnique({ where: { id: connection.conversation!.id } })).toMatchObject({ status: "ENDED", connectionId: null });
  }, 30_000);

  it("serializes duplicate removal into one audit action", async () => {
    const { first, second, connection, confirmation } = await pair();
    const results = await Promise.all([removeConnection(first, connection.id, confirmation), removeConnection(second, connection.id, confirmation)]);
    expect(results).toEqual([{ removed: true, connectionId: connection.id }, { removed: true, connectionId: connection.id }]);
    expect(await prisma.auditLog.count({ where: { entityId: connection.id, action: "CONNECTION_REMOVED" } })).toBe(1);
  }, 30_000);

  it("cancels legacy pending pair requests even when their acceptance races with removal", async () => {
    const { first, second, connection, confirmation } = await pair();
    const pending = await prisma.connectionRequest.create({ data: { senderId: second, receiverId: first, relationshipType: "COLLABORATION", reason: "A legacy duplicate pending request." } });
    const results = await Promise.allSettled([removeConnection(first, connection.id, confirmation), connections.acceptConnectionRequest(first, pending.id)]);
    expect(results[0]!.status).toBe("fulfilled");
    expect(results[1]!.status).toBe("rejected");
    expect(await prisma.connectionRequest.findUnique({ where: { id: pending.id } })).toMatchObject({ status: "CANCELLED" });
    expect(await prisma.connection.findUnique({ where: { id: connection.id } })).toMatchObject({ status: "ENDED" });
    expect(await prisma.conversation.count({ where: { connectionId: connection.id, status: "ACTIVE" } })).toBe(0);
  }, 30_000);
});
