import { Prisma, Visibility } from "@prisma/client";
import { conversationHistoryWhere, isMessageInHistory } from "./conversation-history";
import { persistMessageReceipts, projectMessageReceipt } from "./message-receipt-service";
import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { badRequest, conflict, forbidden, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { lockAnonymousConversationState, requireAnonymousPairSafety } from "./anonymous-introduction-service";
import { containsPreRevealContactInfo, projectAnonymousMessage, projectAnonymousParticipant, projectRevealedAnonymousIdentity } from "./anonymous-introduction-policy";
import { pairConnectionWhere, pairRequestWhere, serializablePairTransaction, stablePair } from "./pair-lifecycle";
import { applyConnectionActivationEffects } from "./connection-activation";
import { conversationDeleteSchema, conversationInboxSchema, isAllowedReactionEmoji, type ConversationInboxInput } from "@/lib/validation/messaging";
import {
  appendEngagementEvents,
  createNotificationsWithEvents,
  type EngagementEventType,
} from "./engagement-outbox";
import {
  lockConversationForPrivateMedia,
  projectMessageAttachments,
  sanitizeAttachmentAltText,
  type AttachmentProjectionInput,
  type MessageAttachmentDto,
} from "./private-media-service";
import { evaluateContent } from "./moderation-policy";
import { executeModeratedMutation } from "./moderated-mutation-service";
import {
  activeRestrictionSet,
  assertModeratedSubjectVisible,
  assertConversationModerationVisible,
  conversationModerationSubjects,
  identityModerationSubjects,
  isConversationModerated,
  projectModeratedIdentity,
  type ActiveRestrictionSet,
} from "./moderation-projection-service";

const attachmentProjectionInclude = {
  include: { storageObject: true },
  orderBy: { position: "asc" as const },
} as const;
const replyVisibilitySelect = { select: { createdAt: true, deletedAt: true } } as const;
import { setTypingSignal } from "./typing-signal-service";

async function serializableTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retryable || attempt === 2) throw error;
    }
  }
  throw new Error("Serializable transaction retry exhausted");
}

const identitySelect = Prisma.validator<Prisma.UserSelect>()({
  id: true,
  profile: true,
  preference: true,
  profilePrivacy: true,
});

type IdentityUser = Prisma.UserGetPayload<{ select: typeof identitySelect }>;

function safeIdentity(user: IdentityUser, connectionContext: boolean) {
  const privacy = new Map(user.profilePrivacy.map((rule) => [rule.field, rule.visibility]));
  const allowed = (field: string) => {
    const visibility = privacy.get(field) ?? user.preference?.defaultProfileVisibility ?? Visibility.PUBLIC;
    return visibility === Visibility.PUBLIC || (connectionContext && visibility === Visibility.CONNECTIONS_ONLY);
  };
  return {
    id: user.id,
    profile: {
      firstName: allowed("name") ? user.profile?.firstName ?? null : null,
      lastName: allowed("name") ? user.profile?.lastName ?? null : null,
      headline: allowed("headline") ? user.profile?.headline ?? null : null,
      avatarUrl: allowed("avatarUrl") ? user.profile?.avatarUrl ?? null : null,
    },
  };
}

type ParticipantWithIdentity = Prisma.ConversationParticipantGetPayload<{ include: { user: { select: typeof identitySelect } } }>;

function projectParticipant(
  participant: ParticipantWithIdentity,
  viewerId: string,
  conversation: { kind: string; identityRevealedAt: Date | null; connectionId: string | null },
  restrictions: ActiveRestrictionSet,
) {
  const identityUser = projectModeratedIdentity(participant.user, restrictions);
  if (conversation.kind === "ANONYMOUS") {
    const identity = conversation.identityRevealedAt
      ? projectRevealedAnonymousIdentity(identityUser, Boolean(conversation.connectionId))
      : null;
    return projectAnonymousParticipant(participant, viewerId, Boolean(conversation.identityRevealedAt), identity);
  }
  return {
    isViewer: participant.userId === viewerId,
    id: participant.id,
    status: participant.status,
    anonymousLabel: participant.anonymousLabel,
    revealConsentAt: participant.userId === viewerId || conversation.identityRevealedAt ? participant.revealConsentAt : null,
    joinedAt: participant.joinedAt,
    user: safeIdentity(identityUser, Boolean(conversation.connectionId)),
  };
}

async function requireParticipant(userId: string, conversationId: string, tx: Prisma.TransactionClient = prisma) {
  const participant = await tx.conversationParticipant.findFirst({
    where: { userId, conversationId, status: "ACTIVE" },
    include: { conversation: true },
  });
  if (!participant || participant.conversation.status !== "ACTIVE") throw notFound("Conversation");
  await assertConversationModerationVisible(participant.conversation, tx);
  if (participant.conversation.kind === "ANONYMOUS" && participant.conversation.anonymousExpiresAt && participant.conversation.anonymousExpiresAt <= new Date()) {
    throw forbidden("This anonymous conversation has ended");
  }
  return participant;
}

async function requireReadableParticipant(userId: string, conversationId: string, tx: Prisma.TransactionClient = prisma) {
  const participant = await tx.conversationParticipant.findFirst({
    where: { userId, conversationId },
    include: { conversation: true },
  });
  if (!participant) throw notFound("Conversation");
  await assertConversationModerationVisible(participant.conversation, tx);
  if (participant.conversation.kind !== "ANONYMOUS" && (participant.status !== "ACTIVE" || participant.conversation.status !== "ACTIVE")) throw notFound("Conversation");
  return participant;
}

async function requireMessageHistoryVisible(userId: string, conversationId: string, messageId: string, tx: Prisma.TransactionClient = prisma) {
  const participant = await requireReadableParticipant(userId, conversationId, tx);
  if (participant.historyClearedAt && !await tx.message.findFirst({
    where: { id: messageId, conversationId, ...conversationHistoryWhere(participant.historyClearedAt) },
    select: { id: true },
  })) throw notFound("Message");
  return participant;
}

export async function deleteConversationForViewer(userId: string, conversationId: string, clientMutationId: string) {
  if (!conversationDeleteSchema.safeParse({ clientMutationId }).success) throw badRequest("A valid chat deletion operation is required");
  const receiptId = `chat-delete:${createHash("sha256").update(JSON.stringify([userId, conversationId, clientMutationId])).digest("hex")}`;
  try {
    return await serializableTransaction(async (tx) => {
      const membership = await requireReadableParticipant(userId, conversationId, tx);
      if (await tx.auditLog.findUnique({ where: { id: receiptId }, select: { id: true } })) return { deleted: true };
      // Read the timeline within the serializable transaction so a concurrent send
      // is ordered against this deletion, rather than accidentally resurrecting it.
      const latest = await tx.message.findFirst({ where: { conversationId }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
      const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
      if (!clock) throw new Error("Database clock unavailable");
      const cutoff = new Date(Math.max(clock.now.getTime(), latest?.createdAt.getTime() ?? 0, membership.historyClearedAt?.getTime() ?? 0));
      await tx.conversationParticipant.update({
        where: { conversationId_userId: { conversationId, userId } },
        data: { historyClearedAt: cutoff, starredAt: null, archivedAt: null, markedUnreadAt: null, inboxFolder: "FOCUSED" },
      });
      await tx.notification.deleteMany({
        where: {
          userId, type: "MESSAGE", createdAt: { lte: cutoff },
          OR: [{ actionUrl: `/messages?conversation=${conversationId}` }, { metadata: { path: ["conversationId"], equals: conversationId } }],
        },
      });
      // The receipt contains no message content and makes network retries safe:
      // a replay must not clear messages that arrived after the first deletion.
      await tx.auditLog.create({ data: { id: receiptId, actorId: userId, action: "CONVERSATION_HISTORY_CLEARED", entityType: "Conversation", entityId: conversationId } });
      await appendEngagementEvents(tx, [{
        idempotencyKey: `conversation.history-cleared:${receiptId}`,
        recipientId: userId,
        actorId: null,
        type: "CONVERSATION_HISTORY_CLEARED",
        sourceType: "CONVERSATION",
        sourceId: conversationId,
        payload: {},
        occurredAt: cutoff,
      }]);
      return { deleted: true };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      await requireReadableParticipant(userId, conversationId);
      if (await prisma.auditLog.findUnique({ where: { id: receiptId }, select: { id: true } })) return { deleted: true };
    }
    throw error;
  }
}

function knownParticipantIdentityValues(conversation: Awaited<ReturnType<typeof lockAnonymousConversationState>>) {
  return conversation.participants.flatMap(({ user }) => [user.email, user.email.split("@")[0] ?? "", user.profile?.firstName ?? "", user.profile?.lastName ?? ""]);
}

function anonymousMutationConflict(conversation: Awaited<ReturnType<typeof lockAnonymousConversationState>>, userId: string): string | null {
  const viewer = conversation.participants.find(({ userId: participantId }) => participantId === userId);
  if (!viewer || viewer.status !== "ACTIVE" || conversation.status !== "ACTIVE" || conversation.participants.some(({ status }) => status !== "ACTIVE")) {
    return "This anonymous conversation has ended";
  }
  const introduction = conversation.anonymousIntroduction;
  if (!introduction) {
    if (!conversation.identityRevealedAt) return "This legacy anonymous conversation is read-only";
    return null;
  }
  if (!["ACCEPTED", "REVEALED"].includes(introduction.status)) return "This anonymous conversation is unavailable";
  return null;
}

function requireAnonymousMutationState(conversation: Awaited<ReturnType<typeof lockAnonymousConversationState>>, userId: string) {
  const reason = anonymousMutationConflict(conversation, userId);
  if (reason) throw conflict(reason);
  return conversation.participants.find(({ userId: participantId }) => participantId === userId)!;
}

function anonymousDurableKey(action: string, conversationId: string, operationId: string, recipientId: string): string {
  const digest = createHash("sha256").update(`${conversationId}\0${operationId}\0${recipientId}`).digest("hex");
  return `anonymous.${action}:${digest}`;
}

type MessageEngagementInput = {
  conversationId: string;
  messageId: string;
  actorId: string;
  recipientIds: readonly string[];
  notificationRecipientIds?: readonly string[];
  anonymousHidden: boolean;
  action: "created" | "updated" | "deleted" | "reaction";
  operationId?: string;
};

const messageEventTypes: Record<MessageEngagementInput["action"], EngagementEventType> = {
  created: "MESSAGE_CREATED",
  updated: "MESSAGE_UPDATED",
  deleted: "MESSAGE_DELETED",
  reaction: "MESSAGE_REACTION_CHANGED",
};

const anonymousMessageEventTypes: Record<MessageEngagementInput["action"], EngagementEventType> = {
  created: "ANONYMOUS_MESSAGE_CREATED",
  updated: "ANONYMOUS_MESSAGE_UPDATED",
  deleted: "ANONYMOUS_MESSAGE_DELETED",
  reaction: "ANONYMOUS_MESSAGE_REACTION_CHANGED",
};

async function recordMessageEngagement(tx: Prisma.TransactionClient, input: MessageEngagementInput): Promise<void> {
  const recipients = [...new Set(input.recipientIds)].sort();
  const notified = new Set(input.notificationRecipientIds ?? []);
  const eventType = input.anonymousHidden ? anonymousMessageEventTypes[input.action] : messageEventTypes[input.action];
  const sourceType = input.anonymousHidden ? "CONVERSATION" as const : "MESSAGE" as const;
  const sourceId = input.anonymousHidden ? input.conversationId : input.messageId;
  const payload = input.anonymousHidden ? {} : { conversationId: input.conversationId, messageId: input.messageId };
  const operationId = input.operationId ?? input.messageId;
  const base = recipients.map((recipientId) => ({
    idempotencyKey: input.anonymousHidden
      ? anonymousDurableKey(`message.${input.action}`, input.conversationId, operationId, recipientId)
      : `message.${input.action}:${input.conversationId}:${input.actorId}:${operationId}:${recipientId}`,
    recipientId,
    actorId: input.anonymousHidden ? null : input.actorId,
    type: eventType,
    sourceType,
    sourceId,
    payload,
  }));
  await appendEngagementEvents(tx, base.filter(({ recipientId }) => !notified.has(recipientId)));
  await createNotificationsWithEvents(tx, base.filter(({ recipientId }) => notified.has(recipientId)).map((event) => ({
    ...event,
    notification: {
      type: "MESSAGE" as const,
      title: input.anonymousHidden ? "New anonymous message" : "New message",
      body: "Open the conversation to read it.",
      actionUrl: `/messages?conversation=${input.conversationId}`,
      metadata: payload,
    },
  })));
}

async function recordAnonymousLifecycleEngagement(
  tx: Prisma.TransactionClient,
  conversation: Awaited<ReturnType<typeof lockAnonymousConversationState>>,
  action: "reveal-consent" | "ended",
  operationId: string,
): Promise<void> {
  const recipientIds = conversation.participants.map(({ userId: participantId }) => participantId);
  await appendEngagementEvents(tx, recipientIds.map((recipientId) => ({
    idempotencyKey: anonymousDurableKey(`introduction.${action}`, conversation.id, operationId, recipientId),
    recipientId,
    actorId: null,
    type: conversation.anonymousIntroduction ? "ANONYMOUS_INTRODUCTION_UPDATED" as const : "ANONYMOUS_CONVERSATION_UPDATED" as const,
    sourceType: conversation.anonymousIntroduction ? "ANONYMOUS_INTRODUCTION" as const : "CONVERSATION" as const,
    sourceId: conversation.anonymousIntroduction?.id ?? conversation.id,
    payload: conversation.anonymousIntroduction
      ? { anonymousIntroductionId: conversation.anonymousIntroduction.id, conversationId: conversation.id }
      : { conversationId: conversation.id },
  })));
}

function conversationMuteState(mute?: { mutedUntil: Date | null }) {
  const muted = Boolean(mute && (!mute.mutedUntil || mute.mutedUntil > new Date()));
  return { muted, mutedUntil: muted ? mute?.mutedUntil ?? null : null };
}

type InboxMembership = {
  starredAt?: Date | null;
  archivedAt?: Date | null;
  inboxFolder?: "FOCUSED" | "OTHER";
  markedUnreadAt?: Date | null;
};

function conversationInboxState(membership: InboxMembership) {
  return {
    starred: Boolean(membership.starredAt),
    archived: Boolean(membership.archivedAt),
    folder: membership.inboxFolder ?? "FOCUSED",
    markedUnread: Boolean(membership.markedUnreadAt),
  };
}

export async function updateConversationInbox(userId: string, conversationId: string, input: ConversationInboxInput) {
  const parsed = conversationInboxSchema.safeParse(input);
  if (!parsed.success) throw badRequest("Choose valid inbox settings to update");
  return serializableTransaction(async (tx) => {
    const membership = await requireReadableParticipant(userId, conversationId, tx);
    const now = new Date();
    const data: Prisma.ConversationParticipantUpdateInput = {};
    if (parsed.data.starred !== undefined) data.starredAt = parsed.data.starred ? membership.starredAt ?? now : null;
    if (parsed.data.archived !== undefined) data.archivedAt = parsed.data.archived ? membership.archivedAt ?? now : null;
    if (parsed.data.folder !== undefined) data.inboxFolder = parsed.data.folder;
    // This is a private reminder. Never rewind lastReadAt or retract an already
    // acknowledged message when the member marks a conversation unread.
    if (parsed.data.markedUnread !== undefined) data.markedUnreadAt = parsed.data.markedUnread ? membership.markedUnreadAt ?? now : null;
    const updated = await tx.conversationParticipant.update({
      where: { conversationId_userId: { conversationId, userId } },
      data,
    });
    return conversationInboxState(updated);
  });
}

function visibleMessageAttachments<T extends AttachmentProjectionInput>(
  attachments: readonly T[],
  restrictions?: ActiveRestrictionSet,
): T[] {
  if (!restrictions) return [...attachments];
  return attachments.filter(({ storageObject }) => !storageObject || !restrictions.has("STORAGE_OBJECT", storageObject.id));
}

function projectVisibleReply<T extends { replyToId?: string | null; replyTo?: { createdAt: Date; deletedAt: Date | null } | null }>(message: T, historyClearedAt?: Date | null) {
  const { replyTo, ...record } = message;
  return { ...record, ...(historyClearedAt && record.replyToId && (!replyTo || replyTo.deletedAt || !isMessageInHistory(replyTo.createdAt, historyClearedAt)) ? { replyToId: null } : {}) };
}

export async function listConversations(userId: string) {
  const restrictions = await activeRestrictionSet(["MESSAGE", ...conversationModerationSubjects, ...identityModerationSubjects]);
  const restrictedConversationIds = [...restrictions.ids("CONVERSATION")];
  const restrictedMessageIds = [...restrictions.ids("MESSAGE")];
  const memberships = await prisma.conversationParticipant.findMany({
    where: {
      userId,
      ...(restrictedConversationIds.length ? { conversationId: { notIn: restrictedConversationIds } } : {}),
      OR: [
        { status: "ACTIVE", conversation: { status: "ACTIVE", kind: { not: "ANONYMOUS" } } },
        { conversation: { kind: "ANONYMOUS" } },
      ],
    },
    include: {
      conversation: {
        include: {
          participants: { include: { user: { select: identitySelect } } },
          messages: {
            where: { deletedAt: null, ...(restrictedMessageIds.length ? { id: { notIn: restrictedMessageIds } } : {}) },
            include: { reactions: true, attachments: attachmentProjectionInclude, replyTo: replyVisibilitySelect },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 1,
          },
          mutes: { where: { userId }, select: { mutedUntil: true } },
        },
      },
    },
    orderBy: { conversation: { lastMessageAt: "desc" } },
  });
  const visibleMemberships = memberships.filter(({ conversation, historyClearedAt }) => !isConversationModerated(conversation, restrictions)
    && (!historyClearedAt || (conversation.messages[0] && isMessageInHistory(conversation.messages[0].createdAt, historyClearedAt))));
  return Promise.all(visibleMemberships.map(async ({ conversation: { mutes, ...rawConversation }, lastReadAt, ...membership }) => {
    const conversation = rawConversation.kind === "ANONYMOUS"
      ? await serializablePairTransaction((tx) => lockAnonymousConversationState(tx, userId, rawConversation.id))
      : rawConversation;
    const projectedParticipants = conversation.participants.map((item) => projectParticipant(item, userId, conversation, restrictions));
    const candidateLastMessage = "messages" in conversation ? conversation.messages[0] : rawConversation.messages[0];
    const rawLastMessage = candidateLastMessage && isMessageInHistory(candidateLastMessage.createdAt, membership.historyClearedAt) ? projectVisibleReply(candidateLastMessage, membership.historyClearedAt) : null;
    const lastSender = rawLastMessage ? conversation.participants.find(({ userId: senderId }) => senderId === rawLastMessage.senderId) : null;
    const lastMessage = rawLastMessage ? (conversation.kind === "ANONYMOUS"
      ? projectAnonymousPrivateMessage(rawLastMessage, userId, Boolean(conversation.identityRevealedAt), restrictions)
      : projectDirectMessage({ ...rawLastMessage, sender: lastSender ? projectParticipant(lastSender, userId, conversation, restrictions).user : null }, restrictions)) : null;
    const visibleLastMessageAt = rawLastMessage?.createdAt ?? null;
    if (conversation.kind === "ANONYMOUS") return {
      id: conversation.id,
      kind: conversation.kind,
      status: conversation.status,
      title: conversation.title,
      anonymousExpiresAt: conversation.anonymousExpiresAt,
      identityRevealedAt: conversation.identityRevealedAt,
      lastMessageAt: visibleLastMessageAt,
      createdAt: conversation.createdAt,
      participants: projectedParticipants,
      lastMessage,
      ...conversationMuteState(mutes[0]),
      inbox: conversationInboxState(membership),
      lastReadAt,
      unread: Boolean(membership.markedUnreadAt) || (visibleLastMessageAt ? !lastReadAt || visibleLastMessageAt > lastReadAt : false),
    };
    return {
      ...conversation,
      ...conversationMuteState(mutes[0]),
      inbox: conversationInboxState(membership),
      participants: projectedParticipants,
      lastMessage,
      lastMessageAt: visibleLastMessageAt,
      messages: undefined,
      lastReadAt,
      unread: Boolean(membership.markedUnreadAt) || (visibleLastMessageAt ? !lastReadAt || visibleLastMessageAt > lastReadAt : false),
    };
  }));
}

export async function getConversation(userId: string, conversationId: string) {
  await assertModeratedSubjectVisible("CONVERSATION", conversationId);
  const restrictions = await activeRestrictionSet(identityModerationSubjects);
  const membership = await requireReadableParticipant(userId, conversationId);
  if (membership.conversation.kind === "ANONYMOUS") {
    const conversation = await serializablePairTransaction((tx) => lockAnonymousConversationState(tx, userId, conversationId));
    const own = conversation.participants.find(({ userId: participantId }) => participantId === userId);
    const mute = await prisma.conversationMute.findUnique({ where: { conversationId_userId: { conversationId, userId } }, select: { mutedUntil: true } });
    return {
      id: conversation.id,
      kind: conversation.kind,
      status: conversation.status,
      title: conversation.title,
      anonymousExpiresAt: conversation.anonymousExpiresAt,
      identityRevealedAt: conversation.identityRevealedAt,
      lastMessageAt: conversation.lastMessageAt && isMessageInHistory(conversation.lastMessageAt, membership.historyClearedAt) ? conversation.lastMessageAt : null,
      createdAt: conversation.createdAt,
      participants: conversation.participants.map((item) => projectParticipant(item, userId, conversation, restrictions)),
      ...conversationMuteState(mute ?? undefined),
      inbox: conversationInboxState(own ?? membership),
      lastReadAt: own?.lastReadAt ?? null,
      unread: Boolean((own ?? membership).markedUnreadAt) || (conversation.lastMessageAt && isMessageInHistory(conversation.lastMessageAt, membership.historyClearedAt) ? !own?.lastReadAt || conversation.lastMessageAt > own.lastReadAt : false),
    };
  }
  await requireParticipant(userId, conversationId);
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: {
      participants: { where: { status: "ACTIVE" }, include: { user: { select: identitySelect } } },
      connection: { select: { id: true, relationshipType: true, introduction: true } },
      mutes: { where: { userId }, select: { mutedUntil: true } },
    },
  });
  if (!conversation) throw notFound("Conversation");
  const { mutes, ...record } = conversation;
  return { ...record, lastMessageAt: record.lastMessageAt && isMessageInHistory(record.lastMessageAt, membership.historyClearedAt) ? record.lastMessageAt : null, ...conversationMuteState(mutes[0]), inbox: conversationInboxState(membership), participants: record.participants.map((item) => projectParticipant(item, userId, record, restrictions)) };
}

export async function listMessages(userId: string, conversationId: string, limit: number, cursor?: string, query?: string) {
  await assertModeratedSubjectVisible("CONVERSATION", conversationId);
  const restrictions = await activeRestrictionSet(["MESSAGE", ...identityModerationSubjects]);
  if (cursor && restrictions.has("MESSAGE", cursor)) throw notFound("Message cursor");
  const restrictedMessageIds = [...restrictions.ids("MESSAGE")];
  const readable = await requireReadableParticipant(userId, conversationId);
  const anonymousState = readable.conversation.kind === "ANONYMOUS"
    ? await serializablePairTransaction((tx) => lockAnonymousConversationState(tx, userId, conversationId))
    : null;
  const [cursorMessage, participants] = await Promise.all([
    // Soft-deleted anchors retain their position, so a deletion at the page
    // boundary must not make older, still-visible history unreachable.
    cursor ? prisma.message.findFirst({ where: { id: cursor, conversationId, ...conversationHistoryWhere(readable.historyClearedAt) }, select: { id: true, createdAt: true } }) : Promise.resolve(null),
    prisma.conversationParticipant.findMany({ where: { conversationId }, include: { user: { select: identitySelect } } }),
  ]);
  if (cursor && !cursorMessage) throw notFound("Message cursor");
  const messages = await prisma.message.findMany({
    where: {
      conversationId,
      deletedAt: null,
      ...conversationHistoryWhere(readable.historyClearedAt),
      ...(restrictedMessageIds.length ? { id: { notIn: restrictedMessageIds } } : {}),
      ...(query ? { sanitizedBody: { contains: query, mode: "insensitive" as const } } : {}),
      ...(cursorMessage ? { OR: [
        { createdAt: { lt: cursorMessage.createdAt } },
        { createdAt: cursorMessage.createdAt, id: { lt: cursorMessage.id } },
      ] } : {}),
    },
    include: { reactions: true, attachments: attachmentProjectionInclude, replyTo: replyVisibilitySelect },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });
  // Recheck after the database read: a delete completed while this page was
  // loading must not repopulate the client with a stale history snapshot.
  const currentMembership = await requireReadableParticipant(userId, conversationId);
  const currentCutoff = currentMembership.historyClearedAt && (!readable.historyClearedAt || currentMembership.historyClearedAt > readable.historyClearedAt)
    ? currentMembership.historyClearedAt : readable.historyClearedAt;
  if (cursorMessage && !isMessageInHistory(cursorMessage.createdAt, currentCutoff)) throw notFound("Message cursor");
  const visibleMessages = messages.filter(({ createdAt }) => isMessageInHistory(createdAt, currentCutoff));
  // Anchor on the last returned row. Strict keyset comparisons keep the next
  // surviving message even when the anchor was deleted or edited out of a search.
  const nextCursor = visibleMessages.length > limit ? visibleMessages[limit - 1]?.id : null;
  const participantByUser = new Map(participants.map((item) => [item.userId, item]));
  const ownMessageIds = visibleMessages.slice(0, limit).filter(({ senderId }) => senderId === userId).map(({ id }) => id);
  const receiptRows = ownMessageIds.length ? await prisma.messageReceipt.findMany({ where: { messageId: { in: ownMessageIds } }, select: { messageId: true, userId: true, deliveredAt: true, readAt: true } }) : [];
  const identityHidden = Boolean(anonymousState && !anonymousState.identityRevealedAt);
  const projected = visibleMessages.slice(0, limit).reverse().map((rawMessage) => {
    const message = projectVisibleReply(rawMessage, currentCutoff);
    const sender = participantByUser.get(message.senderId);
    const receipt = projectMessageReceipt(message, userId, participants, receiptRows, identityHidden);
    if (anonymousState) return { ...projectAnonymousPrivateMessage(message, userId, Boolean(anonymousState.identityRevealedAt), restrictions), ...receipt };
    return projectDirectMessage({
      ...message,
      ...receipt,
      sender: sender ? projectParticipant(sender, userId, readable.conversation, restrictions).user : null,
      mine: message.senderId === userId,
      reactions: message.reactions,
    }, restrictions);
  });
  return { messages: projected, nextCursor, ...(currentCutoff ? { historyClearedAt: currentCutoff } : {}) };
}

type MessageAttachmentInput = { id: string; altText: string };
type SendMessageInput = { body: string; replyToId?: string; clientMutationId: string; attachments?: MessageAttachmentInput[] };

async function messageTimeAfterHistoryDeletion(tx: Prisma.TransactionClient, conversationId: string): Promise<Date | undefined> {
  const participants = await tx.conversationParticipant.findMany({ where: { conversationId }, select: { historyClearedAt: true } });
  const cutoff = participants.reduce((latest, participant) => Math.max(latest, participant.historyClearedAt?.getTime() ?? 0), 0);
  if (!cutoff) return undefined;
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  if (!clock) throw new Error("Database clock unavailable");
  // TIMESTAMP(3) rounds to milliseconds. A legitimate new send must be newer
  // than either viewer's cutoff, including a send in that same millisecond.
  return new Date(Math.max(clock.now.getTime(), cutoff + 1));
}

function isMessageMutationCollision(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

class ExactMessageReplay extends Error {
  constructor() {
    super("Exact message mutation replay");
    this.name = "ExactMessageReplay";
  }
}

function messageIdForMutation(conversationId: string, senderId: string, clientMutationId: string): string {
  return `msg_${createHash("sha256").update(`${conversationId}\0${senderId}\0${clientMutationId}`).digest("hex").slice(0, 40)}`;
}

function messageModerationText(body: string, attachments: readonly MessageAttachmentInput[]): string {
  return [body, ...attachments.map(({ altText }) => altText)].filter(Boolean).join("\n");
}

function sameMessageMutation(
  message: { creationInputDigest?: string | null },
  input: { body: string; replyToId?: string; attachments: readonly MessageAttachmentInput[] },
): boolean {
  return Boolean(message.creationInputDigest)
    && message.creationInputDigest === messageCreationInputDigest(input);
}

export function messageCreationInputDigest(input: { body: string; replyToId?: string; attachments: readonly MessageAttachmentInput[] }): string {
  return createHash("sha256")
    .update(JSON.stringify([input.body, input.replyToId ?? null, input.attachments.map(({ id, altText }) => [id, altText])]))
    .digest("hex");
}

function projectDirectMessage<T extends { creationInputDigest?: string | null; replyToId?: string | null; attachments: readonly AttachmentProjectionInput[] }>(
  message: T,
  restrictions?: ActiveRestrictionSet,
): Omit<T, "creationInputDigest" | "attachments"> & { attachments: MessageAttachmentDto[] } {
  const { creationInputDigest: _digest, attachments, ...projected } = message;
  void _digest;
  return {
    ...projected,
    ...(projected.replyToId && restrictions?.has("MESSAGE", projected.replyToId) ? { replyToId: null } : {}),
    attachments: projectMessageAttachments(visibleMessageAttachments(attachments, restrictions)),
  };
}

type AnonymousProjectableMessage = Parameters<typeof projectAnonymousMessage>[0];

function projectAnonymousPrivateMessage<T extends Omit<AnonymousProjectableMessage, "attachments"> & { attachments: readonly AttachmentProjectionInput[] }>(
  message: T,
  userId: string,
  revealed: boolean,
  restrictions?: ActiveRestrictionSet,
) {
  return projectAnonymousMessage({
    ...message,
    replyToId: message.replyToId && restrictions?.has("MESSAGE", message.replyToId) ? null : message.replyToId,
    attachments: projectMessageAttachments(visibleMessageAttachments(message.attachments, restrictions)),
  }, userId, revealed);
}

async function lockStagedMessageImages(
  tx: Prisma.TransactionClient,
  userId: string,
  conversationId: string,
  attachments: readonly MessageAttachmentInput[],
): Promise<{ attachedAt: Date; messageType: "TEXT" | "IMAGE" | "FILE" }> {
  const sortedIds = [...attachments.map(({ id }) => id)].sort();
  if (new Set(sortedIds).size !== sortedIds.length || sortedIds.length > 4) throw badRequest("Each staged image may be attached once");
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  if (!clock) throw new Error("Database clock unavailable");
  if (!sortedIds.length) return { attachedAt: clock.now, messageType: "TEXT" };
  const rows = await tx.$queryRaw<Array<{
    id: string;
    ownerId: string | null;
    conversationId: string | null;
    status: string;
    purpose: string;
    expiresAt: Date | null;
  }>>`
    SELECT "id", "ownerId", "conversationId", "status"::text, "purpose"::text, "expiresAt"
    FROM "StorageObject"
    WHERE "id" IN (${Prisma.join(sortedIds)})
    ORDER BY "id"
    FOR UPDATE
  `;
  if (rows.length !== sortedIds.length) throw notFound("Staged image");
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (
      row.id !== sortedIds[index]
      || row.ownerId !== userId
      || row.conversationId !== conversationId
      || !["MESSAGE_IMAGE", "MESSAGE_FILE"].includes(row.purpose)
      || row.status !== "STAGED"
      || !row.expiresAt
      || row.expiresAt <= clock.now
    ) throw notFound("Staged image");
  }
  return { attachedAt: clock.now, messageType: rows.some(({ purpose }) => purpose === "MESSAGE_FILE") ? "FILE" : "IMAGE" };
}

export async function sendMessage(userId: string, conversationId: string, input: SendMessageInput) {
  const body = sanitizePlainText(input.body, 5_000);
  const attachments = (input.attachments ?? []).map(({ id, altText }) => ({ id, altText: sanitizeAttachmentAltText(altText) }));
  if (attachments.length > 4 || new Set(attachments.map(({ id }) => id)).size !== attachments.length) throw badRequest("Each staged image may be attached once");
  if (!body && !attachments.length) throw badRequest("Message cannot be empty");
  const creationInputDigest = messageCreationInputDigest({ body, replyToId: input.replyToId, attachments });
  const moderationText = messageModerationText(body, attachments);
  const messageId = messageIdForMutation(conversationId, userId, input.clientMutationId);
  await assertModeratedSubjectVisible("CONVERSATION", conversationId);
  const readable = await requireReadableParticipant(userId, conversationId);
  const replay = await prisma.message.findUnique({
    where: { conversationId_senderId_clientMutationId: { conversationId, senderId: userId, clientMutationId: input.clientMutationId } },
    include: { reactions: true, attachments: attachmentProjectionInclude, sender: { select: { id: true, profile: true } } },
  });
  if (replay) {
    await requireMessageHistoryVisible(userId, conversationId, replay.id);
    if (!sameMessageMutation(replay, { body, replyToId: input.replyToId, attachments })) throw conflict("This message operation was already used with different content");
    await assertModeratedSubjectVisible("MESSAGE", replay.id);
    const restrictions = await activeRestrictionSet(["MESSAGE", "STORAGE_OBJECT"]);
    if (readable.conversation.kind === "ANONYMOUS") {
      const current = await serializablePairTransaction(async (tx) => {
        const conversation = await lockAnonymousConversationState(tx, userId, conversationId);
        const terminalConflict = anonymousMutationConflict(conversation, userId);
        if (terminalConflict) throw conflict(terminalConflict);
        requireAnonymousMutationState(conversation, userId);
        await requireAnonymousPairSafety(tx, conversation, userId);
        return conversation;
      });
      return projectAnonymousPrivateMessage(replay, userId, Boolean(current.identityRevealedAt), restrictions);
    }
    await requireParticipant(userId, conversationId);
    return projectDirectMessage(replay, restrictions);
  }

  if (readable.conversation.kind === "ANONYMOUS") {
    let result;
    try {
      const publish = async (tx: Prisma.TransactionClient) => {
        const conversation = await lockAnonymousConversationState(tx, userId, conversationId);
        const terminalConflict = anonymousMutationConflict(conversation, userId);
        if (terminalConflict) return { kind: "terminal" as const, reason: terminalConflict };
        requireAnonymousMutationState(conversation, userId);
        await requireAnonymousPairSafety(tx, conversation, userId);
        const existing = await tx.message.findUnique({
          where: { conversationId_senderId_clientMutationId: { conversationId, senderId: userId, clientMutationId: input.clientMutationId } },
          include: { reactions: true, attachments: attachmentProjectionInclude },
        });
        if (existing) {
          if (!sameMessageMutation(existing, { body, replyToId: input.replyToId, attachments })) throw conflict("This message operation was already used with different content");
          throw new ExactMessageReplay();
        }
        if (attachments.length && !conversation.identityRevealedAt) throw notFound("Staged image");
        if (!conversation.identityRevealedAt && containsPreRevealContactInfo(body, knownParticipantIdentityValues(conversation))) {
          throw badRequest("Messages cannot include identity or direct contact details before reveal");
        }
        if (input.replyToId) {
          await requireMessageHistoryVisible(userId, conversationId, input.replyToId, tx);
          await assertModeratedSubjectVisible("MESSAGE", input.replyToId, tx);
          if (!await tx.message.findFirst({ where: { id: input.replyToId, conversationId, deletedAt: null }, select: { id: true } })) throw notFound("Reply target");
        }
        const priorUserMessages = await tx.message.count({ where: { conversationId, type: "TEXT", deletedAt: null } });
        const { attachedAt, messageType } = await lockStagedMessageImages(tx, userId, conversationId, attachments);
        const createdAt = await messageTimeAfterHistoryDeletion(tx, conversationId);
        const created = await tx.message.create({
          data: {
            id: messageId, conversationId, senderId: userId, type: messageType, body, sanitizedBody: body,
            ...(createdAt ? { createdAt } : {}),
            replyToId: input.replyToId, clientMutationId: input.clientMutationId, creationInputDigest,
            ...(attachments.length ? { attachments: { create: attachments.map((attachment, position) => ({ storageObjectId: attachment.id, altText: attachment.altText, position })) } } : {}),
          },
          include: { reactions: true, attachments: attachmentProjectionInclude },
        });
        if (attachments.length) {
          const attached = await tx.storageObject.updateMany({
            where: { id: { in: attachments.map(({ id }) => id) }, ownerId: userId, conversationId, purpose: { in: ["MESSAGE_IMAGE", "MESSAGE_FILE"] }, status: "STAGED", expiresAt: { gt: attachedAt } },
            data: { status: "ATTACHED", attachedAt, expiresAt: null },
          });
          if (attached.count !== attachments.length) throw conflict("A staged image is no longer available");
        }
        await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: created.createdAt } });
        await tx.relationship.updateMany({ where: { connection: { conversation: { id: conversationId } } }, data: { interactionCount: { increment: 1 }, lastInteractionAt: created.createdAt } });
        await tx.analyticsEvent.create({ data: { userId, type: "MESSAGE_SENT", metadata: { conversationId, messageId: created.id } } });
        const recipients = conversation.participants.filter(({ userId: participantId, status }) => participantId !== userId && status === "ACTIVE").map(({ userId: recipientId }) => ({ userId: recipientId }));
        if (priorUserMessages === 0) await tx.analyticsEvent.create({ data: { userId, type: "CONVERSATION_STARTED", metadata: { conversationId } } });
        if (recipients.length) await tx.analyticsEvent.createMany({ data: recipients.map(({ userId: recipientId }) => ({ userId: recipientId, type: "MESSAGE_RECEIVED" as const, metadata: { conversationId } })) });
        const mutes = recipients.length ? await tx.conversationMute.findMany({
          where: { conversationId, userId: { in: recipients.map(({ userId: recipientId }) => recipientId) }, OR: [{ mutedUntil: null }, { mutedUntil: { gt: new Date() } }] },
          select: { userId: true },
        }) : [];
        const mutedUsers = new Set(mutes.map(({ userId: recipientId }) => recipientId));
        await recordMessageEngagement(tx, {
          conversationId,
          messageId: created.id,
          actorId: userId,
          recipientIds: conversation.participants.filter(({ status }) => status === "ACTIVE").map(({ userId: participantId }) => participantId),
          notificationRecipientIds: recipients.filter(({ userId: recipientId }) => !mutedUsers.has(recipientId)).map(({ userId: recipientId }) => recipientId),
          anonymousHidden: !conversation.identityRevealedAt,
          action: "created",
          operationId: input.clientMutationId,
        });
        const committed = attachments.length ? await tx.message.findUniqueOrThrow({
          where: { id: created.id },
          include: { reactions: true, attachments: attachmentProjectionInclude },
        }) : created;
        const restrictions = await activeRestrictionSet(["MESSAGE", "STORAGE_OBJECT"], tx);
        return { kind: "ok" as const, created: projectAnonymousPrivateMessage(committed, userId, Boolean(conversation.identityRevealedAt), restrictions) };
      };
      result = moderationText
        ? await executeModeratedMutation({
          database: { $transaction: serializablePairTransaction },
          evaluate: () => evaluateContent({ actorId: userId, surface: "MESSAGE", content: moderationText, sourceId: messageId }),
          subject: { type: "MESSAGE", id: messageId },
          authorize: async (tx) => {
            const conversation = await lockAnonymousConversationState(tx, userId, conversationId);
            const terminalConflict = anonymousMutationConflict(conversation, userId);
            if (terminalConflict) throw conflict(terminalConflict);
            requireAnonymousMutationState(conversation, userId);
            await requireAnonymousPairSafety(tx, conversation, userId);
          },
          publish,
          evidence: { content: moderationText, context: `conversation:${conversationId}` },
        })
        : await serializablePairTransaction(publish);
    } catch (error) {
      if (!(error instanceof ExactMessageReplay) && !isMessageMutationCollision(error)) throw error;
      const existing = await prisma.message.findUnique({
        where: { conversationId_senderId_clientMutationId: { conversationId, senderId: userId, clientMutationId: input.clientMutationId } },
        include: { reactions: true, attachments: attachmentProjectionInclude },
      });
      if (!existing || !sameMessageMutation(existing, { body, replyToId: input.replyToId, attachments })) throw conflict("This message operation was already used with different content");
      await requireMessageHistoryVisible(userId, conversationId, existing.id);
      await assertModeratedSubjectVisible("MESSAGE", existing.id);
      const current = await serializablePairTransaction((tx) => lockAnonymousConversationState(tx, userId, conversationId));
      const restrictions = await activeRestrictionSet(["MESSAGE", "STORAGE_OBJECT"]);
      result = { kind: "ok" as const, created: projectAnonymousPrivateMessage(existing, userId, Boolean(current.identityRevealedAt), restrictions) };
    }
    if (result.kind === "terminal") throw conflict(result.reason);
    return result.created;
  }

  let message;
  try {
    const publish = async (tx: Prisma.TransactionClient) => {
      const activeMembership = await tx.conversationParticipant.count({ where: { conversationId, userId, status: "ACTIVE", conversation: { status: "ACTIVE" } } });
      if (!activeMembership) throw notFound("Conversation");
      const existing = await tx.message.findUnique({
        where: { conversationId_senderId_clientMutationId: { conversationId, senderId: userId, clientMutationId: input.clientMutationId } },
        include: { reactions: true, attachments: attachmentProjectionInclude, sender: { select: { id: true, profile: true } } },
      });
      if (existing) {
        if (!sameMessageMutation(existing, { body, replyToId: input.replyToId, attachments })) throw conflict("This message operation was already used with different content");
        throw new ExactMessageReplay();
      }
      if (attachments.length) await lockConversationForPrivateMedia(tx, userId, conversationId);
      if (input.replyToId) {
        await requireMessageHistoryVisible(userId, conversationId, input.replyToId, tx);
        await assertModeratedSubjectVisible("MESSAGE", input.replyToId, tx);
        if (!await tx.message.findFirst({ where: { id: input.replyToId, conversationId, deletedAt: null }, select: { id: true } })) throw notFound("Reply target");
      }
      const priorUserMessages = await tx.message.count({ where: { conversationId, type: "TEXT", deletedAt: null } });
      const { attachedAt, messageType } = await lockStagedMessageImages(tx, userId, conversationId, attachments);
      const createdAt = await messageTimeAfterHistoryDeletion(tx, conversationId);
      const created = await tx.message.create({
        data: {
          id: messageId, conversationId, senderId: userId, type: messageType, body, sanitizedBody: body,
          ...(createdAt ? { createdAt } : {}),
          replyToId: input.replyToId, clientMutationId: input.clientMutationId, creationInputDigest,
          ...(attachments.length ? { attachments: { create: attachments.map((attachment, position) => ({ storageObjectId: attachment.id, altText: attachment.altText, position })) } } : {}),
        },
        include: { reactions: true, attachments: attachmentProjectionInclude, sender: { select: { id: true, profile: true } } },
      });
      if (attachments.length) {
        const attached = await tx.storageObject.updateMany({
          where: { id: { in: attachments.map(({ id }) => id) }, ownerId: userId, conversationId, purpose: { in: ["MESSAGE_IMAGE", "MESSAGE_FILE"] }, status: "STAGED", expiresAt: { gt: attachedAt } },
          data: { status: "ATTACHED", attachedAt, expiresAt: null },
        });
        if (attached.count !== attachments.length) throw conflict("A staged image is no longer available");
      }
      await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: created.createdAt } });
      await tx.relationship.updateMany({ where: { connection: { conversation: { id: conversationId } } }, data: { interactionCount: { increment: 1 }, lastInteractionAt: created.createdAt } });
      await tx.analyticsEvent.create({ data: { userId, type: "MESSAGE_SENT", metadata: { conversationId, messageId: created.id } } });
      const participants = await tx.conversationParticipant.findMany({ where: { conversationId, status: "ACTIVE" }, select: { userId: true } });
      const recipients = participants.filter(({ userId: participantId }) => participantId !== userId);
      if (priorUserMessages === 0) await tx.analyticsEvent.create({ data: { userId, type: "CONVERSATION_STARTED", metadata: { conversationId } } });
      if (recipients.length) await tx.analyticsEvent.createMany({ data: recipients.map(({ userId: recipientId }) => ({ userId: recipientId, type: "MESSAGE_RECEIVED" as const, metadata: { conversationId } })) });
      const mutes = recipients.length ? await tx.conversationMute.findMany({
        where: { conversationId, userId: { in: recipients.map(({ userId: recipientId }) => recipientId) }, OR: [{ mutedUntil: null }, { mutedUntil: { gt: new Date() } }] },
        select: { userId: true },
      }) : [];
      const mutedUsers = new Set(mutes.map(({ userId: recipientId }) => recipientId));
      await recordMessageEngagement(tx, {
        conversationId,
        messageId: created.id,
        actorId: userId,
        recipientIds: participants.map(({ userId: participantId }) => participantId),
        notificationRecipientIds: recipients.filter(({ userId: recipientId }) => !mutedUsers.has(recipientId)).map(({ userId: recipientId }) => recipientId),
        anonymousHidden: false,
        action: "created",
        operationId: input.clientMutationId,
      });
      return attachments.length ? tx.message.findUniqueOrThrow({
        where: { id: created.id },
        include: { reactions: true, attachments: attachmentProjectionInclude, sender: { select: { id: true, profile: true } } },
      }) : created;
    };
    message = moderationText
      ? await executeModeratedMutation({
        database: { $transaction: serializableTransaction },
        evaluate: () => evaluateContent({ actorId: userId, surface: "MESSAGE", content: moderationText, sourceId: messageId }),
        subject: { type: "MESSAGE", id: messageId },
        authorize: async (tx) => {
          await requireParticipant(userId, conversationId, tx);
        },
        publish,
        evidence: { content: moderationText, context: `conversation:${conversationId}` },
      })
      : await serializableTransaction(publish);
  } catch (error) {
    if (!(error instanceof ExactMessageReplay) && !isMessageMutationCollision(error)) throw error;
    const existing = await prisma.message.findUnique({
      where: { conversationId_senderId_clientMutationId: { conversationId, senderId: userId, clientMutationId: input.clientMutationId } },
      include: { reactions: true, attachments: attachmentProjectionInclude, sender: { select: { id: true, profile: true } } },
    });
    if (!existing || !sameMessageMutation(existing, { body, replyToId: input.replyToId, attachments })) throw conflict("This message operation was already used with different content");
    await requireMessageHistoryVisible(userId, conversationId, existing.id);
    await assertModeratedSubjectVisible("MESSAGE", existing.id);
    message = existing;
  }
  const restrictions = await activeRestrictionSet(["MESSAGE", "STORAGE_OBJECT"]);
  return projectDirectMessage(message, restrictions);
}

export async function acknowledgeMessageDelivery(userId: string, conversationId: string, messageIds: readonly string[]) {
  return serializablePairTransaction(async (tx) => {
    const membership = await requireReadableParticipant(userId, conversationId, tx);
    let identityHidden = false;
    if (membership.conversation.kind === "ANONYMOUS") {
      const conversation = await lockAnonymousConversationState(tx, userId, conversationId);
      await requireAnonymousPairSafety(tx, conversation, userId);
      identityHidden = !conversation.identityRevealedAt;
    }
    const { acknowledged } = await persistMessageReceipts(tx, { userId, conversationId, messageIds, historyClearedAt: membership.historyClearedAt, read: false, identityHidden });
    return { acknowledged };
  });
}

export async function markConversationRead(userId: string, conversationId: string, messageIds?: readonly string[]) {
  return serializableTransaction(async (tx) => {
    const membership = await requireReadableParticipant(userId, conversationId, tx);
    let acknowledgedThrough: Date | undefined;
    if (messageIds?.length) {
      let identityHidden = false;
      if (membership.conversation.kind === "ANONYMOUS") {
        const conversation = await lockAnonymousConversationState(tx, userId, conversationId);
        await requireAnonymousPairSafety(tx, conversation, userId);
        identityHidden = !conversation.identityRevealedAt;
      }
      const receipt = await persistMessageReceipts(tx, { userId, conversationId, messageIds, historyClearedAt: membership.historyClearedAt, read: true, identityHidden });
      acknowledgedThrough = receipt.latestMessageAt;
    }
    // A newer message arriving after the fetched batch must remain unread.
    const now = acknowledgedThrough ?? new Date();
    const readAt = membership.lastReadAt && membership.lastReadAt > now ? membership.lastReadAt : now;
    await tx.conversationParticipant.update({ where: { conversationId_userId: { conversationId, userId } }, data: { lastReadAt: readAt, markedUnreadAt: null } });
    return { readAt };
  });
}

export async function setTyping(
  userId: string,
  conversationId: string,
  typing: boolean,
  clientInstanceKey: string = randomUUID(),
) {
  const readable = await requireReadableParticipant(userId, conversationId);
  if (readable.conversation.kind === "ANONYMOUS") {
    const authorization = await serializablePairTransaction(async (tx) => {
      const conversation = await lockAnonymousConversationState(tx, userId, conversationId);
      const terminalConflict = anonymousMutationConflict(conversation, userId);
      if (terminalConflict) return { kind: "terminal" as const, reason: terminalConflict };
      requireAnonymousMutationState(conversation, userId);
      await requireAnonymousPairSafety(tx, conversation, userId);
      return { kind: "ok" as const };
    });
    if (authorization.kind === "terminal") throw conflict(authorization.reason);
    return setTypingSignal(userId, conversationId, { typing, clientInstanceKey });
  }
  await requireParticipant(userId, conversationId);
  return setTypingSignal(userId, conversationId, { typing, clientInstanceKey });
}

export async function consentToIdentityReveal(userId: string, conversationId: string) {
  const readable = await requireReadableParticipant(userId, conversationId);
  if (readable.conversation.kind !== "ANONYMOUS") throw badRequest("Identity reveal applies only to anonymous conversations");
  return serializablePairTransaction(async (tx) => {
    const conversation = await lockAnonymousConversationState(tx, userId, conversationId);
    const terminalConflict = anonymousMutationConflict(conversation, userId);
    if (terminalConflict) return { kind: "terminal" as const, reason: terminalConflict };
    if (!conversation.anonymousIntroduction) {
      if (conversation.identityRevealedAt) return { kind: "ok" as const, value: { consented: true, revealed: true } };
      throw conflict("This legacy anonymous conversation cannot enter a new reveal flow");
    }
    const viewer = requireAnonymousMutationState(conversation, userId);
    if (conversation.participants.some(({ status }) => status !== "ACTIVE")) throw conflict("Identity reveal requires both active participants");
    await requireAnonymousPairSafety(tx, conversation, userId);
    const [firstId, secondId] = stablePair(conversation.anonymousIntroduction.initiatorId, conversation.anonymousIntroduction.recipientId);
    const consentChanged = !viewer.revealConsentAt;
    if (consentChanged) await tx.conversationParticipant.update({ where: { id: viewer.id }, data: { revealConsentAt: new Date() } });
    const participants = await tx.conversationParticipant.findMany({ where: { conversationId }, orderBy: { id: "asc" } });
    const bothConsented = participants.length === 2 && participants.every(({ status, revealConsentAt }) => status === "ACTIVE" && revealConsentAt !== null);
    if (consentChanged) await recordAnonymousLifecycleEngagement(tx, conversation, "reveal-consent", viewer.id);
    if (!bothConsented) return { kind: "ok" as const, value: { consented: true, revealed: false } };
    if (conversation.identityRevealedAt) return { kind: "ok" as const, value: { consented: true, revealed: true } };

    // Pair locks serialize reveal. A legitimate repeated/concurrent reveal
    // returns above after observing identityRevealedAt; therefore any
    // connection visible before this first reveal commit is unrelated state.
    if (conversation.connectionId || await tx.connection.findFirst({ where: pairConnectionWhere(firstId, secondId), select: { id: true } })) {
      throw conflict("An existing relationship prevents identity reveal");
    }
    const now = new Date();
    const connection = await tx.connection.create({ data: {
      userAId: firstId,
      userBId: secondId,
      relationshipType: conversation.anonymousIntroduction.relationshipType,
      introduction: conversation.anonymousIntroduction.sharedContext,
      relationship: { create: {
        userAId: firstId,
        userBId: secondId,
        relationshipType: conversation.anonymousIntroduction.relationshipType,
        introductionReason: conversation.anonymousIntroduction.sharedContext,
      } },
    } });
    await tx.conversation.update({ where: { id: conversationId }, data: { connectionId: connection.id, identityRevealedAt: now, anonymousExpiresAt: null } });
    await tx.anonymousIntroduction.update({ where: { id: conversation.anonymousIntroduction.id }, data: { status: "REVEALED", terminalAt: null } });
    await tx.connectionRequest.updateMany({ where: { ...pairRequestWhere(firstId, secondId), status: "PENDING" }, data: { status: "CANCELLED", respondedAt: now } });
    await applyConnectionActivationEffects(tx, { connectionId: connection.id, userAId: firstId, userBId: secondId, matchId: conversation.anonymousIntroduction.matchId, source: "anonymous-reveal" });
    return { kind: "ok" as const, value: { consented: true, revealed: true } };
  }).then((result) => {
    if (result.kind === "terminal") throw conflict(result.reason);
    return result.value;
  });
}

export async function endAnonymousConversation(userId: string, conversationId: string) {
  const readable = await requireReadableParticipant(userId, conversationId);
  if (readable.conversation.kind !== "ANONYMOUS") throw badRequest("This is not an anonymous conversation");
  return serializablePairTransaction(async (tx) => {
    const conversation = await lockAnonymousConversationState(tx, userId, conversationId);
    const viewer = conversation.participants.find(({ userId: participantId }) => participantId === userId);
    if (!viewer) throw notFound("Conversation");
    if (conversation.status === "ENDED") return { ended: true };
    const now = new Date();
    await tx.conversation.update({ where: { id: conversationId }, data: { status: "ENDED" } });
    if (conversation.anonymousIntroduction) await tx.anonymousIntroduction.update({ where: { id: conversation.anonymousIntroduction.id }, data: { status: "ENDED", terminalAt: conversation.anonymousIntroduction.terminalAt ?? now } });
    if (conversation.connectionId) await tx.connection.updateMany({ where: { id: conversation.connectionId, status: "ACTIVE" }, data: { status: "ENDED", endedAt: now } });
    await recordAnonymousLifecycleEngagement(tx, conversation, "ended", conversation.id);
    return { ended: true };
  });
}

export async function reactToMessage(userId: string, messageId: string, emoji: string, enabled = true) {
  if (!isAllowedReactionEmoji(emoji)) throw badRequest("Choose a supported reaction");
  const message = await prisma.message.findUnique({ where: { id: messageId }, select: { conversationId: true } });
  if (!message) throw notFound("Message");
  const readable = await requireMessageHistoryVisible(userId, message.conversationId, messageId);
  if (readable.conversation.kind === "ANONYMOUS") return serializablePairTransaction(async (tx) => {
    const conversation = await lockAnonymousConversationState(tx, userId, message.conversationId);
    const terminalConflict = anonymousMutationConflict(conversation, userId);
    if (terminalConflict) return { kind: "terminal" as const, reason: terminalConflict };
    requireAnonymousMutationState(conversation, userId);
    await requireAnonymousPairSafety(tx, conversation, userId);
    await requireMessageHistoryVisible(userId, message.conversationId, messageId, tx);
    const currentMessage = await tx.message.findFirst({ where: { id: messageId, conversationId: conversation.id, deletedAt: null }, select: { id: true } });
    if (!currentMessage) throw notFound("Message");
    await assertModeratedSubjectVisible("MESSAGE", messageId, tx);
    if (!enabled) {
      const removed = await tx.messageReaction.deleteMany({ where: { messageId, userId, emoji } });
      if (removed.count > 0) await recordMessageEngagement(tx, {
        conversationId: conversation.id,
        messageId,
        actorId: userId,
        recipientIds: conversation.participants.filter(({ status }) => status === "ACTIVE").map(({ userId: participantId }) => participantId),
        anonymousHidden: !conversation.identityRevealedAt,
        action: "reaction",
        operationId: randomUUID(),
      });
      return { kind: "ok" as const, value: { emoji, mine: false, createdAt: null } };
    }
    const reaction = await tx.messageReaction.upsert({ where: { messageId_userId_emoji: { messageId, userId, emoji } }, create: { messageId, userId, emoji }, update: {} });
    await recordMessageEngagement(tx, {
      conversationId: conversation.id,
      messageId,
      actorId: userId,
      recipientIds: conversation.participants.filter(({ status }) => status === "ACTIVE").map(({ userId: participantId }) => participantId),
      anonymousHidden: !conversation.identityRevealedAt,
      action: "reaction",
      operationId: reaction.id,
    });
    return { kind: "ok" as const, value: { emoji: reaction.emoji, mine: true, createdAt: reaction.createdAt } };
  }).then((result) => {
    if (result.kind === "terminal") throw conflict(result.reason);
    return result.value;
  });
  return serializableTransaction(async (tx) => {
    await requireParticipant(userId, message.conversationId, tx);
    await requireMessageHistoryVisible(userId, message.conversationId, messageId, tx);
    const currentMessage = await tx.message.findFirst({ where: { id: messageId, conversationId: message.conversationId, deletedAt: null }, select: { id: true } });
    if (!currentMessage) throw notFound("Message");
    await assertModeratedSubjectVisible("MESSAGE", messageId, tx);
    if (!enabled) {
      const removed = await tx.messageReaction.deleteMany({ where: { messageId, userId, emoji } });
      if (removed.count > 0) {
        const participants = await tx.conversationParticipant.findMany({ where: { conversationId: message.conversationId, status: "ACTIVE" }, select: { userId: true } });
        await recordMessageEngagement(tx, {
          conversationId: message.conversationId,
          messageId,
          actorId: userId,
          recipientIds: participants.map(({ userId: participantId }) => participantId),
          anonymousHidden: false,
          action: "reaction",
          operationId: randomUUID(),
        });
      }
      return { emoji, mine: false, createdAt: null };
    }
    const reaction = await tx.messageReaction.upsert({ where: { messageId_userId_emoji: { messageId, userId, emoji } }, create: { messageId, userId, emoji }, update: {} });
    const participants = await tx.conversationParticipant.findMany({ where: { conversationId: message.conversationId, status: "ACTIVE" }, select: { userId: true } });
    await recordMessageEngagement(tx, {
      conversationId: message.conversationId,
      messageId,
      actorId: userId,
      recipientIds: participants.map(({ userId: participantId }) => participantId),
      anonymousHidden: false,
      action: "reaction",
      operationId: reaction.id,
    });
    return reaction;
  });
}

export async function editMessage(userId: string, messageId: string, value: string) {
  const body = sanitizePlainText(value, 5_000);
  const preliminary = await prisma.message.findFirst({
    where: { id: messageId, senderId: userId, deletedAt: null },
    select: { conversationId: true, type: true, sanitizedBody: true },
  });
  if (!preliminary) throw notFound("Message");
  if (!body && !["IMAGE", "FILE"].includes(preliminary.type)) throw badRequest("Message cannot be empty");
  await assertModeratedSubjectVisible("MESSAGE", messageId);
  await assertModeratedSubjectVisible("CONVERSATION", preliminary.conversationId);
  const readable = await requireMessageHistoryVisible(userId, preliminary.conversationId, messageId);
  if (preliminary.sanitizedBody === body) {
    const unchanged = await prisma.message.findFirst({
      where: { id: messageId, senderId: userId, deletedAt: null },
      include: { reactions: true, attachments: attachmentProjectionInclude },
    });
    if (!unchanged) throw notFound("Message");
    const restrictions = await activeRestrictionSet(["MESSAGE", "STORAGE_OBJECT"]);
    if (readable.conversation.kind === "ANONYMOUS") {
      const conversation = await serializablePairTransaction(async (tx) => {
        const current = await lockAnonymousConversationState(tx, userId, preliminary.conversationId);
        const terminalConflict = anonymousMutationConflict(current, userId);
        if (terminalConflict) throw conflict(terminalConflict);
        requireAnonymousMutationState(current, userId);
        await requireAnonymousPairSafety(tx, current, userId);
        return current;
      });
      return projectAnonymousPrivateMessage(unchanged, userId, Boolean(conversation.identityRevealedAt), restrictions);
    }
    await requireParticipant(userId, preliminary.conversationId);
    return projectDirectMessage(unchanged, restrictions);
  }
  const operationId = randomUUID();
  if (readable.conversation.kind === "ANONYMOUS") {
    const publish = async (tx: Prisma.TransactionClient) => {
      await requireMessageHistoryVisible(userId, preliminary.conversationId, messageId, tx);
      const conversation = await lockAnonymousConversationState(tx, userId, preliminary.conversationId);
      const terminalConflict = anonymousMutationConflict(conversation, userId);
      if (terminalConflict) return { kind: "terminal" as const, reason: terminalConflict };
      requireAnonymousMutationState(conversation, userId);
      await requireAnonymousPairSafety(tx, conversation, userId);
      const message = await tx.message.findFirst({ where: { id: messageId, senderId: userId, deletedAt: null }, include: { reactions: true, attachments: attachmentProjectionInclude } });
      if (!message) throw notFound("Message");
      await assertModeratedSubjectVisible("MESSAGE", messageId, tx);
      const restrictions = await activeRestrictionSet(["MESSAGE", "STORAGE_OBJECT"], tx);
      if (!["TEXT", "IMAGE", "FILE"].includes(message.type)) throw forbidden("Only message captions can be edited");
      if (!conversation.identityRevealedAt && containsPreRevealContactInfo(body, knownParticipantIdentityValues(conversation))) throw badRequest("Messages cannot include identity or direct contact details before reveal");
      if (message.sanitizedBody === body) return { kind: "ok" as const, message: projectAnonymousPrivateMessage(message, userId, Boolean(conversation.identityRevealedAt), restrictions), changed: false };
      const updated = await tx.message.update({ where: { id: messageId }, data: { body, sanitizedBody: body, editedAt: new Date() }, include: { reactions: true, attachments: attachmentProjectionInclude } });
      await recordMessageEngagement(tx, {
        conversationId: conversation.id,
        messageId,
        actorId: userId,
        recipientIds: conversation.participants.filter(({ status }) => status === "ACTIVE").map(({ userId: participantId }) => participantId),
        anonymousHidden: !conversation.identityRevealedAt,
        action: "updated",
        operationId,
      });
      return { kind: "ok" as const, message: projectAnonymousPrivateMessage(updated, userId, Boolean(conversation.identityRevealedAt), restrictions), changed: true };
    };
    const result = body
      ? await executeModeratedMutation({
        database: { $transaction: serializablePairTransaction },
        evaluate: () => evaluateContent({ actorId: userId, surface: "MESSAGE", content: body, sourceId: messageId }),
        subject: { type: "MESSAGE", id: messageId },
        authorize: async (tx) => {
          const conversation = await lockAnonymousConversationState(tx, userId, preliminary.conversationId);
          const terminalConflict = anonymousMutationConflict(conversation, userId);
          if (terminalConflict) throw conflict(terminalConflict);
          requireAnonymousMutationState(conversation, userId);
          await requireAnonymousPairSafety(tx, conversation, userId);
          const current = await tx.message.findFirst({ where: { id: messageId, senderId: userId, deletedAt: null }, select: { id: true } });
          if (!current) throw notFound("Message");
        },
        publish,
        evidence: { content: body, context: `conversation:${preliminary.conversationId}` },
      })
      : await serializablePairTransaction(publish);
    if (result.kind === "terminal") throw conflict(result.reason);
    return result.message;
  }
  const publish = async (tx: Prisma.TransactionClient) => {
    await requireMessageHistoryVisible(userId, preliminary.conversationId, messageId, tx);
    const message = await tx.message.findFirst({ where: { id: messageId, senderId: userId, deletedAt: null }, include: { reactions: true, attachments: attachmentProjectionInclude } });
    if (!message) throw notFound("Message");
    await assertModeratedSubjectVisible("MESSAGE", messageId, tx);
    const restrictions = await activeRestrictionSet(["MESSAGE", "STORAGE_OBJECT"], tx);
    const participant = await requireParticipant(userId, message.conversationId, tx);
    if (!["TEXT", "IMAGE", "FILE"].includes(message.type)) throw forbidden("Only message captions can be edited");
    const project = (record: typeof message) => projectDirectMessage({
      ...record,
      reactions: record.reactions.map((reaction) => ({ ...reaction, userId: participant.conversation.kind === "ANONYMOUS" && !participant.conversation.identityRevealedAt && reaction.userId !== userId ? null : reaction.userId })),
    }, restrictions);
    if (message.sanitizedBody === body) return { message: project(message), changed: false };
    const updated = await tx.message.update({ where: { id: messageId }, data: { body, sanitizedBody: body, editedAt: new Date() }, include: { reactions: true, attachments: attachmentProjectionInclude } });
    const participants = await tx.conversationParticipant.findMany({ where: { conversationId: message.conversationId, status: "ACTIVE" }, select: { userId: true } });
    await recordMessageEngagement(tx, {
      conversationId: message.conversationId,
      messageId,
      actorId: userId,
      recipientIds: participants.map(({ userId: participantId }) => participantId),
      anonymousHidden: false,
      action: "updated",
      operationId,
    });
    return { message: project(updated), changed: true };
  };
  const result = body
    ? await executeModeratedMutation({
      database: { $transaction: serializableTransaction },
      evaluate: () => evaluateContent({ actorId: userId, surface: "MESSAGE", content: body, sourceId: messageId }),
      subject: { type: "MESSAGE", id: messageId },
      authorize: async (tx) => {
        const current = await tx.message.findFirst({ where: { id: messageId, senderId: userId, deletedAt: null }, select: { conversationId: true } });
        if (!current) throw notFound("Message");
        await requireParticipant(userId, current.conversationId, tx);
      },
      publish,
      evidence: { content: body, context: `conversation:${preliminary.conversationId}` },
    })
    : await serializableTransaction(publish);
  return result.message;
}

async function revokeMessageAttachments(
  tx: Prisma.TransactionClient,
  messageId: string,
  attachments: readonly { storageObjectId: string | null }[],
): Promise<void> {
  const objectIds = attachments.flatMap(({ storageObjectId }) => storageObjectId ? [storageObjectId] : []).sort();
  if (!objectIds.length) return;
  await tx.$queryRaw`
    SELECT "id" FROM "StorageObject"
    WHERE "id" IN (${Prisma.join(objectIds)})
    ORDER BY "id"
    FOR UPDATE
  `;
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  if (!clock) throw new Error("Database clock unavailable");
  await tx.storageObject.updateMany({
    where: { id: { in: objectIds }, status: "ATTACHED" },
    data: {
      status: "DELETE_PENDING",
      deleteRequestedAt: clock.now,
      nextAttemptAt: clock.now,
      claimId: null,
      claimFencingToken: null,
      claimExpiresAt: null,
    },
  });
  await tx.messageAttachment.updateMany({ where: { messageId, storageObjectId: { in: objectIds } }, data: { storageObjectId: null } });
}

export async function deleteMessage(userId: string, messageId: string) {
  const preliminary = await prisma.message.findFirst({ where: { id: messageId, senderId: userId }, select: { conversationId: true } });
  if (!preliminary) throw notFound("Message");
  const readable = await requireMessageHistoryVisible(userId, preliminary.conversationId, messageId);
  const operationId = randomUUID();
  if (readable.conversation.kind === "ANONYMOUS") {
    const result = await serializablePairTransaction(async (tx) => {
      await requireMessageHistoryVisible(userId, preliminary.conversationId, messageId, tx);
      const conversation = await lockAnonymousConversationState(tx, userId, preliminary.conversationId);
      const terminalConflict = anonymousMutationConflict(conversation, userId);
      if (terminalConflict) return { kind: "terminal" as const, reason: terminalConflict };
      requireAnonymousMutationState(conversation, userId);
      await requireAnonymousPairSafety(tx, conversation, userId);
      const message = await tx.message.findFirst({ where: { id: messageId, senderId: userId }, select: { type: true, conversationId: true, deletedAt: true, attachments: { select: { storageObjectId: true } } } });
      if (!message) throw notFound("Message");
      if (!["TEXT", "IMAGE", "FILE"].includes(message.type)) throw forbidden("This message cannot be deleted");
      if (message.deletedAt) return { kind: "ok" as const, message, changed: false };
      await revokeMessageAttachments(tx, messageId, message.attachments);
      await tx.message.update({ where: { id: messageId }, data: { deletedAt: new Date(), body: "", sanitizedBody: "" } });
      const latest = await tx.message.findFirst({ where: { conversationId: message.conversationId, deletedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { createdAt: true } });
      await tx.conversation.update({ where: { id: message.conversationId }, data: { lastMessageAt: latest?.createdAt ?? null } });
      await recordMessageEngagement(tx, {
        conversationId: conversation.id,
        messageId,
        actorId: userId,
        recipientIds: conversation.participants.filter(({ status }) => status === "ACTIVE").map(({ userId: participantId }) => participantId),
        anonymousHidden: !conversation.identityRevealedAt,
        action: "deleted",
        operationId,
      });
      return { kind: "ok" as const, message, changed: true };
    });
    if (result.kind === "terminal") throw conflict(result.reason);
    return { deleted: true };
  }
  await serializableTransaction(async (tx) => {
    await requireMessageHistoryVisible(userId, preliminary.conversationId, messageId, tx);
    const message = await tx.message.findFirst({ where: { id: messageId, senderId: userId }, select: { type: true, conversationId: true, deletedAt: true, attachments: { select: { storageObjectId: true } } } });
    if (!message) throw notFound("Message");
    await requireParticipant(userId, message.conversationId, tx);
    if (!["TEXT", "IMAGE", "FILE"].includes(message.type)) throw forbidden("This message cannot be deleted");
    if (message.deletedAt) return { ...message, changed: false };
    await revokeMessageAttachments(tx, messageId, message.attachments);
    await tx.message.update({ where: { id: messageId }, data: { deletedAt: new Date(), body: "", sanitizedBody: "" } });
    const latest = await tx.message.findFirst({ where: { conversationId: message.conversationId, deletedAt: null }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { createdAt: true } });
    await tx.conversation.update({ where: { id: message.conversationId }, data: { lastMessageAt: latest?.createdAt ?? null } });
    const participants = await tx.conversationParticipant.findMany({ where: { conversationId: message.conversationId, status: "ACTIVE" }, select: { userId: true } });
    await recordMessageEngagement(tx, {
      conversationId: message.conversationId,
      messageId,
      actorId: userId,
      recipientIds: participants.map(({ userId: participantId }) => participantId),
      anonymousHidden: false,
      action: "deleted",
      operationId,
    });
    return { ...message, changed: true };
  });
  return { deleted: true };
}

export async function muteConversation(userId: string, conversationId: string, mutedUntil?: string | null) {
  await requireParticipant(userId, conversationId);
  const mute = await prisma.conversationMute.upsert({
    where: { conversationId_userId: { conversationId, userId } },
    create: { conversationId, userId, mutedUntil: mutedUntil ? new Date(mutedUntil) : null },
    update: { mutedUntil: mutedUntil ? new Date(mutedUntil) : null },
  });
  return conversationMuteState(mute);
}

export async function unmuteConversation(userId: string, conversationId: string) {
  await requireParticipant(userId, conversationId);
  await prisma.conversationMute.deleteMany({ where: { conversationId, userId } });
  return { muted: false, mutedUntil: null };
}
