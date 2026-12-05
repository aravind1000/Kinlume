import { beforeEach, describe, expect, it, vi } from "vitest";
import { messageEditSchema } from "@/lib/validation/messaging";

const mocks = vi.hoisted(() => ({
  db: {
    message: { findFirst: vi.fn(), update: vi.fn() },
    messageAttachment: { updateMany: vi.fn() },
    storageObject: { updateMany: vi.fn() },
    conversationParticipant: { findFirst: vi.fn(), findMany: vi.fn() },
    conversation: { update: vi.fn() },
    notification: { updateMany: vi.fn() },
    engagementEvent: { upsert: vi.fn() },
    contentRestriction: { findMany: vi.fn(), findFirst: vi.fn() },
    moderationCheck: { create: vi.fn() },
    moderationReview: { findFirst: vi.fn(), create: vi.fn() },
    moderationEvidence: { create: vi.fn() },
    $queryRaw: vi.fn(),
  },
  transaction: vi.fn(), moderate: vi.fn(), publish: vi.fn(), warn: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { ...mocks.db, $transaction: mocks.transaction } }));
vi.mock("@/server/providers/moderation", () => ({ getModerationProvider: () => ({ checkText: mocks.moderate }) }));
vi.mock("@/server/providers/realtime", () => ({ getRealtimeProvider: () => ({ publish: mocks.publish }) }));
vi.mock("@/lib/logging/logger", () => ({ logger: { warn: mocks.warn } }));

import { deleteMessage, editMessage } from "@/server/services/messaging-service";

const original = {
  id: "message", conversationId: "chat", senderId: "owner", type: "TEXT", body: "Original message", sanitizedBody: "Original message",
  createdAt: new Date("2026-01-01T00:00:00.000Z"), editedAt: null, deletedAt: null, reactions: [], attachments: [],
};

describe("message editing and deletion", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.transaction.mockImplementation((callback: (tx: typeof mocks.db) => Promise<unknown>) => callback(mocks.db));
    mocks.db.message.findFirst.mockResolvedValue(original);
    mocks.db.message.update.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...original, ...data }));
    mocks.db.conversationParticipant.findFirst.mockResolvedValue({ status: "ACTIVE", conversation: { status: "ACTIVE", kind: "DIRECT" } });
    mocks.db.conversationParticipant.findMany.mockResolvedValue([{ userId: "owner" }, { userId: "peer" }]);
    mocks.db.engagementEvent.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, id: `event-${String(create.idempotencyKey)}`, sequence: 1n }));
    mocks.db.contentRestriction.findMany.mockResolvedValue([]);
    mocks.db.contentRestriction.findFirst.mockResolvedValue(null);
    mocks.db.moderationCheck.create.mockResolvedValue({ id: "moderation-check" });
    mocks.db.moderationReview.findFirst.mockResolvedValue(null);
    mocks.db.moderationReview.create.mockResolvedValue({ id: "moderation-review" });
    mocks.moderate.mockResolvedValue({ decision: "ALLOW", labels: [], confidence: 0.99, provider: "test", durationMs: 1, attempts: 1 });
  });

  it("accepts only a bounded body in the edit payload", () => {
    expect(messageEditSchema.parse({ body: " Revised text " })).toEqual({ body: "Revised text" });
    expect(messageEditSchema.safeParse({ body: "" }).success).toBe(true);
    expect(messageEditSchema.safeParse({ body: "a".repeat(5001) }).success).toBe(false);
    expect(messageEditSchema.safeParse({ body: "Text", senderId: "other" }).success).toBe(false);
    expect(messageEditSchema.safeParse({ body: "Text", replyToId: "other-message" }).success).toBe(false);
  });

  it("normalizes an owned text message and appends durable changes without changing its place in history", async () => {
    const revised = await editMessage("owner", "message", " <b>Revised message</b> ");
    expect(mocks.db.message.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "message", senderId: "owner", deletedAt: null } }));
    expect(revised).toMatchObject({ id: "message", body: "Revised message", sanitizedBody: "Revised message", editedAt: expect.any(Date), createdAt: original.createdAt });
    expect(mocks.db.message.update.mock.calls[0]![0].data).not.toHaveProperty("createdAt");
    expect(mocks.db.notification.updateMany).not.toHaveBeenCalled();
    expect(mocks.db.engagementEvent.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.db.conversation.update).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("rejects foreign and deleted edit targets without exposing their content", async () => {
    mocks.db.message.findFirst.mockResolvedValue(null);
    await expect(editMessage("stranger", "message", "Unauthorized edit")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(deleteMessage("stranger", "message")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.db.message.update).not.toHaveBeenCalled();
    expect(mocks.moderate).not.toHaveBeenCalled();
  });

  it.each(["Caption", "Revised caption"])("omits restricted attachments and reply targets when returning an edit to '%s'", async (body) => {
    const image = { ...original, type: "IMAGE", body: "Caption", sanitizedBody: "Caption", replyToId: "removed-reply", attachments: [{
      id: "attachment", position: 0, altText: "Removed image", storageObject: { id: "object", status: "ATTACHED", sanitizerVersion: "v1", sizeBytes: 7, width: 1, height: 1 },
    }] };
    mocks.db.message.findFirst.mockResolvedValue(image);
    mocks.db.message.update.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...image, ...data }));
    mocks.db.contentRestriction.findMany.mockResolvedValue([{ subjectType: "STORAGE_OBJECT", subjectId: "object" }, { subjectType: "MESSAGE", subjectId: "removed-reply" }]);
    const result = await editMessage("owner", "message", body);
    expect(result).toMatchObject({ body, replyToId: null, attachments: [] });
  });

  it("rejects edits and deletes after membership ends or an anonymous conversation expires", async () => {
    for (const participant of [null, { status: "ACTIVE", conversation: { status: "ENDED", kind: "DIRECT" } }, { status: "ACTIVE", conversation: { status: "ACTIVE", kind: "ANONYMOUS", anonymousExpiresAt: new Date("2000-01-01") } }]) {
      mocks.db.conversationParticipant.findFirst.mockResolvedValue(participant);
      await expect(editMessage("owner", "message", "Revised text")).rejects.toThrow();
      await expect(deleteMessage("owner", "message")).rejects.toThrow();
    }
    expect(mocks.db.message.update).not.toHaveBeenCalled();
  });

  it.each(["SYSTEM", "INTRODUCTION"])("does not allow editing or deleting %s records through text controls", async (type) => {
    mocks.db.message.findFirst.mockResolvedValue({ ...original, type });
    await expect(editMessage("owner", "message", "Revised text")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(deleteMessage("owner", "message")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.db.message.update).not.toHaveBeenCalled();
  });

  it("rejects sanitized-empty and unsafe edits and treats an unchanged edit as a no-op", async () => {
    await expect(editMessage("owner", "message", "<br> ")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    mocks.moderate.mockResolvedValue({ decision: "HOLD", labels: ["unsafe"], confidence: 0.99, provider: "test", durationMs: 1, attempts: 1 });
    await expect(editMessage("owner", "message", "Unsafe message")).rejects.toMatchObject({ code: "CONTENT_HELD" });
    expect(await editMessage("owner", "message", "Original message")).toEqual(original);
    expect(mocks.db.message.update).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("soft-deletes the message, preserves immutable notifications and restores the surviving last-message timestamp", async () => {
    const previous = new Date("2025-12-31T23:59:00.000Z");
    mocks.db.message.findFirst.mockResolvedValueOnce(original).mockResolvedValueOnce(original).mockResolvedValueOnce({ createdAt: previous });
    expect(await deleteMessage("owner", "message")).toEqual({ deleted: true });
    expect(mocks.db.message.update).toHaveBeenCalledWith({ where: { id: "message" }, data: { body: "", sanitizedBody: "", deletedAt: expect.any(Date) } });
    expect(mocks.db.conversation.update).toHaveBeenCalledWith({ where: { id: "chat" }, data: { lastMessageAt: previous } });
    expect(mocks.db.notification.updateMany).not.toHaveBeenCalled();
    expect(mocks.db.engagementEvent.upsert).toHaveBeenCalledTimes(2);
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("clears the last timestamp when the final message is deleted and supports idempotent retries", async () => {
    mocks.db.message.findFirst.mockResolvedValueOnce(original).mockResolvedValueOnce(original).mockResolvedValueOnce(null);
    await deleteMessage("owner", "message");
    expect(mocks.db.conversation.update).toHaveBeenCalledWith({ where: { id: "chat" }, data: { lastMessageAt: null } });
    mocks.db.message.findFirst.mockResolvedValue({ ...original, deletedAt: new Date() });
    await deleteMessage("owner", "message");
    expect(mocks.db.message.update).toHaveBeenCalledTimes(1);
  });

  it.each(["IMAGE", "FILE"])("allows an empty %s caption and durably revokes attached objects before deleting the message", async (type) => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const image = { ...original, type, body: "Caption", sanitizedBody: "Caption", attachments: [{ storageObjectId: "object-1" }] };
    mocks.db.message.findFirst.mockResolvedValue(image);
    mocks.db.message.update.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...image, ...data }));
    await expect(editMessage("owner", "message", "")).resolves.toMatchObject({ type, body: "" });
    expect(mocks.moderate).not.toHaveBeenCalled();

    mocks.db.message.findFirst.mockReset();
    mocks.db.message.findFirst.mockResolvedValueOnce(image).mockResolvedValueOnce(image).mockResolvedValueOnce(null);
    mocks.db.$queryRaw.mockResolvedValueOnce([{ id: "object-1" }]).mockResolvedValueOnce([{ now }]);
    await expect(deleteMessage("owner", "message")).resolves.toEqual({ deleted: true });
    expect(mocks.db.storageObject.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["object-1"] }, status: "ATTACHED" },
      data: expect.objectContaining({ status: "DELETE_PENDING", deleteRequestedAt: now, nextAttemptAt: now }),
    });
    expect(mocks.db.messageAttachment.updateMany).toHaveBeenCalledWith({ where: { messageId: "message", storageObjectId: { in: ["object-1"] } }, data: { storageObjectId: null } });
    expect(mocks.db.storageObject.updateMany.mock.invocationCallOrder[0]).toBeLessThan(mocks.db.message.update.mock.invocationCallOrder.at(-1)!);
  });

  it("does not couple a committed edit to the realtime provider", async () => {
    await expect(editMessage("owner", "message", "Revised text")).resolves.toMatchObject({ body: "Revised text" });
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it("preserves direct-thread reaction ownership in the edit response", async () => {
    const message = { ...original, reactions: [{ id: "reaction", userId: "peer", emoji: "👍" }] };
    mocks.db.message.findFirst.mockResolvedValue(message);
    mocks.db.message.update.mockResolvedValue({ ...message, body: "Revised text", sanitizedBody: "Revised text", editedAt: new Date() });
    mocks.db.conversationParticipant.findFirst.mockResolvedValue({ status: "ACTIVE", conversation: { status: "ACTIVE", kind: "DIRECT" } });
    expect((await editMessage("owner", "message", "Revised text")).reactions).toEqual([{ id: "reaction", userId: "peer", emoji: "👍" }]);
  });
});
