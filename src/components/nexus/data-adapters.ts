import {
  feedbackRatings,
  relationshipTypes,
  type AnonymousIntroductionStatus,
  type AnonymousIntroductionSummary,
  type ChatAttachment,
  type ChatMessage,
  type CircleSummary,
  type ConnectedRow,
  type ConnectionRequestRow,
  type ConnectionRow,
  type ConversationSummary,
  type EventSummary,
  type FeedbackRating,
  type OpportunitySummary,
  type PersonRecommendation,
  type RelationshipType,
  type ViewerConnectionFeedback,
} from "./types";
import { validPrivateMedia } from "./message-media-data";

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function number(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function namedItems(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") return [item];
    const outer = record(item);
    if (!outer) return [];
    const nested = record(outer.skill) ?? record(outer.tag) ?? record(outer.goal);
    const name = text(nested?.name, text(outer.name));
    return name ? [name] : [];
  });
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "K";
}

const accents = ["green", "violet", "coral", "blue", "gold", "rose"];
const introductionStatuses = ["PENDING", "ACCEPTED", "DECLINED", "EXPIRED", "ENDED", "REVEALED"] as const satisfies readonly AnonymousIntroductionStatus[];
const introductionMutationStatuses = [...introductionStatuses, "BLOCKED"] as const;

function oneOf<const T extends readonly string[]>(value: unknown, values: T): value is T[number] {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function validDateText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !Number.isNaN(new Date(value).getTime());
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function connectionPerson(value: unknown): Pick<ConnectionRow, "personId" | "name" | "initials" | "headline" | "avatarUrl" | "location"> | null {
  const person = record(value);
  const profile = record(person?.profile);
  if (!person || typeof person.id !== "string" || !person.id || !profile) return null;
  for (const field of ["firstName", "lastName", "headline", "avatarUrl", "city", "country"] as const) {
    if (!hasOwn(profile, field) || !nullableString(profile[field])) return null;
  }
  const firstName = typeof profile.firstName === "string" ? profile.firstName : "";
  const lastName = typeof profile.lastName === "string" ? profile.lastName : "";
  const name = [firstName, lastName].filter(Boolean).join(" ") || "Kinlume member";
  const avatar = typeof profile.avatarUrl === "string" && /^(?:\/(?!\/)|https:\/\/)/i.test(profile.avatarUrl) && !profile.avatarUrl.includes("\\") ? profile.avatarUrl : undefined;
  const location = [profile.city, profile.country].filter((part): part is string => typeof part === "string" && Boolean(part.trim())).join(", ");
  return {
    personId: person.id,
    name,
    initials: initials(name),
    headline: typeof profile.headline === "string" && profile.headline ? profile.headline : "Headline not shared",
    ...(avatar ? { avatarUrl: avatar } : {}),
    ...(location ? { location } : {}),
  };
}

function viewerFeedback(value: unknown): ViewerConnectionFeedback | null | undefined {
  if (value === null) return null;
  const feedback = record(value);
  if (!feedback || !oneOf(feedback.rating, feedbackRatings) || !hasOwn(feedback, "reason") || !nullableString(feedback.reason)) return undefined;
  return { rating: feedback.rating as FeedbackRating, reason: feedback.reason };
}

function connectedRow(value: unknown): ConnectedRow | null {
  const connection = record(value);
  if (!connection
    || typeof connection.id !== "string" || !connection.id
    || !oneOf(connection.relationshipType, relationshipTypes)
    || !hasOwn(connection, "introduction") || !nullableString(connection.introduction)
    || !validDateText(connection.connectedAt)
    || !hasOwn(connection, "viewerFeedback")) return null;
  const person = connectionPerson(connection.person);
  const feedback = viewerFeedback(connection.viewerFeedback);
  if (!person || feedback === undefined) return null;
  if (connection.conversation === null) {
    return {
      ...person,
      id: connection.id,
      relationshipType: connection.relationshipType,
      introduction: connection.introduction,
      connectedAt: connection.connectedAt,
      conversationLastMessageAt: null,
      viewerFeedback: feedback,
      kind: "connected",
    };
  }
  const conversation = record(connection.conversation);
  if (!conversation || typeof conversation.id !== "string" || !conversation.id
    || !hasOwn(conversation, "lastMessageAt")
    || (conversation.lastMessageAt !== null && !validDateText(conversation.lastMessageAt))) return null;
  return {
    ...person,
    id: connection.id,
    relationshipType: connection.relationshipType,
    introduction: connection.introduction,
    connectedAt: connection.connectedAt,
    conversationId: conversation.id,
    conversationLastMessageAt: conversation.lastMessageAt,
    viewerFeedback: feedback,
    kind: "connected",
  };
}

function requestRow(value: unknown, direction: "incoming" | "outgoing"): ConnectionRequestRow | null {
  const request = record(value);
  const person = connectionPerson(request?.[direction === "incoming" ? "sender" : "receiver"]);
  if (!request || !person
    || typeof request.id !== "string" || !request.id
    || !oneOf(request.relationshipType, relationshipTypes)
    || typeof request.reason !== "string" || !request.reason
    || !hasOwn(request, "commonGround") || !nullableString(request.commonGround)
    || !hasOwn(request, "message") || !nullableString(request.message)
    || !validDateText(request.createdAt)) return null;
  return {
    ...person,
    id: request.id,
    requestId: request.id,
    relationshipType: request.relationshipType,
    reason: request.reason,
    commonGround: request.commonGround,
    message: request.message,
    createdAt: request.createdAt,
    kind: direction,
  };
}

export function adaptConnections(payload: unknown): ConnectionRow[] | null {
  const root = record(payload);
  if (!root || !Array.isArray(root.connections) || !Array.isArray(root.incoming) || !Array.isArray(root.outgoing)) return null;
  const connected = root.connections.map(connectedRow);
  const incoming = root.incoming.map((value) => requestRow(value, "incoming"));
  const outgoing = root.outgoing.map((value) => requestRow(value, "outgoing"));
  if ([...connected, ...incoming, ...outgoing].some((value) => value === null)) return null;
  const keys = [...connected, ...incoming, ...outgoing].map((row) => `${row!.kind}:${row!.id}`);
  if (new Set(keys).size !== keys.length) return null;
  return [...connected, ...incoming, ...outgoing] as ConnectionRow[];
}

export function adaptAcceptedConnection(payload: unknown): ConnectedRow | null {
  const root = record(payload);
  return connectedRow(root?.connection);
}

export function adaptViewerConnectionFeedback(payload: unknown): ViewerConnectionFeedback | null {
  const root = record(payload);
  if (!root || !hasOwn(root, "feedback")) return null;
  return viewerFeedback(root.feedback) ?? null;
}

export function adaptMatches(payload: unknown): PersonRecommendation[] {
  const root = record(payload);
  const source = Array.isArray(payload) ? payload : root && Array.isArray(root.matches) ? root.matches : [];
  return source.flatMap((item, index) => {
    const match = record(item);
    const candidate = match ? record(match.candidate) : null;
    if (!match || !candidate) return [];
    const name = text(candidate.name, "Kinlume member");
    const why = strings(match.why);
    const skills = strings(candidate.skills);
    const needs = strings(candidate.needs);
    const offers = strings(candidate.offers);
    const goals = strings(candidate.goals);
    return [{
      id: text(match.id, text(candidate.id, `match-${index}`)),
      receiverId: text(candidate.id) || undefined,
      name,
      initials: initials(name),
      avatarUrl: text(candidate.avatarUrl) || undefined,
      headline: text(candidate.headline, "Headline not shared"),
      location: text(candidate.location, "Location not shared"),
      score: Math.round(number(match.score)),
      confidence: typeof match.confidence === "number" && Number.isFinite(match.confidence) ? Math.max(0, Math.min(1, match.confidence)) : undefined,
      evidenceCount: typeof match.evidenceCount === "number" && Number.isFinite(match.evidenceCount) ? Math.max(0, Math.min(9, Math.floor(match.evidenceCount))) : undefined,
      algorithmVersion: text(match.algorithmVersion) || undefined,
      connectionState: text(match.connectionState) || undefined,
      building: text(candidate.building, "Not shared"),
      lookingFor: needs[0] ?? "Not shared",
      canHelpWith: offers[0] ?? (skills.slice(0, 2).join(" and ") || "Not shared"),
      reasons: [...why, text(match.explanation), text(match.complementaryValue), text(match.suggestedNextStep)].filter(Boolean).filter((reason, reasonIndex, reasons) => reasons.indexOf(reason) === reasonIndex),
      potentialOutcome: text(match.potentialOutcome) || undefined,
      suggestedNextStep: text(match.suggestedNextStep) || undefined,
      tags: [...skills, ...goals].slice(0, 3),
      accent: accents[index % accents.length] ?? "green",
      status: undefined,
      matchStatus: text(match.status) || undefined,
      anonymousIntroductionAvailable: match.anonymousIntroductionAvailable === true,
    }];
  });
}

export function adaptAnonymousIntroductions(payload: unknown): AnonymousIntroductionSummary[] {
  const root = record(payload);
  if (!root || !Array.isArray(root.introductions)) return [];
  return root.introductions.flatMap((item) => {
    const value = record(item);
    const sharedContext = typeof value?.sharedContext === "string" ? value.sharedContext.trim() : "";
    if (!value
      || typeof value.id !== "string" || !value.id
      || !oneOf(value.status, introductionStatuses)
      || !oneOf(value.relationshipType, relationshipTypes)
      || sharedContext.length < 10 || sharedContext.length > 1_000
      || typeof value.durationMinutes !== "number" || !Number.isSafeInteger(value.durationMinutes)
      || value.durationMinutes < 5 || value.durationMinutes > 30
      || !validDateText(value.requestExpiresAt)
      || !oneOf(value.direction, ["SENT", "RECEIVED"] as const)
      || (value.conversationId !== undefined && (typeof value.conversationId !== "string" || !value.conversationId))) return [];
    return [{
      id: value.id,
      status: value.status,
      relationshipType: value.relationshipType as RelationshipType,
      sharedContext,
      durationMinutes: value.durationMinutes,
      requestExpiresAt: value.requestExpiresAt,
      direction: value.direction,
      ...(typeof value.conversationId === "string" ? { conversationId: value.conversationId } : {}),
    }];
  });
}

export function adaptAnonymousIntroductionResult(payload: unknown): { id: string; status: AnonymousIntroductionStatus | "BLOCKED"; conversationId?: string } | null {
  const root = record(payload);
  const introduction = record(root?.introduction);
  if (!introduction || typeof introduction.id !== "string" || !introduction.id || !oneOf(introduction.status, introductionMutationStatuses)) return null;
  if (introduction.conversationId !== undefined && (typeof introduction.conversationId !== "string" || !introduction.conversationId)) return null;
  return { id: introduction.id, status: introduction.status, ...(typeof introduction.conversationId === "string" ? { conversationId: introduction.conversationId } : {}) };
}

type InboxConversation = ConversationSummary & { muted: boolean };

function participantRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.flatMap<Record<string, unknown>>((item) => {
    const parsed = record(item);
    return parsed ? [parsed] : [];
  }) : [];
}

const attachmentKeys = ["altText", "fileName", "height", "id", "mimeType", "position", "sizeBytes", "url", "width"];

function privateMessageAttachments(value: unknown): ChatAttachment[] | null {
  if (!Array.isArray(value) || value.length > 4) return null;
  const attachments: ChatAttachment[] = [];
  for (const item of value) {
    const attachment = record(item);
    if (!attachment || JSON.stringify(Object.keys(attachment).sort()) !== JSON.stringify(attachmentKeys)) return null;
    if (
      !validPrivateMedia(attachment)
      || typeof attachment.altText !== "string" || attachment.altText.length > 500
      || typeof attachment.position !== "number" || !Number.isInteger(attachment.position) || attachment.position < 0 || attachment.position > 3
    ) return null;
    attachments.push(attachment as ChatAttachment);
  }
  if (new Set(attachments.map(({ id }) => id)).size !== attachments.length || new Set(attachments.map(({ position }) => position)).size !== attachments.length) return null;
  return attachments.sort((left, right) => left.position - right.position);
}

function validAnonymousMessage(value: unknown): value is Record<string, unknown> {
  const message = record(value);
  if (!message || typeof message.id !== "string" || !message.id || typeof message.conversationId !== "string" || !message.conversationId
    || typeof message.type !== "string" || typeof message.body !== "string" || !validDateText(message.createdAt)
    || (message.editedAt !== null && !validDateText(message.editedAt))
    || (message.replyToId !== null && typeof message.replyToId !== "string") || typeof message.mine !== "boolean"
    || !Array.isArray(message.reactions) || privateMessageAttachments(message.attachments) === null) return false;
  return message.reactions.every((item) => {
    const reaction = record(item);
    return Boolean(reaction && typeof reaction.emoji === "string" && reaction.emoji && typeof reaction.mine === "boolean" && validDateText(reaction.createdAt));
  });
}

function anonymousConversation(value: Record<string, unknown>, index: number): InboxConversation | null {
  if (typeof value.id !== "string" || !value.id || value.kind !== "ANONYMOUS" || !oneOf(value.status, ["ACTIVE", "ENDED"] as const)) return null;
  if (typeof value.title !== "string" || typeof value.muted !== "boolean" || typeof value.unread !== "boolean") return null;
  if (value.anonymousExpiresAt !== null && !validDateText(value.anonymousExpiresAt)) return null;
  if (value.identityRevealedAt !== null && !validDateText(value.identityRevealedAt)) return null;
  if (value.lastMessageAt !== null && !validDateText(value.lastMessageAt)) return null;
  if (value.mutedUntil !== null && !validDateText(value.mutedUntil)) return null;
  if (value.lastReadAt !== null && !validDateText(value.lastReadAt)) return null;
  if (value.lastMessage !== null && !validAnonymousMessage(value.lastMessage)) return null;
  if (value.lastMessage !== null && record(value.lastMessage)?.conversationId !== value.id) return null;
  if (!validDateText(value.createdAt)) return null;
  const participants = participantRecords(value.participants);
  const own = participants.find((participant) => participant.isViewer === true);
  const peer = participants.find((participant) => participant.isViewer === false);
  if (!own || !peer || participants.length !== 2 || typeof own.anonymousLabel !== "string" || typeof peer.anonymousLabel !== "string" || typeof own.revealConsented !== "boolean") return null;
  const identityHidden = !value.identityRevealedAt;
  const peerUser = record(peer.user);
  if (!identityHidden && (!peerUser || typeof peerUser.id !== "string" || typeof peerUser.name !== "string"
    || (peerUser.avatarUrl !== null && typeof peerUser.avatarUrl !== "string")
    || (peerUser.headline !== null && typeof peerUser.headline !== "string"))) return null;
  const name = identityHidden ? peer.anonymousLabel : String(peerUser?.name);
  const lastMessage = value.lastMessage === null ? null : record(value.lastMessage);
  const preview = typeof lastMessage?.body === "string" ? lastMessage.body : "No messages yet.";
  const lastAt = validDateText(value.lastMessageAt) ? new Date(value.lastMessageAt) : null;
  return {
    id: value.id,
    muted: value.muted,
    name,
    initials: identityHidden ? "K" : initials(name),
    preview,
    time: lastAt ? lastAt.toLocaleDateString("en", { month: "short", day: "numeric" }) : "—",
    unread: value.unread ? 1 : 0,
    accent: accents[index % accents.length] ?? "green",
    kind: "ANONYMOUS",
    anonymous: identityHidden,
    anonymousOrigin: true,
    identityHidden,
    identityRevealed: !identityHidden,
    status: value.status,
    peerId: !identityHidden && typeof peerUser?.id === "string" ? peerUser.id : undefined,
    sharedContext: value.title,
    revealConsented: own.revealConsented,
    expiresAt: typeof value.anonymousExpiresAt === "string" ? value.anonymousExpiresAt : undefined,
    avatarUrl: !identityHidden && (typeof peerUser?.avatarUrl === "string" || peerUser?.avatarUrl === null) ? peerUser.avatarUrl : null,
    headline: !identityHidden && (typeof peerUser?.headline === "string" || peerUser?.headline === null) ? peerUser.headline : null,
  };
}

function adaptInbox(value: unknown): NonNullable<ConversationSummary["inbox"]> {
  const inbox = record(value);
  return { starred: inbox?.starred === true, archived: inbox?.archived === true, folder: inbox?.folder === "OTHER" ? "OTHER" : "FOCUSED", markedUnread: inbox?.markedUnread === true };
}

function adaptMessageReactions(value: unknown, viewerId: string) {
  const counts = new Map<string, { emoji: string; count: number; mine: boolean }>();
  if (!Array.isArray(value)) return [];
  for (const item of value) {
    const reaction = record(item);
    if (!reaction || typeof reaction.emoji !== "string" || !["👍", "❤️", "😂", "🎉", "👀", "🙏"].includes(reaction.emoji)) continue;
    const previous = counts.get(reaction.emoji);
    counts.set(reaction.emoji, { emoji: reaction.emoji, count: (previous?.count ?? 0) + 1, mine: previous?.mine === true || reaction.mine === true || reaction.userId === viewerId });
  }
  return [...counts.values()];
}

export function adaptConversations(payload: unknown, currentUserId = ""): InboxConversation[] {
  const root = record(payload);
  if (!root || !Array.isArray(root.conversations)) return [];
  return root.conversations.flatMap((item, index) => {
    const value = record(item);
    if (!value || typeof value.id !== "string") return [];
    if (value.kind === "ANONYMOUS") {
      const adapted = anonymousConversation(value, index);
      return adapted ? [{ ...adapted, inbox: adaptInbox(value.inbox) }] : [];
    }
    const participants = participantRecords(value.participants);
    const hasViewerFlags = participants.some((participant) => typeof participant.isViewer === "boolean");
    const other = hasViewerFlags ? participants.find((participant) => participant.isViewer === false) : participants.find((participant) => {
      const user = record(participant.user);
      return typeof user?.id === "string" && user.id !== currentUserId;
    });
    const otherUser = record(other?.user);
    const profile = record(otherUser?.profile);
    const name = value.kind === "GROUP" ? text(value.title, "Group conversation") : [profile?.firstName, profile?.lastName].filter((part): part is string => typeof part === "string").join(" ") || "Connection";
    const lastMessage = record(value.lastMessage);
    const preview = typeof lastMessage?.sanitizedBody === "string" ? lastMessage.sanitizedBody : typeof lastMessage?.body === "string" ? lastMessage.body : "No messages yet.";
    const lastAt = validDateText(value.lastMessageAt) ? new Date(value.lastMessageAt) : null;
    const kind = value.kind === "GROUP" ? "GROUP" : "DIRECT";
    const avatarUrl = kind === "DIRECT" && typeof profile?.avatarUrl === "string" && profile.avatarUrl.trim() ? profile.avatarUrl : null;
    return [{ id: value.id, inbox: adaptInbox(value.inbox), muted: value.muted === true, name, initials: initials(name), avatarUrl, headline: typeof profile?.headline === "string" ? profile.headline : null, preview, time: lastAt ? lastAt.toLocaleDateString("en", { month: "short", day: "numeric" }) : "—", unread: value.unread === true ? 1 : 0, accent: accents[index % accents.length] ?? "green", kind, anonymous: false, anonymousOrigin: false, identityHidden: false, peerId: kind === "DIRECT" && typeof otherUser?.id === "string" ? otherUser.id : undefined, connectionId: typeof value.connectionId === "string" ? value.connectionId : undefined, sharedContext: typeof value.title === "string" ? value.title : undefined, status: value.status === "ENDED" ? "ENDED" : "ACTIVE" }];
  });
}

export function adaptConversationMessages(payload: unknown, currentUserId: string, anonymous = false, expectedConversationId = ""): ChatMessage[] {
  const root = record(payload);
  if (!root || !Array.isArray(root.messages)) return [];
  return root.messages.flatMap((item) => {
    const value = record(item);
    if (!value || typeof value.id !== "string" || value.deletedAt) return [];
    if (anonymous) {
      if (typeof value.conversationId !== "string" || (expectedConversationId && value.conversationId !== expectedConversationId) || typeof value.type !== "string" || typeof value.body !== "string"
        || !validDateText(value.createdAt) || typeof value.mine !== "boolean" || !Array.isArray(value.reactions) || !Array.isArray(value.attachments)
        || (value.editedAt !== null && value.editedAt !== undefined && !validDateText(value.editedAt))
        || (value.replyToId !== null && value.replyToId !== undefined && typeof value.replyToId !== "string")) return [];
      const attachments = privateMessageAttachments(value.attachments);
      if (!attachments) return [];
      const created = new Date(value.createdAt);
      return [{ id: value.id, body: value.body, mine: value.mine, deliveredAt: value.mine && validDateText(value.deliveredAt) ? value.deliveredAt : null, readAt: value.mine && validDateText(value.readAt) ? value.readAt : null, sender: value.mine ? "You" : "Anonymous member", type: value.type, edited: Boolean(value.editedAt), createdAt: created.toISOString(), time: created.toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" }), attachments, replyToId: typeof value.replyToId === "string" ? value.replyToId : undefined, reactions: adaptMessageReactions(value.reactions, currentUserId) }];
    }
    const sender = record(value.sender);
    const profile = record(sender?.profile);
    const senderName = [profile?.firstName, profile?.lastName].filter((part): part is string => typeof part === "string").join(" ");
    const created = validDateText(value.createdAt) ? new Date(value.createdAt) : null;
    const attachments = privateMessageAttachments(value.attachments ?? []);
    if (!attachments) return [];
    return [{ id: value.id, body: typeof value.sanitizedBody === "string" ? value.sanitizedBody : typeof value.body === "string" ? value.body : "", mine: value.senderId === currentUserId, sender: value.senderId === currentUserId ? "You" : senderName || "Connection", avatarUrl: typeof profile?.avatarUrl === "string" ? profile.avatarUrl : null, replyToId: typeof value.replyToId === "string" ? value.replyToId : undefined, reactions: adaptMessageReactions(value.reactions, currentUserId), deliveredAt: value.senderId === currentUserId && validDateText(value.deliveredAt) ? value.deliveredAt : null, readAt: value.senderId === currentUserId && validDateText(value.readAt) ? value.readAt : null, type: typeof value.type === "string" ? value.type : "TEXT", edited: Boolean(value.editedAt), createdAt: created ? created.toISOString() : "", time: created ? created.toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" }) : "Now", attachments }];
  });
}

function opportunityBudget(value: Record<string, unknown>): string | undefined {
  const amount = (input: unknown) => {
    if (typeof input !== "number" && (typeof input !== "string" || !/^\d+(\.\d+)?$/.test(input.trim()))) return null;
    const parsed = Number(input);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };
  const minimum = amount(value.budgetMin);
  const maximum = amount(value.budgetMax);
  if ((minimum === null && maximum === null) || (minimum !== null && maximum !== null && minimum > maximum)) return undefined;
  const format = (input: number) => input.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const currency = text(value.currency).trim().toUpperCase();
  const currencyKnown = /^[A-Z]{3}$/.test(currency);
  const prefix = currencyKnown ? `${currency} ` : "";
  let range: string;
  if (minimum !== null && maximum !== null) range = `${prefix}${minimum === maximum ? format(minimum) : `${format(minimum)}–${format(maximum)}`}`;
  else if (minimum !== null) range = `From ${prefix}${format(minimum)}`;
  else if (maximum !== null) range = `Up to ${prefix}${format(maximum)}`;
  else return undefined;
  return currencyKnown ? range : `${range} (currency not specified)`;
}

export function adaptOpportunities(payload: unknown, viewerId?: string): OpportunitySummary[] {
  const root = record(payload);
  const source = Array.isArray(payload) ? payload : root && Array.isArray(root.opportunities) ? root.opportunities : [];
  return source.flatMap((item, index) => {
    const value = record(item);
    if (!value) return [];
    const creator = record(value.creator);
    const creatorProfile = record(creator?.profile);
    const applications = Array.isArray(value.applications) ? value.applications : [];
    const saves = Array.isArray(value.saves) ? value.saves : [];
    return [{
      id: text(value.id, `opportunity-${index}`),
      title: text(value.title, "Untitled opportunity"),
      organization: text(value.organization, [text(creatorProfile?.firstName), text(creatorProfile?.lastName)].filter(Boolean).join(" ") || text(creator?.name, "Kinlume community")),
      type: text(value.type, "Collaboration").replaceAll("_", " "),
      location: text(value.location, value.remote === true ? "Remote" : "Location flexible"),
      mode: value.remote === true ? "Remote" : text(value.mode, "Flexible"),
      match: Math.min(100, Math.max(0, Math.round(number(value.matchScore, number(value.match))))),
      skills: namedItems(value.skills).slice(0, 4),
      deadline: (() => {
        if (typeof value.deadline !== "string") return "Open now";
        const deadline = new Date(value.deadline);
        return Number.isNaN(deadline.getTime()) ? "Deadline not available" : `Closes ${deadline.toLocaleDateString("en", { month: "short", day: "numeric" })}`;
      })(),
      description: text(value.description, "Description not shared."),
      reasons: [...new Set(strings(value.why).map((reason) => reason.trim()).filter(Boolean))].slice(0, 3),
      budget: opportunityBudget(value),
      saved: value.saved === true || value.isSaved === true || saves.length > 0,
      applied: value.applied === true || value.hasApplied === true || applications.length > 0,
      owner: Boolean(viewerId && text(creator?.id) === viewerId) || value.owner === true || value.isOwner === true,
      status: text(value.status, "OPEN"),
      expired: typeof value.deadline === "string" && new Date(value.deadline).getTime() <= Date.now(),
    }];
  });
}

export function adaptCircles(payload: unknown): CircleSummary[] {
  const root = record(payload);
  const source = Array.isArray(payload) ? payload : root && Array.isArray(root.circles) ? root.circles : [];
  return source.flatMap((item, index) => {
    const value = record(item);
    if (!value) return [];
    const counts = record(value._count);
    const memberships = Array.isArray(value.members) ? value.members : [];
    const currentMembership = memberships.map(record).find((membership) => membership && typeof membership.status === "string");
    const membershipStatus = text(currentMembership?.status) || undefined;
    const visibility = value.visibility === "PUBLIC" || value.visibility === "PRIVATE" || value.visibility === "INVITE_ONLY" ? value.visibility : undefined;
    return [{
      id: text(value.id, `circle-${index}`), name: text(value.name, "Kinlume Circle"),
      description: text(value.description, "Description not shared."), members: number(value.memberCount, number(counts?.members)),
      activeToday: number(value.activeToday), tags: strings(value.tags).slice(0, 4), accent: accents[index % accents.length] ?? "green",
      joined: Boolean(value.joined || value.isMember || membershipStatus === "ACTIVE"), membershipStatus,
      category: text(value.category) || undefined, visibility,
      invited: Boolean(text(currentMembership?.invitedAt))
    }];
  });
}

export function adaptEvents(payload: unknown): EventSummary[] {
  const root = record(payload);
  const source = Array.isArray(payload) ? payload : root && Array.isArray(root.events) ? root.events : [];
  return source.flatMap((item, index) => {
    const value = record(item);
    if (!value) return [];
    const counts = record(value._count);
    const attendees = Array.isArray(value.attendees) ? value.attendees : [];
    const organizer = record(value.organizer);
    const organizerProfile = record(organizer?.profile);
    const date = new Date(text(value.startsAt, text(value.date)));
    const validDate = !Number.isNaN(date.getTime());
    return [{
      id: text(value.id, `event-${index}`), title: text(value.title, "Kinlume event"), organizer: text(value.organizerName, [text(organizerProfile?.firstName), text(organizerProfile?.lastName)].filter(Boolean).join(" ") || "Kinlume community"),
      day: validDate ? String(date.getDate()).padStart(2, "0") : "TBD", month: validDate ? date.toLocaleString("en", { month: "short" }).toUpperCase() : "SOON",
      time: validDate ? date.toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" }) : text(value.time, "Time to be announced"),
      location: text(value.location, value.mode === "ONLINE" ? "Online" : "Location to be announced"), mode: text(value.mode, "In person").replaceAll("_", " ").toLowerCase().replace(/^./, (character) => character.toUpperCase()),
      attendees: number(value.attendeeCount, number(counts?.attendees)), capacity: number(value.capacity, Math.max(1, number(counts?.attendees))), tags: strings(value.tags).slice(0, 3), attending: Boolean(value.attending || attendees.some((attendee) => ["RSVP", "ATTENDING"].includes(text(record(attendee)?.status)))),
      rsvpStatus: text(record(attendees[0])?.status) || undefined,
      availableSpots: typeof value.availableSpots === "number" && Number.isFinite(value.availableSpots) ? Math.max(0, value.availableSpots) : undefined,
      isFull: typeof value.isFull === "boolean" ? value.isFull : undefined,
      unlimited: value.capacity === null || value.capacity === undefined,
      startsAt: validDate ? date.toISOString() : undefined,
      cancelledAt: text(value.cancelledAt) || null,
      owner: value.owner === true,
    }];
  });
}
