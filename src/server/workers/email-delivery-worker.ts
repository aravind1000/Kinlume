import { createHash, randomUUID } from "node:crypto";
import { Prisma, type EmailDispatch, type EmailJob, type NotificationDeliveryMode, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import { prisma } from "@/lib/db/prisma";
import { normalizeEmail } from "@/lib/security/sanitize";
import { renderEmailTemplate, validateEmailTemplateRequest, type EmailTemplateRequest } from "@/server/email/templates";
import { EmailProviderError, getEmailProvider, type EmailMessage, type EmailProvider } from "@/server/providers/email";
import {
  EMAIL_QUEUE_CRYPTO_VERSION,
  EmailQueueCryptoError,
  decryptEmailQueuePayload,
  encryptEmailQueuePayload,
  getEmailQueueKeyring,
  type EmailQueueKeyring,
} from "@/server/services/email-queue-crypto";
import { referralEmailIdentity } from "@/server/services/referral-attribution";
import { decideNotificationDelivery } from "@/server/services/notification-delivery-decision";
import { isEssentialNotificationCategory } from "@/server/services/notification-category-registry";
import { ensureNotificationPreferences } from "@/server/services/notification-preference-service";
import { measureWorkerRun } from "@/server/workers/observability";
import {
  createNotificationUnsubscribeToken,
  createNotificationUnsubscribeUrl,
  readNotificationUnsubscribeToken,
} from "@/server/services/notification-unsubscribe-token";
import {
  acquireWorkerLease,
  createWorkerClaimIdentity,
  createWorkerHolderId,
  releaseWorkerLease,
  renewWorkerLease,
  type WorkerLeaseGrant,
} from "@/server/services/worker-lease";

const MAX_RETRY_DELAY_MS = 6 * 60 * 60_000;
const BASE_RETRY_DELAY_MS = 30_000;
const DEAD_LETTER_RETENTION_MS = 7 * 24 * 60 * 60_000;
const DEFAULT_LEASE_TTL_MS = 30_000;
const DEFAULT_CLAIM_TTL_MS = 45_000;
const DEFAULT_PROVIDER_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_DISPATCHES = 100;
const MAX_OPTION_TTL_MS = 86_400_000;
const MAX_DIGEST_MEMBERS = 50;

export type EmailDeliveryFailure = Readonly<{
  code: string;
  retryable: boolean;
  retryAfterMs?: number;
}>;

export type EmailWorkerSummary = Readonly<{
  state: "SUCCEEDED" | "FAILED" | "INTERRUPTED" | "OVERLAP";
  leaseAcquired: boolean;
  fencingToken?: bigint;
  dispatchesProcessed: number;
  sent: number;
  suppressed: number;
  superseded: number;
  deadLettered: number;
  retried: number;
  deferred: number;
  continuationRequired: boolean;
  errors: ReadonlyMap<string, number>;
}>;

export type EmailWorkerJsonSummary = Omit<EmailWorkerSummary, "fencingToken" | "errors"> & Readonly<{
  fencingToken?: string;
  errors: Readonly<Record<string, number>>;
}>;

function deterministicFraction(seed: string): number {
  const digest = createHash("sha256").update(seed, "utf8").digest();
  return digest.readUInt32BE(0) / 0xffff_ffff;
}

export function emailRetryDelayMs(dispatchId: string, attempt: number, retryAfterMs?: number): number {
  const boundedAttempt = Math.max(1, Math.min(32, Math.trunc(attempt)));
  const exponential = Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * (2 ** (boundedAttempt - 1)));
  const jitter = 0.8 + (deterministicFraction(`${dispatchId}:${boundedAttempt}`) * 0.4);
  const jittered = Math.min(MAX_RETRY_DELAY_MS, Math.round(exponential * jitter));
  const boundedRetryAfter = retryAfterMs === undefined
    ? 0
    : Math.min(MAX_RETRY_DELAY_MS, Math.max(0, Math.trunc(retryAfterMs)));
  return Math.max(jittered, boundedRetryAfter);
}

export function classifyEmailDeliveryFailure(error: unknown, attempt: number): EmailDeliveryFailure {
  if (attempt >= 8) return { code: "ATTEMPT_LIMIT", retryable: false, retryAfterMs: undefined };
  if (error instanceof EmailProviderError) {
    const codes = {
      ABORTED: "PROVIDER_ABORTED",
      TRANSPORT_ERROR: "PROVIDER_TRANSPORT",
      TIMEOUT: "PROVIDER_TIMEOUT",
      RATE_LIMITED: "PROVIDER_RATE_LIMITED",
      UNAVAILABLE: "PROVIDER_UNAVAILABLE",
      REJECTED: "PROVIDER_REJECTED",
      INVALID_RESPONSE: "PROVIDER_INVALID_RESPONSE",
    } as const;
    return {
      code: codes[error.code],
      retryable: error.retryable,
      retryAfterMs: error.retryable ? error.retryAfterMs : undefined,
    };
  }
  return { code: "UNEXPECTED_FAILURE", retryable: true, retryAfterMs: undefined };
}

function localMinute(instant: Date, timezone: string): number {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  }
  const parts = formatter.formatToParts(instant);
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return (hour * 60) + minute;
}

function withinQuietHours(minute: number, start: number, end: number): boolean {
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function quietHoursDelayMs(instant: Date, timezone: string, start: number | null, end: number | null): number {
  if (start === null || end === null || start === end || !withinQuietHours(localMinute(instant, timezone), start, end)) return 0;
  const aligned = new Date(instant);
  aligned.setUTCSeconds(0, 0);
  for (let offsetMinutes = 1; offsetMinutes <= 24 * 60; offsetMinutes += 1) {
    const candidate = new Date(aligned.getTime() + (offsetMinutes * 60_000));
    if (!withinQuietHours(localMinute(candidate, timezone), start, end)) return candidate.getTime() - instant.getTime();
  }
  return 0;
}

export function providerDispatchIdempotencyKey(dispatchId: string, membershipDigest: string): string {
  return `nexd_${createHash("sha256").update(`nexion-email-dispatch-v1:${dispatchId}:${membershipDigest}`, "utf8").digest("hex")}`;
}

export function toEmailWorkerJsonSummary(summary: EmailWorkerSummary): EmailWorkerJsonSummary {
  const { fencingToken, errors, ...rest } = summary;
  const safeErrors = new Map<string, number>();
  for (const [rawCode, rawCount] of errors) {
    const code = /^[A-Z][A-Z0-9_]{0,99}$/.test(rawCode) ? rawCode : "UNEXPECTED_FAILURE";
    const count = Number.isSafeInteger(rawCount) && rawCount > 0 ? rawCount : 1;
    safeErrors.set(code, (safeErrors.get(code) ?? 0) + count);
  }
  return Object.freeze({
    ...rest,
    ...(fencingToken === undefined ? {} : { fencingToken: fencingToken.toString(10) }),
    errors: Object.freeze(Object.fromEntries([...safeErrors].sort(([left], [right]) => left.localeCompare(right)))),
  });
}

export type EmailDeliveryWorkerOptions = Readonly<{
  database?: PrismaClient;
  provider?: EmailProvider;
  keyring?: EmailQueueKeyring;
  workerName?: string;
  holderId?: string;
  leaseTtlMs?: number;
  claimTtlMs?: number;
  providerTimeoutMs?: number;
  maxDispatches?: number;
  signal?: AbortSignal;
  hooks?: Readonly<{
    afterProviderAccepted?: (context: { lease: WorkerLeaseGrant; dispatchId: string }) => Promise<void> | void;
  }>;
}>;

type MutableSummary = {
  state: EmailWorkerSummary["state"];
  leaseAcquired: boolean;
  fencingToken?: bigint;
  dispatchesProcessed: number;
  sent: number;
  suppressed: number;
  superseded: number;
  deadLettered: number;
  retried: number;
  deferred: number;
  continuationRequired: boolean;
  errors: Map<string, number>;
};

type AuthorizationDecision =
  | { status: "AUTHORIZED"; deliveryMode: NotificationDeliveryMode; currentRecipient?: string; preferenceRevision?: bigint }
  | { status: "DEFERRED"; delayMs: number }
  | { status: "SUPPRESSED"; code: string }
  | { status: "SUPERSEDED"; code: string };

type FreezeResult = Readonly<{
  kind: "EMPTY" | "CREATED" | "TERMINAL" | "DEFERRED" | "FENCED";
  dispatchId?: string;
  terminalStatus?: "SUPPRESSED" | "SUPERSEDED" | "DEAD_LETTER";
  errorCode?: string;
}>;

type ClaimedDispatch = EmailDispatch & {
  items: Array<{ ordinal: number; emailJob: EmailJob }>;
};

type PreparedDispatch = Readonly<{
  kind: "READY";
  message: EmailMessage;
  attempt: number;
}> | Readonly<{
  kind: "TERMINAL";
  status: "SUPPRESSED" | "SUPERSEDED" | "DEAD_LETTER";
  errorCode?: string;
}> | Readonly<{
  kind: "DEFERRED";
}> | Readonly<{
  kind: "FENCED";
}>;

type DispatchOutcome = Readonly<{
  kind: "SENT" | "RETRIED" | "DEAD_LETTER" | "SUPPRESSED" | "SUPERSEDED" | "DEFERRED" | "FENCED" | "INTERRUPTED";
  errorCode?: string;
}>;

const decryptedJobSchema = z.object({
  recipient: z.string().trim().email().max(320).transform(normalizeEmail),
  templateData: z.unknown(),
}).strict();

const renderedMessageSchema = z.object({
  to: z.string().trim().email().max(320).transform(normalizeEmail),
  subject: z.string().trim().min(1).max(500),
  text: z.string().min(1).max(200_000),
  html: z.string().min(1).max(500_000).optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
}).strict();

function mutableSummary(): MutableSummary {
  return {
    state: "FAILED",
    leaseAcquired: false,
    dispatchesProcessed: 0,
    sent: 0,
    suppressed: 0,
    superseded: 0,
    deadLettered: 0,
    retried: 0,
    deferred: 0,
    continuationRequired: false,
    errors: new Map(),
  };
}

function freezeSummary(summary: MutableSummary): EmailWorkerSummary {
  return Object.freeze({
    ...summary,
    errors: new Map(summary.errors),
  });
}

function incrementError(summary: MutableSummary, code?: string): void {
  if (!code) return;
  summary.errors.set(code, (summary.errors.get(code) ?? 0) + 1);
}

function validateBoundedInteger(name: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
}

function membershipDigest(jobs: readonly Pick<EmailJob, "id" | "inputDigest">[]): string {
  return createHash("sha256")
    .update(jobs.map((job) => `${job.id}:${job.inputDigest}`).join("\n"), "utf8")
    .digest("hex");
}

export function emailDispatchMembershipMatches(
  dispatch: Pick<EmailDispatch, "memberCount" | "membershipDigest">,
  jobs: readonly Pick<EmailJob, "id" | "inputDigest">[],
): boolean {
  return dispatch.memberCount === jobs.length && dispatch.membershipDigest === membershipDigest(jobs);
}

function emailJobCryptoContext(job: EmailJob) {
  return {
    purpose: "job-payload" as const,
    recordId: job.id,
    idempotencyKey: job.idempotencyKey,
    templateKey: job.templateKey,
    templateVersion: job.templateVersion,
    cryptoVersion: job.cryptoVersion,
  };
}

function dispatchCryptoContext(dispatch: Pick<EmailDispatch, "id" | "providerIdempotencyKey" | "templateKey" | "templateVersion" | "cryptoVersion">) {
  return {
    purpose: "dispatch-rendered-message" as const,
    recordId: dispatch.id,
    idempotencyKey: dispatch.providerIdempotencyKey,
    templateKey: dispatch.templateKey,
    templateVersion: dispatch.templateVersion,
    cryptoVersion: dispatch.cryptoVersion,
  };
}

function decryptJob(job: EmailJob, keyring: EmailQueueKeyring): { recipient: string; request: EmailTemplateRequest } {
  const envelope = decryptedJobSchema.parse(decryptEmailQueuePayload(keyring, emailJobCryptoContext(job), {
    cryptoVersion: job.cryptoVersion,
    keyId: job.encryptionKeyId,
    ciphertext: Buffer.from(job.encryptedPayload ?? []),
    nonce: Buffer.from(job.nonce ?? []),
    authTag: Buffer.from(job.authTag ?? []),
  }));
  const request = validateEmailTemplateRequest({
    templateKey: job.templateKey,
    templateVersion: job.templateVersion,
    data: envelope.templateData,
  });
  return { recipient: envelope.recipient, request };
}

function renderJob(job: EmailJob, keyring: EmailQueueKeyring, appOrigin: string): EmailMessage {
  const decrypted = decryptJob(job, keyring);
  const rendered = renderEmailTemplate(decrypted.request, { appOrigin });
  return renderedMessageSchema.parse({ ...rendered, to: decrypted.recipient });
}

function digestActionPath(job: EmailJob): string {
  switch (job.authorizationType) {
    case "CONNECTION_REQUEST":
    case "CONNECTION":
      return "/connections";
    case "OPPORTUNITY":
      return `/opportunities/${encodeURIComponent(job.sourceId)}`;
    case "EVENT":
      return `/events/${encodeURIComponent(job.sourceId)}`;
    case "MODERATION_ACTION":
      return "/settings?tab=safety";
    default:
      return "/notifications";
  }
}

function digestHeading(category: EmailJob["category"]): string {
  const labels: Record<EmailJob["category"], string> = {
    CONNECTIONS: "connection",
    MESSAGES: "message",
    OPPORTUNITIES: "opportunity",
    CIRCLES: "Circle",
    EVENTS: "event",
    CONSTELLATIONS: "Constellation",
    RECOMMENDATIONS: "recommendation",
    SECURITY: "security",
    LEGAL: "legal",
  };
  return `Your Kinlume ${labels[category]} digest`;
}

function cryptoFailureCode(error: unknown): string {
  if (error instanceof EmailQueueCryptoError) {
    if (error.code === "UNKNOWN_KEY_ID") return "ENCRYPTION_KEY_UNAVAILABLE";
    if (error.code === "AUTHENTICATION_FAILED") return "ENCRYPTION_AUTHENTICATION_FAILED";
    if (error.code === "CONFIG_INVALID") return "ENCRYPTION_CONFIGURATION_INVALID";
    return "ENCRYPTION_ENVELOPE_INVALID";
  }
  if (error instanceof z.ZodError) return "EMAIL_PAYLOAD_INVALID";
  return "EMAIL_TEMPLATE_INVALID";
}

/** Prisma binds raw Date parameters as timestamptz; queue columns store UTC without a zone. */
export function emailWorkerUtcTimestamp(instant: Date): Prisma.Sql {
  return Prisma.sql`(${instant}::timestamptz AT TIME ZONE 'UTC')`;
}

async function leaseClock(
  tx: Prisma.TransactionClient,
  lease: WorkerLeaseGrant,
): Promise<Date | null> {
  const rows = await tx.$queryRaw<Array<{ now: Date }>>(Prisma.sql`
    WITH "leaseClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
    SELECT "leaseClock"."now"
    FROM "leaseClock"
    JOIN "WorkerLease" AS "lease" ON
      "lease"."name" = ${lease.name}
      AND "lease"."holderId" = ${lease.holderId}
      AND "lease"."fencingToken" = ${lease.fencingToken}
      AND "lease"."expiresAt" > "leaseClock"."now"
    FOR SHARE OF "lease"
  `);
  return rows[0]?.now ?? null;
}

async function requestedByIsCurrent(tx: Prisma.TransactionClient, job: EmailJob): Promise<boolean> {
  if (!job.requestedByUserId || job.requestedByUserId === job.recipientUserId) return true;
  const requester = await tx.user.findUnique({ where: { id: job.requestedByUserId }, select: { status: true } });
  return requester?.status === "ACTIVE";
}

async function sourceIsAuthorized(tx: Prisma.TransactionClient, job: EmailJob, now: Date): Promise<boolean> {
  switch (job.authorizationType) {
    case "EMAIL_VERIFICATION_TOKEN": {
      const token = await tx.verificationToken.findUnique({ where: { id: job.sourceId }, select: { userId: true, type: true, usedAt: true, expiresAt: true, user: { select: { emailVerifiedAt: true } } } });
      return token?.userId === job.recipientUserId && token.type === "EMAIL_VERIFICATION" && token.usedAt === null && token.expiresAt > now && token.user.emailVerifiedAt === null;
    }
    case "PASSWORD_RESET_TOKEN": {
      const token = await tx.verificationToken.findUnique({ where: { id: job.sourceId }, select: { userId: true, type: true, usedAt: true, expiresAt: true } });
      return token?.userId === job.recipientUserId && token.type === "PASSWORD_RESET" && token.usedAt === null && token.expiresAt > now;
    }
    case "CONNECTION_REQUEST": {
      const request = await tx.connectionRequest.findUnique({ where: { id: job.sourceId }, select: { senderId: true, receiverId: true, status: true } });
      return request?.receiverId === job.recipientUserId && request.senderId === job.requestedByUserId && request.status === "PENDING";
    }
    case "CONNECTION": {
      const connection = await tx.connection.findUnique({ where: { id: job.sourceId }, select: { userAId: true, userBId: true, status: true } });
      return connection?.status === "ACTIVE" && Boolean(job.recipientUserId && [connection.userAId, connection.userBId].includes(job.recipientUserId));
    }
    case "REFERRAL": {
      const referral = await tx.referral.findUnique({ where: { id: job.sourceId }, select: { inviterId: true, status: true, inviteRevision: true } });
      const expectedRevision = Number(job.idempotencyKey.match(/:(\d+)$/)?.[1]);
      return referral?.inviterId === job.requestedByUserId && referral.status === "INVITED" && Number.isSafeInteger(expectedRevision) && referral.inviteRevision === expectedRevision;
    }
    case "OPPORTUNITY": {
      const opportunity = await tx.opportunity.findUnique({ where: { id: job.sourceId }, select: { creatorId: true, status: true, deadline: true } });
      return opportunity?.status === "OPEN" && opportunity.creatorId === job.requestedByUserId && (!opportunity.deadline || opportunity.deadline > now);
    }
    case "EVENT": {
      const event = await tx.event.findUnique({
        where: { id: job.sourceId },
        select: { organizerId: true, startsAt: true, cancelledAt: true, attendees: { where: { userId: job.recipientUserId ?? "" }, select: { status: true }, take: 1 } },
      });
      return event?.organizerId === job.requestedByUserId && event.cancelledAt === null && event.startsAt > now && ["RSVP", "WAITLISTED", "ATTENDING"].includes(event.attendees[0]?.status ?? "");
    }
    case "MODERATION_ACTION": {
      const action = await tx.moderationAction.findUnique({ where: { id: job.sourceId }, select: { targetUserId: true, actorId: true } });
      return action?.targetUserId === job.recipientUserId && action.actorId === job.requestedByUserId;
    }
    case "DIGEST":
      return job.recipientUserId !== null;
    default:
      return false;
  }
}

async function recipientHasSafetySuppression(
  tx: Prisma.TransactionClient,
  job: EmailJob,
  now: Date,
): Promise<boolean> {
  if (!job.recipientUserId || !job.requestedByUserId || job.recipientUserId === job.requestedByUserId) return false;
  const [block, report, mute] = await Promise.all([
    tx.block.findFirst({
      where: {
        OR: [
          { blockerId: job.recipientUserId, blockedId: job.requestedByUserId },
          { blockerId: job.requestedByUserId, blockedId: job.recipientUserId },
        ],
      },
      select: { id: true },
    }),
    tx.report.findFirst({
      where: {
        reporterId: job.recipientUserId,
        reportedUserId: job.requestedByUserId,
        status: { in: ["OPEN", "REVIEWING", "APPEALED"] },
      },
      select: { id: true },
    }),
    job.authorizationType === "CONNECTION"
      ? tx.conversationMute.findFirst({
          where: {
            userId: job.recipientUserId,
            conversation: { connectionId: job.sourceId },
            OR: [{ mutedUntil: null }, { mutedUntil: { gt: now } }],
          },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);
  return Boolean(block || report || mute);
}

function suppressionCode(reason: string): string {
  switch (reason) {
    case "ACCOUNT_INACTIVE": return "RECIPIENT_INELIGIBLE";
    case "SOURCE_UNAUTHORIZED": return "SOURCE_NOT_CURRENT";
    case "BLOCKED_OR_MUTED": return "BLOCKED_OR_MUTED";
    case "GLOBAL_UNSUBSCRIBE": return "GLOBAL_UNSUBSCRIBE";
    case "CATEGORY_OFF": return "CATEGORY_DISABLED";
    default: return "PREFERENCE_SUPPRESSED";
  }
}

async function authorizeJob(tx: Prisma.TransactionClient, job: EmailJob, now: Date): Promise<AuthorizationDecision> {
  if (!(await requestedByIsCurrent(tx, job)) || !(await sourceIsAuthorized(tx, job, now))) {
    return { status: "SUPERSEDED", code: "SOURCE_NOT_CURRENT" };
  }
  if (!job.recipientUserId) return { status: "AUTHORIZED", deliveryMode: "IMMEDIATE" };
  const essential = isEssentialNotificationCategory(job.category);
  if (!essential) await ensureNotificationPreferences(tx, job.recipientUserId);
  const user = await tx.user.findUnique({
    where: { id: job.recipientUserId },
    select: {
      email: true,
      status: true,
      profile: { select: { timezone: true } },
      notificationPreferenceState: {
        include: { preferences: { where: { category: job.category }, take: 1 } },
      },
    },
  });
  if (!user) return { status: "SUPPRESSED", code: "RECIPIENT_MISSING" };
  const state = user.notificationPreferenceState;
  const deliveryMode = essential ? "IMMEDIATE" : (state?.preferences[0]?.mode ?? "OFF");
  const blockedOrMuted = await recipientHasSafetySuppression(tx, job, now);
  const decision = decideNotificationDelivery({
    category: job.category,
    mode: deliveryMode,
    globallyUnsubscribed: state?.globalEmailUnsubscribedAt !== null && state?.globalEmailUnsubscribedAt !== undefined,
    accountActive: essential ? user.status !== "DELETED" : user.status === "ACTIVE",
    sourceAuthorized: true,
    blockedOrMuted,
    timezone: user.profile?.timezone,
    quietHoursStartMinute: state?.quietHoursStartMinute ?? null,
    quietHoursEndMinute: state?.quietHoursEndMinute ?? null,
    // Digest membership is anchored to creation time. A late worker may send
    // an already-due bucket instead of repeatedly moving it to the next day.
    now: deliveryMode === "IMMEDIATE" ? now : job.createdAt,
  });
  if (decision.kind === "SUPPRESS") return { status: "SUPPRESSED", code: suppressionCode(decision.reason) };
  if (decision.kind === "DEFER_UNTIL") return { status: "DEFERRED", delayMs: Math.max(1, decision.at.getTime() - now.getTime()) };
  if (decision.kind === "DIGEST_BUCKET" && decision.at > now) {
    return { status: "DEFERRED", delayMs: decision.at.getTime() - now.getTime() };
  }
  if (deliveryMode !== "IMMEDIATE") {
    const quietNow = decideNotificationDelivery({
      category: job.category,
      mode: "IMMEDIATE",
      globallyUnsubscribed: false,
      accountActive: true,
      sourceAuthorized: true,
      blockedOrMuted: false,
      timezone: user.profile?.timezone,
      quietHoursStartMinute: state?.quietHoursStartMinute ?? null,
      quietHoursEndMinute: state?.quietHoursEndMinute ?? null,
      now,
    });
    if (quietNow.kind === "DEFER_UNTIL") return { status: "DEFERRED", delayMs: quietNow.at.getTime() - now.getTime() };
  }
  return {
    status: "AUTHORIZED",
    deliveryMode,
    currentRecipient: normalizeEmail(user.email),
    ...(!essential && state ? { preferenceRevision: state.revision } : {}),
  };
}

function escapeEmailHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

async function addUnsubscribeLinks(
  message: EmailMessage,
  input: Readonly<{
    appOrigin: string;
    userId: string;
    category: EmailJob["category"];
    revision: bigint;
    now: Date;
  }>,
): Promise<EmailMessage> {
  const expiresAt = new Date(input.now.getTime() + 7 * 24 * 60 * 60_000);
  const [categoryToken, globalToken] = await Promise.all([
    createNotificationUnsubscribeToken({
      userId: input.userId,
      scope: { kind: "CATEGORY", category: input.category },
      revision: input.revision,
      issuedAt: input.now,
      expiresAt,
    }),
    createNotificationUnsubscribeToken({
      userId: input.userId,
      scope: { kind: "GLOBAL" },
      revision: input.revision,
      issuedAt: input.now,
      expiresAt,
    }),
  ]);
  const categoryUrl = createNotificationUnsubscribeUrl(input.appOrigin, categoryToken);
  const globalUrl = createNotificationUnsubscribeUrl(input.appOrigin, globalToken);
  const textFooter = `\n\nEmail preferences: stop ${input.category.toLowerCase()} email: ${categoryUrl}\nStop all optional email: ${globalUrl}`;
  const htmlFooter = `<hr><p>Email preferences: <a href="${escapeEmailHtml(categoryUrl)}">stop ${input.category.toLowerCase()} email</a> or <a href="${escapeEmailHtml(globalUrl)}">stop all optional email</a>.</p>`;
  return {
    ...message,
    text: `${message.text}${textFooter}`,
    html: message.html
      ? (message.html.includes("</body>") ? message.html.replace("</body>", `${htmlFooter}</body>`) : `${message.html}${htmlFooter}`)
      : undefined,
  };
}

function unsubscribeTokensFromText(text: string): string[] {
  const marker = "/notifications/unsubscribe#token=";
  const tokens: string[] = [];
  let cursor = 0;
  while (tokens.length <= 2) {
    const start = text.indexOf(marker, cursor);
    if (start < 0) break;
    const tokenStart = start + marker.length;
    let tokenEnd = tokenStart;
    while (tokenEnd < text.length && !/\s/u.test(text[tokenEnd]!)) tokenEnd += 1;
    tokens.push(text.slice(tokenStart, tokenEnd));
    cursor = tokenEnd;
  }
  return tokens;
}

async function unsubscribeLinksMatchCurrentRevision(
  message: EmailMessage,
  input: Readonly<{
    userId: string;
    category: EmailJob["category"];
    revision: bigint;
    now: Date;
  }>,
): Promise<boolean> {
  const opaqueTokens = unsubscribeTokensFromText(message.text);
  if (opaqueTokens.length !== 2) return false;
  try {
    const decoded = await Promise.all(opaqueTokens.map((token) => readNotificationUnsubscribeToken(token, input.now)));
    if (decoded.some((token) => token.userId !== input.userId || token.revision !== input.revision)) return false;
    return decoded.filter(({ scope }) => scope.kind === "GLOBAL").length === 1
      && decoded.filter(({ scope }) => scope.kind === "CATEGORY" && scope.category === input.category).length === 1;
  } catch {
    return false;
  }
}

function terminalDispatchData(status: "SUPPRESSED" | "SUPERSEDED" | "DEAD_LETTER", now: Date, errorCode?: string) {
  return {
    status,
    terminalAt: now,
    sentAt: null,
    suppressedAt: status === "SUPPRESSED" ? now : null,
    supersededAt: status === "SUPERSEDED" ? now : null,
    deadLetteredAt: status === "DEAD_LETTER" ? now : null,
    lastErrorCode: status === "DEAD_LETTER" ? (errorCode ?? "UNEXPECTED_FAILURE") : null,
    sensitiveDataExpiresAt: status === "DEAD_LETTER" ? new Date(now.getTime() + DEAD_LETTER_RETENTION_MS) : null,
  } as const;
}

async function sealDispatchMembership(tx: Prisma.TransactionClient, dispatchId: string, now: Date): Promise<void> {
  const sealed = await tx.emailDispatch.updateMany({
    where: { id: dispatchId, membershipSealedAt: null },
    data: { membershipSealedAt: now },
  });
  if (sealed.count !== 1) throw new Error("Email dispatch membership could not be sealed");
}

async function createTerminalDispatch(
  tx: Prisma.TransactionClient,
  jobs: readonly EmailJob[],
  status: "SUPPRESSED" | "SUPERSEDED" | "DEAD_LETTER",
  now: Date,
  errorCode?: string,
): Promise<string> {
  const id = randomUUID();
  const digest = membershipDigest(jobs);
  const templateKey = jobs.length === 1 ? jobs[0]!.templateKey : "DIGEST";
  const templateVersion = jobs.length === 1 ? jobs[0]!.templateVersion : 1;
  await tx.emailDispatch.create({
    data: {
      id,
      recipientUserId: jobs[0]!.recipientUserId,
      category: jobs[0]!.category,
      deliveryMode: "IMMEDIATE",
      templateKey,
      templateVersion,
      providerIdempotencyKey: providerDispatchIdempotencyKey(id, digest),
      membershipDigest: digest,
      memberCount: jobs.length,
      cryptoVersion: EMAIL_QUEUE_CRYPTO_VERSION,
      encryptionKeyId: jobs[0]!.encryptionKeyId,
      encryptedMessage: null,
      nonce: null,
      authTag: null,
      ...terminalDispatchData(status, now, errorCode),
      items: { create: jobs.map((job, index) => ({ emailJobId: job.id, ordinal: index + 1 })) },
    },
  });
  await sealDispatchMembership(tx, id, now);
  await tx.emailJob.updateMany({
    where: { id: { in: jobs.map(({ id: jobId }) => jobId) }, status: "QUEUED" },
    data: status === "DEAD_LETTER"
      ? { status, terminalAt: now, sensitiveDataExpiresAt: new Date(now.getTime() + DEAD_LETTER_RETENTION_MS) }
      : { status, terminalAt: now, encryptedPayload: null, nonce: null, authTag: null, sensitiveDataExpiresAt: null },
  });
  return id;
}

async function deferQueuedJob(tx: Prisma.TransactionClient, jobId: string, now: Date, delayMs: number): Promise<void> {
  await tx.emailJob.updateMany({
    where: { id: jobId, status: "QUEUED" },
    data: { availableAt: new Date(now.getTime() + delayMs), updatedAt: now },
  });
}

async function lockQueuedJobIds(
  tx: Prisma.TransactionClient,
  first: EmailJob,
  deliveryMode: NotificationDeliveryMode,
  now: Date,
): Promise<string[]> {
  if (deliveryMode === "IMMEDIATE" || !first.recipientUserId) return [first.id];
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id"
    FROM "EmailJob"
    WHERE
      "status" = 'QUEUED'
      AND "availableAt" <= ${emailWorkerUtcTimestamp(now)}
      AND "recipientUserId" = ${first.recipientUserId}
      AND "category" = ${first.category}::"NotificationCategory"
    ORDER BY "availableAt" ASC, "id" ASC
    LIMIT ${MAX_DIGEST_MEMBERS}
    FOR UPDATE SKIP LOCKED
  `);
  return rows.map(({ id }) => id);
}

async function freezeNextDispatch(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  keyring: EmailQueueKeyring,
  appOrigin: string,
): Promise<FreezeResult> {
  return database.$transaction(async (tx) => {
    const now = await leaseClock(tx, lease);
    if (!now) return { kind: "FENCED" };
    const candidateRows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "job"."id"
      FROM "EmailJob" AS "job"
      WHERE
        "job"."status" = 'QUEUED'
        AND (
          "job"."availableAt" <= ${emailWorkerUtcTimestamp(now)}
          OR EXISTS (
            SELECT 1
            FROM "NotificationPreferenceState" AS "state"
            WHERE
              "state"."userId" = "job"."recipientUserId"
              AND "state"."updatedAt" > "job"."updatedAt"
          )
        )
      ORDER BY
        ("job"."availableAt" <= ${emailWorkerUtcTimestamp(now)}) DESC,
        "job"."availableAt" ASC,
        "job"."id" ASC
      LIMIT 1
      FOR UPDATE OF "job" SKIP LOCKED
    `);
    const candidateId = candidateRows[0]?.id;
    if (!candidateId) return { kind: "EMPTY" };
    const first = await tx.emailJob.findUniqueOrThrow({ where: { id: candidateId } });
    const firstAuthorization = await authorizeJob(tx, first, now);
    if (firstAuthorization.status === "DEFERRED") {
      await deferQueuedJob(tx, first.id, now, firstAuthorization.delayMs);
      return { kind: "DEFERRED" };
    }
    if (firstAuthorization.status === "SUPPRESSED" || firstAuthorization.status === "SUPERSEDED") {
      await createTerminalDispatch(tx, [first], firstAuthorization.status, now);
      return { kind: "TERMINAL", terminalStatus: firstAuthorization.status, errorCode: firstAuthorization.code };
    }

    const candidateIds = await lockQueuedJobIds(tx, first, firstAuthorization.deliveryMode, now);
    const candidateJobs = await tx.emailJob.findMany({ where: { id: { in: candidateIds } }, orderBy: [{ availableAt: "asc" }, { id: "asc" }] });
    const jobs: EmailJob[] = [];
    const rendered: EmailMessage[] = [];
    for (const job of candidateJobs) {
      const authorization = job.id === first.id ? firstAuthorization : await authorizeJob(tx, job, now);
      if (authorization.status === "DEFERRED") {
        await deferQueuedJob(tx, job.id, now, authorization.delayMs);
        continue;
      }
      if (authorization.status === "SUPPRESSED" || authorization.status === "SUPERSEDED") {
        await createTerminalDispatch(tx, [job], authorization.status, now);
        continue;
      }
      if (authorization.deliveryMode !== firstAuthorization.deliveryMode) continue;
      try {
        const renderedMessage = renderJob(job, keyring, appOrigin);
        const message = authorization.deliveryMode === "IMMEDIATE" && authorization.preferenceRevision && job.recipientUserId
          ? await addUnsubscribeLinks(renderedMessage, {
              appOrigin,
              userId: job.recipientUserId,
              category: job.category,
              revision: authorization.preferenceRevision,
              now,
            })
          : renderedMessage;
        if (authorization.currentRecipient && message.to !== authorization.currentRecipient) {
          await createTerminalDispatch(tx, [job], "SUPERSEDED", now);
          continue;
        }
        if (rendered[0] && message.to !== rendered[0].to) {
          await createTerminalDispatch(tx, [job], "SUPERSEDED", now);
          continue;
        }
        jobs.push(job);
        rendered.push(message);
      } catch (error) {
        await createTerminalDispatch(tx, [job], "DEAD_LETTER", now, cryptoFailureCode(error));
      }
    }
    if (jobs.length === 0) return { kind: "TERMINAL", terminalStatus: "DEAD_LETTER", errorCode: "NO_DELIVERABLE_MEMBERS" };

    const id = randomUUID();
    const digest = membershipDigest(jobs);
    const providerKey = providerDispatchIdempotencyKey(id, digest);
    const digestMode = firstAuthorization.deliveryMode !== "IMMEDIATE";
    const templateKey = digestMode ? "DIGEST" : jobs[0]!.templateKey;
    const templateVersion = digestMode ? 1 : jobs[0]!.templateVersion;
    let message = digestMode
      ? renderedMessageSchema.parse({
          ...renderEmailTemplate(validateEmailTemplateRequest({
            templateKey: "DIGEST",
            templateVersion: 1,
            data: {
              heading: digestHeading(jobs[0]!.category),
              items: jobs.map((job, index) => ({ title: rendered[index]!.subject, actionPath: digestActionPath(job) })),
            },
          }), { appOrigin }),
          to: rendered[0]!.to,
        })
      : rendered[0]!;
    if (digestMode && firstAuthorization.preferenceRevision && jobs[0]!.recipientUserId) {
      message = await addUnsubscribeLinks(message, {
        appOrigin,
        userId: jobs[0]!.recipientUserId!,
        category: jobs[0]!.category,
        revision: firstAuthorization.preferenceRevision,
        now,
      });
    }
    const encrypted = encryptEmailQueuePayload(keyring, {
      purpose: "dispatch-rendered-message",
      recordId: id,
      idempotencyKey: providerKey,
      templateKey,
      templateVersion,
      cryptoVersion: EMAIL_QUEUE_CRYPTO_VERSION,
    }, message);
    await tx.emailDispatch.create({
      data: {
        id,
        recipientUserId: jobs[0]!.recipientUserId,
        category: jobs[0]!.category,
        deliveryMode: firstAuthorization.deliveryMode,
        templateKey,
        templateVersion,
        providerIdempotencyKey: providerKey,
        membershipDigest: digest,
        memberCount: jobs.length,
        cryptoVersion: encrypted.cryptoVersion,
        encryptionKeyId: encrypted.keyId,
        encryptedMessage: new Uint8Array(encrypted.ciphertext),
        nonce: new Uint8Array(encrypted.nonce),
        authTag: new Uint8Array(encrypted.authTag),
        items: { create: jobs.map((job, index) => ({ emailJobId: job.id, ordinal: index + 1 })) },
      },
    });
    await sealDispatchMembership(tx, id, now);
    const dispatched = await tx.emailJob.updateMany({ where: { id: { in: jobs.map(({ id: jobId }) => jobId) }, status: "QUEUED" }, data: { status: "DISPATCHED" } });
    if (dispatched.count !== jobs.length) throw new Error("Email dispatch membership changed while frozen");
    return { kind: "CREATED", dispatchId: id };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15_000 });
}

async function claimNextDispatch(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  claimTtlMs: number,
): Promise<ClaimedDispatch | null | "FENCED"> {
  return database.$transaction(async (tx) => {
    const now = await leaseClock(tx, lease);
    if (!now) return "FENCED" as const;
    const claim = createWorkerClaimIdentity(lease);
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      WITH "candidate" AS (
        SELECT "id"
        FROM "EmailDispatch"
        WHERE
          "status" = 'PENDING'
          AND "membershipSealedAt" IS NOT NULL
          AND "nextAttemptAt" <= ${emailWorkerUtcTimestamp(now)}
          AND ("claimId" IS NULL OR "claimExpiresAt" <= ${emailWorkerUtcTimestamp(now)})
        ORDER BY "nextAttemptAt" ASC, "id" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "EmailDispatch" AS "dispatch"
      SET
        "claimId" = ${claim.claimId}::uuid,
        "claimHolderId" = ${claim.claimHolderId},
        "claimFencingToken" = ${claim.claimFencingToken},
        "claimedAt" = ${emailWorkerUtcTimestamp(now)},
        "claimExpiresAt" = ${emailWorkerUtcTimestamp(now)} + (${claimTtlMs} * INTERVAL '1 millisecond'),
        "updatedAt" = ${emailWorkerUtcTimestamp(now)}
      FROM "candidate"
      WHERE "dispatch"."id" = "candidate"."id"
      RETURNING "dispatch"."id"
    `);
    const id = rows[0]?.id;
    if (!id) return null;
    return tx.emailDispatch.findUniqueOrThrow({
      where: { id },
      include: { items: { orderBy: { ordinal: "asc" }, include: { emailJob: true } } },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

function exactClaimWhere(dispatch: ClaimedDispatch) {
  return {
    id: dispatch.id,
    status: "PENDING" as const,
    claimId: dispatch.claimId,
    claimHolderId: dispatch.claimHolderId,
    claimFencingToken: dispatch.claimFencingToken,
  };
}

async function finishExistingDispatch(
  tx: Prisma.TransactionClient,
  dispatch: ClaimedDispatch,
  status: "SUPPRESSED" | "SUPERSEDED" | "DEAD_LETTER",
  now: Date,
  errorCode?: string,
): Promise<boolean> {
  const updated = await tx.emailDispatch.updateMany({
    where: { ...exactClaimWhere(dispatch), claimExpiresAt: { gt: now } },
    data: {
      ...terminalDispatchData(status, now, errorCode),
      claimId: null,
      claimHolderId: null,
      claimFencingToken: null,
      claimedAt: null,
      claimExpiresAt: null,
      ...(status === "DEAD_LETTER" ? {} : { encryptedMessage: null, nonce: null, authTag: null }),
    },
  });
  if (updated.count !== 1) return false;
  await tx.emailJob.updateMany({
    where: { id: { in: dispatch.items.map(({ emailJob }) => emailJob.id) }, status: "DISPATCHED" },
    data: status === "DEAD_LETTER"
      ? { status, terminalAt: now, sensitiveDataExpiresAt: new Date(now.getTime() + DEAD_LETTER_RETENTION_MS) }
      : { status, terminalAt: now, encryptedPayload: null, nonce: null, authTag: null, sensitiveDataExpiresAt: null },
  });
  return true;
}

async function prepareClaimedDispatch(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  dispatch: ClaimedDispatch,
  keyring: EmailQueueKeyring,
): Promise<PreparedDispatch> {
  return database.$transaction(async (tx) => {
    const now = await leaseClock(tx, lease);
    if (!now) return { kind: "FENCED" };
    const current = await tx.emailDispatch.findFirst({
      where: { ...exactClaimWhere(dispatch), claimExpiresAt: { gt: now } },
      include: { items: { orderBy: { ordinal: "asc" }, include: { emailJob: true } } },
    });
    if (!current) return { kind: "FENCED" };
    if (!emailDispatchMembershipMatches(current, current.items.map(({ emailJob }) => emailJob))) {
      const errorCode = "DISPATCH_MEMBERSHIP_INVALID";
      const finished = await finishExistingDispatch(tx, current, "DEAD_LETTER", now, errorCode);
      return finished ? { kind: "TERMINAL", status: "DEAD_LETTER", errorCode } : { kind: "FENCED" };
    }
    for (const { emailJob } of current.items) {
      const authorization = await authorizeJob(tx, emailJob, now);
      if (authorization.status === "DEFERRED") {
        await tx.emailDispatch.updateMany({
          where: { ...exactClaimWhere(current), claimExpiresAt: { gt: now } },
          data: {
            nextAttemptAt: new Date(now.getTime() + authorization.delayMs),
            claimId: null,
            claimHolderId: null,
            claimFencingToken: null,
            claimedAt: null,
            claimExpiresAt: null,
          },
        });
        return { kind: "DEFERRED" };
      }
      if (authorization.status === "SUPPRESSED" || authorization.status === "SUPERSEDED") {
        const finished = await finishExistingDispatch(tx, current, authorization.status, now);
        return finished ? { kind: "TERMINAL", status: authorization.status, errorCode: authorization.code } : { kind: "FENCED" };
      }
    }
    let message: EmailMessage;
    try {
      message = renderedMessageSchema.parse(decryptEmailQueuePayload(keyring, dispatchCryptoContext(current), {
        cryptoVersion: current.cryptoVersion,
        keyId: current.encryptionKeyId,
        ciphertext: Buffer.from(current.encryptedMessage ?? []),
        nonce: Buffer.from(current.nonce ?? []),
        authTag: Buffer.from(current.authTag ?? []),
      }));
    } catch (error) {
      const errorCode = cryptoFailureCode(error);
      const finished = await finishExistingDispatch(tx, current, "DEAD_LETTER", now, errorCode);
      return finished ? { kind: "TERMINAL", status: "DEAD_LETTER", errorCode } : { kind: "FENCED" };
    }
    const firstJob = current.items[0]?.emailJob;
    if (!firstJob) {
      const errorCode = "DISPATCH_MEMBERSHIP_INVALID";
      const finished = await finishExistingDispatch(tx, current, "DEAD_LETTER", now, errorCode);
      return finished ? { kind: "TERMINAL", status: "DEAD_LETTER", errorCode } : { kind: "FENCED" };
    }
    const recipientAuthorization = await authorizeJob(tx, firstJob, now);
    if (recipientAuthorization.status !== "AUTHORIZED") return { kind: "FENCED" };
    if (recipientAuthorization.currentRecipient && recipientAuthorization.currentRecipient !== message.to) {
      const finished = await finishExistingDispatch(tx, current, "SUPERSEDED", now);
      return finished ? { kind: "TERMINAL", status: "SUPERSEDED", errorCode: "RECIPIENT_CHANGED" } : { kind: "FENCED" };
    }
    if (
      firstJob.recipientUserId
      && recipientAuthorization.preferenceRevision
      && !(await unsubscribeLinksMatchCurrentRevision(message, {
        userId: firstJob.recipientUserId,
        category: firstJob.category,
        revision: recipientAuthorization.preferenceRevision,
        now,
      }))
    ) {
      const finished = await finishExistingDispatch(tx, current, "SUPERSEDED", now);
      return finished
        ? { kind: "TERMINAL", status: "SUPERSEDED", errorCode: "PREFERENCE_REVISION_CHANGED" }
        : { kind: "FENCED" };
    }
    if (firstJob.authorizationType === "REFERRAL") {
      const referral = await tx.referral.findUnique({ where: { id: firstJob.sourceId }, select: { invitedEmailHash: true } });
      if (!referral?.invitedEmailHash || referralEmailIdentity(message.to).hash !== referral.invitedEmailHash) {
        const finished = await finishExistingDispatch(tx, current, "SUPERSEDED", now);
        return finished ? { kind: "TERMINAL", status: "SUPERSEDED", errorCode: "RECIPIENT_CHANGED" } : { kind: "FENCED" };
      }
    }
    const attempted = await tx.emailDispatch.updateMany({
      where: { ...exactClaimWhere(current), claimExpiresAt: { gt: now }, attemptCount: current.attemptCount },
      data: {
        ...(current.attemptCount < 8 ? { attemptCount: { increment: 1 } } : {}),
        lastAttemptAt: now,
        lastErrorCode: null,
      },
    });
    if (attempted.count !== 1) return { kind: "FENCED" };
    return { kind: "READY", message, attempt: Math.min(8, current.attemptCount + 1) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15_000 });
}

async function finalizeSent(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  dispatch: ClaimedDispatch,
  providerMessageId: string,
): Promise<boolean> {
  return database.$transaction(async (tx) => {
    const now = await leaseClock(tx, lease);
    if (!now) return false;
    const updated = await tx.emailDispatch.updateMany({
      where: { ...exactClaimWhere(dispatch), claimExpiresAt: { gt: now } },
      data: {
        status: "SENT",
        providerAcceptedAt: now,
        providerMessageId,
        terminalAt: now,
        sentAt: now,
        encryptedMessage: null,
        nonce: null,
        authTag: null,
        sensitiveDataExpiresAt: null,
        claimId: null,
        claimHolderId: null,
        claimFencingToken: null,
        claimedAt: null,
        claimExpiresAt: null,
      },
    });
    if (updated.count !== 1) return false;
    await tx.emailJob.updateMany({
      where: { id: { in: dispatch.items.map(({ emailJob }) => emailJob.id) }, status: "DISPATCHED" },
      data: { status: "SENT", terminalAt: now, encryptedPayload: null, nonce: null, authTag: null, sensitiveDataExpiresAt: null },
    });
    return true;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

async function finalizeFailure(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  dispatch: ClaimedDispatch,
  failure: EmailDeliveryFailure,
): Promise<"RETRIED" | "DEAD_LETTER" | "FENCED"> {
  return database.$transaction(async (tx) => {
    const now = await leaseClock(tx, lease);
    if (!now) return "FENCED" as const;
    if (!failure.retryable) {
      const finished = await finishExistingDispatch(tx, dispatch, "DEAD_LETTER", now, failure.code);
      return finished ? "DEAD_LETTER" as const : "FENCED" as const;
    }
    const nextAttemptAt = new Date(now.getTime() + emailRetryDelayMs(dispatch.id, dispatch.attemptCount + 1, failure.retryAfterMs));
    const updated = await tx.emailDispatch.updateMany({
      where: { ...exactClaimWhere(dispatch), claimExpiresAt: { gt: now } },
      data: {
        nextAttemptAt,
        lastErrorCode: failure.code,
        claimId: null,
        claimHolderId: null,
        claimFencingToken: null,
        claimedAt: null,
        claimExpiresAt: null,
      },
    });
    return updated.count === 1 ? "RETRIED" as const : "FENCED" as const;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

function providerSignal(parent: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; timedOut: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timeoutReached = false;
  const abort = () => controller.abort(parent?.reason);
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(() => {
    timeoutReached = true;
    controller.abort(new DOMException("Email provider timeout", "TimeoutError"));
  }, timeoutMs);
  timeout.unref?.();
  return {
    signal: controller.signal,
    timedOut: () => timeoutReached,
    cleanup: () => {
      clearTimeout(timeout);
      parent?.removeEventListener("abort", abort);
    },
  };
}

async function processClaimedDispatch(
  options: Required<Pick<EmailDeliveryWorkerOptions, "database" | "provider" | "keyring" | "providerTimeoutMs">> & Pick<EmailDeliveryWorkerOptions, "signal" | "hooks">,
  lease: WorkerLeaseGrant,
  dispatch: ClaimedDispatch,
): Promise<DispatchOutcome> {
  if (options.signal?.aborted) return { kind: "INTERRUPTED" };
  const prepared = await prepareClaimedDispatch(options.database, lease, dispatch, options.keyring);
  if (prepared.kind === "FENCED") return { kind: "FENCED", errorCode: "CLAIM_FENCED" };
  if (prepared.kind === "DEFERRED") return { kind: "DEFERRED" };
  if (prepared.kind === "TERMINAL") return { kind: prepared.status, errorCode: prepared.errorCode };

  const providerAbort = providerSignal(options.signal, options.providerTimeoutMs);
  try {
    let result: { messageId: string };
    try {
      result = await options.provider.send(prepared.message, {
        idempotencyKey: dispatch.providerIdempotencyKey,
        signal: providerAbort.signal,
      });
      if (!result || typeof result.messageId !== "string" || !result.messageId.trim() || result.messageId.length > 500) {
        throw new EmailProviderError("INVALID_RESPONSE", true, "Email provider acceptance could not be confirmed");
      }
    } catch (error) {
      const normalized = providerAbort.timedOut()
        ? new EmailProviderError("TIMEOUT", true, "Email delivery timed out")
        : error;
      const failure = classifyEmailDeliveryFailure(normalized, prepared.attempt);
      const resultKind = await finalizeFailure(options.database, lease, dispatch, failure);
      return { kind: resultKind, errorCode: failure.code };
    }
    await options.hooks?.afterProviderAccepted?.({ lease, dispatchId: dispatch.id });
    const finalized = await finalizeSent(options.database, lease, dispatch, result.messageId.trim());
    return finalized ? { kind: "SENT" } : { kind: "FENCED", errorCode: "ACCEPTED_FINALIZE_FENCED" };
  } finally {
    providerAbort.cleanup();
  }
}

async function startWorkerRun(database: PrismaClient, lease: WorkerLeaseGrant, runId: string): Promise<boolean> {
  const rows = await database.$queryRaw<Array<{ name: string }>>(Prisma.sql`
    WITH "leaseClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
    INSERT INTO "WorkerRun" (
      "name", "lastRunId", "lastHolderId", "lastFencingToken", "state", "lastStartedAt", "lastErrorCode", "lastSummary", "createdAt", "updatedAt"
    )
    SELECT ${lease.name}, ${runId}::uuid, ${lease.holderId}, ${lease.fencingToken}, 'RUNNING'::"WorkerRunState", "now", NULL, NULL, "now", "now"
    FROM "leaseClock"
    WHERE EXISTS (
      SELECT 1 FROM "WorkerLease"
      WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId} AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > "leaseClock"."now"
    )
    ON CONFLICT ("name") DO UPDATE SET
      "lastRunId" = EXCLUDED."lastRunId",
      "lastHolderId" = EXCLUDED."lastHolderId",
      "lastFencingToken" = EXCLUDED."lastFencingToken",
      "state" = EXCLUDED."state",
      "lastStartedAt" = EXCLUDED."lastStartedAt",
      "lastErrorCode" = NULL,
      "lastSummary" = NULL,
      "updatedAt" = EXCLUDED."updatedAt"
    RETURNING "name"
  `);
  return rows.length === 1;
}

async function finishWorkerRun(
  database: PrismaClient,
  lease: WorkerLeaseGrant,
  runId: string,
  summary: EmailWorkerSummary,
): Promise<boolean> {
  const state = summary.state === "INTERRUPTED" ? "INTERRUPTED" : summary.state === "SUCCEEDED" ? "SUCCEEDED" : "FAILED";
  const errorCode = state === "FAILED" ? [...summary.errors.keys()].sort()[0] ?? "WORKER_FAILED" : null;
  const json = toEmailWorkerJsonSummary(summary) as Prisma.InputJsonValue;
  const rows = await database.$queryRaw<Array<{ name: string }>>(Prisma.sql`
    WITH "leaseClock" AS MATERIALIZED (SELECT clock_timestamp() AS "now")
    UPDATE "WorkerRun" AS "run"
    SET
      "state" = ${state}::"WorkerRunState",
      "lastCompletedAt" = "leaseClock"."now",
      "lastHealthyCheckAt" = CASE WHEN ${state} = 'SUCCEEDED' THEN "leaseClock"."now" ELSE "run"."lastHealthyCheckAt" END,
      "lastHealthyApplyAt" = CASE WHEN ${state} = 'SUCCEEDED' THEN "leaseClock"."now" ELSE "run"."lastHealthyApplyAt" END,
      "lastInterruptedAt" = CASE WHEN ${state} = 'INTERRUPTED' THEN "leaseClock"."now" ELSE "run"."lastInterruptedAt" END,
      "lastErrorCode" = ${errorCode},
      "lastSummary" = ${json},
      "updatedAt" = "leaseClock"."now"
    FROM "leaseClock"
    WHERE
      "run"."name" = ${lease.name}
      AND "run"."lastRunId" = ${runId}::uuid
      AND "run"."lastHolderId" = ${lease.holderId}
      AND "run"."lastFencingToken" = ${lease.fencingToken}
      AND EXISTS (
        SELECT 1 FROM "WorkerLease"
        WHERE "name" = ${lease.name} AND "holderId" = ${lease.holderId} AND "fencingToken" = ${lease.fencingToken} AND "expiresAt" > "leaseClock"."now"
      )
    RETURNING "run"."name"
  `);
  return rows.length === 1;
}

function recordFreeze(summary: MutableSummary, frozen: FreezeResult): void {
  if (frozen.kind === "DEFERRED") summary.deferred += 1;
  if (frozen.kind !== "TERMINAL") return;
  summary.dispatchesProcessed += 1;
  if (frozen.terminalStatus === "SUPPRESSED") summary.suppressed += 1;
  if (frozen.terminalStatus === "SUPERSEDED") summary.superseded += 1;
  if (frozen.terminalStatus === "DEAD_LETTER") summary.deadLettered += 1;
  incrementError(summary, frozen.errorCode);
}

function recordOutcome(summary: MutableSummary, outcome: DispatchOutcome): void {
  if (outcome.kind !== "FENCED" && outcome.kind !== "INTERRUPTED") summary.dispatchesProcessed += 1;
  if (outcome.kind === "SENT") summary.sent += 1;
  if (outcome.kind === "SUPPRESSED") summary.suppressed += 1;
  if (outcome.kind === "SUPERSEDED") summary.superseded += 1;
  if (outcome.kind === "DEAD_LETTER") summary.deadLettered += 1;
  if (outcome.kind === "RETRIED") summary.retried += 1;
  if (outcome.kind === "DEFERRED") summary.deferred += 1;
  incrementError(summary, outcome.errorCode);
}

async function executeEmailDeliveryWorker(options: EmailDeliveryWorkerOptions): Promise<EmailWorkerSummary> {
  const database = options.database ?? prisma;
  const provider = options.provider ?? getEmailProvider();
  const keyring = options.keyring ?? getEmailQueueKeyring();
  const workerName = options.workerName ?? "email-delivery";
  const holderId = options.holderId ?? createWorkerHolderId();
  const leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const claimTtlMs = options.claimTtlMs ?? DEFAULT_CLAIM_TTL_MS;
  const providerTimeoutMs = options.providerTimeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  const maxDispatches = options.maxDispatches ?? DEFAULT_MAX_DISPATCHES;
  validateBoundedInteger("leaseTtlMs", leaseTtlMs, 1, MAX_OPTION_TTL_MS);
  validateBoundedInteger("claimTtlMs", claimTtlMs, 1, MAX_OPTION_TTL_MS);
  validateBoundedInteger("providerTimeoutMs", providerTimeoutMs, 1, MAX_OPTION_TTL_MS);
  validateBoundedInteger("maxDispatches", maxDispatches, 1, 10_000);

  const summary = mutableSummary();
  let lease = await acquireWorkerLease(workerName, holderId, leaseTtlMs, database);
  if (!lease) {
    summary.state = "OVERLAP";
    return freezeSummary(summary);
  }
  summary.leaseAcquired = true;
  summary.fencingToken = lease.fencingToken;
  const runId = randomUUID();
  if (!(await startWorkerRun(database, lease, runId))) {
    await releaseWorkerLease(lease, database);
    incrementError(summary, "RUN_START_FENCED");
    return freezeSummary(summary);
  }

  const runtime = { database, provider, keyring, providerTimeoutMs, signal: options.signal, hooks: options.hooks };
  const appOrigin = getEnv().NEXT_PUBLIC_APP_URL;
  let workCycles = 0;
  const maximumWorkCycles = Math.max(maxDispatches * 4, 64);
  try {
    while (summary.dispatchesProcessed < maxDispatches && workCycles < maximumWorkCycles) {
      workCycles += 1;
      if (options.signal?.aborted) {
        summary.state = "INTERRUPTED";
        break;
      }
      const renewed = await renewWorkerLease(lease, leaseTtlMs, database);
      if (!renewed) {
        summary.state = "INTERRUPTED";
        incrementError(summary, "LEASE_LOST");
        break;
      }
      lease = renewed;
      const claimed = await claimNextDispatch(database, lease, claimTtlMs);
      if (claimed === "FENCED") {
        summary.state = "INTERRUPTED";
        incrementError(summary, "LEASE_LOST");
        break;
      }
      if (claimed) {
        const outcome = await processClaimedDispatch(runtime, lease, claimed);
        recordOutcome(summary, outcome);
        if (outcome.kind === "FENCED") {
          summary.state = "INTERRUPTED";
          break;
        }
        if (outcome.kind === "INTERRUPTED") {
          summary.state = "INTERRUPTED";
          break;
        }
        continue;
      }

      const frozen = await freezeNextDispatch(database, lease, keyring, appOrigin);
      recordFreeze(summary, frozen);
      if (frozen.kind === "FENCED") {
        summary.state = "INTERRUPTED";
        incrementError(summary, "LEASE_LOST");
        break;
      }
      if (frozen.kind === "EMPTY") {
        summary.state = "SUCCEEDED";
        break;
      }
    }
    if (summary.state === "FAILED") summary.state = options.signal?.aborted ? "INTERRUPTED" : "SUCCEEDED";
    summary.continuationRequired = summary.dispatchesProcessed >= maxDispatches || workCycles >= maximumWorkCycles;
  } catch {
    summary.state = options.signal?.aborted ? "INTERRUPTED" : "FAILED";
    incrementError(summary, "WORKER_FAILURE");
  } finally {
    const final = freezeSummary(summary);
    await finishWorkerRun(database, lease, runId, final).catch(() => false);
    await releaseWorkerLease(lease, database).catch(() => false);
  }
  return freezeSummary(summary);
}

export async function runEmailDeliveryWorker(options: EmailDeliveryWorkerOptions = {}): Promise<EmailWorkerSummary> {
  return measureWorkerRun("email-delivery", () => executeEmailDeliveryWorker(options));
}
