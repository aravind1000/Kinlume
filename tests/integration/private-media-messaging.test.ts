import { afterAll, beforeAll, describe, expect, it } from "vitest";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const target = new URL(testDatabaseUrl);
  if (target.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)) {
    throw new Error("Private-media messaging integration tests require the disposable loopback nexus_test database.");
  }
}
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("atomic private-media messaging", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let sendMessage: typeof import("@/server/services/messaging-service").sendMessage;
  let deleteMessage: typeof import("@/server/services/messaging-service").deleteMessage;
  const suffix = crypto.randomUUID().replaceAll("-", "");
  const userIds: string[] = [];
  let conversationId = "";
  let connectionId = "";
  let objectId = "";

  beforeAll(async () => {
    if (process.env.NEXUS_TEST_PROCESS_TREE !== "1") throw new Error("Private-media messaging tests require the guarded test process tree.");
    process.env.DATABASE_URL = testDatabaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    ({ sendMessage, deleteMessage } = await import("@/server/services/messaging-service"));
    for (const label of ["sender", "recipient"]) {
      const user = await prisma.user.create({ data: {
        email: `private-media-${label}-${suffix}@example.test`,
        referralCode: `PM-${label.toUpperCase()}-${suffix.slice(0, 14)}`,
        emailVerifiedAt: new Date(),
        onboardingCompleted: true,
        profile: { create: { firstName: "Private", lastName: label } },
        preference: { create: {} },
      } });
      userIds.push(user.id);
    }
    const connection = await prisma.connection.create({ data: {
      userAId: userIds[0]!, userBId: userIds[1]!, relationshipType: "COLLABORATION", status: "ACTIVE",
    } });
    connectionId = connection.id;
    const conversation = await prisma.conversation.create({ data: {
      kind: "DIRECT",
      status: "ACTIVE",
      connectionId,
      participants: { create: userIds.map((userId) => ({ userId, status: "ACTIVE" })) },
    } });
    conversationId = conversation.id;
    const object = await prisma.storageObject.create({ data: {
      ownerId: userIds[0]!,
      conversationId,
      purpose: "MESSAGE_IMAGE",
      status: "STAGED",
      provider: "local",
      objectKey: `private-media/${suffix}.webp`,
      fileName: "shared-image.webp",
      mimeType: "image/webp",
      sanitizerVersion: "integration-v1",
      width: 320,
      height: 200,
      sizeBytes: 3,
      checksum: "a".repeat(64),
      expiresAt: new Date(Date.now() + 60_000),
    } });
    objectId = object.id;
  });

  afterAll(async () => {
    if (!prisma) return;
    if (conversationId) await prisma.messageAttachment.deleteMany({ where: { message: { conversationId } } });
    if (objectId) await prisma.storageObject.deleteMany({ where: { id: objectId } });
    if (conversationId) await prisma.conversation.deleteMany({ where: { id: conversationId } });
    if (connectionId) await prisma.connection.deleteMany({ where: { id: connectionId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("attaches once, returns the exact replay, rejects collisions, and revokes on delete", async () => {
    const clientMutationId = crypto.randomUUID();
    const input = { body: "", clientMutationId, attachments: [{ id: objectId, altText: "A service boundary diagram" }] };
    const created = await sendMessage(userIds[0]!, conversationId, input);
    expect(created).toMatchObject({ type: "IMAGE", body: "", attachments: [{ id: objectId, position: 0, altText: "A service boundary diagram", url: `/api/media/${objectId}` }] });
    expect(await prisma.storageObject.findUniqueOrThrow({ where: { id: objectId } })).toMatchObject({ status: "ATTACHED", expiresAt: null, attachedAt: expect.any(Date) });
    expect(await prisma.messageAttachment.findUniqueOrThrow({ where: { storageObjectId: objectId } })).toMatchObject({ messageId: created.id, position: 0, altText: "A service boundary diagram" });

    const replay = await sendMessage(userIds[0]!, conversationId, input);
    expect(replay.id).toBe(created.id);
    expect(await prisma.message.count({ where: { conversationId, senderId: userIds[0]!, clientMutationId } })).toBe(1);
    await expect(sendMessage(userIds[0]!, conversationId, { ...input, attachments: [{ id: objectId, altText: "Changed description" }] })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(sendMessage(userIds[0]!, conversationId, { ...input, clientMutationId: crypto.randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });

    await expect(deleteMessage(userIds[0]!, created.id)).resolves.toEqual({ deleted: true });
    expect(await prisma.message.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ deletedAt: expect.any(Date), body: "", sanitizedBody: "" });
    expect(await prisma.messageAttachment.findFirstOrThrow({ where: { messageId: created.id } })).toMatchObject({ storageObjectId: null });
    expect(await prisma.storageObject.findUniqueOrThrow({ where: { id: objectId } })).toMatchObject({ status: "DELETE_PENDING", deleteRequestedAt: expect.any(Date) });
  });
});
