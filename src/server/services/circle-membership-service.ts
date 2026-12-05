import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { badRequest, forbidden, notFound } from "@/lib/http/errors";
import { publicActorWhere } from "./user-eligibility";
import { createNotificationWithEvent } from "./engagement-outbox";
import { revokePrivateCircleEventAccess } from "./community-service";

async function transact<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }); }
    catch (error) { if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") || attempt === 2) throw error; }
  }
  throw new Error("Membership transaction retry exhausted");
}

async function ownedCircle(tx: Prisma.TransactionClient, ownerId: string, circleId: string) {
  const circle = await tx.circle.findFirst({ where: { id: circleId, creatorId: ownerId, creator: publicActorWhere(ownerId), members: { some: { userId: ownerId, role: "OWNER", status: "ACTIVE" } } }, include: { conversation: { select: { id: true } } } });
  if (!circle) throw notFound("Circle");
  return circle;
}

export async function listCircleMembers(ownerId: string, circleId: string) {
  await ownedCircle(prisma, ownerId, circleId);
  const members = await prisma.circleMember.findMany({
    where: { circleId, status: { in: ["ACTIVE", "PENDING"] }, user: publicActorWhere(ownerId) },
    include: { user: { select: { id: true, profile: { select: { firstName: true, lastName: true } }, preference: { select: { defaultProfileVisibility: true } }, profilePrivacy: { where: { field: "name" }, select: { visibility: true } } } } },
    orderBy: [{ status: "asc" }, { joinedAt: "desc" }],
    take: 200,
  });
  return members.map(({ user, ...member }) => {
    const visible = user.id === ownerId || (user.profilePrivacy[0]?.visibility ?? user.preference?.defaultProfileVisibility ?? "MATCHING_ONLY") === "PUBLIC";
    return { ...member, user: { id: user.id, name: visible ? [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(" ") || "Kinlume member" : "Kinlume member" } };
  });
}

export async function inviteCircleMember(ownerId: string, circleId: string, identifier: string) {
  const operationId = crypto.randomUUID();
  return transact(async (tx) => {
    const circle = await ownedCircle(tx, ownerId, circleId);
    const target = await tx.user.findFirst({ where: { ...publicActorWhere(ownerId), ...(identifier.includes("@") ? { email: identifier.trim().toLowerCase() } : { id: identifier.trim() }) }, select: { id: true } });
    if (!target) throw notFound("Eligible member");
    if (target.id === ownerId) throw badRequest("You already own this Circle");
    const existing = await tx.circleMember.findUnique({ where: { circleId_userId: { circleId, userId: target.id } } });
    if (existing?.status === "ACTIVE" || (existing?.status === "PENDING" && existing.invitedAt)) return existing;
    const invitedAt = new Date();
    const member = await tx.circleMember.upsert({ where: { circleId_userId: { circleId, userId: target.id } }, create: { circleId, userId: target.id, status: "PENDING", invitedAt }, update: { status: "PENDING", role: "MEMBER", invitedAt } });
    await createNotificationWithEvent(tx, {
      idempotencyKey: `circle.membership.invited:${member.id}:${operationId}:${target.id}`,
      recipientId: target.id,
      actorId: ownerId,
      type: "CIRCLE_MEMBERSHIP_CHANGED",
      sourceType: "CIRCLE_MEMBERSHIP",
      sourceId: member.id,
      payload: { circleId, membershipId: member.id, status: "INVITED" },
      notification: {
        type: "CIRCLE_ACTIVITY",
        title: "Circle invitation",
        body: `You have been invited to ${circle.name}. Review its rules before deciding to join.`,
        actionUrl: `/circles/${circleId}`,
        metadata: { circleId, membershipId: member.id, status: "INVITED" },
      },
    });
    return member;
  });
}

export async function respondCircleInvitation(userId: string, circleId: string, accept: boolean) {
  const operationId = crypto.randomUUID();
  return transact(async (tx) => {
    const member = await tx.circleMember.findFirst({ where: { circleId, userId, user: { status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true }, status: "PENDING", invitedAt: { not: null }, circle: { creator: publicActorWhere(userId) } }, include: { circle: { select: { name: true, creatorId: true, conversation: { select: { id: true } } } } } });
    if (!member) throw notFound("Pending invitation");
    const updated = await tx.circleMember.update({ where: { id: member.id }, data: { status: accept ? "ACTIVE" : "LEFT", invitedAt: null, ...(accept ? { joinedAt: new Date() } : {}) } });
    if (accept) {
      await tx.circle.update({ where: { id: circleId }, data: { memberCount: { increment: 1 } } });
      if (member.circle.conversation) await tx.conversationParticipant.upsert({ where: { conversationId_userId: { conversationId: member.circle.conversation.id, userId } }, create: { conversationId: member.circle.conversation.id, userId }, update: { status: "ACTIVE", leftAt: null } });
    }
    const status = accept ? "ACCEPTED" : "DECLINED";
    await createNotificationWithEvent(tx, {
      idempotencyKey: `circle.membership.${status.toLowerCase()}:${member.id}:${operationId}:${member.circle.creatorId}`,
      recipientId: member.circle.creatorId,
      actorId: userId,
      type: "CIRCLE_MEMBERSHIP_CHANGED",
      sourceType: "CIRCLE_MEMBERSHIP",
      sourceId: member.id,
      payload: { circleId, membershipId: member.id, status },
      notification: {
        type: "CIRCLE_ACTIVITY",
        title: accept ? "Circle invitation accepted" : "Circle invitation declined",
        body: `A member ${accept ? "joined" : "declined the invitation to"} ${member.circle.name}.`,
        actionUrl: `/circles/${circleId}`,
        metadata: { circleId, membershipId: member.id, status },
      },
    });
    return updated;
  });
}

export async function reviewCircleMembership(ownerId: string, circleId: string, memberId: string, approve: boolean) {
  const operationId = crypto.randomUUID();
  return transact(async (tx) => {
    const circle = await ownedCircle(tx, ownerId, circleId);
    const member = await tx.circleMember.findFirst({ where: { id: memberId, circleId, user: publicActorWhere(ownerId) } });
    if (!member) throw notFound("Membership");
    if (member.role === "OWNER") throw forbidden("The owner cannot remove their own membership");
    if (approve && (member.status !== "PENDING" || member.invitedAt)) throw badRequest("Only pending join requests can be approved; invited members must accept for themselves");
    if (!approve && !["ACTIVE", "PENDING"].includes(member.status)) return member;
    const updated = await tx.circleMember.update({ where: { id: member.id }, data: { status: approve ? "ACTIVE" : "REMOVED", invitedAt: null, ...(approve ? { joinedAt: new Date() } : {}) } });
    if (!approve) await revokePrivateCircleEventAccess(tx, circle, member.userId);
    if (approve || member.status === "ACTIVE") await tx.circle.update({ where: { id: circleId }, data: { memberCount: approve ? { increment: 1 } : { decrement: 1 } } });
    if (circle.conversation) {
      if (approve) await tx.conversationParticipant.upsert({ where: { conversationId_userId: { conversationId: circle.conversation.id, userId: member.userId } }, create: { conversationId: circle.conversation.id, userId: member.userId }, update: { status: "ACTIVE", leftAt: null } });
      else await tx.conversationParticipant.updateMany({ where: { conversationId: circle.conversation.id, userId: member.userId }, data: { status: "LEFT", leftAt: new Date() } });
    }
    const status = approve ? "APPROVED" : "REMOVED";
    await createNotificationWithEvent(tx, {
      idempotencyKey: `circle.membership.${status.toLowerCase()}:${member.id}:${operationId}:${member.userId}`,
      recipientId: member.userId,
      actorId: ownerId,
      type: "CIRCLE_MEMBERSHIP_CHANGED",
      sourceType: "CIRCLE_MEMBERSHIP",
      sourceId: member.id,
      payload: { circleId, membershipId: member.id, status },
      notification: {
        type: "CIRCLE_ACTIVITY",
        title: approve ? "Circle request approved" : "Circle membership updated",
        body: approve ? `You can now participate in ${circle.name}.` : `Your access or invitation to ${circle.name} has been removed.`,
        actionUrl: `/circles/${circleId}`,
        metadata: { circleId, membershipId: member.id, status },
      },
    });
    return updated;
  });
}
