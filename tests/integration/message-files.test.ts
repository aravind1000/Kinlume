import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  if (parsed.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
    || process.env.DATABASE_URL !== databaseUrl) throw new Error("Message file tests require matching disposable loopback nexus_test URLs.");
}

// Only storage I/O is substituted. Authorization, transactions, inventory,
// moderation, message attachment, delivery projection and revocation use SQL.
const storage = vi.hoisted(() => ({
  objects: new Map<string, { data: Uint8Array; contentType: string }>(),
  afterRead: null as null | (() => Promise<void>),
  put: vi.fn(),
  provider: {
    name: "local",
    upload: vi.fn(),
    put: async (key: string, input: { data: Uint8Array; contentType: string }) => {
      storage.put(key, input);
      storage.objects.set(key, { data: new Uint8Array(input.data), contentType: input.contentType });
    },
    read: async (key: string) => {
      const object = storage.objects.get(key) ?? null;
      const hook = storage.afterRead; storage.afterRead = null;
      await hook?.();
      return object;
    },
    remove: async (key: string) => { storage.objects.delete(key); },
  },
}));
vi.mock("@/server/providers/storage", async (original) => ({
  ...await original<typeof import("@/server/providers/storage")>(), getStorageProvider: () => storage.provider,
}));

const pdf = () => ({ data: Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n"), mimeType: "application/pdf", fileName: "../project brief.pdf" });
function mp4(handler: "vide" | "soun") {
  const box = (type: string, body: Buffer) => {
    const header = Buffer.alloc(8); header.writeUInt32BE(body.length + 8); header.write(type, 4, "ascii");
    return Buffer.concat([header, body]);
  };
  const track = Buffer.alloc(12); track.write(handler, 8, "ascii");
  return Buffer.concat([box("ftyp", Buffer.from("isom0000isommp42")), box("moov", box("trak", box("mdia", box("hdlr", track)))), box("mdat", Buffer.alloc(16))]);
}

(databaseUrl ? describe : describe.skip)("private message files database lifecycle", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let media: typeof import("@/server/services/private-media-service");
  let messaging: typeof import("@/server/services/messaging-service");
  const suffix = crypto.randomUUID(); const userIds: string[] = []; const conversationIds: string[] = [];

  beforeAll(async () => {
    if (process.env.NEXUS_TEST_PROCESS_TREE !== "1") throw new Error("Message file tests require the guarded test process tree.");
    ({ prisma } = await import("@/lib/db/prisma"));
    media = await import("@/server/services/private-media-service");
    messaging = await import("@/server/services/messaging-service");
  });
  beforeEach(() => { storage.afterRead = null; storage.put.mockClear(); });
  afterAll(async () => {
    if (!prisma) return;
    await prisma.messageAttachment.deleteMany({ where: { message: { conversationId: { in: conversationIds } } } });
    await prisma.storageObject.deleteMany({ where: { ownerId: { in: userIds } } });
    await prisma.conversation.deleteMany({ where: { id: { in: conversationIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    storage.objects.clear();
    await prisma.$disconnect();
  });
  async function conversation() {
    const members: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const number = userIds.length;
      const user = await prisma.user.create({ data: {
        email: `message-file-${suffix}-${number}@nexus.test`, referralCode: `MF-${suffix}-${number}`,
        emailVerifiedAt: new Date(), onboardingCompleted: true, onboardingCompletedAt: new Date(), adultEligibilityConfirmedAt: new Date(),
        profile: { create: { firstName: "File", lastName: String(number) } }, preference: { create: {} },
      } });
      userIds.push(user.id); members.push(user.id);
    }
    const [sender, recipient, outsider] = members as [string, string, string];
    const ordered = [sender, recipient].sort();
    const connection = await prisma.connection.create({ data: { userAId: ordered[0]!, userBId: ordered[1]!, relationshipType: "COLLABORATION" } });
    const record = await prisma.conversation.create({ data: { kind: "DIRECT", status: "ACTIVE", connectionId: connection.id,
      participants: { create: [sender, recipient].map((userId) => ({ userId, status: "ACTIVE" })) } } });
    conversationIds.push(record.id);
    return { sender, recipient, outsider, conversationId: record.id };
  }
  function expectOpaque(value: unknown) {
    expect(JSON.stringify(value)).not.toMatch(/"objectKey"|"checksum"|"provider"|"ownerId"|"sanitizerVersion"|private\//);
  }

  it("stages a PDF privately, atomically sends a FILE message, returns an opaque replay and revokes bytes on delete", async () => {
    const { sender, recipient, outsider, conversationId } = await conversation();
    const staged = await media.stageConversationAttachment(sender, conversationId, pdf());
    expectOpaque(staged);
    expect(staged).toMatchObject({ mimeType: "application/pdf", fileName: "project brief.pdf", width: null, height: null });
    const ownerPreview = await media.readPrivateMedia(sender, staged.id);
    expect(ownerPreview.headers).toMatchObject({ "content-type": "application/pdf", "x-content-type-options": "nosniff", "cache-control": "private, no-store, max-age=0" });
    expect(ownerPreview.headers["content-disposition"]).toMatch(/^attachment;/);
    expect(ownerPreview.headers["content-security-policy"]).toContain("sandbox");
    for (const actor of [recipient, outsider, undefined]) await expect(media.readPrivateMedia(actor, staged.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const input = { body: "", clientMutationId: crypto.randomUUID(), attachments: [{ id: staged.id, altText: "Project brief" }] };
    const sent = await messaging.sendMessage(sender, conversationId, input);
    expect(sent).toMatchObject({ type: "FILE", attachments: [{ id: staged.id, mimeType: "application/pdf", url: `/api/media/${staged.id}` }] });
    expectOpaque(sent);
    expect(await prisma.storageObject.findUnique({ where: { id: staged.id } })).toMatchObject({ purpose: "MESSAGE_FILE", status: "ATTACHED", expiresAt: null });
    expect(Buffer.from((await media.readPrivateMedia(recipient, staged.id)).bytes)).toEqual(pdf().data);
    await expect(media.readPrivateMedia(outsider, staged.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await messaging.sendMessage(sender, conversationId, input)).id).toBe(sent.id);
    expect(await prisma.messageAttachment.count({ where: { storageObjectId: staged.id } })).toBe(1);
    await messaging.deleteMessage(sender, sent.id);
    expect(await prisma.storageObject.findUnique({ where: { id: staged.id } })).toMatchObject({ status: "DELETE_PENDING" });
    await expect(media.readPrivateMedia(recipient, staged.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  }, 30_000);

  it.each([["video/mp4", "vide", "clip.mp4"], ["audio/mp4", "soun", "memo.m4a"]] as const)("sends %s as a private FILE attachment without image dimensions", async (mimeType, handler, fileName) => {
    const { sender, recipient, conversationId } = await conversation();
    const data = mp4(handler);
    const staged = await media.stageConversationAttachment(sender, conversationId, { data, mimeType, fileName });
    const sent = await messaging.sendMessage(sender, conversationId, { body: "Media note", clientMutationId: crypto.randomUUID(), attachments: [{ id: staged.id, altText: "Short media note" }] });
    expect(sent).toMatchObject({ type: "FILE", attachments: [{ mimeType, fileName, width: null, height: null }] });
    expectOpaque(sent);
    const downloaded = await media.readPrivateMedia(recipient, staged.id);
    expect(Buffer.from(downloaded.bytes)).toEqual(data);
    expect(downloaded.headers).toMatchObject({ "content-type": mimeType, "accept-ranges": "bytes", "content-length": String(data.length) });
  }, 30_000);

  it("rejects spoofed/active document files before storage and rejects another user's staged attachment", async () => {
    const { sender, recipient, conversationId } = await conversation();
    for (const data of [Buffer.from("<script>alert(1)</script>"), Buffer.from("%PDF-1.7\n/Java#53cript (bad)\n%%EOF\n")]) {
      await expect(media.stageConversationAttachment(sender, conversationId, { ...pdf(), data })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(storage.put).not.toHaveBeenCalled();
    const staged = await media.stageConversationAttachment(sender, conversationId, pdf());
    await expect(messaging.sendMessage(recipient, conversationId, { body: "", clientMutationId: crypto.randomUUID(), attachments: [{ id: staged.id, altText: "Stolen attachment" }] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await prisma.storageObject.findUnique({ where: { id: staged.id } })).toMatchObject({ status: "STAGED" });
  }, 30_000);

  it("denies a file when conversation consent is revoked while storage is being read", async () => {
    const { sender, recipient, conversationId } = await conversation();
    const staged = await media.stageConversationAttachment(sender, conversationId, pdf());
    await messaging.sendMessage(sender, conversationId, { body: "", clientMutationId: crypto.randomUUID(), attachments: [{ id: staged.id, altText: "Private brief" }] });
    storage.afterRead = async () => { await prisma.conversation.update({ where: { id: conversationId }, data: { status: "ENDED" } }); };
    await expect(media.readPrivateMedia(recipient, staged.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  }, 30_000);

  it("denies an existing file link after a block and does not reveal a raw storage key", async () => {
    const { sender, recipient, conversationId } = await conversation();
    const staged = await media.stageConversationAttachment(sender, conversationId, pdf());
    await messaging.sendMessage(sender, conversationId, { body: "", clientMutationId: crypto.randomUUID(), attachments: [{ id: staged.id, altText: "Private brief" }] });
    await prisma.block.create({ data: { blockerId: recipient, blockedId: sender } });
    await expect(media.readPrivateMedia(recipient, staged.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(media.readPrivateMedia(sender, staged.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  }, 30_000);
});
