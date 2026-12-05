import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ members: vi.fn(), blocks: vi.fn(), restrictions: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { conversationParticipant: { findMany: mocks.members }, block: { findMany: mocks.blocks }, contentRestriction: { findMany: mocks.restrictions } } }));
import { countUnreadConversations } from "@/server/services/message-unread-service";
const old = new Date("2026-01-01T00:00:00Z");
const recent = new Date("2026-01-02T00:00:00Z");
const member = (id: string, extra = {}) => ({ lastReadAt: old, markedUnreadAt: null, historyClearedAt: null, conversation: { id, circleId: null, eventId: null, constellationId: null, messages: [{ createdAt: recent }] }, ...extra });
beforeEach(() => { vi.resetAllMocks(); mocks.members.mockResolvedValue([]); mocks.blocks.mockResolvedValue([]); mocks.restrictions.mockResolvedValue([]); });
describe("unread conversation navigation count", () => {
  it("counts each unread thread once and excludes read, empty, and cleared history", async () => {
    mocks.members.mockResolvedValue([member("one"), member("two"), member("read", { lastReadAt: recent }), member("cleared", { historyClearedAt: recent }), member("empty", { conversation: { id: "empty", messages: [] } }), member("reminder", { lastReadAt: recent, markedUnreadAt: recent })]);
    expect(await countUnreadConversations("viewer")).toBe(3);
    const query = mocks.members.mock.calls[0]![0];
    expect(query.where).toMatchObject({ userId: "viewer", status: "ACTIVE", archivedAt: null, conversation: { status: "ACTIVE", mutes: { none: { userId: "viewer" } } } });
    expect(query.select.conversation.select.messages).toMatchObject({ take: 1, select: { createdAt: true }, where: { senderId: { notIn: ["viewer"] }, deletedAt: null, type: { not: "SYSTEM" } } });
    expect(JSON.stringify(query.select)).not.toContain('"body"');
  });
  it("excludes both directions of blocks, restricted senders/messages, and parent moderation", async () => {
    mocks.blocks.mockResolvedValue([{ blockerId: "viewer", blockedId: "blocked" }, { blockerId: "blocking", blockedId: "viewer" }]);
    mocks.restrictions.mockResolvedValue([{ subjectType: "USER", subjectId: "unsafe" }, { subjectType: "MESSAGE", subjectId: "hidden-message" }, { subjectType: "CIRCLE", subjectId: "hidden-circle" }]);
    mocks.members.mockResolvedValue([member("safe"), member("moderated", { conversation: { id: "moderated", circleId: "hidden-circle", messages: [{ createdAt: recent }] } })]);
    expect(await countUnreadConversations("viewer")).toBe(1);
    expect(mocks.members.mock.calls[0]![0].select.conversation.select.messages.where).toMatchObject({ senderId: { notIn: ["viewer", "unsafe", "blocked", "blocking"] }, id: { notIn: ["hidden-message"] } });
  });
});
