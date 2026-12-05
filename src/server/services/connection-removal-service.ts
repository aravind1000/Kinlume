import { badRequest, conflict, notFound } from "@/lib/http/errors";
import { connectionRemovalSchema } from "@/lib/validation/connections";
import {
  appendAnonymousConversationEvents,
  appendAnonymousIntroductionEvents,
  lockAnonymousIntroductionById,
  lockConversation,
  lockConversationParticipants,
} from "./anonymous-introduction-service";
import { lockPairUsers, pairRequestWhere, serializablePairTransaction, stablePairKey } from "./pair-lifecycle";

/** Ends consent without blocking either member or deleting their history. */
export async function removeConnection(userId: string, connectionId: string, input: { connectedAt: string }) {
  const parsed = connectionRemovalSchema.safeParse(input);
  if (!parsed.success || !/^[A-Za-z0-9_-]{1,191}$/.test(connectionId)) throw badRequest("A valid connection removal confirmation is required");
  const connectedAt = new Date(parsed.data.connectedAt);
  if (!Number.isFinite(connectedAt.getTime())) throw badRequest("A valid connection date is required");

  return serializablePairTransaction(async (tx) => {
    const where = { id: connectionId, OR: [{ userAId: userId }, { userBId: userId }] };
    const select = { id: true, userAId: true, userBId: true, status: true, connectedAt: true, conversation: { select: { id: true } } } as const;
    const initial = await tx.connection.findFirst({ where, select });
    if (!initial) throw notFound("Connection");
    // Same lock order as acceptance, blocking and anonymous identity reveal.
    await lockPairUsers(tx, initial.userAId, initial.userBId);
    const current = await tx.connection.findFirst({ where, select });
    if (!current) throw notFound("Connection");
    if (current.connectedAt.getTime() !== connectedAt.getTime()) {
      throw conflict("This connection has changed. Refresh and review it before removing it.");
    }
    // A replay must not cancel a genuinely new pending request after removal.
    if (current.status === "ENDED") return { removed: true as const, connectionId };

    const { userAId, userBId } = current;
    const introductionRef = await tx.anonymousIntroduction.findUnique({ where: { pairKey: stablePairKey(userAId, userBId) }, select: { id: true } });
    const introduction = introductionRef ? await lockAnonymousIntroductionById(tx, introductionRef.id) : null;
    const shared = await tx.conversation.findMany({
      where: {
        kind: { in: ["DIRECT", "ANONYMOUS"] },
        OR: [
          { connectionId },
          { status: "ACTIVE", AND: [{ participants: { some: { userId: userAId } } }, { participants: { some: { userId: userBId } } }] },
        ],
      },
      select: { id: true, kind: true, participants: { select: { userId: true } } },
      orderBy: { id: "asc" },
    });
    const conversations = shared.filter(({ participants }) => participants.length === 2
      && new Set(participants.map(({ userId: memberId }) => memberId)).size === 2
      && participants.some(({ userId: memberId }) => memberId === userAId)
      && participants.some(({ userId: memberId }) => memberId === userBId));
    if (current.conversation && !conversations.some(({ id }) => id === current.conversation!.id)) {
      throw conflict("This conversation needs support review before the connection can be removed.");
    }
    for (const conversation of conversations) {
      await lockConversation(tx, conversation.id);
      await lockConversationParticipants(tx, conversation.id);
    }
    const now = new Date();
    const changed = await tx.connection.updateMany({ where: { ...where, status: "ACTIVE", connectedAt }, data: { status: "ENDED", endedAt: now } });
    if (changed.count !== 1) throw conflict("This connection changed while removal was being confirmed. Refresh and try again.");
    await tx.connectionRequest.updateMany({ where: { ...pairRequestWhere(userAId, userBId), status: "PENDING" }, data: { status: "CANCELLED", respondedAt: now } });
    if (conversations.length) {
      // Detach the old consent link as well: revealed anonymous history may
      // remain readable, but must no longer reveal connections-only fields.
      await tx.conversation.updateMany({ where: { id: { in: conversations.map(({ id }) => id) } }, data: { status: "ENDED", connectionId: null } });
    }
    if (introduction && ["PENDING", "ACCEPTED", "REVEALED"].includes(introduction.status)) {
      await tx.anonymousIntroduction.update({ where: { id: introduction.id }, data: { status: "ENDED", terminalAt: now } });
      await appendAnonymousIntroductionEvents(tx, {
        action: "connection-removed", introductionId: introduction.id, conversationId: introduction.conversationId,
        recipientIds: [userAId, userBId],
      });
    }
    for (const conversation of conversations) {
      if (conversation.kind !== "ANONYMOUS" || conversation.id === introduction?.conversationId) continue;
      await appendAnonymousConversationEvents(tx, { action: "connection-removed", conversationId: conversation.id, recipientIds: [userAId, userBId] });
    }
    await tx.auditLog.create({ data: {
      actorId: userId, targetUserId: userId === userAId ? userBId : userAId,
      action: "CONNECTION_REMOVED", entityType: "Connection", entityId: connectionId,
      metadata: { connectedAt: connectedAt.toISOString() },
    } });
    return { removed: true as const, connectionId };
  });
}
