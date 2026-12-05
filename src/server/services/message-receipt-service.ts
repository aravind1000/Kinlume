import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { badRequest, notFound } from "@/lib/http/errors";
import { activeRestrictionSet } from "./moderation-projection-service";
import { conversationHistoryWhere } from "./conversation-history";
import { appendEngagementEvents } from "./engagement-outbox";

export type ReceiptParticipant = {
  userId: string;
  status: string;
  joinedAt?: Date;
  user: { preference?: { readReceipts?: boolean } | null };
};
export type ReceiptRow = { messageId: string; userId: string; deliveredAt: Date; readAt: Date | null };

/** Called only inside the authorized conversation's serializable transaction. */
export async function persistMessageReceipts(
  tx: Prisma.TransactionClient,
  input: { userId: string; conversationId: string; messageIds: readonly string[]; historyClearedAt: Date | null; read: boolean; identityHidden: boolean },
) {
  const ids = [...new Set(input.messageIds)];
  if (!ids.length || ids.length > 100 || ids.some((id) => !id.trim() || id.length > 191)) throw badRequest("Acknowledge between 1 and 100 received messages");
  const [restrictions, messages, preferences] = await Promise.all([
    activeRestrictionSet(["MESSAGE", "USER"], tx),
    tx.message.findMany({ where: { id: { in: ids }, conversationId: input.conversationId, senderId: { not: input.userId }, deletedAt: null, ...conversationHistoryWhere(input.historyClearedAt) }, select: { id: true, senderId: true, createdAt: true } }),
    tx.conversationParticipant.findMany({ where: { conversationId: input.conversationId, status: "ACTIVE" }, select: { userId: true, user: { select: { preference: { select: { readReceipts: true } } } } } }),
  ]);
  if (messages.length !== ids.length || messages.some((message) => restrictions.has("MESSAGE", message.id) || restrictions.has("USER", message.senderId))) throw notFound("Received message");
  const senderIds = [...new Set(messages.map(({ senderId }) => senderId))];
  if (await tx.block.count({ where: { OR: [{ blockerId: input.userId, blockedId: { in: senderIds } }, { blockedId: input.userId, blockerId: { in: senderIds } }] } })) throw notFound("Received message");
  const byUser = new Map(preferences.map(({ userId, user }) => [userId, user.preference?.readReceipts !== false]));
  if (!byUser.has(input.userId)) throw notFound("Conversation membership");
  const now = new Date();
  // Skip duplicates keeps the first delivery/read acknowledgement immutable.
  const created = await tx.messageReceipt.createMany({ data: ids.map((messageId) => ({ messageId, userId: input.userId, deliveredAt: now })), skipDuplicates: true });
  const readableIds = input.read && !input.identityHidden && byUser.get(input.userId)
    ? messages.filter(({ senderId }) => byUser.get(senderId) === true).map(({ id }) => id) : [];
  const read = readableIds.length
    ? await tx.messageReceipt.updateMany({ where: { userId: input.userId, messageId: { in: readableIds }, readAt: null, deliveredAt: { lte: now } }, data: { readAt: now } }) : { count: 0 };
  if (created.count || read.count) {
    const digest = createHash("sha256").update(JSON.stringify([input.conversationId, input.userId, input.read, [...ids].sort()])).digest("hex");
    const sourceMessageId = [...ids].sort()[0]!;
    await appendEngagementEvents(tx, [...new Set([input.userId, ...senderIds])].map((recipientId) => ({
      idempotencyKey: `message.receipt:${digest}:${recipientId}`,
      recipientId, actorId: input.identityHidden ? null : input.userId,
      type: input.identityHidden ? "ANONYMOUS_MESSAGE_UPDATED" : "MESSAGE_UPDATED",
      sourceType: input.identityHidden ? "CONVERSATION" : "MESSAGE",
      sourceId: input.identityHidden ? input.conversationId : sourceMessageId,
      payload: input.identityHidden ? {} : { conversationId: input.conversationId, messageId: sourceMessageId },
    })));
  }
  return { acknowledged: ids.length, latestMessageAt: new Date(Math.max(...messages.map(({ createdAt }) => createdAt.getTime()))) };
}

/** The viewer gets only aggregate receipts for their own outgoing messages. */
export function projectMessageReceipt(
  message: { id: string; senderId: string; createdAt: Date },
  viewerId: string,
  participants: readonly ReceiptParticipant[],
  receipts: readonly ReceiptRow[],
  identityHidden: boolean,
): { deliveredAt: Date | null; readAt: Date | null } {
  const empty = { deliveredAt: null, readAt: null };
  if (message.senderId !== viewerId || identityHidden) return empty;
  const sender = participants.find(({ userId }) => userId === viewerId);
  const peers = participants.filter((participant) => participant.userId !== viewerId && participant.status === "ACTIVE" && (!participant.joinedAt || participant.joinedAt <= message.createdAt));
  if (!sender || !peers.length) return empty;
  const byUser = new Map(receipts.filter(({ messageId }) => messageId === message.id).map((receipt) => [receipt.userId, receipt]));
  const delivered = peers.map(({ userId }) => byUser.get(userId)?.deliveredAt);
  if (delivered.some((at) => !at)) return empty;
  const deliveredAt = new Date(Math.max(...delivered.map((at) => at!.getTime())));
  const enabled = sender.user.preference?.readReceipts !== false && peers.every(({ user }) => user.preference?.readReceipts !== false);
  const read = peers.map(({ userId }) => byUser.get(userId)?.readAt);
  return { deliveredAt, readAt: enabled && read.every(Boolean) ? new Date(Math.max(...read.map((at) => at!.getTime()))) : null };
}
