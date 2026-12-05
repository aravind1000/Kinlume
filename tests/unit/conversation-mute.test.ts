import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  publish: vi.fn(),
  db: {
    conversationParticipant: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    conversation: { findUnique: vi.fn(), update: vi.fn() },
    conversationMute: { findMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
    message: { count: vi.fn(), create: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
    relationship: { updateMany: vi.fn() },
    analyticsEvent: { create: vi.fn(), createMany: vi.fn() },
    engagementEvent: { upsert: vi.fn() },
    notification: { upsert: vi.fn() },
    contentRestriction: { findMany: vi.fn(), findFirst: vi.fn() },
    moderationCheck: { create: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { ...mocks.db, $transaction: mocks.transaction } }));
vi.mock("@/server/providers/realtime", () => ({ getRealtimeProvider: () => ({ publish: mocks.publish }) }));
vi.mock("@/server/providers/moderation", () => ({ getModerationProvider: () => ({ checkText: async () => ({
  decision: "ALLOW", labels: [], confidence: 0.99, provider: "test", durationMs: 1, attempts: 1,
}) }) }));

import { getConversation, listConversations, messageCreationInputDigest, muteConversation, sendMessage, unmuteConversation } from "@/server/services/messaging-service";

describe("persisted conversation notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation((callback: (tx: typeof mocks.db) => Promise<unknown>) => callback(mocks.db));
    mocks.db.conversationParticipant.findFirst.mockResolvedValue({ status: "ACTIVE", conversation: { id: "chat", status: "ACTIVE", kind: "DIRECT" } });
    mocks.db.conversationParticipant.count.mockResolvedValue(1);
    mocks.db.conversationParticipant.findMany.mockResolvedValue([{ userId: "muted-member" }, { userId: "unmuted-member" }]);
    mocks.db.conversationMute.findMany.mockResolvedValue([{ userId: "muted-member" }]);
    mocks.db.message.count.mockResolvedValue(1);
    mocks.db.message.findFirst.mockResolvedValue({ id: "reply-1" });
    mocks.db.message.findUnique.mockResolvedValue(null);
    mocks.db.message.create.mockResolvedValue({
      id: "message", createdAt: new Date(), body: "Hello", sanitizedBody: "Hello", replyToId: null,
      creationInputDigest: null, reactions: [], attachments: [], sender: { id: "sender", profile: null },
    });
    mocks.db.contentRestriction.findMany.mockResolvedValue([]);
    mocks.db.contentRestriction.findFirst.mockResolvedValue(null);
    mocks.db.moderationCheck.create.mockResolvedValue({ id: "moderation-check" });
    mocks.db.$queryRaw.mockResolvedValue([{ now: new Date("2026-01-01T00:00:00.000Z") }]);
    mocks.db.engagementEvent.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({
      ...create,
      id: `event-${String(create.idempotencyKey)}`,
      sequence: 1n,
      eventType: create.eventType,
    }));
    mocks.db.notification.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({
      ...create,
      id: `notification-${String(create.idempotencyKey)}`,
      readAt: null,
      createdAt: new Date(),
    }));
  });

  it("suppresses only active mute recipients' in-app notifications while retaining durable synchronization", async () => {
    const message = await sendMessage("sender", "chat", { body: "Hello", clientMutationId: crypto.randomUUID() });
    expect(message.id).toBe("message");
    expect(mocks.db.conversationMute.findMany).toHaveBeenCalledWith({
      where: { conversationId: "chat", userId: { in: ["muted-member", "unmuted-member"] }, OR: [{ mutedUntil: null }, { mutedUntil: { gt: expect.any(Date) } }] },
      select: { userId: true },
    });
    expect(mocks.db.notification.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ userId: "unmuted-member", type: "MESSAGE" }),
    }));
    expect(mocks.db.engagementEvent.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.db.message.create).toHaveBeenCalledOnce();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("creates no notification when every recipient is muted", async () => {
    mocks.db.conversationMute.findMany.mockResolvedValue([{ userId: "muted-member" }, { userId: "unmuted-member" }]);
    await sendMessage("sender", "chat", { body: "Hello", clientMutationId: crypto.randomUUID() });
    expect(mocks.db.notification.upsert).not.toHaveBeenCalled();
    expect(mocks.db.engagementEvent.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.db.message.create).toHaveBeenCalledOnce();
  });

  it("replays the original create operation after the stored message body was edited without exposing its digest", async () => {
    const existing = {
      id: "edited-message",
      conversationId: "chat",
      senderId: "sender",
      clientMutationId: "06d8df32-107e-42f4-b07e-383a56a63700",
      creationInputDigest: messageCreationInputDigest({ body: "Original durable body.", attachments: [] }),
      body: "Edited later.",
      sanitizedBody: "Edited later.",
      replyToId: null,
      reactions: [],
      attachments: [],
      sender: { id: "sender", profile: null },
    };
    mocks.db.message.findUnique.mockResolvedValue(existing);

    const replay = await sendMessage("sender", "chat", {
      body: "Original durable body.",
      clientMutationId: existing.clientMutationId,
    });

    expect(replay).toMatchObject({ id: existing.id, body: "Edited later." });
    expect(replay).not.toHaveProperty("creationInputDigest");
    expect(mocks.db.message.create).not.toHaveBeenCalled();
  });

  it("uses the immutable creation digest when recovering an exact create from a unique-key race", async () => {
    const existing = {
      id: "raced-message",
      conversationId: "chat",
      senderId: "sender",
      clientMutationId: "92e040a6-989a-4361-ad3c-67fac2182e74",
      creationInputDigest: messageCreationInputDigest({ body: "Original with reply.", replyToId: "reply-1", attachments: [] }),
      body: "Edited after the winning transaction.",
      sanitizedBody: "Edited after the winning transaction.",
      replyToId: "reply-1",
      reactions: [],
      attachments: [],
      sender: { id: "sender", profile: null },
    };
    mocks.db.message.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(existing);
    mocks.db.message.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("Unique constraint", {
      code: "P2002",
      clientVersion: "6.19.3",
      meta: { target: ["conversationId", "senderId", "clientMutationId"] },
    }));

    const replay = await sendMessage("sender", "chat", {
      body: "Original with reply.",
      replyToId: "reply-1",
      clientMutationId: existing.clientMutationId,
    });

    expect(replay).toMatchObject({ id: existing.id });
    expect(replay).not.toHaveProperty("creationInputDigest");
  });

  it("fails closed for legacy idempotency rows that have no immutable creation digest", async () => {
    mocks.db.message.findUnique.mockResolvedValue({
      id: "legacy-message",
      conversationId: "chat",
      senderId: "sender",
      clientMutationId: "dd669fea-ab59-4c18-aefb-23e5bd1e5cf7",
      creationInputDigest: null,
      body: "Mutable legacy body.",
      sanitizedBody: "Mutable legacy body.",
      replyToId: null,
      reactions: [],
      attachments: [],
      sender: { id: "sender", profile: null },
    });

    await expect(sendMessage("sender", "chat", {
      body: "Mutable legacy body.",
      clientMutationId: "dd669fea-ab59-4c18-aefb-23e5bd1e5cf7",
    })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.db.message.create).not.toHaveBeenCalled();
  });

  it.each([
    ["permanent", [{ mutedUntil: null }], true],
    ["future", [{ mutedUntil: new Date("2999-01-01T00:00:00Z") }], true],
    ["expired", [{ mutedUntil: new Date("2000-01-01T00:00:00Z") }], false],
    ["absent", [], false],
  ])("projects the viewer's %s mute in list and detail without exposing mute records", async (_label, mutes, expected) => {
    const conversation = { id: "chat", kind: "DIRECT", participants: [], messages: [], mutes, lastMessageAt: null };
    mocks.db.conversationParticipant.findMany.mockResolvedValue([{ conversation, lastReadAt: null }]);
    mocks.db.conversation.findUnique.mockResolvedValue(conversation);
    const list = await listConversations("viewer");
    const detail = await getConversation("viewer", "chat");
    expect(list[0]).toMatchObject({ id: "chat", muted: expected });
    expect(detail).toMatchObject({ id: "chat", muted: expected });
    expect(list[0]).not.toHaveProperty("mutes");
    expect(detail).not.toHaveProperty("mutes");
    expect(mocks.db.conversation.findUnique).toHaveBeenCalledWith(expect.objectContaining({ include: expect.objectContaining({ mutes: { where: { userId: "viewer" }, select: { mutedUntil: true } } }) }));
  });

  it("supports idempotent permanent mute and unmute scoped to the signed-in member", async () => {
    mocks.db.conversationMute.upsert.mockResolvedValue({ mutedUntil: null });
    expect(await muteConversation("viewer", "chat", null)).toEqual({ muted: true, mutedUntil: null });
    expect(await unmuteConversation("viewer", "chat")).toEqual({ muted: false, mutedUntil: null });
    expect(mocks.db.conversationMute.upsert).toHaveBeenCalledWith({ where: { conversationId_userId: { conversationId: "chat", userId: "viewer" } }, create: { conversationId: "chat", userId: "viewer", mutedUntil: null }, update: { mutedUntil: null } });
    expect(mocks.db.conversationMute.deleteMany).toHaveBeenCalledWith({ where: { conversationId: "chat", userId: "viewer" } });
  });

  it("redacts a removed avatar in conversation list and detail identities", async () => {
    const participant = { id: "member", userId: "peer", status: "ACTIVE", user: {
      id: "peer", profile: { id: "profile", firstName: "Peer", avatarUrl: "/api/media/avatar", avatarStorageObjectId: "avatar" },
      preference: { defaultProfileVisibility: "PUBLIC" }, profilePrivacy: [],
    } };
    const conversation = { id: "chat", kind: "DIRECT", participants: [participant], messages: [], mutes: [], lastMessageAt: null };
    mocks.db.contentRestriction.findMany.mockResolvedValue([{ subjectType: "STORAGE_OBJECT", subjectId: "avatar" }]);
    mocks.db.conversationParticipant.findMany.mockResolvedValue([{ conversation, lastReadAt: null }]);
    mocks.db.conversation.findUnique.mockResolvedValue(conversation);
    const list = await listConversations("viewer");
    const detail = await getConversation("viewer", "chat");
    expect(JSON.stringify({ list, detail })).not.toContain("/api/media/avatar");
    expect(detail.participants[0]).toMatchObject({ user: { profile: { firstName: "Peer", avatarUrl: null } } });
  });

  it("does not attach a new reply to a moderated message", async () => {
    mocks.db.contentRestriction.findFirst.mockImplementation(async ({ where }: { where: { subjectType: string; subjectId: string } }) =>
      where.subjectType === "MESSAGE" && where.subjectId === "reply-1" ? { id: "restriction" } : null);
    await expect(sendMessage("sender", "chat", { body: "Hello", replyToId: "reply-1", clientMutationId: crypto.randomUUID() })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.db.message.create).not.toHaveBeenCalled();
  });

  it.each([["CIRCLE", "circleId"], ["EVENT", "eventId"], ["CONSTELLATION", "constellationId"]] as const)("hides conversations belonging to a removed %s", async (subjectType, field) => {
    const conversation = { id: "chat", kind: subjectType, status: "ACTIVE", [field]: "parent", title: "Removed parent title", participants: [], messages: [], mutes: [], lastMessageAt: null };
    mocks.db.contentRestriction.findMany.mockResolvedValue([{ subjectType, subjectId: "parent" }]);
    mocks.db.contentRestriction.findFirst.mockImplementation(async ({ where }: { where: { subjectType: string; subjectId: string } }) =>
      where.subjectType === subjectType && where.subjectId === "parent" ? { id: "restriction" } : null);
    mocks.db.conversationParticipant.findMany.mockResolvedValue([{ conversation, lastReadAt: null }]);
    mocks.db.conversationParticipant.findFirst.mockResolvedValue({ status: "ACTIVE", conversation });
    expect(await listConversations("viewer")).toEqual([]);
    await expect(getConversation("viewer", "chat")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses mute changes for nonparticipants", async () => {
    mocks.db.conversationParticipant.findFirst.mockResolvedValue(null);
    await expect(muteConversation("outsider", "chat")).rejects.toMatchObject({ status: 404 });
    await expect(unmuteConversation("outsider", "chat")).rejects.toMatchObject({ status: 404 });
    expect(mocks.db.conversationMute.upsert).not.toHaveBeenCalled();
    expect(mocks.db.conversationMute.deleteMany).not.toHaveBeenCalled();
  });
});
