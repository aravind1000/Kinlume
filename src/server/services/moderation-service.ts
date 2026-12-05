import { type ReportReason, type ReportTargetType } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { badRequest, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import {
  appendAnonymousConversationEvents,
  appendAnonymousIntroductionEvents,
  lockAnonymousConversationState,
  lockAnonymousIntroductionById,
  lockConversation,
  lockConversationParticipants,
} from "./anonymous-introduction-service";
import { lockPairUsers, pairConnectionWhere, pairRequestWhere, serializablePairTransaction, stablePairKey } from "./pair-lifecycle";
import { publicActorWhere } from "./user-eligibility";
import { activeRestrictionSet } from "./moderation-projection-service";
import { unblockAccountByUserId } from "./blocked-account-service";
import { signalReportTarget } from "./feed-service";

export async function createReport(userId: string, input: { targetType: ReportTargetType; targetId: string; reason: ReportReason; details?: string }) {
  if (input.targetType === "POST" || input.targetType === "POST_COMMENT") {
    // Legacy Circle links are resolved only when no social post exists, never
    // when access to a real private/blocked signal was denied.
    if (input.targetType === "POST" && !await prisma.post.findUnique({ where: { id: input.targetId }, select: { id: true } })) return createReport(userId, { ...input, targetType: "CIRCLE_POST" });
    const targetType = input.targetType;
    return serializablePairTransaction(async (tx) => {
      const subject = await signalReportTarget(tx, userId, targetType, input.targetId);
      if (subject.authorId === userId) throw badRequest("You cannot report your own content or account");
      const report = await tx.report.create({ data: { reporterId: userId, reportedUserId: subject.authorId, targetType, targetId: input.targetId, reason: input.reason, details: input.details ? sanitizePlainText(input.details, 2_000) : undefined } });
      await tx.auditLog.create({ data: { actorId: userId, targetUserId: subject.authorId, action: "REPORT_CREATED", entityType: "Report", entityId: report.id, metadata: { targetType, reason: input.reason } } });
      return { id: report.id, status: report.status, createdAt: report.createdAt };
    });
  }
  if (input.targetType === "CIRCLE_POST" || input.targetType === "CIRCLE_COMMENT") {
    // Resolve the exact content type in the same serializable transaction as
    // the report; an ID from a private or blocked thread is not report access.
    return serializablePairTransaction(async (tx) => {
      const restrictions = await activeRestrictionSet(["CIRCLE", "CIRCLE_POST", "CIRCLE_COMMENT", "USER"], tx);
      const actor = { ...publicActorWhere(userId), id: { notIn: [...restrictions.ids("USER")] } };
      const circle = {
        id: { notIn: [...restrictions.ids("CIRCLE")] },
        creator: actor,
        OR: [{ visibility: "PUBLIC" as const }, { members: { some: { userId, status: "ACTIVE" as const } } }],
      };
      const post = { id: { notIn: [...restrictions.ids("CIRCLE_POST")] }, author: actor, circle };
      const subject = input.targetType === "CIRCLE_POST"
        ? await tx.circlePost.findFirst({ where: { ...post, AND: { id: input.targetId } }, select: { authorId: true } })
        : await tx.circleComment.findFirst({ where: {
          id: input.targetId, AND: { id: { notIn: [...restrictions.ids("CIRCLE_COMMENT")] } },
          author: actor, post,
          OR: [{ parentId: null }, { parent: { id: { notIn: [...restrictions.ids("CIRCLE_COMMENT")] }, author: actor } }],
        }, select: { authorId: true } });
      if (!subject) throw notFound("Report target");
      if (subject.authorId === userId) throw badRequest("You cannot report your own content or account");
      const report = await tx.report.create({ data: {
        reporterId: userId, reportedUserId: subject.authorId, targetType: input.targetType, targetId: input.targetId,
        reason: input.reason, details: input.details ? sanitizePlainText(input.details, 2_000) : undefined,
      } });
      await tx.auditLog.create({ data: { actorId: userId, targetUserId: subject.authorId, action: "REPORT_CREATED", entityType: "Report", entityId: report.id, metadata: { targetType: input.targetType, reason: input.reason } } });
      return { id: report.id, status: report.status, createdAt: report.createdAt };
    });
  }
  if (input.targetType === "ANONYMOUS_INTRODUCTION") {
    return serializablePairTransaction(async (tx) => {
      const introduction = await lockAnonymousIntroductionById(tx, input.targetId);
      if (introduction.initiatorId !== userId && introduction.recipientId !== userId) throw notFound("Report target");
      const reportedUserId = introduction.initiatorId === userId ? introduction.recipientId : introduction.initiatorId;
      if (introduction.conversationId) {
        await lockConversation(tx, introduction.conversationId);
        await lockConversationParticipants(tx, introduction.conversationId);
      }
      const now = new Date();
      if (["PENDING", "ACCEPTED"].includes(introduction.status)) {
        await tx.anonymousIntroduction.update({ where: { id: introduction.id }, data: { status: "ENDED", terminalAt: introduction.terminalAt ?? now } });
        if (introduction.conversationId) await tx.conversation.updateMany({ where: { id: introduction.conversationId, status: "ACTIVE" }, data: { status: "ENDED" } });
      }
      const report = await tx.report.create({ data: { reporterId: userId, reportedUserId, targetType: input.targetType, targetId: input.targetId, reason: input.reason, details: input.details ? sanitizePlainText(input.details, 2_000) : undefined } });
      await tx.auditLog.create({ data: { actorId: userId, targetUserId: reportedUserId, action: "REPORT_CREATED", entityType: "Report", entityId: report.id, metadata: { targetType: input.targetType, reason: input.reason } } });
      return { id: report.id, status: report.status, createdAt: report.createdAt };
    });
  }
  if (input.targetType === "CONVERSATION") {
    const preliminary = await prisma.conversation.findFirst({
      where: { id: input.targetId, kind: { in: ["DIRECT", "ANONYMOUS"] }, participants: { some: { userId } } },
      select: { kind: true, participants: { select: { userId: true } } },
    });
    const participantIds = preliminary ? [...new Set(preliminary.participants.map(({ userId: participantId }) => participantId))] : [];
    if (!preliminary || preliminary.participants.length !== 2 || participantIds.length !== 2 || !participantIds.includes(userId)) throw notFound("Report target");
    return serializablePairTransaction(async (tx) => {
      let reportedUserId: string;
      let introduction: Awaited<ReturnType<typeof lockAnonymousConversationState>>["anonymousIntroduction"] = null;
      if (preliminary.kind === "ANONYMOUS") {
        const conversation = await lockAnonymousConversationState(tx, userId, input.targetId);
        const ids = conversation.participants.map(({ userId: participantId }) => participantId);
        if (conversation.participants.length !== 2 || new Set(ids).size !== 2) throw notFound("Report target");
        reportedUserId = ids.find((participantId) => participantId !== userId)!;
        introduction = conversation.anonymousIntroduction;
      } else {
        const peerId = participantIds.find((participantId) => participantId !== userId)!;
        await lockPairUsers(tx, userId, peerId);
        await lockConversation(tx, input.targetId);
        await lockConversationParticipants(tx, input.targetId);
        const current = await tx.conversation.findFirst({ where: { id: input.targetId, kind: "DIRECT", participants: { some: { userId } } }, select: { participants: { select: { userId: true } } } });
        const ids = current ? [...new Set(current.participants.map(({ userId: participantId }) => participantId))] : [];
        if (!current || current.participants.length !== 2 || ids.length !== 2 || !ids.includes(userId)) throw notFound("Report target");
        reportedUserId = ids.find((participantId) => participantId !== userId)!;
      }
      const now = new Date();
      if (introduction && ["PENDING", "ACCEPTED"].includes(introduction.status)) {
        await tx.anonymousIntroduction.update({ where: { id: introduction.id }, data: { status: "ENDED", terminalAt: introduction.terminalAt ?? now } });
        await tx.conversation.updateMany({ where: { id: input.targetId, status: "ACTIVE" }, data: { status: "ENDED" } });
      }
      const report = await tx.report.create({ data: { reporterId: userId, reportedUserId, targetType: input.targetType, targetId: input.targetId, reason: input.reason, details: input.details ? sanitizePlainText(input.details, 2_000) : undefined } });
      await tx.auditLog.create({ data: { actorId: userId, targetUserId: reportedUserId, action: "REPORT_CREATED", entityType: "Report", entityId: report.id, metadata: { targetType: input.targetType, reason: input.reason } } });
      return { id: report.id, status: report.status, createdAt: report.createdAt };
    });
  }
  let reportedUserId: string | null = null;
  if (input.targetType === "USER") reportedUserId = (await prisma.user.findFirst({ where: {
    id: input.targetId,
    OR: [
      { status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true, discoverable: true, discoveryMode: "VISIBLE" },
      { connectionsAsA: { some: { userBId: userId } } },
      { connectionsAsB: { some: { userAId: userId } } },
      { conversationParticipants: { some: { conversation: { participants: { some: { userId } } } } } },
    ],
  }, select: { id: true } }))?.id ?? null;
  else if (input.targetType === "MESSAGE") reportedUserId = (await prisma.message.findFirst({ where: { id: input.targetId, conversation: { participants: { some: { userId, status: "ACTIVE" } } } }, select: { senderId: true } }))?.senderId ?? null;
  else if (input.targetType === "OPPORTUNITY") reportedUserId = (await prisma.opportunity.findFirst({ where: { id: input.targetId, OR: [{ visibility: "PUBLIC" }, { creatorId: userId }] }, select: { creatorId: true } }))?.creatorId ?? null;
  else if (input.targetType === "CIRCLE") reportedUserId = (await prisma.circle.findFirst({ where: { id: input.targetId, OR: [{ visibility: "PUBLIC" }, { members: { some: { userId, status: "ACTIVE" } } }] }, select: { creatorId: true } }))?.creatorId ?? null;
  else if (input.targetType === "EVENT") reportedUserId = (await prisma.event.findFirst({ where: { id: input.targetId, OR: [{ circleId: null }, { circle: { visibility: "PUBLIC" } }, { circle: { members: { some: { userId, status: "ACTIVE" } } } }] }, select: { organizerId: true } }))?.organizerId ?? null;
  if (!reportedUserId) throw notFound("Report target");
  if (reportedUserId === userId) throw badRequest("You cannot report your own content or account");
  return prisma.$transaction(async (tx) => {
    const report = await tx.report.create({ data: { reporterId: userId, reportedUserId, targetType: input.targetType, targetId: input.targetId, reason: input.reason, details: input.details ? sanitizePlainText(input.details, 2_000) : undefined } });
    await tx.auditLog.create({ data: { actorId: userId, targetUserId: reportedUserId, action: "REPORT_CREATED", entityType: "Report", entityId: report.id, metadata: { targetType: input.targetType, reason: input.reason } } });
    return { id: report.id, status: report.status, createdAt: report.createdAt };
  });
}

export async function blockUser(blockerId: string, blockedId: string, reason?: string) {
  if (blockerId === blockedId) throw badRequest("You cannot block yourself");
  if (!(await prisma.user.findUnique({ where: { id: blockedId }, select: { id: true } }))) throw notFound("User");
  return serializablePairTransaction(async (tx) => {
    await lockPairUsers(tx, blockerId, blockedId);
    const pairIntroduction = await tx.anonymousIntroduction.findUnique({ where: { pairKey: stablePairKey(blockerId, blockedId) }, select: { id: true } });
    const introduction = pairIntroduction ? await lockAnonymousIntroductionById(tx, pairIntroduction.id) : null;
    const block = await tx.block.upsert({ where: { blockerId_blockedId: { blockerId, blockedId } }, create: { blockerId, blockedId, reason: reason ? sanitizePlainText(reason, 500) : undefined }, update: { reason: reason ? sanitizePlainText(reason, 500) : undefined } });
    const now = new Date();
    await tx.connectionRequest.updateMany({ where: { ...pairRequestWhere(blockerId, blockedId), status: "PENDING" }, data: { status: "CANCELLED", respondedAt: now } });
    const [connections, sharedConversations] = await Promise.all([
      tx.connection.findMany({ where: { ...pairConnectionWhere(blockerId, blockedId), status: "ACTIVE" }, select: { id: true, conversation: { select: { id: true } } } }),
      tx.conversation.findMany({ where: { status: "ACTIVE", kind: { in: ["DIRECT", "ANONYMOUS"] }, AND: [{ participants: { some: { userId: blockerId, status: "ACTIVE" } } }, { participants: { some: { userId: blockedId, status: "ACTIVE" } } }] }, select: { id: true, kind: true, participants: { select: { userId: true } } } }),
    ]);
    const connectionIds = connections.map(({ id }) => id);
    const exactPairConversations = sharedConversations.filter(({ participants }) => {
      const ids = [...new Set(participants.map(({ userId }) => userId))];
      return participants.length === 2 && ids.length === 2 && ids.includes(blockerId) && ids.includes(blockedId);
    });
    const conversationIds = [...new Set([...connections.flatMap(({ conversation }) => conversation ? [conversation.id] : []), ...exactPairConversations.map(({ id }) => id)])].sort();
    for (const conversationId of conversationIds) {
      await lockConversation(tx, conversationId);
      await lockConversationParticipants(tx, conversationId);
    }
    if (connectionIds.length) await tx.connection.updateMany({ where: { id: { in: connectionIds } }, data: { status: "ENDED", endedAt: now } });
    if (conversationIds.length) {
      await tx.conversation.updateMany({ where: { id: { in: conversationIds } }, data: { status: "ENDED" } });
      await tx.conversationParticipant.updateMany({ where: { conversationId: { in: conversationIds }, userId: blockerId }, data: { status: "BLOCKED", leftAt: now } });
    }
    if (introduction) {
      await tx.anonymousIntroduction.update({
        where: { id: introduction.id },
        data: { status: "BLOCKED", terminalAt: introduction.status === "BLOCKED" ? introduction.terminalAt ?? now : now },
      });
      await appendAnonymousIntroductionEvents(tx, {
        action: "blocked",
        introductionId: introduction.id,
        conversationId: introduction.conversationId,
        recipientIds: [introduction.initiatorId, introduction.recipientId],
      });
    }
    for (const conversation of exactPairConversations) {
      if (conversation.kind !== "ANONYMOUS" || conversation.id === introduction?.conversationId) continue;
      await appendAnonymousConversationEvents(tx, {
        action: "blocked",
        conversationId: conversation.id,
        recipientIds: conversation.participants.map(({ userId }) => userId),
      });
    }
    await tx.auditLog.create({ data: { actorId: blockerId, targetUserId: blockedId, action: "USER_BLOCKED", entityType: "Block", entityId: block.id } });
    return block;
  });
}

export async function blockConversationPeer(blockerId: string, conversationId: string, reason?: string) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, kind: { in: ["DIRECT", "ANONYMOUS"] }, participants: { some: { userId: blockerId } } },
    select: { participants: { select: { userId: true } } },
  });
  const participantIds = conversation ? [...new Set(conversation.participants.map(({ userId }) => userId))] : [];
  const peerIds = participantIds.filter((userId) => userId !== blockerId);
  if (!conversation || conversation.participants.length !== 2 || participantIds.length !== 2 || peerIds.length !== 1) throw notFound("Conversation");
  await blockUser(blockerId, peerIds[0]!, reason);
  return { blocked: true };
}

export async function unblockUser(blockerId: string, blockedId: string) {
  return unblockAccountByUserId(blockerId, blockedId);
}
