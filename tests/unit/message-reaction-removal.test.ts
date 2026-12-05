import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(), lockAnonymous: vi.fn(), pairSafety: vi.fn(),
  db: {
    message: { findUnique: vi.fn(), findFirst: vi.fn() },
    messageReaction: { deleteMany: vi.fn(), upsert: vi.fn() },
    conversationParticipant: { findFirst: vi.fn(), findMany: vi.fn() },
    contentRestriction: { findFirst: vi.fn(), findMany: vi.fn() },
    engagementEvent: { upsert: vi.fn() },
  },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { ...mocks.db, $transaction: mocks.transaction } }));
vi.mock("@/server/services/anonymous-introduction-service", () => ({ lockAnonymousConversationState: mocks.lockAnonymous, requireAnonymousPairSafety: mocks.pairSafety }));
vi.mock("@/server/services/pair-lifecycle", () => ({
  serializablePairTransaction: (operation: (tx: typeof mocks.db) => Promise<unknown>) => operation(mocks.db),
}));

import { reactToMessage } from "@/server/services/messaging-service";

const conversation = { id: "chat", kind: "DIRECT", status: "ACTIVE", identityRevealedAt: null };
const anonymous = {
  ...conversation, kind: "ANONYMOUS", anonymousIntroduction: { id: "introduction", status: "ACCEPTED" },
  participants: [{ userId: "viewer", status: "ACTIVE" }, { userId: "peer", status: "ACTIVE" }],
};

describe("reaction removal", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.transaction.mockImplementation((operation: (tx: typeof mocks.db) => Promise<unknown>) => operation(mocks.db));
    mocks.db.message.findUnique.mockResolvedValue({ conversationId: "chat" });
    mocks.db.message.findFirst.mockResolvedValue({ id: "message" });
    mocks.db.messageReaction.deleteMany.mockResolvedValue({ count: 1 });
    mocks.db.conversationParticipant.findFirst.mockResolvedValue({ status: "ACTIVE", conversation });
    mocks.db.conversationParticipant.findMany.mockResolvedValue([{ userId: "viewer" }, { userId: "peer" }]);
    mocks.db.contentRestriction.findFirst.mockResolvedValue(null);
    mocks.db.contentRestriction.findMany.mockResolvedValue([]);
    mocks.db.engagementEvent.upsert.mockImplementation(({ create }: { create: Record<string, unknown> }) => Promise.resolve({ ...create, id: `event-${String(create.recipientId)}`, sequence: 1n }));
    mocks.lockAnonymous.mockResolvedValue(anonymous);
  });

  it("deletes only the requesting member's reaction and publishes durable synchronization", async () => {
    expect(await reactToMessage("viewer", "message", "👍", false)).toEqual({ emoji: "👍", mine: false, createdAt: null });
    expect(mocks.db.messageReaction.deleteMany).toHaveBeenCalledWith({ where: { messageId: "message", userId: "viewer", emoji: "👍" } });
    expect(mocks.db.messageReaction.upsert).not.toHaveBeenCalled();
    expect(mocks.db.engagementEvent.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.db.engagementEvent.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ eventType: "MESSAGE_REACTION_CHANGED", actorId: "viewer" }) }));
  });

  it("is idempotent without duplicate events when the reaction is already absent", async () => {
    mocks.db.messageReaction.deleteMany.mockResolvedValue({ count: 0 });
    await reactToMessage("viewer", "message", "👍", false);
    expect(mocks.db.engagementEvent.upsert).not.toHaveBeenCalled();
  });

  it("refuses an unsupported reaction before database access", async () => {
    await expect(reactToMessage("viewer", "message", "arbitrary", false)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.db.message.findUnique).not.toHaveBeenCalled();
  });

  it("refuses nonmember and removed-conversation writes", async () => {
    mocks.db.conversationParticipant.findFirst.mockResolvedValue(null);
    await expect(reactToMessage("outsider", "message", "👍", false)).rejects.toMatchObject({ code: "NOT_FOUND" });
    mocks.db.conversationParticipant.findFirst.mockResolvedValue({ status: "ACTIVE", conversation: { ...conversation, status: "ENDED" } });
    await expect(reactToMessage("viewer", "message", "👍", false)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.db.messageReaction.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses deleted or moderated message targets", async () => {
    mocks.db.message.findFirst.mockResolvedValueOnce(null);
    await expect(reactToMessage("viewer", "message", "👍", false)).rejects.toMatchObject({ code: "NOT_FOUND" });
    mocks.db.contentRestriction.findFirst.mockImplementation(({ where }: { where: { subjectType: string } }) => Promise.resolve(where.subjectType === "MESSAGE" ? { id: "restricted" } : null));
    await expect(reactToMessage("viewer", "message", "👍", false)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.db.messageReaction.deleteMany).not.toHaveBeenCalled();
  });

  it("retains anonymous pair safety and publishes only redacted invalidation events", async () => {
    mocks.db.conversationParticipant.findFirst.mockResolvedValue({ status: "ACTIVE", conversation: anonymous });
    expect(await reactToMessage("viewer", "message", "👍", false)).toEqual({ emoji: "👍", mine: false, createdAt: null });
    expect(mocks.pairSafety).toHaveBeenCalledWith(mocks.db, anonymous, "viewer");
    expect(mocks.db.engagementEvent.upsert).toHaveBeenCalledTimes(2);
    for (const [{ create }] of mocks.db.engagementEvent.upsert.mock.calls as Array<[{ create: Record<string, unknown> }]>) {
      expect(create).toMatchObject({ eventType: "ANONYMOUS_MESSAGE_REACTION_CHANGED", actorId: null, sourceType: "CONVERSATION", sourceId: "chat", payload: {} });
    }
  });

  it("does not permit removal after an anonymous conversation is ended", async () => {
    mocks.db.conversationParticipant.findFirst.mockResolvedValue({ status: "ACTIVE", conversation: anonymous });
    mocks.lockAnonymous.mockResolvedValue({ ...anonymous, status: "ENDED" });
    await expect(reactToMessage("viewer", "message", "👍", false)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.db.messageReaction.deleteMany).not.toHaveBeenCalled();
  });
});
