import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ events: vi.fn() }));
vi.mock("@/server/services/engagement-outbox", () => ({ appendEngagementEvents: mocks.events }));
import { persistMessageReceipts, projectMessageReceipt, type ReceiptParticipant, type ReceiptRow } from "@/server/services/message-receipt-service";

const sentAt = new Date("2026-01-01T10:00:00Z");
const deliveredAt = new Date("2026-01-01T10:00:01Z");
const readAt = new Date("2026-01-01T10:00:02Z");
const participant = (userId: string, readReceipts = true): ReceiptParticipant => ({ userId, status: "ACTIVE", joinedAt: new Date("2025-01-01T00:00:00Z"), user: { preference: { readReceipts } } });
const outgoing = { id: "message", senderId: "sender", createdAt: sentAt };
const receipt: ReceiptRow = { messageId: "message", userId: "recipient", deliveredAt, readAt };
const db = {
  contentRestriction: { findMany: vi.fn() }, message: { findMany: vi.fn() }, block: { count: vi.fn() }, conversationParticipant: { findMany: vi.fn() },
  messageReceipt: { createMany: vi.fn(), updateMany: vi.fn() },
};
const input = { userId: "recipient", conversationId: "chat", messageIds: ["message"], historyClearedAt: null, read: false, identityHidden: false };
const persist = (extra: Partial<typeof input> = {}) => persistMessageReceipts(db as unknown as Prisma.TransactionClient, { ...input, ...extra });
beforeEach(() => {
  vi.clearAllMocks();
  db.contentRestriction.findMany.mockResolvedValue([]);
  db.message.findMany.mockResolvedValue([{ id: "message", senderId: "sender", createdAt: sentAt }]);
  db.block.count.mockResolvedValue(0);
  db.conversationParticipant.findMany.mockResolvedValue([participant("sender"), participant("recipient")]);
  db.messageReceipt.createMany.mockResolvedValue({ count: 1 });
  db.messageReceipt.updateMany.mockResolvedValue({ count: 1 });
  mocks.events.mockResolvedValue([]);
});

describe("actual client acknowledgement receipts", () => {
  it("is sent until an actual recipient receipt exists, then delivered, then read", () => {
    const members = [participant("sender"), participant("recipient")];
    expect(projectMessageReceipt(outgoing, "sender", members, [], false)).toEqual({ deliveredAt: null, readAt: null });
    expect(projectMessageReceipt(outgoing, "sender", members, [{ ...receipt, readAt: null }], false)).toEqual({ deliveredAt, readAt: null });
    expect(projectMessageReceipt(outgoing, "sender", members, [receipt], false)).toEqual({ deliveredAt, readAt });
  });
  it.each(["sender", "recipient"])("hides blue ticks and read timestamps when %s disables receipts", (disabled) => {
    const members = [participant("sender", disabled !== "sender"), participant("recipient", disabled !== "recipient")];
    expect(projectMessageReceipt(outgoing, "sender", members, [receipt], false)).toEqual({ deliveredAt, readAt: null });
  });
  it("never exposes another sender's receipts or pre-reveal anonymous receipt state", () => {
    const members = [participant("sender"), participant("recipient")];
    expect(projectMessageReceipt(outgoing, "recipient", members, [receipt], false)).toEqual({ deliveredAt: null, readAt: null });
    expect(projectMessageReceipt(outgoing, "sender", members, [receipt], true)).toEqual({ deliveredAt: null, readAt: null });
  });
  it("requires acknowledgements from all eligible group recipients, excluding later joiners", () => {
    const members = [participant("sender"), participant("recipient"), participant("other")];
    expect(projectMessageReceipt(outgoing, "sender", members, [receipt], false)).toEqual({ deliveredAt: null, readAt: null });
    members[2]!.joinedAt = new Date(sentAt.getTime() + 10);
    expect(projectMessageReceipt(outgoing, "sender", members, [receipt], false)).toEqual({ deliveredAt, readAt });
  });
  it("persists only validated exact received IDs, never marks delivered merely because a message was created", async () => {
    expect(await persist()).toEqual({ acknowledged: 1, latestMessageAt: sentAt });
    expect(db.message.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { in: ["message"] }, conversationId: "chat", senderId: { not: "recipient" }, deletedAt: null }) }));
    expect(db.messageReceipt.createMany).toHaveBeenCalledWith({ data: [{ messageId: "message", userId: "recipient", deliveredAt: expect.any(Date) }], skipDuplicates: true });
    expect(db.messageReceipt.updateMany).not.toHaveBeenCalled();
    expect(mocks.events.mock.calls[0]![1]).toHaveLength(2);
  });
  it("sets a first read receipt only after both people enable sharing", async () => {
    await persist({ read: true });
    expect(db.messageReceipt.updateMany).toHaveBeenCalledWith({ where: { userId: "recipient", messageId: { in: ["message"] }, readAt: null, deliveredAt: { lte: expect.any(Date) } }, data: { readAt: expect.any(Date) } });
    db.messageReceipt.updateMany.mockClear();
    db.conversationParticipant.findMany.mockResolvedValue([participant("sender", false), participant("recipient")]);
    await persist({ read: true });
    expect(db.messageReceipt.updateMany).not.toHaveBeenCalled();
  });
  it("does not persist read times for hidden anonymous identities", async () => {
    await persist({ read: true, identityHidden: true });
    expect(db.messageReceipt.updateMany).not.toHaveBeenCalled();
    expect(mocks.events.mock.calls[0]![1]).toEqual(expect.arrayContaining([expect.objectContaining({ actorId: null, sourceType: "CONVERSATION", payload: {} })]));
  });
  it("keeps repeated client ACKs idempotent without creating update storms", async () => {
    db.messageReceipt.createMany.mockResolvedValue({ count: 0 });
    db.messageReceipt.updateMany.mockResolvedValue({ count: 0 });
    await persist({ read: true });
    expect(mocks.events).not.toHaveBeenCalled();
  });
  it("rejects foreign, self-sent, removed or absent requested messages atomically", async () => {
    db.message.findMany.mockResolvedValue([]);
    await expect(persist()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.messageReceipt.createMany).not.toHaveBeenCalled();
  });
  it("rejects blocked and moderated messages without revealing their contents", async () => {
    db.block.count.mockResolvedValue(1);
    await expect(persist()).rejects.toMatchObject({ code: "NOT_FOUND" });
    db.block.count.mockResolvedValue(0);
    db.contentRestriction.findMany.mockResolvedValue([{ subjectType: "MESSAGE", subjectId: "message" }]);
    await expect(persist()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.messageReceipt.createMany).not.toHaveBeenCalled();
  });
  it("bounds IDs and protects cleared history", async () => {
    await expect(persist({ messageIds: [] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(persist({ messageIds: Array.from({ length: 101 }, (_, index) => `${index}`) })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await persistMessageReceipts(db as unknown as Prisma.TransactionClient, { ...input, historyClearedAt: sentAt });
    expect(db.message.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ createdAt: { gt: sentAt } }) }));
  });
});
