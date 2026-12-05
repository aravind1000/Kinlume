import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (testDatabaseUrl) {
  const target = new URL(testDatabaseUrl);
  if (target.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)) {
    throw new Error("Private-media reconciliation tests require the disposable loopback nexus_test database.");
  }
}
const describeWithDatabase = testDatabaseUrl ? describe : describe.skip;

describeWithDatabase("legacy private-media reconciliation", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let replaceLegacyMessageAttachment: typeof import("@/server/services/private-media-service").replaceLegacyMessageAttachment;
  const suffix = crypto.randomUUID().replaceAll("-", "");
  const userIds: string[] = [];
  const storageIds: string[] = [];
  let connectionId = "";
  let conversationId = "";
  let messageId = "";
  let attachmentId = "";
  let legacyObjectId = "";

  beforeAll(async () => {
    if (process.env.NEXUS_TEST_PROCESS_TREE !== "1") throw new Error("Private-media reconciliation tests require the guarded test process tree.");
    process.env.DATABASE_URL = testDatabaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    ({ replaceLegacyMessageAttachment } = await import("@/server/services/private-media-service"));
    for (const label of ["sender", "recipient"]) {
      const user = await prisma.user.create({ data: {
        email: `private-media-reconcile-${label}-${suffix}@example.test`,
        referralCode: `PMR-${label.toUpperCase()}-${suffix.slice(0, 12)}`,
        emailVerifiedAt: new Date(),
        onboardingCompleted: true,
        profile: { create: { firstName: "Reconcile", lastName: label } },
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
    const legacy = await prisma.storageObject.create({ data: {
      ownerId: userIds[0]!,
      conversationId,
      purpose: "MESSAGE_IMAGE",
      status: "ATTACHED",
      provider: "integration",
      objectKey: `legacy/${suffix}.png`,
      fileName: "legacy.png",
      mimeType: "image/png",
      sanitizerVersion: null,
      sizeBytes: 1,
      checksum: "0".repeat(64),
      attachedAt: new Date(),
    } });
    legacyObjectId = legacy.id;
    storageIds.push(legacy.id);
    const message = await prisma.message.create({ data: {
      conversationId,
      senderId: userIds[0]!,
      type: "IMAGE",
      body: "Legacy diagram",
      sanitizedBody: "Legacy diagram",
      attachments: { create: {
        storageObjectId: legacy.id,
        position: 0,
        altText: "Legacy architecture diagram",
        objectKey: legacy.objectKey,
        fileName: "legacy.png",
        mimeType: "image/png",
        sizeBytes: 1,
      } },
    } });
    messageId = message.id;
    attachmentId = (await prisma.messageAttachment.findFirstOrThrow({ where: { messageId } })).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    if (conversationId) await prisma.messageAttachment.deleteMany({ where: { message: { conversationId } } });
    await prisma.storageObject.deleteMany({ where: { id: { in: storageIds } } });
    if (conversationId) await prisma.conversation.deleteMany({ where: { id: conversationId } });
    if (connectionId) await prisma.connection.deleteMany({ where: { id: connectionId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("atomically switches a live attachment to sanitized conversation-scoped inventory", async () => {
    const source = await sharp({ create: { width: 20, height: 12, channels: 4, background: { r: 10, g: 120, b: 220, alpha: 1 } } }).png().toBuffer();
    const bytes = new Map<string, { data: Uint8Array; contentType: string }>();
    const put = vi.fn(async (key: string, value: { data: Uint8Array; contentType: string }) => {
      expect(await prisma.storageObject.findUniqueOrThrow({ where: { objectKey: key } })).toMatchObject({
        ownerId: userIds[0],
        conversationId,
        purpose: "MESSAGE_IMAGE",
        status: "PENDING_UPLOAD",
      });
      bytes.set(key, value);
    });
    const provider = {
      name: "integration",
      upload: vi.fn(),
      put,
      remove: vi.fn(),
      read: vi.fn(async (key: string) => bytes.get(key) ?? null),
    };
    const input = {
      attachmentId,
      expectedStorageObjectId: legacyObjectId,
      messageId,
      conversationId,
      ownerId: userIds[0]!,
      upload: { data: source, mimeType: "image/png" as const },
    };

    const reconciled = await replaceLegacyMessageAttachment(input, provider);
    storageIds.push(reconciled.id);

    expect(put).toHaveBeenCalledOnce();
    expect(await prisma.messageAttachment.findUniqueOrThrow({ where: { id: attachmentId } })).toMatchObject({
      storageObjectId: reconciled.id,
      objectKey: null,
      fileName: null,
      mimeType: null,
      sizeBytes: null,
    });
    expect(await prisma.storageObject.findUniqueOrThrow({ where: { id: reconciled.id } })).toMatchObject({
      ownerId: userIds[0],
      conversationId,
      purpose: "MESSAGE_IMAGE",
      status: "ATTACHED",
      mimeType: "image/webp",
      sanitizerVersion: expect.any(String),
      width: 20,
      height: 12,
      expiresAt: null,
    });
    expect(await prisma.storageObject.findUniqueOrThrow({ where: { id: legacyObjectId } })).toMatchObject({
      status: "DELETE_PENDING",
      deleteRequestedAt: expect.any(Date),
    });

    await expect(replaceLegacyMessageAttachment(input, provider)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(put).toHaveBeenCalledOnce();
  });
});
