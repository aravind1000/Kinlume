import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  participant: vi.fn(),
  participants: vi.fn(),
  messages: vi.fn(),
  cursor: vi.fn(),
  restrictions: vi.fn(),
  restriction: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  conversationParticipant: { findFirst: mocks.participant, findMany: mocks.participants },
  message: { findMany: mocks.messages, findFirst: mocks.cursor },
  contentRestriction: { findMany: mocks.restrictions, findFirst: mocks.restriction },
} }));

import { listMessages } from "@/server/services/messaging-service";

describe("message history pagination", () => {
  const messages = Array.from({ length: 7 }, (_, index) => ({
    id: `message-${7 - index}`, conversationId: "chat", senderId: "sender",
    body: `Message ${7 - index}`, sanitizedBody: `Message ${7 - index}`,
    // Adjacent rows deliberately share timestamps; IDs break pagination ties.
    createdAt: new Date(2026, 0, 1, 0, 0, Math.floor((7 - index) / 2)), reactions: [], attachments: [],
  }));

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.participant.mockResolvedValue({ status: "ACTIVE", conversation: { status: "ACTIVE", kind: "DIRECT" } });
    mocks.participants.mockResolvedValue([]);
    mocks.restrictions.mockResolvedValue([]);
    mocks.restriction.mockResolvedValue(null);
    mocks.cursor.mockImplementation(({ where }: { where: { id: string; conversationId: string } }) => Promise.resolve(where.conversationId === "chat" ? messages.find(({ id }) => id === where.id) ?? null : null));
    mocks.messages.mockImplementation(({ where, take }: { where: { OR?: [{ createdAt: { lt: Date } }, { createdAt: Date; id: { lt: string } }] }; take: number }) => {
      const boundary = where.OR;
      const eligible = boundary ? messages.filter((message) => message.createdAt < boundary[0].createdAt.lt || (message.createdAt.getTime() === boundary[1].createdAt.getTime() && message.id < boundary[1].id.lt)) : messages;
      return Promise.resolve(eligible.slice(0, take));
    });
  });

  it.each([1, 2, 3, 7])("loads all history exactly once with page size %s, including equal-timestamp boundaries", async (limit) => {
    let cursor: string | undefined;
    const loaded: string[] = [];
    for (let iteration = 0; iteration < 10; iteration += 1) {
      const page = await listMessages("viewer", "chat", limit, cursor);
      const timestamps = page.messages.map(({ createdAt }) => createdAt.getTime());
      expect(timestamps).toEqual([...timestamps].sort((left, right) => left - right));
      loaded.unshift(...page.messages.map(({ id }) => id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(loaded).toEqual([...messages].reverse().map(({ id }) => id));
    expect(new Set(loaded).size).toBe(messages.length);
  });

  it("rejects cursors from outside the authorized conversation", async () => {
    await expect(listMessages("viewer", "chat", 3, "foreign-message")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.messages).not.toHaveBeenCalled();
  });

  it("omits removed reply targets without hiding the surviving reply", async () => {
    mocks.restrictions.mockResolvedValue([{ subjectType: "MESSAGE", subjectId: "removed-message" }]);
    mocks.messages.mockResolvedValue([{ ...messages[0], replyToId: "removed-message" }]);
    const page = await listMessages("viewer", "chat", 3);
    expect(page.messages[0]).toMatchObject({ id: messages[0]!.id, replyToId: null });
  });

  it("allows a retained soft-deleted cursor to anchor the next history page", async () => {
    const createdAt = messages.find(({ id }) => id === "message-5")!.createdAt;
    mocks.cursor.mockResolvedValue({ id: "message-5", createdAt });
    const page = await listMessages("viewer", "chat", 3, "message-5");
    expect(mocks.cursor).toHaveBeenCalledWith({ where: { id: "message-5", conversationId: "chat" }, select: { id: true, createdAt: true } });
    expect(mocks.messages).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: "message-5" } }] }) }));
    expect(mocks.messages.mock.calls[0]![0]).not.toHaveProperty("skip");
    expect(page.messages.map(({ id }) => id)).toEqual(["message-2", "message-3", "message-4"]);
  });

  it("applies the viewer cutoff to search and cursors and removes old reply references", async () => {
    const cutoff = new Date(messages[0]!.createdAt.getTime() - 1000);
    mocks.participant.mockResolvedValue({ status: "ACTIVE", historyClearedAt: cutoff, conversation: { status: "ACTIVE", kind: "DIRECT" } });
    mocks.messages.mockResolvedValue([{ ...messages[0]!, replyToId: "before-deletion", replyTo: { createdAt: cutoff, deletedAt: null } }]);
    const page = await listMessages("viewer", "chat", 3, undefined, "Message");
    expect(mocks.messages).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ createdAt: { gt: cutoff }, sanitizedBody: { contains: "Message", mode: "insensitive" } }) }));
    expect(page.messages[0]).toMatchObject({ replyToId: null });
    expect(page.messages[0]).not.toHaveProperty("replyTo");
    expect(page.historyClearedAt).toEqual(cutoff);
    mocks.cursor.mockResolvedValue(null);
    await expect(listMessages("viewer", "chat", 3, "before-deletion")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mocks.cursor).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "before-deletion", conversationId: "chat", createdAt: { gt: cutoff } } }));
  });

  it("does not return an old page when deletion completes while its query is loading", async () => {
    const clearedAt = new Date(messages[0]!.createdAt.getTime() + 1);
    mocks.participant.mockResolvedValueOnce({ status: "ACTIVE", conversation: { status: "ACTIVE", kind: "DIRECT" } })
      .mockResolvedValue({ status: "ACTIVE", historyClearedAt: clearedAt, conversation: { status: "ACTIVE", kind: "DIRECT" } });
    expect(await listMessages("viewer", "chat", 3)).toEqual({ messages: [], nextCursor: null, historyClearedAt: clearedAt });
  });
});
