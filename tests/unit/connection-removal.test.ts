import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  tx: {
    connection: { findFirst: vi.fn(), updateMany: vi.fn() },
    connectionRequest: { updateMany: vi.fn() },
    anonymousIntroduction: { findUnique: vi.fn(), update: vi.fn() },
    conversation: { findMany: vi.fn(), updateMany: vi.fn() },
    auditLog: { create: vi.fn() },
  },
  transaction: vi.fn(), pairLock: vi.fn(), introLock: vi.fn(), conversationLock: vi.fn(), participantLock: vi.fn(), introEvent: vi.fn(), conversationEvent: vi.fn(),
}));
vi.mock("@/server/services/pair-lifecycle", async (original) => ({
  ...await original<typeof import("@/server/services/pair-lifecycle")>(),
  serializablePairTransaction: mocks.transaction, lockPairUsers: mocks.pairLock,
}));
vi.mock("@/server/services/anonymous-introduction-service", () => ({
  lockAnonymousIntroductionById: mocks.introLock, lockConversation: mocks.conversationLock, lockConversationParticipants: mocks.participantLock,
  appendAnonymousIntroductionEvents: mocks.introEvent, appendAnonymousConversationEvents: mocks.conversationEvent,
}));
import { removeConnection } from "@/server/services/connection-removal-service";

const connectedAt = new Date("2026-10-03T08:00:00.000Z");
const input = { connectedAt: connectedAt.toISOString() };
const current = () => ({ id: "connection", userAId: "first", userBId: "second", status: "ACTIVE", connectedAt, conversation: { id: "chat" } });
const chat = (id = "chat", kind = "DIRECT", ids = ["first", "second"]) => ({ id, kind, participants: ids.map((userId) => ({ userId })) });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.transaction.mockImplementation((operation) => operation(mocks.tx));
  mocks.tx.connection.findFirst.mockResolvedValue(current());
  mocks.tx.connection.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.anonymousIntroduction.findUnique.mockResolvedValue(null);
  mocks.tx.conversation.findMany.mockResolvedValue([chat()]);
});

describe("connection removal lifecycle", () => {
  it.each(["first", "second"])("allows participant %s to end consent without deleting history or creating a block", async (actor) => {
    await expect(removeConnection(actor, "connection", input)).resolves.toEqual({ removed: true, connectionId: "connection" });
    expect(mocks.pairLock).toHaveBeenCalledWith(mocks.tx, "first", "second");
    expect(mocks.tx.connection.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "connection", OR: [{ userAId: actor }, { userBId: actor }] } }));
    expect(mocks.tx.connection.updateMany).toHaveBeenCalledWith({ where: { id: "connection", OR: [{ userAId: actor }, { userBId: actor }], status: "ACTIVE", connectedAt }, data: { status: "ENDED", endedAt: expect.any(Date) } });
    expect(mocks.tx.conversation.updateMany).toHaveBeenCalledWith({ where: { id: { in: ["chat"] } }, data: { status: "ENDED", connectionId: null } });
    expect(mocks.tx.connectionRequest.updateMany).toHaveBeenCalledWith({ where: { OR: [{ senderId: "first", receiverId: "second" }, { senderId: "second", receiverId: "first" }], status: "PENDING" }, data: { status: "CANCELLED", respondedAt: expect.any(Date) } });
    expect(mocks.tx.auditLog.create).toHaveBeenCalledWith({ data: { actorId: actor, targetUserId: actor === "first" ? "second" : "first", action: "CONNECTION_REMOVED", entityType: "Connection", entityId: "connection", metadata: input } });
  });

  it("returns not found for an outsider before taking locks or changing records", async () => {
    mocks.tx.connection.findFirst.mockResolvedValue(null);
    await expect(removeConnection("outsider", "connection", input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.pairLock).not.toHaveBeenCalled(); expect(mocks.tx.connection.updateMany).not.toHaveBeenCalled();
  });

  it("revalidates ownership after the pair lock", async () => {
    mocks.tx.connection.findFirst.mockResolvedValueOnce(current()).mockResolvedValueOnce(null);
    await expect(removeConnection("first", "connection", input)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.tx.connection.updateMany).not.toHaveBeenCalled();
  });

  it("does not remove a fresh reconnection using a stale confirmation", async () => {
    mocks.tx.connection.findFirst.mockResolvedValue({ ...current(), connectedAt: new Date(connectedAt.getTime() + 60_000) });
    await expect(removeConnection("first", "connection", input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.tx.connectionRequest.updateMany).not.toHaveBeenCalled(); expect(mocks.tx.connection.updateMany).not.toHaveBeenCalled();
  });

  it("makes an ended-lifecycle retry idempotent without cancelling a later new request", async () => {
    mocks.tx.connection.findFirst.mockResolvedValue({ ...current(), status: "ENDED" });
    await expect(removeConnection("first", "connection", input)).resolves.toEqual({ removed: true, connectionId: "connection" });
    expect(mocks.tx.connectionRequest.updateMany).not.toHaveBeenCalled(); expect(mocks.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("closes only exact-pair chats and uses conversation-before-participant lock order", async () => {
    mocks.tx.conversation.findMany.mockResolvedValue([chat(), chat("legacy", "ANONYMOUS"), chat("not-our-pair", "DIRECT", ["first", "stranger"]), chat("group", "DIRECT", ["first", "second", "third"])]);
    await removeConnection("first", "connection", input);
    expect(mocks.tx.conversation.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["chat", "legacy"] } } }));
    expect(mocks.conversationLock).toHaveBeenCalledTimes(2);
    expect(mocks.conversationLock.mock.invocationCallOrder[0]).toBeLessThan(mocks.participantLock.mock.invocationCallOrder[0]!);
    expect(mocks.participantLock.mock.invocationCallOrder[0]).toBeLessThan(mocks.tx.connection.updateMany.mock.invocationCallOrder[0]!);
    expect(mocks.conversationEvent).toHaveBeenCalledWith(mocks.tx, { action: "connection-removed", conversationId: "legacy", recipientIds: ["first", "second"] });
  });

  it("ends revealed anonymous consent so it cannot reopen the removed connection", async () => {
    mocks.tx.anonymousIntroduction.findUnique.mockResolvedValue({ id: "intro" });
    mocks.introLock.mockResolvedValue({ id: "intro", status: "REVEALED", conversationId: "chat" });
    mocks.tx.conversation.findMany.mockResolvedValue([chat("chat", "ANONYMOUS")]);
    await removeConnection("first", "connection", input);
    expect(mocks.tx.anonymousIntroduction.update).toHaveBeenCalledWith({ where: { id: "intro" }, data: { status: "ENDED", terminalAt: expect.any(Date) } });
    expect(mocks.introEvent).toHaveBeenCalledOnce(); expect(mocks.conversationEvent).not.toHaveBeenCalled();
  });

  it("does not change a linked conversation with ambiguous participants", async () => {
    mocks.tx.conversation.findMany.mockResolvedValue([chat("chat", "DIRECT", ["first", "second", "third"])]);
    await expect(removeConnection("first", "connection", input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.tx.connection.updateMany).not.toHaveBeenCalled(); expect(mocks.tx.conversation.updateMany).not.toHaveBeenCalled();
  });

  it("does not continue mutations if the active lifecycle compare-and-set fails", async () => {
    mocks.tx.connection.updateMany.mockResolvedValue({ count: 0 });
    await expect(removeConnection("first", "connection", input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.tx.connectionRequest.updateMany).not.toHaveBeenCalled(); expect(mocks.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it.each(["bad", "", "2026-13-99T00:00:00Z"])("rejects invalid dates before any transaction: %s", async (value) => {
    await expect(removeConnection("first", "connection", { connectedAt: value })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
