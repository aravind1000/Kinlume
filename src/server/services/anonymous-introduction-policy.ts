import { Prisma } from "@prisma/client";
import { canViewField, type FieldVisibility } from "@/domain/privacy";
import { currentNotificationCopy } from "@/domain/notification-branding";
import { isAllowedReactionEmoji } from "@/lib/validation/messaging";

const CONTACT_PHRASES = [
  /\b(?:call|text|whats(?:app)?|telegram|signal|email|dm|message)\s+me\b/i,
  /\b(?:phone|mobile|email|contact)\s+(?:number|address|details?|info(?:rmation)?)\b/i,
  /\b(?:share|send|give)\s+(?:me\s+)?(?:your\s+)?(?:phone|mobile|email|contact|handle|username)\b/i,
] as const;
const HANDLE_VALUE = String.raw`@?[\p{L}\p{N}][\p{L}\p{N}_.-]{2,29}`;
const IDENTIFIER_END = String.raw`(?=$|[^\p{L}\p{N}_])`;
const STANDALONE_SOCIAL_HANDLE = new RegExp(
  String.raw`(^|[^\p{L}\p{N}_])@[\p{L}\p{N}][\p{L}\p{N}_.-]{2,29}${IDENTIFIER_END}`,
  "iu",
);
const KNOWN_CONTACT_PLATFORM = String.raw`(?:instagram|linkedin|twitter|x|discord|telegram|whatsapp|signal|github|gitlab|bluesky|mastodon|threads|tiktok|facebook|wechat|line)`;
const CONTACT_REQUEST_END = String.raw`(?=\s*(?:$|[?!.,;:]|please\b|with\s+me\b))`;
const EXPLICIT_IDENTITY_DISCLOSURES = [
  new RegExp(
    String.raw`(^|[^\p{L}\p{N}_])(?:my|our)\s+(?:username|handle|account)\s*(?:is|:)\s*${HANDLE_VALUE}${IDENTIFIER_END}`,
    "iu",
  ),
  new RegExp(
    String.raw`(^|[^\p{L}\p{N}_])(?:find|reach|contact|message|follow)\s+me\s+(?:on|at)\s+${KNOWN_CONTACT_PLATFORM}\s*(?:(?:is|:|-)\s*)?${HANDLE_VALUE}${IDENTIFIER_END}`,
    "iu",
  ),
  new RegExp(
    String.raw`(^|[^\p{L}\p{N}_])(?:my|your|our)\s+${KNOWN_CONTACT_PLATFORM}\s*(?:(?:handle|username|account)\s*)?(?:is\s+|:\s*)${HANDLE_VALUE}${IDENTIFIER_END}`,
    "iu",
  ),
  new RegExp(
    String.raw`(^|[^\p{L}\p{N}_])(?:what\s+is\s+your|(?:share|send|give)\s+(?:me\s+)?your)\s+${KNOWN_CONTACT_PLATFORM}(?:\s+(?:handle|username|account))?${CONTACT_REQUEST_END}`,
    "iu",
  ),
] as const;
const COMMON_TOKENS = new Set(["the", "and", "for", "you", "your", "with", "from", "this", "that", "kinlume", "nexion", "member", "user"]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function identityTokens(values: readonly string[]): string[] {
  const tokens = new Set<string>();
  for (const raw of values) {
    const value = raw.trim().toLocaleLowerCase("en-US");
    if (!value) continue;
    // The full address is handled by the email expression. Only the local
    // part is an identity signal; domain words such as `test` are ordinary
    // conversation vocabulary and must never become participant tokens.
    const identityValue = value.includes("@") ? value.split("@")[0] ?? "" : value;
    for (const token of [identityValue, ...identityValue.split(/[^\p{L}\p{N}_-]+/u)]) {
      const clean = token.trim();
      if (clean.length >= 3 && !COMMON_TOKENS.has(clean)) tokens.add(clean);
    }
  }
  return [...tokens];
}

export function containsPreRevealContactInfo(text: string, knownIdentityValues: readonly string[] = []): boolean {
  const normalized = text.normalize("NFKC");
  if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(normalized)) return true;
  if (/\b(?:https?:\/\/|www\.)\S+/i.test(normalized)) return true;
  if (/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?:\/\S*)?\b/i.test(normalized)) return true;
  if (STANDALONE_SOCIAL_HANDLE.test(normalized)) return true;
  if (/(?:\+?\d[\s().-]*){7,}/.test(normalized)) return true;
  if (EXPLICIT_IDENTITY_DISCLOSURES.some((pattern) => pattern.test(normalized))) return true;
  if (CONTACT_PHRASES.some((pattern) => pattern.test(normalized))) return true;
  return identityTokens(knownIdentityValues).some((token) => new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(token)}([^\\p{L}\\p{N}_]|$)`, "iu").test(normalized));
}

export function isAnonymousIntroductionUniquenessConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") return false;
  const target = error.meta?.target;
  if (typeof target === "string") return ["AnonymousIntroduction_matchId_key", "AnonymousIntroduction_pairKey_key"].includes(target);
  return Array.isArray(target) && target.length === 1 && ["matchId", "pairKey"].includes(String(target[0]));
}

type ProjectableParticipant = {
  id: string;
  userId: string;
  status: string;
  anonymousLabel: string | null;
  revealConsentAt: Date | null;
  joinedAt: Date;
};

type ExplicitIdentity = { id: string; name: string; avatarUrl: string | null; headline: string | null };

type RevealableIdentity = {
  id: string;
  profile: { firstName: string; lastName: string; avatarUrl: string | null; headline: string | null } | null;
  preference: { defaultProfileVisibility: FieldVisibility } | null;
  profilePrivacy: Array<{ field: string; visibility: FieldVisibility }>;
};

/**
 * Mutual reveal identifies the other participant; it does not override the
 * member's field-level profile policy. A revealed anonymous conversation is a
 * connection context only when its connection was actually created.
 */
export function projectRevealedAnonymousIdentity(user: RevealableIdentity, connectionContext: boolean): ExplicitIdentity {
  const privacy = new Map(user.profilePrivacy.map(({ field, visibility }) => [field, visibility]));
  const viewer = connectionContext ? { kind: "CONNECTION" as const } : { kind: "PUBLIC" as const };
  const visible = (field: string) => canViewField(
    privacy.get(field) ?? user.preference?.defaultProfileVisibility ?? "PUBLIC",
    viewer,
  );
  const name = visible("name")
    ? [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(" ")
    : "";
  return {
    id: user.id,
    name: name || "Kinlume member",
    avatarUrl: visible("avatarUrl") ? user.profile?.avatarUrl ?? null : null,
    headline: visible("headline") ? user.profile?.headline ?? null : null,
  };
}

export function projectAnonymousParticipant(participant: ProjectableParticipant, viewerId: string, revealed: boolean, identity: ExplicitIdentity | null) {
  const isViewer = participant.userId === viewerId;
  if (!revealed) return isViewer
    ? { isViewer: true as const, anonymousLabel: participant.anonymousLabel, revealConsented: Boolean(participant.revealConsentAt) }
    : { isViewer: false as const, anonymousLabel: participant.anonymousLabel };
  return {
    isViewer,
    anonymousLabel: participant.anonymousLabel,
    revealConsented: Boolean(participant.revealConsentAt),
    user: identity,
  };
}

type ProjectableMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  type: string;
  body: string;
  sanitizedBody?: string;
  createdAt: Date;
  editedAt: Date | null;
  deletedAt?: Date | null;
  replyToId: string | null;
  reactions: Array<{ id?: string; messageId?: string; userId: string; emoji: string; createdAt: Date }>;
  attachments: unknown[];
};

export type AnonymousMessageDto = {
  id: string;
  conversationId: string;
  type: string;
  body: string;
  createdAt: Date;
  editedAt: Date | null;
  replyToId: string | null;
  mine: boolean;
  reactions: Array<{ emoji: string; mine: boolean; createdAt: Date }>;
  attachments: unknown[];
  senderId?: never;
  sender?: never;
  sanitizedBody?: never;
};

export function projectAnonymousMessage(message: ProjectableMessage, viewerId: string, revealed: boolean): AnonymousMessageDto {
  return {
    id: message.id,
    conversationId: message.conversationId,
    type: message.type,
    body: message.body,
    createdAt: message.createdAt,
    editedAt: message.editedAt,
    replyToId: message.replyToId,
    mine: message.senderId === viewerId,
    reactions: message.reactions
      .filter((reaction) => revealed || isAllowedReactionEmoji(reaction.emoji))
      .map((reaction) => ({ emoji: reaction.emoji, mine: reaction.userId === viewerId, createdAt: reaction.createdAt })),
    attachments: revealed ? message.attachments : [],
  };
}

export function projectAnonymousNotification(notification: { id: string; type: string; title: string; body: string; actionUrl: string | null; readAt: Date | null; createdAt: Date }) {
  return {
    id: notification.id,
    type: notification.type,
    ...currentNotificationCopy(notification),
    actionUrl: notification.actionUrl,
    readAt: notification.readAt,
    createdAt: notification.createdAt,
  };
}
