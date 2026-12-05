import { prisma } from "@/lib/db/prisma";
import { notFound } from "@/lib/http/errors";
import { activeRestrictionSet } from "./moderation-projection-service";
import { discoverableUserWhere, publicActorWhere } from "./user-eligibility";

export type ProfileViewerContext = {
  isSelf: boolean;
  connectionStatus: "NONE" | "PENDING_SENT" | "PENDING_RECEIVED" | "CONNECTED";
  requestId: string | null;
  conversationId: string | null;
  canRequest: boolean;
};

/** Small viewer-relative action projection; call only after profile authorization. */
export async function getProfileViewerContext(viewerId: string, targetId: string): Promise<ProfileViewerContext> {
  const base: ProfileViewerContext = { isSelf: viewerId === targetId, connectionStatus: "NONE", requestId: null, conversationId: null, canRequest: false };
  if (base.isSelf) return base;
  const restrictions = await activeRestrictionSet(["USER", "PROFILE", "CONNECTION_REQUEST", "CONVERSATION"]);
  const target = await prisma.user.findFirst({ where: { id: targetId, ...publicActorWhere(viewerId) }, select: { id: true, profile: { select: { id: true } } } });
  if (!target || restrictions.has("USER", targetId) || (target.profile && restrictions.has("PROFILE", target.profile.id))) throw notFound("Profile");
  const [connection, pending, eligible] = await Promise.all([
    prisma.connection.findFirst({
      where: { status: "ACTIVE", OR: [{ userAId: viewerId, userBId: targetId }, { userAId: targetId, userBId: viewerId }] },
      select: { conversation: { select: { id: true, kind: true, status: true, identityRevealedAt: true, participants: { select: { userId: true, status: true } } } } },
    }),
    prisma.connectionRequest.findFirst({ where: { status: "PENDING", OR: [{ senderId: viewerId, receiverId: targetId }, { senderId: targetId, receiverId: viewerId }] }, select: { id: true, senderId: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    prisma.user.count({ where: { id: targetId, ...discoverableUserWhere(viewerId), preference: { is: { messagingPermission: "REQUESTS", defaultProfileVisibility: { not: "PRIVATE" } } } } }),
  ]);
  if (connection) {
    const chat = connection.conversation;
    const available = chat && chat.status === "ACTIVE" && (chat.kind === "DIRECT" || (chat.kind === "ANONYMOUS" && chat.identityRevealedAt))
      && !restrictions.has("CONVERSATION", chat.id) && chat.participants.length === 2
      && [viewerId, targetId].every((id) => chat.participants.some((person) => person.userId === id && person.status === "ACTIVE"));
    return { ...base, connectionStatus: "CONNECTED", conversationId: available ? chat.id : null };
  }
  if (pending) return restrictions.has("CONNECTION_REQUEST", pending.id) ? base : { ...base, connectionStatus: pending.senderId === viewerId ? "PENDING_SENT" : "PENDING_RECEIVED", requestId: pending.id };
  return { ...base, canRequest: eligible > 0 };
}
