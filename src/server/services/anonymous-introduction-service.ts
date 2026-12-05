import { Prisma, type AnonymousIntroduction, type RelationshipType } from "@prisma/client";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { badRequest, conflict, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import {
  ANONYMOUS_REQUEST_TTL_DAYS,
  DECLINED_REQUEST_COOLDOWN_DAYS,
  lockPairUsers,
  pairBlockWhere,
  pairConnectionWhere,
  pairRequestWhere,
  pairUnsafeReportWhere,
  serializablePairTransaction,
  stablePairKey,
} from "./pair-lifecycle";
import { containsPreRevealContactInfo, isAnonymousIntroductionUniquenessConflict, projectAnonymousNotification } from "./anonymous-introduction-policy";
import { appendEngagementEvents, createNotificationWithEvent } from "./engagement-outbox";
import { evaluateContent } from "./moderation-policy";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { activeRestrictionSet, assertModeratedSubjectVisible } from "./moderation-projection-service";

const ACTIVE_MATCH_STATES = ["GENERATED", "SHOWN", "VIEWED", "SAVED"] as const;
const ACTIVE_INTRODUCTION_STATES = ["PENDING", "ACCEPTED"] as const;

type AnonymousIntroductionInput = {
  matchId: string;
  relationshipType: RelationshipType;
  sharedContext: string;
  durationMinutes: number;
};

type EligibilityOptions = {
  exactIntroduction?: AnonymousIntroduction | null;
  requireActiveMatch?: boolean;
};

function anonymousIntroductionEventKey(action: string, introductionId: string, recipientId: string): string {
  const digest = createHash("sha256").update(`${action}\0${introductionId}\0${recipientId}`).digest("hex");
  return `anonymous.introduction.${action}:${digest}`;
}

export async function appendAnonymousIntroductionEvents(
  tx: Prisma.TransactionClient,
  input: { action: string; introductionId: string; conversationId?: string | null; recipientIds: readonly string[] },
): Promise<void> {
  await appendEngagementEvents(tx, [...new Set(input.recipientIds)].map((recipientId) => ({
    idempotencyKey: anonymousIntroductionEventKey(input.action, input.introductionId, recipientId),
    recipientId,
    actorId: null,
    type: "ANONYMOUS_INTRODUCTION_UPDATED" as const,
    sourceType: "ANONYMOUS_INTRODUCTION" as const,
    sourceId: input.introductionId,
    payload: {
      anonymousIntroductionId: input.introductionId,
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    },
  })));
}

export async function appendAnonymousConversationEvents(
  tx: Prisma.TransactionClient,
  input: { action: string; conversationId: string; recipientIds: readonly string[] },
): Promise<void> {
  await appendEngagementEvents(tx, [...new Set(input.recipientIds)].map((recipientId) => ({
    idempotencyKey: anonymousIntroductionEventKey(`conversation.${input.action}`, input.conversationId, recipientId),
    recipientId,
    actorId: null,
    type: "ANONYMOUS_CONVERSATION_UPDATED" as const,
    sourceType: "CONVERSATION" as const,
    sourceId: input.conversationId,
    payload: { conversationId: input.conversationId },
  })));
}

export function projectAnonymousIntroduction(record: AnonymousIntroduction) {
  return {
    id: record.id,
    status: record.status,
    relationshipType: record.relationshipType,
    sharedContext: record.sharedContext,
    durationMinutes: record.durationMinutes,
    requestExpiresAt: record.requestExpiresAt,
    ...(record.conversationId ? { conversationId: record.conversationId } : {}),
  };
}

async function lockMatch(tx: Prisma.TransactionClient, matchId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Match" WHERE "id" = ${matchId} FOR UPDATE`;
}

async function lockIntroductionRows(tx: Prisma.TransactionClient, matchId: string, pairKey: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "AnonymousIntroduction" WHERE "matchId" = ${matchId} OR "pairKey" = ${pairKey} ORDER BY "id" FOR UPDATE`;
}

export async function lockConversation(tx: Prisma.TransactionClient, conversationId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Conversation" WHERE "id" = ${conversationId} FOR UPDATE`;
}

export async function lockConversationParticipants(tx: Prisma.TransactionClient, conversationId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "ConversationParticipant" WHERE "conversationId" = ${conversationId} ORDER BY "id" FOR UPDATE`;
}

const anonymousConversationInclude = Prisma.validator<Prisma.ConversationInclude>()({
  anonymousIntroduction: true,
  participants: {
    include: { user: { select: {
      id: true,
      email: true,
      profile: true,
      preference: true,
      profilePrivacy: true,
    } } },
    orderBy: { id: "asc" },
  },
});

export type LockedAnonymousConversation = Prisma.ConversationGetPayload<{ include: typeof anonymousConversationInclude }>;

export async function requireAnonymousPairSafety(
  tx: Prisma.TransactionClient,
  conversation: LockedAnonymousConversation,
  userId: string,
): Promise<string> {
  const participantIds = [...new Set(conversation.participants.map(({ userId: participantId }) => participantId))];
  if (participantIds.length !== 2 || !participantIds.includes(userId)) throw notFound("Conversation");
  const peerId = participantIds.find((participantId) => participantId !== userId);
  if (!peerId) throw notFound("Conversation");
  const [blocked, unsafe] = await Promise.all([
    tx.block.count({ where: pairBlockWhere(userId, peerId) }),
    tx.report.count({ where: pairUnsafeReportWhere(userId, peerId) }),
  ]);
  if (blocked || unsafe) throw conflict("This anonymous conversation is unavailable");
  return peerId;
}

export async function lockAnonymousConversationState(
  tx: Prisma.TransactionClient,
  userId: string,
  conversationId: string,
): Promise<LockedAnonymousConversation> {
  const preliminary = await tx.conversation.findFirst({
    where: { id: conversationId, kind: "ANONYMOUS", participants: { some: { userId } } },
    include: anonymousConversationInclude,
  });
  if (!preliminary) throw notFound("Conversation");
  const distinctUserIds = [...new Set(preliminary.participants.map(({ userId: participantId }) => participantId))];
  if (preliminary.participants.length !== 2 || distinctUserIds.length !== 2 || !distinctUserIds.includes(userId)) throw notFound("Conversation");
  await lockPairUsers(tx, distinctUserIds[0]!, distinctUserIds[1]!);
  if (preliminary.anonymousIntroduction) {
    await lockMatch(tx, preliminary.anonymousIntroduction.matchId);
    await lockIntroductionRows(tx, preliminary.anonymousIntroduction.matchId, preliminary.anonymousIntroduction.pairKey);
  }
  await lockConversation(tx, conversationId);
  await lockConversationParticipants(tx, conversationId);
  let current = await tx.conversation.findFirst({
    where: { id: conversationId, kind: "ANONYMOUS", participants: { some: { userId } } },
    include: anonymousConversationInclude,
  });
  if (!current || current.participants.length !== 2 || new Set(current.participants.map(({ userId: participantId }) => participantId)).size !== 2) throw notFound("Conversation");
  if (current.anonymousIntroduction) {
    await normalizeAnonymousIntroduction(tx, current.anonymousIntroduction);
    current = await tx.conversation.findFirst({
      where: { id: conversationId, kind: "ANONYMOUS", participants: { some: { userId } } },
      include: anonymousConversationInclude,
    });
    if (!current) throw notFound("Conversation");
  } else if (current.status === "ACTIVE" && current.anonymousExpiresAt && current.anonymousExpiresAt <= new Date()) {
    await tx.conversation.update({ where: { id: current.id }, data: { status: "ENDED" } });
    await appendAnonymousConversationEvents(tx, {
      action: "expired",
      conversationId: current.id,
      recipientIds: current.participants.map(({ userId: participantId }) => participantId),
    });
    current = { ...current, status: "ENDED" };
  }
  return current;
}

function knownIdentityValues(users: Array<{ email: string; profile: { firstName: string; lastName: string } | null }>): string[] {
  return users.flatMap(({ email, profile }) => [email, email.split("@")[0] ?? "", profile?.firstName ?? "", profile?.lastName ?? ""]);
}

async function requireCurrentEligibility(
  tx: Prisma.TransactionClient,
  viewerId: string,
  candidateId: string,
  matchId: string,
  options: EligibilityOptions = {},
) {
  const exact = options.exactIntroduction ?? null;
  const matchStates = options.requireActiveMatch === false || exact ? undefined : { in: [...ACTIVE_MATCH_STATES] };
  const [viewer, candidate, match] = await Promise.all([
    tx.user.findFirst({
      where: {
        id: viewerId,
        status: "ACTIVE",
        emailVerifiedAt: { not: null },
        onboardingCompleted: true,
        discoveryMode: { not: "OPTED_OUT" },
        preference: { is: { anonymousIntroductions: true } },
      },
      select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } }, preference: { select: { anonymousIntroductions: true } } },
    }),
    tx.user.findFirst({
      where: {
        id: candidateId,
        status: "ACTIVE",
        emailVerifiedAt: { not: null },
        onboardingCompleted: true,
        discoverable: true,
        discoveryMode: "VISIBLE",
        preference: { is: { anonymousIntroductions: true, messagingPermission: "REQUESTS", defaultProfileVisibility: { not: "PRIVATE" } } },
      },
      select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } }, preference: { select: { anonymousIntroductions: true } } },
    }),
    tx.match.findFirst({ where: { id: matchId, userId: viewerId, candidateId, ...(matchStates ? { status: matchStates } : {}) }, select: { id: true, status: true } }),
  ]);
  if (!viewer || !candidate || !match || viewerId === candidateId) throw notFound("Anonymous introduction");

  const cooldownStart = new Date(Date.now() - DECLINED_REQUEST_COOLDOWN_DAYS * 24 * 60 * 60_000);
  const allowedConversationId = exact?.conversationId ?? null;
  const allowedConnectionId = allowedConversationId
    ? (await tx.conversation.findUnique({ where: { id: allowedConversationId }, select: { connectionId: true } }))?.connectionId ?? null
    : null;
  const [blocked, unsafe, connection, connectionRequest, conversation, otherIntroduction] = await Promise.all([
    tx.block.count({ where: pairBlockWhere(viewerId, candidateId) }),
    tx.report.count({ where: pairUnsafeReportWhere(viewerId, candidateId) }),
    tx.connection.findFirst({
      where: {
        ...pairConnectionWhere(viewerId, candidateId),
        status: { in: ["ACTIVE", "ENDED"] },
        ...(allowedConnectionId ? { id: { not: allowedConnectionId } } : {}),
      },
      select: { id: true },
    }),
    tx.connectionRequest.findFirst({
      where: { AND: [
        pairRequestWhere(viewerId, candidateId),
        { OR: [{ status: "PENDING" }, { status: "ACCEPTED" }, { status: "DECLINED", respondedAt: { gte: cooldownStart } }] },
      ] },
      select: { id: true },
    }),
    tx.conversation.findFirst({
      where: {
        kind: { in: ["DIRECT", "ANONYMOUS"] },
        status: { in: ["ACTIVE", "ENDED", "ARCHIVED"] },
        ...(allowedConversationId ? { id: { not: allowedConversationId } } : {}),
        AND: [
          { participants: { some: { userId: viewerId } } },
          { participants: { some: { userId: candidateId } } },
        ],
      },
      select: { id: true },
    }),
    tx.anonymousIntroduction.findFirst({
      where: { pairKey: stablePairKey(viewerId, candidateId), ...(exact ? { id: { not: exact.id } } : {}) },
      select: { id: true },
    }),
  ]);
  if (blocked || unsafe || connection || connectionRequest || conversation || otherIntroduction) throw notFound("Anonymous introduction");
  return { viewer, candidate, match, identityValues: knownIdentityValues([viewer, candidate]) };
}

export async function normalizeAnonymousIntroduction(
  tx: Prisma.TransactionClient,
  introduction: AnonymousIntroduction,
  now = new Date(),
): Promise<AnonymousIntroduction> {
  if (introduction.status === "PENDING" && introduction.requestExpiresAt <= now) {
    const expired = await tx.anonymousIntroduction.update({
      where: { id: introduction.id },
      data: { status: "EXPIRED", terminalAt: introduction.requestExpiresAt },
    });
    await appendAnonymousIntroductionEvents(tx, {
      action: "expired",
      introductionId: introduction.id,
      recipientIds: [introduction.initiatorId, introduction.recipientId],
    });
    return expired;
  }
  if (introduction.status === "ACCEPTED" && introduction.conversationId) {
    const conversation = await tx.conversation.findUnique({ where: { id: introduction.conversationId } });
    if (conversation?.anonymousExpiresAt && conversation.anonymousExpiresAt <= now) {
      await tx.conversation.updateMany({ where: { id: conversation.id, status: "ACTIVE" }, data: { status: "ENDED" } });
      const expired = await tx.anonymousIntroduction.update({
        where: { id: introduction.id },
        data: { status: "EXPIRED", terminalAt: conversation.anonymousExpiresAt },
      });
      await appendAnonymousIntroductionEvents(tx, {
        action: "expired",
        introductionId: introduction.id,
        conversationId: conversation.id,
        recipientIds: [introduction.initiatorId, introduction.recipientId],
      });
      return expired;
    }
  }
  return introduction;
}

async function loadAuthorizedReplay(viewerId: string, matchId: string, pairKey: string) {
  const existingId = await prisma.anonymousIntroduction.findUnique({ where: { matchId }, select: { id: true } });
  if (existingId) await assertModeratedSubjectVisible("ANONYMOUS_INTRODUCTION", existingId.id);
  return serializablePairTransaction(async (tx) => {
    const existing = await tx.anonymousIntroduction.findFirst({ where: { OR: [{ matchId }, { pairKey }] } });
    if (!existing || existing.matchId !== matchId || existing.initiatorId !== viewerId) throw notFound("Anonymous introduction");
    await lockPairUsers(tx, existing.initiatorId, existing.recipientId);
    await lockMatch(tx, existing.matchId);
    await lockIntroductionRows(tx, existing.matchId, existing.pairKey);
    const current = await tx.anonymousIntroduction.findUnique({ where: { id: existing.id } });
    if (!current) throw notFound("Anonymous introduction");
    await requireCurrentEligibility(tx, current.initiatorId, current.recipientId, current.matchId, { exactIntroduction: current, requireActiveMatch: false });
    return projectAnonymousIntroduction(await normalizeAnonymousIntroduction(tx, current));
  });
}

/**
 * Handles only the two database uniqueness constraints owned by anonymous
 * introduction creation. Recovery always derives the pair again and performs
 * a fresh locked authorization; a committed winner is never returned merely
 * because it won the index race.
 */
export async function recoverAnonymousIntroductionCreateConflict(error: unknown, viewerId: string, matchId: string) {
  if (!isAnonymousIntroductionUniquenessConflict(error)) throw error;
  const match = await prisma.match.findFirst({ where: { id: matchId, userId: viewerId }, select: { candidateId: true } });
  if (!match) throw notFound("Anonymous introduction");
  return loadAuthorizedReplay(viewerId, matchId, stablePairKey(viewerId, match.candidateId));
}

export async function createAnonymousIntroduction(viewerId: string, input: AnonymousIntroductionInput) {
  if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 5 || input.durationMinutes > 30) throw badRequest("Anonymous conversations must last between 5 and 30 minutes");
  const sharedContext = sanitizePlainText(input.sharedContext, 1_000);
  if (sharedContext.length < 10) throw badRequest("Shared context must contain at least 10 characters");
  const initialMatch = await prisma.match.findFirst({ where: { id: input.matchId, userId: viewerId }, select: { candidateId: true } });
  if (!initialMatch) throw notFound("Anonymous introduction");
  const pairKey = stablePairKey(viewerId, initialMatch.candidateId);
  const existing = await prisma.anonymousIntroduction.findUnique({ where: { matchId: input.matchId }, select: { id: true } });
  if (existing) return loadAuthorizedReplay(viewerId, input.matchId, pairKey);
  const introductionId = `anonymous_${createHash("sha256").update(input.matchId).digest("hex")}`;
  try {
    return await executeModeratedMutation({
      database: { $transaction: serializablePairTransaction },
      evaluate: () => evaluateContent({ actorId: viewerId, surface: "ANONYMOUS_CONTEXT", content: sharedContext, sourceId: introductionId }),
      subject: { type: "ANONYMOUS_INTRODUCTION", id: introductionId },
      evidence: { content: sharedContext },
      authorize: async (tx) => {
        await lockPairUsers(tx, viewerId, initialMatch.candidateId);
        await lockMatch(tx, input.matchId);
      },
      publish: async (tx) => {
      await lockPairUsers(tx, viewerId, initialMatch.candidateId);
      await lockMatch(tx, input.matchId);
      await lockIntroductionRows(tx, input.matchId, pairKey);
      const exact = await tx.anonymousIntroduction.findUnique({ where: { matchId: input.matchId } });
      if (exact) {
        await requireCurrentEligibility(tx, viewerId, initialMatch.candidateId, input.matchId, { exactIntroduction: exact, requireActiveMatch: false });
        return projectAnonymousIntroduction(await normalizeAnonymousIntroduction(tx, exact));
      }
      const eligible = await requireCurrentEligibility(tx, viewerId, initialMatch.candidateId, input.matchId);
      if (containsPreRevealContactInfo(sharedContext, eligible.identityValues)) throw badRequest("Shared context cannot include identity or direct contact details before reveal");
      const requestExpiresAt = new Date(Date.now() + ANONYMOUS_REQUEST_TTL_DAYS * 24 * 60 * 60_000);
      const created = await tx.anonymousIntroduction.create({ data: {
        id: introductionId,
        matchId: input.matchId,
        pairKey,
        initiatorId: viewerId,
        recipientId: initialMatch.candidateId,
        relationshipType: input.relationshipType,
        sharedContext,
        durationMinutes: input.durationMinutes,
        requestExpiresAt,
      } });
      await createNotificationWithEvent(tx, {
        idempotencyKey: anonymousIntroductionEventKey("requested", created.id, initialMatch.candidateId),
        recipientId: initialMatch.candidateId,
        actorId: null,
        type: "ANONYMOUS_INTRODUCTION_REQUESTED",
        sourceType: "ANONYMOUS_INTRODUCTION",
        sourceId: created.id,
        payload: { anonymousIntroductionId: created.id },
        notification: {
          type: "AI_RECOMMENDATION",
          title: "Anonymous Kinlume introduction",
          body: "A private introduction is ready for your review.",
          actionUrl: `/messages?anonymous-introduction=${created.id}`,
          metadata: { anonymousIntroductionId: created.id },
        },
      });
      await appendEngagementEvents(tx, [{
        idempotencyKey: anonymousIntroductionEventKey("requested", created.id, viewerId),
        recipientId: viewerId,
        actorId: null,
        type: "ANONYMOUS_INTRODUCTION_REQUESTED",
        sourceType: "ANONYMOUS_INTRODUCTION",
        sourceId: created.id,
        payload: { anonymousIntroductionId: created.id },
      }]);
      return projectAnonymousIntroduction(created);
      },
    });
  } catch (error) {
    return recoverAnonymousIntroductionCreateConflict(error, viewerId, input.matchId);
  }
}

export async function lockAnonymousIntroductionById(tx: Prisma.TransactionClient, introductionId: string) {
  const preliminary = await tx.anonymousIntroduction.findUnique({ where: { id: introductionId } });
  if (!preliminary) throw notFound("Anonymous introduction");
  await lockPairUsers(tx, preliminary.initiatorId, preliminary.recipientId);
  await lockMatch(tx, preliminary.matchId);
  await lockIntroductionRows(tx, preliminary.matchId, preliminary.pairKey);
  const current = await tx.anonymousIntroduction.findUnique({ where: { id: introductionId } });
  if (!current) throw notFound("Anonymous introduction");
  return normalizeAnonymousIntroduction(tx, current);
}

export async function acceptAnonymousIntroduction(userId: string, introductionId: string) {
  await assertModeratedSubjectVisible("ANONYMOUS_INTRODUCTION", introductionId);
  const result = await serializablePairTransaction(async (tx) => {
    const introduction = await lockAnonymousIntroductionById(tx, introductionId);
    if (introduction.recipientId !== userId) throw notFound("Anonymous introduction");
    if (["ACCEPTED", "REVEALED"].includes(introduction.status) && introduction.conversationId) return { introduction: projectAnonymousIntroduction(introduction), unavailable: false as const };
    // Returning instead of throwing commits a lazy deadline normalization.
    // The public conflict is raised only after the transaction has persisted
    // EXPIRED with terminalAt equal to the authoritative deadline.
    if (introduction.status !== "PENDING") return { introduction: projectAnonymousIntroduction(introduction), unavailable: true as const };
    await requireCurrentEligibility(tx, introduction.initiatorId, introduction.recipientId, introduction.matchId, { exactIntroduction: introduction });
    const now = new Date();
    const conversation = await tx.conversation.create({ data: {
      kind: "ANONYMOUS",
      title: introduction.sharedContext,
      anonymousExpiresAt: new Date(now.getTime() + introduction.durationMinutes * 60_000),
      participants: { create: [
        { userId: introduction.initiatorId, anonymousLabel: "Aurora" },
        { userId: introduction.recipientId, anonymousLabel: "Comet" },
      ] },
    } });
    const accepted = await tx.anonymousIntroduction.update({ where: { id: introduction.id }, data: {
      status: "ACCEPTED", conversationId: conversation.id, respondedAt: now,
    } });
    await createNotificationWithEvent(tx, {
      idempotencyKey: anonymousIntroductionEventKey("accepted", introduction.id, introduction.initiatorId),
      recipientId: introduction.initiatorId,
      actorId: null,
      type: "ANONYMOUS_INTRODUCTION_UPDATED",
      sourceType: "ANONYMOUS_INTRODUCTION",
      sourceId: introduction.id,
      payload: { anonymousIntroductionId: introduction.id, conversationId: conversation.id },
      notification: {
        type: "AI_RECOMMENDATION",
        title: "Anonymous introduction accepted",
        body: "Your anonymous conversation is ready.",
        actionUrl: `/messages?conversation=${conversation.id}`,
        metadata: { anonymousIntroductionId: introduction.id, conversationId: conversation.id },
      },
    });
    await appendEngagementEvents(tx, [{
      idempotencyKey: anonymousIntroductionEventKey("accepted", introduction.id, introduction.recipientId),
      recipientId: introduction.recipientId,
      actorId: null,
      type: "ANONYMOUS_INTRODUCTION_UPDATED",
      sourceType: "ANONYMOUS_INTRODUCTION",
      sourceId: introduction.id,
      payload: { anonymousIntroductionId: introduction.id, conversationId: conversation.id },
    }]);
    return { introduction: projectAnonymousIntroduction(accepted), unavailable: false as const };
  });
  if (result.unavailable) throw conflict("This anonymous introduction can no longer be accepted");
  return result.introduction;
}

export async function declineAnonymousIntroduction(userId: string, introductionId: string) {
  await assertModeratedSubjectVisible("ANONYMOUS_INTRODUCTION", introductionId);
  const result = await serializablePairTransaction(async (tx) => {
    const introduction = await lockAnonymousIntroductionById(tx, introductionId);
    if (introduction.recipientId !== userId) throw notFound("Anonymous introduction");
    if (introduction.status === "DECLINED") return { introduction: projectAnonymousIntroduction(introduction), unavailable: false as const };
    if (introduction.status !== "PENDING") return { introduction: projectAnonymousIntroduction(introduction), unavailable: true as const };
    const now = new Date();
    const declined = await tx.anonymousIntroduction.update({ where: { id: introduction.id }, data: { status: "DECLINED", respondedAt: now, terminalAt: now } });
    await appendAnonymousIntroductionEvents(tx, {
      action: "declined",
      introductionId: introduction.id,
      recipientIds: [introduction.initiatorId, introduction.recipientId],
    });
    return { introduction: projectAnonymousIntroduction(declined), unavailable: false as const };
  });
  if (result.unavailable) throw conflict("This anonymous introduction can no longer be declined");
  return result.introduction;
}

export async function blockAnonymousIntroduction(userId: string, introductionId: string, reason?: string) {
  return serializablePairTransaction(async (tx) => {
    const introduction = await lockAnonymousIntroductionById(tx, introductionId);
    const participant = introduction.initiatorId === userId || introduction.recipientId === userId;
    // Before acceptance only the recipient may block. The linked conversation,
    // not a mutable terminal status, is the durable evidence that both people
    // entered the anonymous contact phase.
    if (!participant || (!introduction.conversationId && introduction.recipientId !== userId)) throw notFound("Anonymous introduction");
    const peerId = introduction.initiatorId === userId ? introduction.recipientId : introduction.initiatorId;
    const now = new Date();
    if (introduction.conversationId) {
      await lockConversation(tx, introduction.conversationId);
      await lockConversationParticipants(tx, introduction.conversationId);
    }
    const block = await tx.block.upsert({
      where: { blockerId_blockedId: { blockerId: userId, blockedId: peerId } },
      create: { blockerId: userId, blockedId: peerId, reason: reason ? sanitizePlainText(reason, 500) : undefined },
      update: { reason: reason ? sanitizePlainText(reason, 500) : undefined },
    });
    await tx.connectionRequest.updateMany({ where: { ...pairRequestWhere(userId, peerId), status: "PENDING" }, data: { status: "CANCELLED", respondedAt: now } });
    await tx.connection.updateMany({ where: { ...pairConnectionWhere(userId, peerId), status: "ACTIVE" }, data: { status: "ENDED", endedAt: now } });
    if (introduction.conversationId) {
      await tx.conversation.updateMany({ where: { id: introduction.conversationId, status: "ACTIVE" }, data: { status: "ENDED" } });
      await tx.conversationParticipant.updateMany({ where: { conversationId: introduction.conversationId, userId }, data: { status: "BLOCKED", leftAt: now } });
    }
    const blockedIntroduction = await tx.anonymousIntroduction.update({
      where: { id: introduction.id },
      data: { status: "BLOCKED", terminalAt: introduction.status === "BLOCKED" ? introduction.terminalAt ?? now : now },
    });
    await tx.auditLog.create({ data: { actorId: userId, targetUserId: peerId, action: "USER_BLOCKED", entityType: "Block", entityId: block.id } });
    await appendAnonymousIntroductionEvents(tx, {
      action: "blocked",
      introductionId: introduction.id,
      conversationId: introduction.conversationId,
      recipientIds: [introduction.initiatorId, introduction.recipientId],
    });
    return projectAnonymousIntroduction(blockedIntroduction);
  });
}

export async function listAnonymousIntroductions(userId: string) {
  const restrictions = await activeRestrictionSet(["ANONYMOUS_INTRODUCTION"]);
  const snapshot = await prisma.anonymousIntroduction.findMany({
    where: { id: { notIn: [...restrictions.ids("ANONYMOUS_INTRODUCTION")] }, OR: [{ initiatorId: userId }, { recipientId: userId }] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
  });
  if (!snapshot.length) return [];
  const normalized = await serializablePairTransaction(async (tx) => {
    const userIds = [...new Set(snapshot.flatMap(({ initiatorId, recipientId }) => [initiatorId, recipientId]))].sort();
    const matchIds = [...new Set(snapshot.map(({ matchId }) => matchId))].sort();
    const introductionIds = snapshot.map(({ id }) => id).sort();
    const conversationIds = snapshot.flatMap(({ conversationId }) => conversationId ? [conversationId] : []).sort();
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" IN (${Prisma.join(userIds)}) ORDER BY "id" FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Match" WHERE "id" IN (${Prisma.join(matchIds)}) ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "AnonymousIntroduction" WHERE "id" IN (${Prisma.join(introductionIds)}) ORDER BY "id" FOR UPDATE`;
    if (conversationIds.length) await tx.$queryRaw`SELECT "id" FROM "Conversation" WHERE "id" IN (${Prisma.join(conversationIds)}) ORDER BY "id" FOR UPDATE`;
    const current = await tx.anonymousIntroduction.findMany({
      where: { id: { in: introductionIds }, OR: [{ initiatorId: userId }, { recipientId: userId }] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const output: AnonymousIntroduction[] = [];
    for (const record of current) output.push(await normalizeAnonymousIntroduction(tx, record));
    return output;
  });
  return normalized.map((record) => ({
    ...projectAnonymousIntroduction(record),
    // A list is visible to both parties. BLOCKED would disclose the peer's
    // safety action, so list state uses the same generic terminal presentation.
    status: record.status === "BLOCKED" ? "ENDED" as const : record.status,
    direction: record.initiatorId === userId ? "SENT" as const : "RECEIVED" as const,
  }));
}

export async function isAnonymousIntroductionAvailable(userId: string, matchId: string): Promise<boolean> {
  const match = await prisma.match.findFirst({ where: { id: matchId, userId, status: { in: [...ACTIVE_MATCH_STATES] } }, select: { candidateId: true } });
  if (!match) return false;
  try {
    return await serializablePairTransaction(async (tx) => {
      await lockPairUsers(tx, userId, match.candidateId);
      await lockMatch(tx, matchId);
      await lockIntroductionRows(tx, matchId, stablePairKey(userId, match.candidateId));
      await requireCurrentEligibility(tx, userId, match.candidateId, matchId);
      return true;
    });
  } catch {
    return false;
  }
}

export async function listAnonymousNotifications(userId: string) {
  const records = await prisma.notification.findMany({
    where: {
      userId,
      actorId: null,
      OR: [
        { metadata: { path: ["anonymousIntroductionId"], not: Prisma.JsonNull } },
        { title: { contains: "anonymous", mode: "insensitive" } },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return records.map(projectAnonymousNotification);
}

export { ACTIVE_INTRODUCTION_STATES };
