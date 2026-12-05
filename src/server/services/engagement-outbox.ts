import { createHash, randomUUID } from "node:crypto";
import type { EmailJob, Notification, NotificationCategory, NotificationType, Prisma } from "@prisma/client";
import { z } from "zod";
import { normalizeEmail } from "@/lib/security/sanitize";
import {
  EMAIL_TEMPLATE_KEYS,
  validateEmailTemplateRequest,
  type EmailTemplateKey,
  type EmailTemplateRequest,
} from "@/server/email/templates";
import {
  EMAIL_QUEUE_CRYPTO_VERSION,
  encryptEmailQueuePayload,
  getEmailQueueKeyring,
  type EmailQueueKeyring,
} from "@/server/services/email-queue-crypto";
import {
  NOTIFICATION_CATEGORIES,
  emailTemplateSupportsCategory,
} from "@/server/services/notification-category-registry";

const identifier = z.string().trim().min(1).max(191);
const nullableIdentifier = identifier.nullable().optional();

export const engagementSourceTypes = [
  "USER",
  "VERIFICATION_TOKEN",
  "CONNECTION_REQUEST",
  "CONNECTION",
  "CONVERSATION",
  "MESSAGE",
  "ANONYMOUS_INTRODUCTION",
  "OPPORTUNITY",
  "OPPORTUNITY_APPLICATION",
  "CIRCLE",
  "CIRCLE_MEMBERSHIP",
  "CIRCLE_POST",
  "CIRCLE_COMMENT",
  "EVENT",
  "EVENT_ATTENDEE",
  "CONSTELLATION",
  "CONSTELLATION_MEMBER",
  "CONSTELLATION_MESSAGE",
  "REFERRAL",
  "MODERATION_ACTION",
] as const;

const sourceTypeSchema = z.enum(engagementSourceTypes);
export type EngagementSourceType = z.infer<typeof sourceTypeSchema>;

const payloadSchemas = {
  AUTH_VERIFICATION_REQUESTED: z.object({}).strict(),
  AUTH_PASSWORD_RESET_REQUESTED: z.object({}).strict(),
  CONNECTION_REQUESTED: z.object({ requestId: identifier }).strict(),
  CONNECTION_ACCEPTED: z.object({ connectionId: identifier, conversationId: identifier.optional() }).strict(),
  MESSAGE_CREATED: z.object({ conversationId: identifier, messageId: identifier }).strict(),
  MESSAGE_UPDATED: z.object({ conversationId: identifier, messageId: identifier }).strict(),
  MESSAGE_DELETED: z.object({ conversationId: identifier, messageId: identifier }).strict(),
  MESSAGE_REACTION_CHANGED: z.object({ conversationId: identifier, messageId: identifier }).strict(),
  CONVERSATION_HISTORY_CLEARED: z.object({}).strict(),
  ANONYMOUS_MESSAGE_CREATED: z.object({}).strict(),
  ANONYMOUS_MESSAGE_UPDATED: z.object({}).strict(),
  ANONYMOUS_MESSAGE_DELETED: z.object({}).strict(),
  ANONYMOUS_MESSAGE_REACTION_CHANGED: z.object({}).strict(),
  ANONYMOUS_INTRODUCTION_REQUESTED: z.object({ anonymousIntroductionId: identifier }).strict(),
  ANONYMOUS_INTRODUCTION_UPDATED: z.object({ anonymousIntroductionId: identifier, conversationId: identifier.optional() }).strict(),
  ANONYMOUS_CONVERSATION_UPDATED: z.object({ conversationId: identifier }).strict(),
  OPPORTUNITY_CREATED: z.object({ opportunityId: identifier }).strict(),
  OPPORTUNITY_UPDATED: z.object({ opportunityId: identifier }).strict(),
  OPPORTUNITY_APPLICATION_CREATED: z.object({ opportunityId: identifier, applicationId: identifier }).strict(),
  OPPORTUNITY_APPLICATION_UPDATED: z.object({ opportunityId: identifier, applicationId: identifier, status: z.string().trim().min(1).max(40) }).strict(),
  CIRCLE_MEMBERSHIP_CHANGED: z.object({ circleId: identifier, membershipId: identifier, status: z.string().trim().min(1).max(40) }).strict(),
  CIRCLE_ACTIVITY_CREATED: z.object({ circleId: identifier, postId: identifier.optional(), commentId: identifier.optional() }).strict(),
  EVENT_UPDATED: z.object({ eventId: identifier }).strict(),
  EVENT_CANCELLED: z.object({ eventId: identifier }).strict(),
  EVENT_RSVP_CHANGED: z.object({ eventId: identifier, status: z.string().trim().min(1).max(40) }).strict(),
  CONSTELLATION_INVITATION_CREATED: z.object({ constellationId: identifier, membershipId: identifier }).strict(),
  CONSTELLATION_INVITATION_UPDATED: z.object({ constellationId: identifier, membershipId: identifier, status: z.string().trim().min(1).max(40) }).strict(),
  CONSTELLATION_MESSAGE_CREATED: z.object({ constellationId: identifier, messageId: identifier }).strict(),
  REFERRAL_INVITATION_CREATED: z.object({ referralId: identifier }).strict(),
  MODERATION_NOTICE_CREATED: z.object({ moderationActionId: identifier }).strict(),
} as const;

export type EngagementEventType = keyof typeof payloadSchemas;

export const engagementEventTypes = Object.freeze(Object.keys(payloadSchemas) as EngagementEventType[]);

export const engagementEventSourceTypes = {
  AUTH_VERIFICATION_REQUESTED: ["VERIFICATION_TOKEN"],
  AUTH_PASSWORD_RESET_REQUESTED: ["VERIFICATION_TOKEN"],
  CONNECTION_REQUESTED: ["CONNECTION_REQUEST"],
  CONNECTION_ACCEPTED: ["CONNECTION"],
  MESSAGE_CREATED: ["MESSAGE"],
  MESSAGE_UPDATED: ["MESSAGE"],
  MESSAGE_DELETED: ["MESSAGE"],
  MESSAGE_REACTION_CHANGED: ["MESSAGE"],
  CONVERSATION_HISTORY_CLEARED: ["CONVERSATION"],
  ANONYMOUS_MESSAGE_CREATED: ["CONVERSATION"],
  ANONYMOUS_MESSAGE_UPDATED: ["CONVERSATION"],
  ANONYMOUS_MESSAGE_DELETED: ["CONVERSATION"],
  ANONYMOUS_MESSAGE_REACTION_CHANGED: ["CONVERSATION"],
  ANONYMOUS_INTRODUCTION_REQUESTED: ["ANONYMOUS_INTRODUCTION"],
  ANONYMOUS_INTRODUCTION_UPDATED: ["ANONYMOUS_INTRODUCTION"],
  ANONYMOUS_CONVERSATION_UPDATED: ["CONVERSATION"],
  OPPORTUNITY_CREATED: ["OPPORTUNITY"],
  OPPORTUNITY_UPDATED: ["OPPORTUNITY"],
  OPPORTUNITY_APPLICATION_CREATED: ["OPPORTUNITY_APPLICATION"],
  OPPORTUNITY_APPLICATION_UPDATED: ["OPPORTUNITY_APPLICATION"],
  CIRCLE_MEMBERSHIP_CHANGED: ["CIRCLE_MEMBERSHIP"],
  CIRCLE_ACTIVITY_CREATED: ["CIRCLE_POST", "CIRCLE_COMMENT"],
  EVENT_UPDATED: ["EVENT"],
  EVENT_CANCELLED: ["EVENT"],
  EVENT_RSVP_CHANGED: ["EVENT_ATTENDEE"],
  CONSTELLATION_INVITATION_CREATED: ["CONSTELLATION_MEMBER"],
  CONSTELLATION_INVITATION_UPDATED: ["CONSTELLATION_MEMBER"],
  CONSTELLATION_MESSAGE_CREATED: ["CONSTELLATION_MESSAGE"],
  REFERRAL_INVITATION_CREATED: ["REFERRAL"],
  MODERATION_NOTICE_CREATED: ["MODERATION_ACTION"],
} as const satisfies Record<EngagementEventType, readonly EngagementSourceType[]>;

type PayloadFor<T extends EngagementEventType> = z.infer<(typeof payloadSchemas)[T]>;

export type EngagementEventInput<T extends EngagementEventType = EngagementEventType> = {
  idempotencyKey: string;
  recipientId: string;
  actorId?: string | null;
  type: T;
  sourceType: EngagementSourceType;
  sourceId: string;
  payload: PayloadFor<T>;
  occurredAt?: Date;
  expiresAt?: Date;
};

const commonEventSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(255),
  recipientId: identifier,
  actorId: nullableIdentifier,
  type: z.enum(engagementEventTypes as [EngagementEventType, ...EngagementEventType[]]),
  sourceType: sourceTypeSchema,
  sourceId: identifier,
  payload: z.unknown(),
  occurredAt: z.date().optional(),
  expiresAt: z.date().optional(),
}).strict();

type ParsedEvent = Omit<EngagementEventInput, "payload" | "occurredAt" | "expiresAt"> & {
  payload: Prisma.InputJsonValue;
  occurredAt: Date;
  expiresAt: Date;
};

const EVENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;

function parseEvent(input: EngagementEventInput): ParsedEvent {
  const common = commonEventSchema.safeParse(input);
  if (!common.success) throw new Error("Invalid engagement event input");
  const payload = payloadSchemas[common.data.type].safeParse(common.data.payload);
  if (!payload.success) throw new Error("Invalid engagement event payload");
  const allowedSources = engagementEventSourceTypes[common.data.type] as readonly EngagementSourceType[];
  if (!allowedSources.includes(common.data.sourceType)) throw new Error("Invalid engagement event source");
  if (common.data.type === "CONVERSATION_HISTORY_CLEARED" && common.data.actorId != null) throw new Error("Conversation history events must not expose an actor");
  const occurredAt = common.data.occurredAt ?? new Date();
  const expiresAt = common.data.expiresAt ?? new Date(occurredAt.getTime() + EVENT_RETENTION_MS);
  if (expiresAt <= occurredAt) throw new Error("Invalid engagement event expiry");
  return {
    ...common.data,
    actorId: common.data.actorId ?? null,
    payload: payload.data as Prisma.InputJsonValue,
    occurredAt,
    expiresAt,
  } as ParsedEvent;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(",")}}`;
}

function equalJson(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export const emailAuthorizationTypes = [
  "EMAIL_VERIFICATION_TOKEN",
  "PASSWORD_RESET_TOKEN",
  "CONNECTION_REQUEST",
  "CONNECTION",
  "REFERRAL",
  "OPPORTUNITY",
  "EVENT",
  "MODERATION_ACTION",
  "DIGEST",
] as const;

export type EmailAuthorizationType = (typeof emailAuthorizationTypes)[number];

const templateAuthorization = {
  EMAIL_VERIFICATION: "EMAIL_VERIFICATION_TOKEN",
  PASSWORD_RESET: "PASSWORD_RESET_TOKEN",
  CONNECTION_REQUEST: "CONNECTION_REQUEST",
  CONNECTION_ACCEPTED: "CONNECTION",
  REFERRAL_INVITATION: "REFERRAL",
  OPPORTUNITY_MATCH: "OPPORTUNITY",
  EVENT_REMINDER: "EVENT",
  MODERATION_NOTICE: "MODERATION_ACTION",
  DIGEST: "DIGEST",
} as const satisfies Record<EmailTemplateKey, EmailAuthorizationType>;

type TemplateRequest<K extends EmailTemplateKey> = Extract<EmailTemplateRequest, { templateKey: K }>;
type QueueEmailTemplateFields<K extends EmailTemplateKey> = {
  templateKey: K;
  templateVersion: TemplateRequest<K>["templateVersion"];
  templateData: TemplateRequest<K>["data"];
  authorizationType: (typeof templateAuthorization)[K];
};

type QueueEmailCommonInput = {
  idempotencyKey: string;
  recipient: string;
  recipientUserId?: string | null;
  requestedByUserId?: string | null;
  category: NotificationCategory;
  sourceId: string;
};

export type QueueEmailInput = QueueEmailCommonInput & {
  [K in EmailTemplateKey]: QueueEmailTemplateFields<K>;
}[EmailTemplateKey];

const queueEmailInputSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(255),
  recipient: z.string().trim().email().max(320).transform(normalizeEmail),
  recipientUserId: nullableIdentifier,
  requestedByUserId: nullableIdentifier,
  category: z.enum(NOTIFICATION_CATEGORIES),
  authorizationType: z.enum(emailAuthorizationTypes),
  sourceId: identifier,
  templateKey: z.enum(EMAIL_TEMPLATE_KEYS),
  templateVersion: z.number().int().positive(),
  templateData: z.unknown(),
}).strict();

type ParsedEmailJob = {
  idempotencyKey: string;
  recipient: string;
  recipientUserId: string | null;
  requestedByUserId: string | null;
  category: NotificationCategory;
  authorizationType: EmailAuthorizationType;
  sourceId: string;
  templateKey: EmailTemplateKey;
  templateVersion: number;
  templateData: EmailTemplateRequest["data"];
};

function invalidEmailJobInput(): Error {
  return new Error("Invalid email job input");
}

function parseEmailJob(input: QueueEmailInput): ParsedEmailJob {
  const common = queueEmailInputSchema.safeParse(input);
  if (
    !common.success
    || templateAuthorization[common.data.templateKey] !== common.data.authorizationType
    || !emailTemplateSupportsCategory(common.data.templateKey, common.data.category)
  ) {
    throw invalidEmailJobInput();
  }
  let template: EmailTemplateRequest;
  try {
    template = validateEmailTemplateRequest({
      templateKey: common.data.templateKey,
      templateVersion: common.data.templateVersion,
      data: common.data.templateData,
    });
  } catch {
    throw invalidEmailJobInput();
  }
  return {
    idempotencyKey: common.data.idempotencyKey,
    recipient: common.data.recipient,
    recipientUserId: common.data.recipientUserId ?? null,
    requestedByUserId: common.data.requestedByUserId ?? null,
    category: common.data.category,
    authorizationType: common.data.authorizationType,
    sourceId: common.data.sourceId,
    templateKey: template.templateKey,
    templateVersion: template.templateVersion,
    templateData: template.data,
  };
}

function emailJobInputDigest(input: ParsedEmailJob): string {
  return createHash("sha256").update(canonicalJson({
    format: "nexion-email-job-input-v1",
    idempotencyKey: input.idempotencyKey,
    recipient: input.recipient,
    recipientUserId: input.recipientUserId,
    requestedByUserId: input.requestedByUserId,
    category: input.category,
    authorizationType: input.authorizationType,
    sourceId: input.sourceId,
    templateKey: input.templateKey,
    templateVersion: input.templateVersion,
    templateData: input.templateData,
  })).digest("hex");
}

function emailJobMatches(row: EmailJob, input: ParsedEmailJob, inputDigest: string): boolean {
  return row.idempotencyKey === input.idempotencyKey
    && row.inputDigest === inputDigest
    && row.recipientUserId === input.recipientUserId
    && row.requestedByUserId === input.requestedByUserId
    && row.category === input.category
    && row.authorizationType === input.authorizationType
    && row.sourceId === input.sourceId
    && row.templateKey === input.templateKey
    && row.templateVersion === input.templateVersion;
}

export class EngagementOutboxCollisionError extends Error {
  readonly code = "ENGAGEMENT_IDEMPOTENCY_COLLISION";

  constructor() {
    super("Engagement idempotency key collides with different immutable data");
    this.name = "EngagementOutboxCollisionError";
  }
}

export async function queueEmail(
  tx: Prisma.TransactionClient,
  input: QueueEmailInput,
  keyring?: EmailQueueKeyring,
): Promise<EmailJob> {
  const parsed = parseEmailJob(input);
  // Prisma may emulate upsert for this bytes-heavy model, which can surface a
  // unique-key race under concurrent exact retries. Serialize only this opaque
  // idempotency key inside the caller's transaction; no domain/user lock is
  // acquired and hash collisions merely reduce concurrency safely.
  await tx.$queryRaw<Array<{ locked: boolean }>>`
    WITH "email_job_key_lock" AS (
      SELECT pg_advisory_xact_lock(hashtextextended(${parsed.idempotencyKey}, 6842058731::bigint))
    )
    SELECT TRUE AS "locked" FROM "email_job_key_lock"
  `;
  const id = randomUUID();
  const inputDigest = emailJobInputDigest(parsed);
  const encrypted = encryptEmailQueuePayload(keyring ?? getEmailQueueKeyring(), {
    purpose: "job-payload",
    recordId: id,
    idempotencyKey: parsed.idempotencyKey,
    templateKey: parsed.templateKey,
    templateVersion: parsed.templateVersion,
    cryptoVersion: EMAIL_QUEUE_CRYPTO_VERSION,
  }, {
    recipient: parsed.recipient,
    templateData: parsed.templateData,
  });
  const row = await tx.emailJob.upsert({
    where: { idempotencyKey: parsed.idempotencyKey },
    update: {},
    create: {
      id,
      idempotencyKey: parsed.idempotencyKey,
      inputDigest,
      recipientUserId: parsed.recipientUserId,
      requestedByUserId: parsed.requestedByUserId,
      category: parsed.category,
      templateKey: parsed.templateKey,
      templateVersion: parsed.templateVersion,
      authorizationType: parsed.authorizationType,
      sourceId: parsed.sourceId,
      cryptoVersion: encrypted.cryptoVersion,
      encryptionKeyId: encrypted.keyId,
      encryptedPayload: new Uint8Array(encrypted.ciphertext),
      nonce: new Uint8Array(encrypted.nonce),
      authTag: new Uint8Array(encrypted.authTag),
    },
  });
  if (!emailJobMatches(row, parsed, inputDigest)) throw new EngagementOutboxCollisionError();
  return row;
}

function eventMatches(row: {
  recipientId: string;
  actorId: string | null;
  eventType: string;
  sourceType: string;
  sourceId: string;
  payload: unknown;
}, input: ParsedEvent): boolean {
  return row.recipientId === input.recipientId
    && row.actorId === input.actorId
    && row.eventType === input.type
    && row.sourceType === input.sourceType
    && row.sourceId === input.sourceId
    && equalJson(row.payload, input.payload);
}

export async function appendEngagementEvent(
  tx: Prisma.TransactionClient,
  input: EngagementEventInput,
): Promise<{ sequence: bigint; id: string }> {
  const parsed = parseEvent(input);
  const row = await tx.engagementEvent.upsert({
    where: { idempotencyKey: parsed.idempotencyKey },
    update: {},
    create: {
      recipientId: parsed.recipientId,
      actorId: parsed.actorId,
      eventType: parsed.type,
      sourceType: parsed.sourceType,
      sourceId: parsed.sourceId,
      payload: parsed.payload,
      idempotencyKey: parsed.idempotencyKey,
      occurredAt: parsed.occurredAt,
      expiresAt: parsed.expiresAt,
    },
  });
  if (!eventMatches(row, parsed)) throw new EngagementOutboxCollisionError();
  return { sequence: row.sequence, id: row.id };
}

export async function appendEngagementEvents(
  tx: Prisma.TransactionClient,
  inputs: readonly EngagementEventInput[],
): Promise<Array<{ sequence: bigint; id: string }>> {
  const ordered = [...inputs].sort((left, right) => (
    left.recipientId.localeCompare(right.recipientId)
    || left.idempotencyKey.localeCompare(right.idempotencyKey)
  ));
  const results = [];
  for (const input of ordered) results.push(await appendEngagementEvent(tx, input));
  return results;
}

const notificationInputSchema = z.object({
  type: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(180),
  body: z.string().trim().min(1).max(500),
  actionUrl: z.string().trim().max(500).refine((value) => value.startsWith("/"), "must be an application-relative URL").optional(),
  metadata: z.unknown().optional(),
}).strict();

export type NotificationEventInput<T extends EngagementEventType = EngagementEventType> = EngagementEventInput<T> & {
  notification: {
    type: NotificationType;
    title: string;
    body: string;
    actionUrl?: string;
    metadata?: PayloadFor<T>;
  };
};

function notificationMatches(
  row: Pick<Notification, "userId" | "actorId" | "type" | "title" | "body" | "actionUrl" | "metadata">,
  input: ParsedEvent,
  notification: z.infer<typeof notificationInputSchema>,
): boolean {
  return row.userId === input.recipientId
    && row.actorId === input.actorId
    && row.type === notification.type
    && row.title === notification.title
    && row.body === notification.body
    && row.actionUrl === (notification.actionUrl ?? null)
    && equalJson(row.metadata, notification.metadata ?? input.payload);
}

export async function createNotificationWithEvent<T extends EngagementEventType>(
  tx: Prisma.TransactionClient,
  input: NotificationEventInput<T>,
): Promise<{ event: { sequence: bigint; id: string }; notification: Notification }> {
  const { notification: rawNotification, ...eventInput } = input;
  const parsedEvent = parseEvent(eventInput as EngagementEventInput);
  const notification = notificationInputSchema.parse(rawNotification);
  if (notification.metadata !== undefined && !equalJson(notification.metadata, parsedEvent.payload)) {
    throw new Error("Notification metadata must match the privacy-safe engagement payload");
  }
  const event = await appendEngagementEvent(tx, eventInput as EngagementEventInput);
  const row = await tx.notification.upsert({
    where: { idempotencyKey: parsedEvent.idempotencyKey },
    update: {},
    create: {
      userId: parsedEvent.recipientId,
      actorId: parsedEvent.actorId,
      type: notification.type as NotificationType,
      title: notification.title,
      body: notification.body,
      actionUrl: notification.actionUrl,
      metadata: (notification.metadata ?? parsedEvent.payload) as Prisma.InputJsonValue,
      idempotencyKey: parsedEvent.idempotencyKey,
    },
  });
  if (!notificationMatches(row, parsedEvent, notification)) throw new EngagementOutboxCollisionError();
  return { event, notification: row };
}

export async function createNotificationsWithEvents(
  tx: Prisma.TransactionClient,
  inputs: readonly NotificationEventInput[],
): Promise<Array<{ event: { sequence: bigint; id: string }; notification: Notification }>> {
  const ordered = [...inputs].sort((left, right) => (
    left.recipientId.localeCompare(right.recipientId)
    || left.idempotencyKey.localeCompare(right.idempotencyKey)
  ));
  const results = [];
  for (const input of ordered) results.push(await createNotificationWithEvent(tx, input));
  return results;
}
