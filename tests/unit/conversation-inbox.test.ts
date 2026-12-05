import { beforeEach, describe, expect, it, vi } from "vitest";
import { conversationInboxSchema } from "@/lib/validation/messaging";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  lockAnonymous: vi.fn(),
  db: {
    conversationParticipant: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    conversation: { findUnique: vi.fn() },
    conversationMute: { findUnique: vi.fn() },
    contentRestriction: { findMany: vi.fn(), findFirst: vi.fn() },
    message: { findFirst: vi.fn() },
    auditLog: { findUnique: vi.fn(), create: vi.fn() },
    notification: { deleteMany: vi.fn() },
    engagementEvent: { upsert: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: { ...mocks.db, $transaction: mocks.transaction } }));
vi.mock("@/server/services/anonymous-introduction-service", () => ({ lockAnonymousConversationState: mocks.lockAnonymous }));
vi.mock("@/server/services/pair-lifecycle", () => ({
  serializablePairTransaction: (operation: (tx: typeof mocks.db) => Promise<unknown>) => operation(mocks.db),
}));

import { deleteConversationForViewer, getConversation, listConversations, markConversationRead, updateConversationInbox } from "@/server/services/messaging-service";

const readAt = new Date("2026-09-01T10:00:00Z");
const savedAt = new Date("2026-09-02T10:00:00Z");
const deletionId = "8651d165-4445-4c1a-8bb8-4ebd8dbe52fc";
const conversation = {
  id: "chat", kind: "DIRECT", status: "ACTIVE", title: null, identityRevealedAt: null,
  participants: [], messages: [], mutes: [], lastMessageAt: null,
};
const member = {
  id: "member", userId: "viewer", conversationId: "chat", status: "ACTIVE", lastReadAt: readAt,
  starredAt: null, archivedAt: null, inboxFolder: "FOCUSED", markedUnreadAt: null, conversation,
};

describe("private conversation inbox organization", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.transaction.mockImplementation((operation: (tx: typeof mocks.db) => Promise<unknown>) => operation(mocks.db));
    mocks.db.conversationParticipant.findFirst.mockResolvedValue(member);
    mocks.db.conversationParticipant.findMany.mockResolvedValue([member]);
    mocks.db.conversationParticipant.update.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...member, ...data }));
    mocks.db.conversation.findUnique.mockResolvedValue(conversation);
    mocks.db.contentRestriction.findFirst.mockResolvedValue(null);
    mocks.db.contentRestriction.findMany.mockResolvedValue([]);
    mocks.db.conversationMute.findUnique.mockResolvedValue(null);
    mocks.db.message.findFirst.mockResolvedValue(null);
    mocks.db.$queryRaw.mockResolvedValue([{ now: savedAt }]);
    mocks.db.auditLog.findUnique.mockResolvedValue(null);
    mocks.db.engagementEvent.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({ ...create, id: "history-event", sequence: 1n }));
  });

  it("accepts only a nonempty partial inbox update, never caller-supplied ownership or read timestamps", () => {
    expect(conversationInboxSchema.parse({ starred: true })).toEqual({ starred: true });
    for (const invalid of [{}, { starred: "yes" }, { folder: "SPAM" }, { userId: "peer", archived: true }, { lastReadAt: null }]) {
      expect(conversationInboxSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("persists all settings against only the authenticated member without rewriting read history", async () => {
    expect(await updateConversationInbox("viewer", "chat", { starred: true, archived: true, folder: "OTHER", markedUnread: true }))
      .toEqual({ starred: true, archived: true, folder: "OTHER", markedUnread: true });
    expect(mocks.db.conversationParticipant.update).toHaveBeenCalledWith({
      where: { conversationId_userId: { conversationId: "chat", userId: "viewer" } },
      data: { starredAt: expect.any(Date), archivedAt: expect.any(Date), inboxFolder: "OTHER", markedUnreadAt: expect.any(Date) },
    });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
  });

  it("preserves the initial timestamps on idempotent updates and clears only requested settings", async () => {
    mocks.db.conversationParticipant.findFirst.mockResolvedValue({ ...member, starredAt: savedAt, archivedAt: savedAt, markedUnreadAt: savedAt });
    await updateConversationInbox("viewer", "chat", { starred: true, archived: true, markedUnread: true });
    expect(mocks.db.conversationParticipant.update).toHaveBeenLastCalledWith(expect.objectContaining({
      data: { starredAt: savedAt, archivedAt: savedAt, markedUnreadAt: savedAt },
    }));
    await updateConversationInbox("viewer", "chat", { starred: false, archived: false, markedUnread: false });
    expect(mocks.db.conversationParticipant.update).toHaveBeenLastCalledWith(expect.objectContaining({
      data: { starredAt: null, archivedAt: null, markedUnreadAt: null },
    }));
  });

  it("clears history only for the authorized viewer without changing peer history, connection, or read acknowledgements", async () => {
    expect(await deleteConversationForViewer("viewer", "chat", deletionId)).toEqual({ deleted: true });
    expect(mocks.db.conversationParticipant.update).toHaveBeenCalledWith({
      where: { conversationId_userId: { conversationId: "chat", userId: "viewer" } },
      data: { historyClearedAt: savedAt, starredAt: null, archivedAt: null, markedUnreadAt: null, inboxFolder: "FOCUSED" },
    });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
  });

  it("keeps deletion monotonic and includes all existing messages when clocks differ", async () => {
    const latest = new Date("2999-01-01T00:00:00Z");
    mocks.db.message.findFirst.mockResolvedValue({ createdAt: latest });
    await deleteConversationForViewer("viewer", "chat", deletionId);
    expect(mocks.db.conversationParticipant.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ historyClearedAt: latest }) }));
  });

  it("replays a completed deletion without clearing newer messages or notifications", async () => {
    mocks.db.auditLog.findUnique.mockResolvedValue({ id: "receipt" });
    expect(await deleteConversationForViewer("viewer", "chat", deletionId)).toEqual({ deleted: true });
    expect(mocks.db.conversationParticipant.update).not.toHaveBeenCalled();
    expect(mocks.db.notification.deleteMany).not.toHaveBeenCalled();
  });

  it("omits deleted chats until a newer visible message exists", async () => {
    const oldMessage = { id: "old", createdAt: readAt };
    mocks.db.conversationParticipant.findMany.mockResolvedValue([{ ...member, historyClearedAt: savedAt, conversation: { ...conversation, messages: [oldMessage] } }]);
    expect(await listConversations("viewer")).toEqual([]);
    mocks.db.conversationParticipant.findMany.mockResolvedValue([{ ...member, historyClearedAt: savedAt, conversation }]);
    expect(await listConversations("viewer")).toEqual([]);
  });

  it("returns a viewer-only inbox summary and treats a private reminder as unread even with no messages", async () => {
    const privateMember = { ...member, starredAt: savedAt, archivedAt: savedAt, markedUnreadAt: savedAt, inboxFolder: "OTHER" };
    mocks.db.conversationParticipant.findFirst.mockResolvedValue(privateMember);
    mocks.db.conversationParticipant.findMany.mockResolvedValue([privateMember]);
    const list = await listConversations("viewer");
    const detail = await getConversation("viewer", "chat");
    expect(list[0]).toMatchObject({ unread: true, lastReadAt: readAt, inbox: { starred: true, archived: true, folder: "OTHER", markedUnread: true } });
    expect(detail).toMatchObject({ inbox: { starred: true, archived: true, folder: "OTHER", markedUnread: true } });
    for (const item of [list[0], detail]) {
      expect(item).not.toHaveProperty("starredAt");
      expect(item).not.toHaveProperty("markedUnreadAt");
    }
  });

  it("clears the reminder only when the member actually marks the conversation read", async () => {
    const result = await markConversationRead("viewer", "chat");
    expect(result.readAt).toBeInstanceOf(Date);
    expect(mocks.db.conversationParticipant.update).toHaveBeenCalledWith({
      where: { conversationId_userId: { conversationId: "chat", userId: "viewer" } },
      data: { lastReadAt: result.readAt, markedUnreadAt: null },
    });
  });

  it("does not rewind an existing read acknowledgement when clocks disagree", async () => {
    const futureReadAt = new Date("2999-01-01T00:00:00Z");
    mocks.db.conversationParticipant.findFirst.mockResolvedValue({ ...member, lastReadAt: futureReadAt });
    expect(await markConversationRead("viewer", "chat")).toEqual({ readAt: futureReadAt });
  });

  it.each([
    null,
    { ...member, status: "LEFT" },
    { ...member, conversation: { ...conversation, status: "ENDED" } },
  ])("rejects organization changes when direct-conversation membership is unavailable", async (membership) => {
    mocks.db.conversationParticipant.findFirst.mockResolvedValue(membership);
    await expect(updateConversationInbox("outsider", "chat", { archived: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(deleteConversationForViewer("outsider", "chat", deletionId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.db.conversationParticipant.update).not.toHaveBeenCalled();
  });

  it("refuses changes to moderated conversations", async () => {
    mocks.db.contentRestriction.findFirst.mockResolvedValue({ id: "restriction" });
    await expect(updateConversationInbox("viewer", "chat", { starred: true })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(deleteConversationForViewer("viewer", "chat", deletionId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.db.conversationParticipant.update).not.toHaveBeenCalled();
  });

  it("allows private organization of retained anonymous history without exposing participant identity or peer inbox flags", async () => {
    const anonymous = {
      ...conversation, kind: "ANONYMOUS", status: "ENDED", connectionId: null,
      anonymousExpiresAt: savedAt, createdAt: savedAt,
      participants: [{
        ...member, starredAt: savedAt, inboxFolder: "OTHER", anonymousLabel: "Explorer 1", joinedAt: savedAt,
        revealConsentAt: null, user: { id: "viewer", profile: null, preference: null, profilePrivacy: [] },
      }, {
        ...member, id: "peer-member", userId: "secret-peer", starredAt: savedAt, markedUnreadAt: savedAt,
        anonymousLabel: "Explorer 2", joinedAt: savedAt, revealConsentAt: null,
        user: { id: "secret-peer", profile: { firstName: "Secret", lastName: "Person" }, preference: null, profilePrivacy: [] },
      }],
    };
    const membership = { ...member, status: "LEFT", conversation: anonymous, starredAt: savedAt, inboxFolder: "OTHER" };
    mocks.db.conversationParticipant.findFirst.mockResolvedValue(membership);
    mocks.db.conversationParticipant.findMany.mockResolvedValue([membership]);
    mocks.lockAnonymous.mockResolvedValue(anonymous);
    expect(await updateConversationInbox("viewer", "chat", { archived: true })).toMatchObject({ archived: true });
    const list = await listConversations("viewer");
    const detail = await getConversation("viewer", "chat");
    expect(list[0]).toMatchObject({ inbox: { starred: true, folder: "OTHER", markedUnread: false } });
    expect(detail).toMatchObject({ inbox: { starred: true, folder: "OTHER", markedUnread: false } });
    expect(JSON.stringify({ list, detail })).not.toContain("secret-peer");
    expect(JSON.stringify({ list, detail })).not.toContain("Secret");
    expect(detail.participants.every((participant) => !("starredAt" in participant) && !("markedUnreadAt" in participant))).toBe(true);
  });
});
