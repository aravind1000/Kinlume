import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl) {
  const target = new URL(databaseUrl);
  if (!["postgres:", "postgresql:"].includes(target.protocol) || target.pathname !== "/nexus_test" || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) || [...target.searchParams].some(([key, value]) => key !== "schema" || value !== "public")) throw new Error("Message receipt tests require isolated loopback nexus_test/public");
}
const withDatabase = databaseUrl ? describe : describe.skip;
withDatabase("persisted explicit client delivery/read receipts", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let messaging: typeof import("@/server/services/messaging-service");
  let counts: typeof import("@/server/services/message-unread-service");
  const marker = `receipts-${randomUUID()}`;
  const users = [0, 1, 2].map((index) => `${marker}-${index}`);
  const chat = `${marker}-chat`;
  const ids = [0, 1, 2].map((index) => `${marker}-message-${index}`);
  const sender = users[0]!; const recipient = users[1]!; const outsider = users[2]!;
  const joinedAt = new Date(Date.now() - 30_000);
  const createdAt = new Date(Date.now() - 10_000);
  beforeAll(async () => {
    if (process.env.NEXUS_TEST_PROCESS_TREE !== "1") throw new Error("Receipt tests require guarded test process tree");
    process.env.DATABASE_URL = databaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    messaging = await import("@/server/services/messaging-service"); counts = await import("@/server/services/message-unread-service");
    for (const [index, id] of users.entries()) await prisma.user.create({ data: { id, email: `${id}@nexus.test`, referralCode: id, status: "ACTIVE", emailVerifiedAt: joinedAt, onboardingCompleted: true, profile: { create: { firstName: `Receipt${index}`, lastName: "Fixture" } }, preference: { create: { readReceipts: true } } } });
    await prisma.conversation.create({ data: { id: chat, kind: "DIRECT", status: "ACTIVE", participants: { create: [{ userId: sender, joinedAt }, { userId: recipient, joinedAt }] }, messages: { create: ids.map((id, index) => ({ id, senderId: index === 2 ? recipient : sender, body: "Synthetic receipt test.", sanitizedBody: "Synthetic receipt test.", createdAt: new Date(createdAt.getTime() + index) })) } } });
  });
  afterAll(async () => {
    if (!prisma) return;
    try { await prisma.conversation.deleteMany({ where: { id: chat } }); await prisma.user.deleteMany({ where: { id: { in: users } } }); } finally { await prisma.$disconnect(); }
  });
  const outgoing = async () => (await messaging.listMessages(sender, chat, 100)).messages.find(({ id }) => id === ids[0])!;

  it("does not infer delivery from a successful fetch, account online state, or server storage", async () => {
    await messaging.listMessages(recipient, chat, 100);
    expect(await prisma.messageReceipt.count({ where: { messageId: { in: ids } } })).toBe(0);
    expect(await outgoing()).toMatchObject({ deliveredAt: null, readAt: null });
    expect(await counts.countUnreadConversations(recipient)).toBe(1); // two unread messages, one sender/thread
  });
  it("acknowledges only exact incoming IDs and retains the first delivery timestamp", async () => {
    await expect(messaging.acknowledgeMessageDelivery(outsider, chat, [ids[0]!])).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(messaging.acknowledgeMessageDelivery(recipient, chat, [ids[2]!])).rejects.toMatchObject({ code: "NOT_FOUND" });
    await messaging.acknowledgeMessageDelivery(recipient, chat, [ids[0]!]);
    const first = await prisma.messageReceipt.findUniqueOrThrow({ where: { messageId_userId: { messageId: ids[0]!, userId: recipient } } });
    await messaging.acknowledgeMessageDelivery(recipient, chat, [ids[0]!]);
    expect((await prisma.messageReceipt.findUniqueOrThrow({ where: { messageId_userId: { messageId: ids[0]!, userId: recipient } } })).deliveredAt).toEqual(first.deliveredAt);
    expect(await prisma.messageReceipt.count({ where: { messageId: ids[1]! } })).toBe(0);
    expect(await outgoing()).toMatchObject({ deliveredAt: first.deliveredAt, readAt: null });
  });
  it("sets real read timestamps and hides them when either person's preference is off", async () => {
    await messaging.markConversationRead(recipient, chat, [ids[0]!]);
    expect((await outgoing()).readAt).toBeInstanceOf(Date);
    expect(await counts.countUnreadConversations(recipient)).toBe(1); // second unfetched message stays unread
    await prisma.userPreference.update({ where: { userId: recipient }, data: { readReceipts: false } });
    expect((await outgoing()).readAt).toBeNull();
    await prisma.userPreference.update({ where: { userId: recipient }, data: { readReceipts: true } });
    await prisma.userPreference.update({ where: { userId: sender }, data: { readReceipts: false } });
    expect((await outgoing()).readAt).toBeNull();
    await messaging.markConversationRead(recipient, chat, [ids[1]!]);
    expect((await prisma.messageReceipt.findUniqueOrThrow({ where: { messageId_userId: { messageId: ids[1]!, userId: recipient } } })).readAt).toBeNull();
    expect(await counts.countUnreadConversations(recipient)).toBe(0);
  });
  it("does not expose peer read markers in conversation identity projections", async () => {
    for (const participant of (await messaging.getConversation(sender, chat)).participants) expect(participant).not.toHaveProperty("lastReadAt");
  });
});
