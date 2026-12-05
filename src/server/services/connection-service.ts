import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { logger } from "@/lib/logging/logger";
import { draftIntroduction } from "@/ai/services/nexus-ai";
import { discoverableUserWhere, publicActorWhere } from "./user-eligibility";
import {
  DECLINED_REQUEST_COOLDOWN_DAYS,
  lockPairUsers as lockPair,
  serializablePairTransaction as serializableTransaction,
  stablePairKey,
} from "./pair-lifecycle";
import { appendAnonymousConversationEvents, lockAnonymousIntroductionById } from "./anonymous-introduction-service";
import { applyConnectionActivationEffects } from "./connection-activation";
import { appendEngagementEvent, createNotificationWithEvent } from "./engagement-outbox";
import { evaluateContent } from "./moderation-policy";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { activeRestrictionSet, assertModeratedSubjectVisible, identityModerationSubjects, projectModeratedIdentity, type ActiveRestrictionSet } from "./moderation-projection-service";

type ConnectionRequestInput = {
  receiverId: string;
  relationshipType: "FRIENDSHIP" | "MENTORSHIP" | "ENTREPRENEURSHIP" | "JOB" | "COLLABORATION" | "LEARNING" | "LOCAL_ACTIVITY" | "TRAVEL" | "NETWORKING";
  reason: string;
  commonGround?: string;
  message?: string;
};

const personContextInclude = Prisma.validator<Prisma.UserInclude>()({
  profile: true,
  preference: true,
  profilePrivacy: true,
  goals: { where: { status: "ACTIVE", visibility: "PUBLIC" }, include: { goal: true } },
  skills: { where: { visibility: "PUBLIC" }, include: { skill: true } },
  needs: { where: { status: "ACTIVE", visibility: "PUBLIC" }, include: { need: true } },
  offers: { where: { status: "ACTIVE", visibility: "PUBLIC" }, include: { offer: true } },
});

const connectionIdentitySelect = Prisma.validator<Prisma.UserSelect>()({
  id: true,
  profile: true,
  preference: true,
  profilePrivacy: true,
});

const connectionConversationSelect = Prisma.validator<Prisma.ConversationSelect>()({
  id: true,
  lastMessageAt: true,
});

const connectionFeedbackSelect = Prisma.validator<Prisma.ConnectionFeedbackSelect>()({
  rating: true,
  reason: true,
});

const connectionMutationInclude = Prisma.validator<Prisma.ConnectionInclude>()({ conversation: true });

function connectionProjectionSelect(viewerId: string) {
  return {
    id: true,
    userAId: true,
    userBId: true,
    relationshipType: true,
    introduction: true,
    connectedAt: true,
    userA: { select: connectionIdentitySelect },
    userB: { select: connectionIdentitySelect },
    conversation: { select: connectionConversationSelect },
    feedback: { where: { userId: viewerId }, select: connectionFeedbackSelect },
  } satisfies Prisma.ConnectionSelect;
}

type ConnectionIdentity = Prisma.UserGetPayload<{ select: typeof connectionIdentitySelect }>;
type ProjectableConnection = Prisma.ConnectionGetPayload<{ select: ReturnType<typeof connectionProjectionSelect> }>;

function safeConnectionIdentity(rawPerson: ConnectionIdentity, connected: boolean, restrictions: ActiveRestrictionSet) {
  const person = projectModeratedIdentity(rawPerson, restrictions);
  const privacy = new Map(person.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
  const allowed = (field: string) => {
    const value = privacy.get(field) ?? person.preference?.defaultProfileVisibility ?? "PUBLIC";
    return value === "PUBLIC" || (connected && value === "CONNECTIONS_ONLY");
  };
  const locationAllowed = allowed("location") && (person.preference?.locationVisibility === "PUBLIC" || (connected && person.preference?.locationVisibility === "CONNECTIONS_ONLY"));
  return {
    id: person.id,
    profile: {
      firstName: allowed("name") ? (person.profile?.firstName ?? null) : null,
      lastName: allowed("name") ? (person.profile?.lastName ?? null) : null,
      headline: allowed("headline") ? (person.profile?.headline ?? null) : null,
      avatarUrl: allowed("avatarUrl") ? (person.profile?.avatarUrl ?? null) : null,
      city: locationAllowed ? (person.profile?.city ?? null) : null,
      country: locationAllowed ? (person.profile?.country ?? null) : null,
    },
  };
}

function projectConnectionForViewer(connection: ProjectableConnection, viewerId: string, restrictions: ActiveRestrictionSet) {
  const feedback = connection.feedback[0] ?? null;
  return {
    id: connection.id,
    relationshipType: connection.relationshipType,
    introduction: connection.introduction,
    connectedAt: connection.connectedAt,
    person: safeConnectionIdentity(connection.userAId === viewerId ? connection.userB : connection.userA, true, restrictions),
    conversation: connection.conversation ? { id: connection.conversation.id, lastMessageAt: connection.conversation.lastMessageAt } : null,
    viewerFeedback: feedback ? { rating: feedback.rating, reason: feedback.reason } : null,
  };
}

function pairWhere(firstId: string, secondId: string) {
  return { OR: [{ userAId: firstId, userBId: secondId }, { userAId: secondId, userBId: firstId }] };
}

function stableConnectionRequestId(senderId: string, receiverId: string, content: string): string {
  return `request_${createHash("sha256").update(`${senderId}\0${receiverId}\0${content}`).digest("hex")}`;
}

async function requireEligiblePair(tx: Prisma.TransactionClient, firstId: string, secondId: string) {
  const blocked = await tx.block.count({ where: { OR: [{ blockerId: firstId, blockedId: secondId }, { blockerId: secondId, blockedId: firstId }] } });
  if (blocked) throw forbidden("This connection is unavailable");
  const [first, second] = await Promise.all([
    tx.user.findFirst({ where: { id: firstId, ...publicActorWhere(secondId) }, include: personContextInclude }),
    tx.user.findFirst({ where: { id: secondId, ...publicActorWhere(firstId) }, include: personContextInclude }),
  ]);
  if (!first || !second) throw notFound("User");
  return [first, second] as const;
}

async function assertAnonymousBypassAvailable(tx: Prisma.TransactionClient, firstId: string, secondId: string) {
  const now = new Date();
  const cooldownSince = new Date(now.getTime() - DECLINED_REQUEST_COOLDOWN_DAYS * 24 * 60 * 60_000);
  const introductionRef = await tx.anonymousIntroduction.findUnique({ where: { pairKey: stablePairKey(firstId, secondId) }, select: { id: true } });
  if (introductionRef) {
    const introduction = await lockAnonymousIntroductionById(tx, introductionRef.id);
    if (["PENDING", "ACCEPTED", "REVEALED"].includes(introduction.status)) return "The anonymous introduction must be resolved before an identified request";
    if (["DECLINED", "EXPIRED", "ENDED"].includes(introduction.status) && introduction.terminalAt && introduction.terminalAt >= cooldownSince) {
      return "Please wait before starting an identified request with this member";
    }
  }

  const legacy = await tx.conversation.findMany({
    where: {
      kind: "ANONYMOUS",
      anonymousIntroduction: { is: null },
      AND: [
        { participants: { some: { userId: firstId } } },
        { participants: { some: { userId: secondId } } },
      ],
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  if (legacy.length) {
    const ids = legacy.map(({ id }) => id);
    await tx.$queryRaw`SELECT "id" FROM "Conversation" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "ConversationParticipant" WHERE "conversationId" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
  }
  const currentLegacy = legacy.length ? await tx.conversation.findMany({
    where: { id: { in: legacy.map(({ id }) => id) } },
    include: { participants: true },
    orderBy: { id: "asc" },
  }) : [];
  for (const conversation of currentLegacy) {
    const participantIds = [...new Set(conversation.participants.map(({ userId }) => userId))];
    if (conversation.participants.length !== 2 || participantIds.length !== 2 || !participantIds.includes(firstId) || !participantIds.includes(secondId)) return "An existing anonymous conversation has ambiguous participants";
    const expiredAt = conversation.anonymousExpiresAt && conversation.anonymousExpiresAt <= now ? conversation.anonymousExpiresAt : null;
    if (conversation.status === "ACTIVE" && expiredAt) {
      await tx.conversation.update({ where: { id: conversation.id }, data: { status: "ENDED" } });
      await appendAnonymousConversationEvents(tx, {
        action: "expired",
        conversationId: conversation.id,
        recipientIds: participantIds,
      });
    }
    if (conversation.identityRevealedAt) continue;
    if (conversation.status === "ACTIVE" && !expiredAt) return "The anonymous conversation must be resolved before an identified request";
    const terminalAt = expiredAt ?? conversation.updatedAt;
    if (terminalAt >= cooldownSince) return "Please wait before starting an identified request with this member";
  }
  return null;
}

function personContext(user: Prisma.UserGetPayload<{ include: typeof personContextInclude }>) {
  const privacy = new Map(user.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
  const visibleAfterAcceptance = (field: string) => ["PUBLIC", "CONNECTIONS_ONLY"].includes(privacy.get(field) ?? user.preference?.defaultProfileVisibility ?? "PUBLIC");
  return {
    id: user.id,
    name: visibleAfterAcceptance("name") ? [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(" ") || "A Kinlume member" : "A Kinlume member",
    headline: visibleAfterAcceptance("headline") ? user.profile?.headline : null,
    goals: user.goals.map(({ goal }) => goal.name),
    skills: user.skills.map(({ skill }) => skill.name),
    needs: user.needs.map(({ need }) => need.name),
    offers: user.offers.map(({ offer }) => offer.name),
  };
}

export async function createConnectionRequest(senderId: string, input: ConnectionRequestInput) {
  if (senderId === input.receiverId) throw badRequest("You cannot connect with yourself");
  const reason = sanitizePlainText(input.reason, 500);
  if (reason.length < 5) throw badRequest("Explain why you would like to connect");
  const commonGround = input.commonGround ? sanitizePlainText(input.commonGround, 500) || null : null;
  const message = input.message ? sanitizePlainText(input.message, 1_000) || null : null;
  const [sender, receiver] = await Promise.all([
    prisma.user.findFirst({ where: { id: senderId, ...publicActorWhere(input.receiverId) }, select: { id: true } }),
    prisma.user.findFirst({ where: { id: input.receiverId, ...discoverableUserWhere(senderId), preference: { is: { messagingPermission: "REQUESTS", defaultProfileVisibility: { not: "PRIVATE" } } } }, select: { id: true } }),
  ]);
  if (!sender || !receiver) throw notFound("User");
  const content = `${reason}\n${commonGround ?? ""}\n${message ?? ""}`;
  const existing = await prisma.connectionRequest.findFirst({
    where: { senderId, receiverId: input.receiverId, status: "PENDING" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (existing && existing.relationshipType === input.relationshipType && existing.reason === reason && existing.commonGround === commonGround && existing.message === message) {
    await assertModeratedSubjectVisible("CONNECTION_REQUEST", existing.id);
    return existing;
  }
  // A renewed request is a new consent lifecycle. Reusing the content-only ID
  // after withdrawal/decline would collide with the historical request. Anchor
  // the new ID to the last terminal request so concurrent retries still agree.
  const [previousRequest] = await prisma.connectionRequest.findMany({
    where: { senderId, receiverId: input.receiverId, status: { not: "PENDING" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: { id: true },
  });
  const requestId = stableConnectionRequestId(senderId, input.receiverId, previousRequest ? `${content}\0after:${previousRequest.id}` : content);

  const result = await executeModeratedMutation({
    database: { $transaction: serializableTransaction },
    evaluate: () => evaluateContent({ actorId: senderId, surface: "CONNECTION_REQUEST", content, sourceId: requestId }),
    subject: { type: "CONNECTION_REQUEST", id: requestId },
    evidence: { content },
    authorize: async (tx) => {
      await lockPair(tx, senderId, input.receiverId);
      await requireEligiblePair(tx, senderId, input.receiverId);
    },
    publish: async (tx) => {
    await lockPair(tx, senderId, input.receiverId);
    await requireEligiblePair(tx, senderId, input.receiverId);
    const anonymousBypassConflict = await assertAnonymousBypassAvailable(tx, senderId, input.receiverId);
    if (anonymousBypassConflict) return { kind: "blocked" as const, reason: anonymousBypassConflict };
    const [pendingNow, connectedNow, eligibleReceiver] = await Promise.all([
      tx.connectionRequest.findFirst({ where: { status: "PENDING", OR: [{ senderId, receiverId: input.receiverId }, { senderId: input.receiverId, receiverId: senderId }] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
      tx.connection.count({ where: { status: "ACTIVE", ...pairWhere(senderId, input.receiverId) } }),
      tx.user.count({ where: { id: input.receiverId, ...discoverableUserWhere(senderId), preference: { is: { messagingPermission: "REQUESTS", defaultProfileVisibility: { not: "PRIVATE" } } } } }),
    ]);
    if (!eligibleReceiver) throw notFound("User");
    if (connectedNow) throw conflict("You are already connected");
    if (pendingNow) {
      if (pendingNow.senderId === senderId && pendingNow.relationshipType === input.relationshipType && pendingNow.reason === reason && pendingNow.commonGround === commonGround && pendingNow.message === message) {
        if (pendingNow.id !== requestId) throw conflict("A matching connection request was created concurrently. Please retry.");
        return { kind: "ok" as const, request: pendingNow, created: false };
      }
      throw conflict(pendingNow.receiverId === senderId ? "You have an incoming request from this member. Accept or decline it in Connections." : "A connection request is already pending");
    }
    const recentlyDeclined = await tx.connectionRequest.count({ where: {
      status: "DECLINED", respondedAt: { gte: new Date(Date.now() - DECLINED_REQUEST_COOLDOWN_DAYS * 86_400_000) },
      OR: [{ senderId, receiverId: input.receiverId }, { senderId: input.receiverId, receiverId: senderId }],
    } });
    if (recentlyDeclined) throw conflict("Please wait 30 days after a declined request before requesting this connection again");
    // Moderation runs before the transaction. Another tab may have completed
    // and withdrawn this generation meanwhile; surface a recoverable conflict
    // rather than a unique-key error or reviving the cancelled invitation.
    if (await tx.connectionRequest.count({ where: { id: requestId } })) {
      throw conflict("The request state changed. Refresh connections and try again");
    }
    const created = await tx.connectionRequest.create({
      data: {
        id: requestId,
        senderId,
        receiverId: input.receiverId,
        relationshipType: input.relationshipType,
        reason,
        commonGround,
        message,
      },
    });
    await appendEngagementEvent(tx, {
      idempotencyKey: `connection.requested:${created.id}:${senderId}`,
      recipientId: senderId,
      actorId: senderId,
      type: "CONNECTION_REQUESTED",
      sourceType: "CONNECTION_REQUEST",
      sourceId: created.id,
      payload: { requestId: created.id },
    });
    await createNotificationWithEvent(tx, {
      idempotencyKey: `connection.requested:${created.id}:${input.receiverId}`,
      recipientId: input.receiverId,
      actorId: senderId,
      type: "CONNECTION_REQUESTED",
      sourceType: "CONNECTION_REQUEST",
      sourceId: created.id,
      payload: { requestId: created.id },
      notification: {
        type: "CONNECTION_REQUEST",
        title: "New connection request",
        body: reason,
        actionUrl: `/connections?request=${created.id}`,
        metadata: { requestId: created.id },
      },
    });
    await tx.auditLog.create({ data: { actorId: senderId, targetUserId: input.receiverId, action: "CONNECTION_REQUEST_CREATED", entityType: "ConnectionRequest", entityId: created.id } });
    return { kind: "ok" as const, request: created, created: true };
    },
  });
  if (result.kind === "blocked") throw conflict(result.reason);
  return result.request;
}

export async function listConnections(userId: string) {
  const restrictions = await activeRestrictionSet(["CONNECTION_REQUEST", "CONVERSATION", ...identityModerationSubjects]);
  const [connections, incoming, outgoing] = await Promise.all([
    prisma.connection.findMany({
      where: { status: "ACTIVE", OR: [{ userAId: userId, userB: publicActorWhere(userId) }, { userBId: userId, userA: publicActorWhere(userId) }] },
      select: connectionProjectionSelect(userId),
      orderBy: { connectedAt: "desc" },
    }),
    prisma.connectionRequest.findMany({
      where: { id: { notIn: [...restrictions.ids("CONNECTION_REQUEST")] }, receiverId: userId, status: "PENDING", sender: publicActorWhere(userId) },
      select: { id: true, relationshipType: true, reason: true, commonGround: true, message: true, createdAt: true, sender: { select: connectionIdentitySelect } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.connectionRequest.findMany({
      where: { id: { notIn: [...restrictions.ids("CONNECTION_REQUEST")] }, senderId: userId, status: "PENDING", receiver: publicActorWhere(userId) },
      select: { id: true, relationshipType: true, reason: true, commonGround: true, message: true, createdAt: true, receiver: { select: connectionIdentitySelect } },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  return {
    connections: connections
      .filter((connection) => !connection.conversation || !restrictions.has("CONVERSATION", connection.conversation.id))
      .map((connection) => projectConnectionForViewer(connection, userId, restrictions)),
    incoming: incoming.map((request) => ({
      id: request.id,
      relationshipType: request.relationshipType,
      reason: request.reason,
      commonGround: request.commonGround,
      message: request.message,
      createdAt: request.createdAt,
      sender: safeConnectionIdentity(request.sender, false, restrictions),
    })),
    outgoing: outgoing.map((request) => ({
      id: request.id,
      relationshipType: request.relationshipType,
      reason: request.reason,
      commonGround: request.commonGround,
      message: request.message,
      createdAt: request.createdAt,
      receiver: safeConnectionIdentity(request.receiver, false, restrictions),
    })),
  };
}

export async function acceptConnectionRequest(userId: string, requestId: string) {
  await assertModeratedSubjectVisible("CONNECTION_REQUEST", requestId);
  const request = await prisma.connectionRequest.findFirst({
    where: { id: requestId, receiverId: userId, status: { in: ["PENDING", "ACCEPTED"] } },
  });
  if (!request) throw notFound("Connection request");
  const [first, second, block] = await Promise.all([
    prisma.user.findFirst({ where: { id: request.senderId, ...publicActorWhere(request.receiverId) }, include: personContextInclude }),
    prisma.user.findFirst({ where: { id: request.receiverId, ...publicActorWhere(request.senderId) }, include: personContextInclude }),
    prisma.block.findFirst({ where: { OR: [{ blockerId: request.senderId, blockedId: request.receiverId }, { blockerId: request.receiverId, blockedId: request.senderId }] } }),
  ]);
  if (!first || !second) throw notFound("User");
  if (block) throw forbidden("This request can no longer be accepted");
  const firstContext = personContext(first);
  const secondContext = personContext(second);
  const fallbackIntroduction = "You both agreed to connect on Kinlume. Introduce yourselves, compare your current goals, and choose one useful next step together.";
  let introduction = fallbackIntroduction;
  if (request.status === "PENDING") {
    try {
      const intro = await draftIntroduction(firstContext, secondContext, request.reason, userId);
      const draft = sanitizePlainText(`${intro.greeting} ${intro.introduction}`, 2_000);
      if (draft) {
        const evaluation = await evaluateContent({ actorId: userId, surface: "CONNECTION_INTRODUCTION", content: draft, sourceId: request.id });
        if (evaluation.decision === "ALLOW") introduction = draft;
      }
    } catch {
      // A provider outage must not prevent the two people from connecting.
      logger.warn("Connection introduction used the local fallback");
    }
  }
  // Resolve the exact pair-owned match IDs before entering the Serializable
  // lifecycle transaction. Keeping an open pair predicate inside that
  // transaction creates relation-level predicate contention on small tables;
  // the mutation below still locks and conditionally updates these exact IDs.
  const pairMatchIds = (await prisma.match.findMany({
    where: {
      status: { in: ["GENERATED", "SHOWN", "VIEWED", "SAVED"] },
      OR: [
        { userId: request.senderId, candidateId: request.receiverId },
        { userId: request.receiverId, candidateId: request.senderId },
      ],
    },
    select: { id: true },
    orderBy: { id: "asc" },
  })).map(({ id }) => id);
  const [userAId, userBId] = [request.senderId, request.receiverId].sort() as [string, string];

  const result = await serializableTransaction(async (tx) => {
    await lockPair(tx, userAId, userBId);
    const [currentFirst, currentSecond] = await requireEligiblePair(tx, request.senderId, request.receiverId);
    const anonymousBypassConflict = await assertAnonymousBypassAvailable(tx, request.senderId, request.receiverId);
    if (anonymousBypassConflict) return { kind: "blocked" as const, reason: anonymousBypassConflict };
    const current = await tx.connectionRequest.findFirst({ where: { id: request.id, receiverId: userId } });
    if (current?.status === "ACCEPTED") {
      const acceptedConnection = await tx.connection.findFirst({ where: { requestId: current.id, status: "ACTIVE" }, select: connectionProjectionSelect(userId) });
      if (!acceptedConnection) throw conflict("This connection is no longer active. A new request needs to be accepted.");
      return { kind: "ok" as const, connection: projectConnectionForViewer(acceptedConnection, userId, await activeRestrictionSet(identityModerationSubjects, tx)), created: false };
    }
    if (current?.status !== "PENDING") throw conflict("This connection request has already been handled");
    const previous = await tx.connection.findFirst({ where: pairWhere(userAId, userBId), include: connectionMutationInclude });
    if (previous?.status === "ACTIVE") throw conflict("You are already connected");
    const activeRevealedLegacy = await tx.conversation.findMany({
      where: {
        kind: "ANONYMOUS",
        status: "ACTIVE",
        identityRevealedAt: { not: null },
        anonymousIntroduction: { is: null },
        OR: [{ anonymousExpiresAt: null }, { anonymousExpiresAt: { gt: new Date() } }],
        AND: [
          { participants: { some: { userId: userAId } } },
          { participants: { some: { userId: userBId } } },
        ],
      },
      include: { participants: true },
      orderBy: { id: "asc" },
    });
    for (const conversation of activeRevealedLegacy) {
      const participantIds = [...new Set(conversation.participants.map(({ userId: participantId }) => participantId))];
      if (conversation.participants.length !== 2 || participantIds.length !== 2 || conversation.participants.some(({ status }) => status !== "ACTIVE") || !participantIds.includes(userAId) || !participantIds.includes(userBId)) {
        throw conflict("An existing anonymous conversation has ambiguous participants");
      }
    }
    if (activeRevealedLegacy.length > 1) throw conflict("Multiple active anonymous conversations require support review");
    const legacyConversation = activeRevealedLegacy[0] ?? null;
    if (legacyConversation?.connectionId && legacyConversation.connectionId !== previous?.id) throw conflict("The anonymous conversation belongs to another relationship");
    // If a member changed privacy while the provider was drafting, do not
    // persist the old projection in a newly visible introduction.
    const safeIntroduction = JSON.stringify(personContext(currentFirst)) === JSON.stringify(firstContext) && JSON.stringify(personContext(currentSecond)) === JSON.stringify(secondContext) ? introduction : fallbackIntroduction;
    const accepted = await tx.connectionRequest.updateMany({ where: { id: request.id, receiverId: userId, status: "PENDING" }, data: { status: "ACCEPTED", respondedAt: new Date() } });
    if (!accepted.count) throw conflict("This connection request has already been handled");
    if (previous?.conversation && previous.conversation.id !== legacyConversation?.id) {
      // Keep the historical conversation archived. Renewed consent starts a
      // fresh conversation without reviving blocked/left participant state.
      await tx.conversation.update({ where: { id: previous.conversation.id }, data: { status: "ARCHIVED", connectionId: null } });
    }
    let created = previous ? await tx.connection.update({
      where: { id: previous.id },
      data: {
        status: "ACTIVE", requestId: request.id, relationshipType: request.relationshipType,
        introduction: safeIntroduction, connectedAt: new Date(), endedAt: null,
        relationship: { upsert: { create: { userAId: previous.userAId, userBId: previous.userBId, relationshipType: request.relationshipType, introductionReason: request.reason }, update: { relationshipType: request.relationshipType, introductionReason: request.reason } } },
        ...(!legacyConversation ? { conversation: { create: { kind: "DIRECT" as const, participants: { create: [{ userId: userAId }, { userId: userBId }] } } } } : {}),
      },
      include: connectionMutationInclude,
    }) : await tx.connection.create({
      data: {
        userAId,
        userBId,
        requestId: request.id,
        relationshipType: request.relationshipType,
        introduction: safeIntroduction,
        relationship: { create: { userAId, userBId, relationshipType: request.relationshipType, introductionReason: request.reason } },
        ...(!legacyConversation ? { conversation: {
          create: {
            kind: "DIRECT" as const,
            participants: { create: [{ userId: userAId }, { userId: userBId }] },
          },
        } } : {}),
      },
      include: connectionMutationInclude,
    });
    if (legacyConversation) {
      await tx.conversation.update({ where: { id: legacyConversation.id }, data: { connectionId: created.id } });
      created = await tx.connection.findUniqueOrThrow({ where: { id: created.id }, include: connectionMutationInclude });
    }
    await tx.connectionRequest.updateMany({ where: { id: { not: request.id }, status: "PENDING", OR: [{ senderId: userAId, receiverId: userBId }, { senderId: userBId, receiverId: userAId }] }, data: { status: "CANCELLED", respondedAt: new Date() } });
    await appendEngagementEvent(tx, {
      idempotencyKey: `connection.accepted:${request.id}:${request.receiverId}`,
      recipientId: request.receiverId,
      actorId: request.receiverId,
      type: "CONNECTION_ACCEPTED",
      sourceType: "CONNECTION",
      sourceId: created.id,
      payload: { connectionId: created.id },
    });
    await createNotificationWithEvent(tx, {
      idempotencyKey: `connection.accepted:${request.id}:${request.senderId}`,
      recipientId: request.senderId,
      actorId: request.receiverId,
      type: "CONNECTION_ACCEPTED",
      sourceType: "CONNECTION",
      sourceId: created.id,
      payload: { connectionId: created.id },
      notification: {
        type: "CONNECTION_ACCEPTED",
        title: "Connection accepted",
        body: "Your Kinlume introduction is ready.",
        actionUrl: `/messages?conversation=${created.conversation?.id}`,
        metadata: { connectionId: created.id },
      },
    });
    await applyConnectionActivationEffects(tx, { connectionId: created.id, userAId, userBId, matchIds: pairMatchIds, source: "identified-request" });
    await tx.auditLog.create({ data: { actorId: userId, targetUserId: request.senderId, action: "CONNECTION_REQUEST_ACCEPTED", entityType: "Connection", entityId: created.id } });
    const projected = await tx.connection.findUniqueOrThrow({ where: { id: created.id }, select: connectionProjectionSelect(userId) });
    return { kind: "ok" as const, connection: projectConnectionForViewer(projected, userId, await activeRestrictionSet(identityModerationSubjects, tx)), created: true };
  });
  if (result.kind === "blocked") throw conflict(result.reason);
  return result.connection;
}

export async function declineConnectionRequest(userId: string, requestId: string) {
  const result = await prisma.connectionRequest.updateMany({ where: { id: requestId, receiverId: userId, status: "PENDING" }, data: { status: "DECLINED", respondedAt: new Date() } });
  if (!result.count && !(await prisma.connectionRequest.findFirst({ where: { id: requestId, receiverId: userId, status: "DECLINED" }, select: { id: true } }))) throw notFound("Connection request");
  return { declined: true };
}

export async function withdrawConnectionRequest(userId: string, requestId: string) {
  return serializableTransaction(async (tx) => {
    const request = await tx.connectionRequest.findFirst({ where: { id: requestId, senderId: userId } });
    if (!request) throw notFound("Connection request");
    // Share acceptance/blocking's lock order; a stale client must never cancel
    // an accepted request or create a connection after withdrawal succeeded.
    await lockPair(tx, request.senderId, request.receiverId);
    const changed = await tx.connectionRequest.updateMany({
      where: { id: requestId, senderId: userId, status: "PENDING" },
      data: { status: "CANCELLED", respondedAt: new Date() },
    });
    if (!changed.count) {
      const cancelled = await tx.connectionRequest.findFirst({ where: { id: requestId, senderId: userId, status: "CANCELLED" }, select: { id: true } });
      if (!cancelled) throw conflict("This connection request has already been handled");
      return { withdrawn: true };
    }
    await tx.auditLog.create({ data: {
      actorId: userId, targetUserId: request.receiverId, action: "CONNECTION_REQUEST_WITHDRAWN",
      entityType: "ConnectionRequest", entityId: requestId,
    } });
    return { withdrawn: true };
  });
}

export async function submitConnectionFeedback(userId: string, connectionId: string, input: { rating: "EXTREMELY_USEFUL" | "USEFUL" | "NEUTRAL" | "NOT_USEFUL" | "BAD_MATCH"; reason?: string }) {
  const positive = ["EXTREMELY_USEFUL", "USEFUL"].includes(input.rating);
  const negative = ["NOT_USEFUL", "BAD_MATCH"].includes(input.rating);
  return serializableTransaction(async (tx) => {
    const connection = await tx.connection.findFirst({ where: { id: connectionId, OR: [{ userAId: userId }, { userBId: userId }] }, include: { relationship: true } });
    if (!connection) throw notFound("Connection");
    await lockPair(tx, connection.userAId, connection.userBId);
    // Feedback remains available after ending a connection, including a bad
    // experience. It must never require the other member's agreement.
    const previous = await tx.connectionFeedback.findUnique({ where: { connectionId_userId: { connectionId, userId } } });
    const reason = input.reason === undefined ? previous?.reason ?? null : sanitizePlainText(input.reason, 1_000) || null;
    if (previous?.rating === input.rating && previous.reason === reason) return { rating: previous.rating, reason: previous.reason };
    const previousPositive = previous ? ["EXTREMELY_USEFUL", "USEFUL"].includes(previous.rating) : false;
    const previousNegative = previous ? ["NOT_USEFUL", "BAD_MATCH"].includes(previous.rating) : false;
    const feedback = await tx.connectionFeedback.upsert({
      where: { connectionId_userId: { connectionId, userId } },
      create: { connectionId, userId, rating: input.rating, reason },
      update: { rating: input.rating, reason },
      select: { id: true, rating: true, reason: true },
    });
    const positiveDelta = Number(positive) - Number(previousPositive);
    const negativeDelta = Number(negative) - Number(previousNegative);
    if (connection.relationship && (positiveDelta || negativeDelta)) {
      await tx.relationship.update({ where: { connectionId }, data: { ...(positiveDelta ? { positiveFeedback: { increment: positiveDelta } } : {}), ...(negativeDelta ? { negativeFeedback: { increment: negativeDelta } } : {}) } });
    }
    await tx.analyticsEvent.create({ data: { userId, type: "CONVERSATION_RATED", metadata: { source: "connection-feedback-v2", feedbackId: feedback.id, connectionId, candidateId: connection.userAId === userId ? connection.userBId : connection.userAId, relationshipType: connection.relationshipType, rating: input.rating, previousRating: previous?.rating ?? null } } });
    return { rating: feedback.rating, reason: feedback.reason };
  });
}

async function requireConnectionParticipant(userId: string, connectionId: string, tx: Prisma.TransactionClient = prisma) {
  const connection = await tx.connection.findFirst({
    where: { id: connectionId, status: "ACTIVE", OR: [{ userAId: userId }, { userBId: userId }] },
    include: { conversation: { include: { participants: { where: { status: "ACTIVE" }, select: { userId: true } } } } },
  });
  if (!connection?.conversation || connection.conversation.status !== "ACTIVE" || ![connection.userAId, connection.userBId].every((id) => connection.conversation!.participants.some(({ userId: participantId }) => participantId === id))) throw notFound("Connection");
  await requireEligiblePair(tx, connection.userAId, connection.userBId);
  return { ...connection, conversation: connection.conversation };
}

export async function updateIntroductionDraft(userId: string, connectionId: string, introduction: string) {
  const connection = await requireConnectionParticipant(userId, connectionId);
  const clean = sanitizePlainText(introduction, 2_000);
  if (clean.length < 10) throw badRequest("Introduction must contain at least 10 characters");
  return executeModeratedMutation({
    database: { $transaction: serializableTransaction },
    evaluate: () => evaluateContent({ actorId: userId, surface: "CONNECTION_INTRODUCTION", content: clean, sourceId: connection.conversation.id }),
    subject: { type: "CONVERSATION", id: connection.conversation.id },
    evidence: { content: clean },
    authorize: async (tx) => {
      await lockPair(tx, connection.userAId, connection.userBId);
      await requireConnectionParticipant(userId, connectionId, tx);
    },
    publish: async (tx) => {
      const current = await requireConnectionParticipant(userId, connectionId, tx);
      if (current.conversation.id !== connection.conversation.id) throw conflict("This connection has changed. Reload before editing the introduction.");
      if (await tx.message.count({ where: { conversationId: current.conversation.id, type: "INTRODUCTION" } })) throw conflict("The introduction has already been sent");
      await tx.connection.update({ where: { id: connectionId }, data: { introduction: clean } });
      return { introduction: clean, sent: false };
    },
  });
}

export async function sendIntroduction(userId: string, connectionId: string, introduction: string) {
  const connection = await requireConnectionParticipant(userId, connectionId);
  const clean = sanitizePlainText(introduction, 2_000);
  if (clean.length < 10) throw badRequest("Introduction must contain at least 10 characters");
  const recipientId = connection.userAId === userId ? connection.userBId : connection.userAId;
  const messageId = randomUUID();
  return executeModeratedMutation({
    database: { $transaction: serializableTransaction },
    evaluate: () => evaluateContent({ actorId: userId, surface: "CONNECTION_INTRODUCTION", content: clean, sourceId: messageId }),
    subject: { type: "MESSAGE", id: messageId },
    evidence: { content: clean },
    authorize: async (tx) => {
      await lockPair(tx, connection.userAId, connection.userBId);
      await requireConnectionParticipant(userId, connectionId, tx);
    },
    publish: async (tx) => {
    const current = await requireConnectionParticipant(userId, connectionId, tx);
    if (current.conversation.id !== connection.conversation.id) throw conflict("This connection has changed. Reload before sending the introduction.");
    const existing = await tx.message.findFirst({ where: { conversationId: current.conversation.id, type: "INTRODUCTION" }, select: { id: true } });
    if (existing) throw conflict("The introduction has already been sent");
    await tx.connection.update({ where: { id: connectionId }, data: { introduction: clean } });
    const message = await tx.message.create({ data: { id: messageId, conversationId: current.conversation.id, senderId: userId, type: "INTRODUCTION", body: clean, sanitizedBody: clean } });
    await tx.conversation.update({ where: { id: current.conversation.id }, data: { lastMessageAt: message.createdAt } });
    const muted = await tx.conversationMute.count({ where: { conversationId: current.conversation.id, userId: recipientId, OR: [{ mutedUntil: null }, { mutedUntil: { gt: new Date() } }] } });
    await appendEngagementEvent(tx, {
      idempotencyKey: `message.created:${message.id}:${userId}`,
      recipientId: userId,
      actorId: userId,
      type: "MESSAGE_CREATED",
      sourceType: "MESSAGE",
      sourceId: message.id,
      payload: { conversationId: current.conversation.id, messageId: message.id },
    });
    const recipientEvent = {
      idempotencyKey: `message.created:${message.id}:${recipientId}`,
      recipientId,
      actorId: userId,
      type: "MESSAGE_CREATED" as const,
      sourceType: "MESSAGE" as const,
      sourceId: message.id,
      payload: { conversationId: current.conversation.id, messageId: message.id },
    };
    if (muted) await appendEngagementEvent(tx, recipientEvent);
    else await createNotificationWithEvent(tx, {
      ...recipientEvent,
      notification: {
        type: "MESSAGE",
        title: "Your Kinlume introduction",
        body: clean.slice(0, 140),
        actionUrl: `/messages?conversation=${current.conversation.id}`,
        metadata: { conversationId: current.conversation.id, messageId: message.id },
      },
    });
      return message;
    },
  });
}
