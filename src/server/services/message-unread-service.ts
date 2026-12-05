import { prisma } from "@/lib/db/prisma";
import { isMessageInHistory } from "./conversation-history";
import { activeRestrictionSet, conversationModerationSubjects, isConversationModerated } from "./moderation-projection-service";

/** Count conversations, never message volume, and never load their text or identities. */
export async function countUnreadConversations(userId: string): Promise<number> {
  const now = new Date();
  const [restrictions, blocks] = await Promise.all([
    activeRestrictionSet(["MESSAGE", "USER", ...conversationModerationSubjects]),
    prisma.block.findMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] }, select: { blockerId: true, blockedId: true } }),
  ]);
  const excludedSenders = [...new Set([userId, ...restrictions.ids("USER"), ...blocks.map((block) => block.blockerId === userId ? block.blockedId : block.blockerId)])];
  const restrictedMessages = [...restrictions.ids("MESSAGE")];
  const restrictedConversations = [...restrictions.ids("CONVERSATION")];
  const memberships = await prisma.conversationParticipant.findMany({
    where: {
      userId, status: "ACTIVE", archivedAt: null,
      conversation: {
        status: "ACTIVE",
        ...(restrictedConversations.length ? { id: { notIn: restrictedConversations } } : {}),
        mutes: { none: { userId, OR: [{ mutedUntil: null }, { mutedUntil: { gt: now } }] } },
        OR: [
          { kind: { not: "ANONYMOUS" } },
          { kind: "ANONYMOUS", identityRevealedAt: { not: null } },
          { kind: "ANONYMOUS", anonymousExpiresAt: { gt: now }, anonymousIntroduction: { is: { status: "ACCEPTED" } } },
        ],
      },
    },
    select: {
      lastReadAt: true, markedUnreadAt: true, historyClearedAt: true,
      conversation: { select: {
        id: true, circleId: true, eventId: true, constellationId: true,
        messages: {
          where: { senderId: { notIn: excludedSenders }, sender: { status: "ACTIVE" }, type: { not: "SYSTEM" }, deletedAt: null, ...(restrictedMessages.length ? { id: { notIn: restrictedMessages } } : {}) },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1,
          select: { createdAt: true },
        },
      } },
    },
  });
  return memberships.reduce((count, membership) => {
    if (isConversationModerated(membership.conversation, restrictions)) return count;
    const latestIncoming = membership.conversation.messages[0]?.createdAt;
    if (!latestIncoming || !isMessageInHistory(latestIncoming, membership.historyClearedAt)) return count;
    return count + (membership.markedUnreadAt || !membership.lastReadAt || latestIncoming > membership.lastReadAt ? 1 : 0);
  }, 0);
}
