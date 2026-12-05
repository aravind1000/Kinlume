import { createHash, randomUUID } from "node:crypto";
import { Prisma, type StoragePurpose } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { ApiError, badRequest, conflict, notFound } from "@/lib/http/errors";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { getStorageProvider, type StorageProvider } from "@/server/providers/storage";
import { ImageSanitizationError, sanitizeImage, type AcceptedImageMime, type SanitizedImage } from "./image-sanitizer";
import { evaluateContent, evaluateImageContent, type ModerationEvaluation } from "./moderation-policy";
import { isMessageFileMime, MESSAGE_FILE_TYPES, type MessageFileMime } from "@/domain/message-attachments";
import { validateMessageFile, MESSAGE_FILE_VALIDATION_VERSION, safeAttachmentName } from "./message-file-validation";
import { canReadProfileUpload, type ProfileUploadVisibility } from "./storage-access";
import { lockPairUsers, SAFETY_REPORT_REASONS, serializablePairTransaction } from "./pair-lifecycle";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { assertConversationModerationVisible, assertModeratedSubjectVisible } from "./moderation-projection-service";
import { isMessageInHistory } from "./conversation-history";

const STAGING_TTL_MS = 30 * 60_000;
const PENDING_TTL_MS = 10 * 60_000;
const STAGED_LIMIT = 10;
const HOURLY_STAGE_ATTEMPT_LIMIT = 20;

export type AttachmentProjectionInput = Readonly<{
  id: string;
  altText: string;
  position: number;
  storageObject: null | Readonly<{
    id: string;
    status: string;
    sanitizerVersion: string | null;
    sizeBytes: number;
    width: number | null;
    height: number | null;
    [key: string]: unknown;
  }>;
}>;

export type MessageImageDto = Readonly<{
  id: string;
  url: string;
  mimeType: "image/webp";
  fileName: "shared-image.webp";
  sizeBytes: number;
  width: number;
  height: number;
  altText: string;
  position: number;
}>;
export type MessageFileDto = Omit<MessageImageDto, "mimeType" | "fileName" | "width" | "height"> & { mimeType: MessageFileMime; fileName: string; width: null; height: null };
export type MessageAttachmentDto = MessageImageDto | MessageFileDto;

export function projectMessageAttachment(input: AttachmentProjectionInput): MessageAttachmentDto | null {
  const object = input.storageObject;
  if (object?.purpose === "MESSAGE_FILE" && object.status === "ATTACHED" && object.sanitizerVersion === MESSAGE_FILE_VALIDATION_VERSION
    && typeof object.mimeType === "string" && isMessageFileMime(object.mimeType) && object.width === null && object.height === null) {
    return { id: object.id, url: `/api/media/${encodeURIComponent(object.id)}`, mimeType: object.mimeType,
      fileName: safeAttachmentName(typeof object.fileName === "string" ? object.fileName : "attachment", object.mimeType),
      sizeBytes: object.sizeBytes, width: null, height: null, altText: input.altText, position: input.position };
  }
  if (
    !object
    || object.status !== "ATTACHED"
    || !object.sanitizerVersion
    || !Number.isInteger(object.width)
    || !Number.isInteger(object.height)
    || (object.width ?? 0) < 1
    || (object.height ?? 0) < 1
  ) return null;
  return {
    id: object.id,
    url: `/api/media/${encodeURIComponent(object.id)}`,
    mimeType: "image/webp",
    fileName: "shared-image.webp",
    sizeBytes: object.sizeBytes,
    width: object.width!,
    height: object.height!,
    altText: input.altText,
    position: input.position,
  };
}

export function projectMessageAttachments(inputs: readonly AttachmentProjectionInput[]): MessageAttachmentDto[] {
  return inputs
    .map(projectMessageAttachment)
    .filter((item): item is MessageAttachmentDto => item !== null)
    .sort((left, right) => left.position - right.position);
}

export function verifyStoredImage(
  inventory: { sizeBytes: number; checksum: string },
  file: { data: Uint8Array; contentType: string },
): void {
  const checksum = createHash("sha256").update(file.data).digest("hex");
  if (file.contentType !== "image/webp" || file.data.byteLength !== inventory.sizeBytes || checksum !== inventory.checksum) {
    throw notFound("Media");
  }
}

export function privateImageHeaders(purpose: StoragePurpose, sizeBytes: number): Record<string, string> {
  const fileName = purpose === "PROFILE_AVATAR" ? "profile-image.webp" : "shared-image.webp";
  return {
    "content-type": "image/webp",
    "content-length": String(sizeBytes),
    "content-disposition": `inline; filename="${fileName}"`,
    "cache-control": "private, no-store, max-age=0",
    pragma: "no-cache",
    vary: "Cookie",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    "content-security-policy": "default-src 'none'; img-src 'self'; sandbox",
  };
}

export function privateFileHeaders(mimeType: MessageFileMime, fileName: string, sizeBytes: number): Record<string, string> {
  const safeName = safeAttachmentName(fileName, mimeType);
  const fallback = `attachment.${MESSAGE_FILE_TYPES[mimeType].extension}`;
  return { ...privateImageHeaders("MESSAGE_FILE", sizeBytes), "content-type": mimeType,
    "content-disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(safeName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`,
    "accept-ranges": "bytes" };
}

function opaqueObjectKey(): string {
  return `private/${randomUUID()}.webp`;
}

async function dbNow(tx: Prisma.TransactionClient): Promise<Date> {
  const [row] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  if (!row) throw new Error("Database clock unavailable");
  return row.now;
}

async function activeMember(tx: Prisma.TransactionClient, userId: string, allowIncompleteOnboarding: boolean): Promise<void> {
  const user = await tx.user.findFirst({
    where: {
      id: userId,
      status: "ACTIVE",
      emailVerifiedAt: { not: null },
      ...(allowIncompleteOnboarding ? {} : { onboardingCompleted: true }),
    },
    select: { id: true },
  });
  if (!user) throw notFound("Member");
}

type AuthorizedConversation = Readonly<{
  id: string;
  kind: string;
  identityRevealedAt: Date | null;
  participants: readonly { userId: string; historyClearedAt: Date | null }[];
}>;

async function authorizeConversation(
  tx: Prisma.TransactionClient,
  userId: string,
  conversationId: string,
  options: { lock: boolean },
): Promise<AuthorizedConversation> {
  const preliminary = options.lock ? await tx.conversation.findUnique({
    where: { id: conversationId },
    select: { kind: true, participants: { where: { status: "ACTIVE" }, select: { userId: true } } },
  }) : null;
  if (options.lock) {
    if (preliminary && ["DIRECT", "ANONYMOUS"].includes(preliminary.kind) && preliminary.participants.length === 2) {
      await lockPairUsers(tx, preliminary.participants[0]!.userId, preliminary.participants[1]!.userId);
    }
    await tx.$queryRaw`SELECT "id" FROM "Conversation" WHERE "id" = ${conversationId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "ConversationParticipant" WHERE "conversationId" = ${conversationId} ORDER BY "userId" FOR UPDATE`;
  }
  await activeMember(tx, userId, false);
  const conversation = await tx.conversation.findFirst({
    where: {
      id: conversationId,
      status: "ACTIVE",
      participants: { some: { userId, status: "ACTIVE", user: { status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true } } },
    },
    select: {
      id: true,
      kind: true,
      identityRevealedAt: true,
      anonymousExpiresAt: true,
      connectionId: true,
      circleId: true,
      eventId: true,
      constellationId: true,
      participants: { where: { status: "ACTIVE" }, select: { userId: true, historyClearedAt: true } },
    },
  });
  if (!conversation) throw notFound("Conversation");
  await assertConversationModerationVisible(conversation, tx);
  const now = await dbNow(tx);
  if (conversation.kind === "ANONYMOUS" && (!conversation.identityRevealedAt || (conversation.anonymousExpiresAt && conversation.anonymousExpiresAt <= now))) {
    throw notFound("Conversation");
  }
  if (["DIRECT", "ANONYMOUS"].includes(conversation.kind)) {
    if (conversation.participants.length !== 2) throw notFound("Conversation");
    const peerId = conversation.participants.find(({ userId: id }) => id !== userId)?.userId;
    if (!peerId) throw notFound("Conversation");
    const [blocked, unsafeReport, activePeer] = await Promise.all([
      tx.block.count({ where: { OR: [{ blockerId: userId, blockedId: peerId }, { blockerId: peerId, blockedId: userId }] } }),
      tx.report.count({ where: {
        status: { in: ["OPEN", "REVIEWING"] },
        reason: { in: [...SAFETY_REPORT_REASONS] },
        OR: [{ reporterId: userId, reportedUserId: peerId }, { reporterId: peerId, reportedUserId: userId }],
      } }),
      tx.user.count({ where: { id: peerId, status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true } }),
    ]);
    if (blocked || unsafeReport || !activePeer) throw notFound("Conversation");
    if (conversation.kind === "DIRECT" && conversation.connectionId) {
      const activeConnection = await tx.connection.count({ where: { id: conversation.connectionId, status: "ACTIVE" } });
      if (!activeConnection) throw notFound("Conversation");
    }
  }
  if (conversation.circleId) {
    const member = await tx.circleMember.count({ where: { circleId: conversation.circleId, userId, status: "ACTIVE" } });
    if (!member) throw notFound("Conversation");
  }
  if (conversation.eventId) {
    const attendee = await tx.eventAttendee.count({ where: { eventId: conversation.eventId, userId, status: { in: ["RSVP", "ATTENDING"] } } });
    if (!attendee) throw notFound("Conversation");
  }
  if (conversation.constellationId) {
    const member = await tx.constellationMember.count({ where: { constellationId: conversation.constellationId, userId, status: "ACCEPTED" } });
    if (!member) throw notFound("Conversation");
  }
  return conversation;
}

/** Shared lock-order/authorization gate for attachment-bearing messages. */
export async function lockConversationForPrivateMedia(
  tx: Prisma.TransactionClient,
  userId: string,
  conversationId: string,
): Promise<void> {
  await authorizeConversation(tx, userId, conversationId, { lock: true });
}

async function prepareImage(
  actorId: string,
  purpose: "PROFILE_AVATAR" | "MESSAGE_IMAGE",
  sourceId: string,
  data: Uint8Array,
  mimeType: AcceptedImageMime,
): Promise<{ image: SanitizedImage; evaluation: ModerationEvaluation }> {
  let image: SanitizedImage;
  try {
    image = await sanitizeImage(data, mimeType);
  } catch (error) {
    if (error instanceof ImageSanitizationError && error.code !== "SANITIZER_BUSY") {
      throw badRequest("This image is invalid or unsupported. Choose another JPEG, PNG, or WebP file.");
    }
    throw error;
  }
  const evaluation = await evaluateImageContent({ actorId, surface: purpose, bytes: image.bytes, sourceId });
  return { image, evaluation };
}

function imageEvidence(image: SanitizedImage): { content: string; context: string } {
  return {
    content: Buffer.from(image.bytes).toString("base64"),
    context: JSON.stringify({ mimeType: "image/webp", width: image.width, height: image.height, checksum: image.checksum }),
  };
}

async function markForCleanup(objectId: string, errorCode: string): Promise<void> {
  const safeCode = errorCode.replace(/[^A-Z0-9_]/g, "_").slice(0, 80) || "UPLOAD_FAILED";
  await prisma.$transaction(async (tx) => {
    const now = await dbNow(tx);
    await tx.storageObject.updateMany({
      where: { id: objectId, status: { in: ["PENDING_UPLOAD", "STAGED"] } },
      data: { status: "DELETE_PENDING", deleteRequestedAt: now, nextAttemptAt: now, expiresAt: null, lastErrorCode: safeCode },
    });
  }).catch(() => undefined);
}

export async function replaceAvatar(
  userId: string,
  upload: { data: Uint8Array; mimeType: AcceptedImageMime },
  provider: StorageProvider = getStorageProvider(),
  options: { expectedPreviousObjectId?: string } = {},
) {
  const objectId = randomUUID();
  const { image, evaluation } = await prepareImage(userId, "PROFILE_AVATAR", objectId, upload.data, upload.mimeType);
  const objectKey = opaqueObjectKey();
  const inventory = await executeModeratedMutation({
    database: { $transaction: serializablePairTransaction },
    evaluate: async () => evaluation,
    subject: { type: "STORAGE_OBJECT", id: objectId },
    authorize: async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      await activeMember(tx, userId, true);
      if (!await tx.profile.findUnique({ where: { userId }, select: { id: true } })) {
        throw badRequest("Create your profile before uploading an avatar");
      }
    },
    publish: async (tx) => {
      const now = await dbNow(tx);
      return tx.storageObject.create({ data: {
        id: objectId,
        ownerId: userId,
        purpose: "PROFILE_AVATAR",
        status: "PENDING_UPLOAD",
        provider: provider.name,
        objectKey,
        fileName: "profile-image.webp",
        mimeType: "image/webp",
        sanitizerVersion: image.sanitizerVersion,
        width: image.width,
        height: image.height,
        sizeBytes: image.sizeBytes,
        checksum: image.checksum,
        expiresAt: new Date(now.getTime() + PENDING_TTL_MS),
      } });
    },
    evidence: imageEvidence(image),
  });
  try {
    await provider.put(objectKey, { data: image.bytes, contentType: "image/webp", fileName: "profile-image.webp", ownerId: userId });
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      await activeMember(tx, userId, true);
      const [profile] = await tx.$queryRaw<Array<{ id: string; avatarStorageObjectId: string | null }>>`
        SELECT "id", "avatarStorageObjectId" FROM "Profile" WHERE "userId" = ${userId} FOR UPDATE
      `;
      if (!profile) throw notFound("Profile");
      if (options.expectedPreviousObjectId !== undefined && profile.avatarStorageObjectId !== options.expectedPreviousObjectId) {
        throw conflict("The profile avatar changed during reconciliation");
      }
      const now = await dbNow(tx);
      const attached = await tx.storageObject.updateMany({
        where: { id: inventory.id, ownerId: userId, purpose: "PROFILE_AVATAR", status: "PENDING_UPLOAD" },
        data: { status: "ATTACHED", attachedAt: now, expiresAt: null, lastErrorCode: null },
      });
      if (attached.count !== 1) throw conflict("The avatar upload is no longer available");
      await tx.profile.update({
        where: { id: profile.id },
        data: { avatarStorageObjectId: inventory.id, avatarUrl: `/api/media/${inventory.id}` },
      });
      if (profile.avatarStorageObjectId && profile.avatarStorageObjectId !== inventory.id) {
        await tx.storageObject.updateMany({
          where: { id: profile.avatarStorageObjectId, status: "ATTACHED" },
          data: { status: "DELETE_PENDING", deleteRequestedAt: now, nextAttemptAt: now },
        });
      }
    });
  } catch (error) {
    await markForCleanup(inventory.id, error instanceof ApiError ? error.code : "UPLOAD_FINALIZE_FAILED");
    throw error;
  }
  return {
    id: inventory.id,
    url: `/api/media/${inventory.id}`,
    mimeType: "image/webp" as const,
    sizeBytes: image.sizeBytes,
    width: image.width,
    height: image.height,
  };
}

export async function removeAvatar(userId: string): Promise<{ removed: boolean }> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    await activeMember(tx, userId, true);
    const [profile] = await tx.$queryRaw<Array<{ id: string; avatarStorageObjectId: string | null; avatarUrl: string | null }>>`
      SELECT "id", "avatarStorageObjectId", "avatarUrl" FROM "Profile" WHERE "userId" = ${userId} FOR UPDATE
    `;
    if (!profile) throw notFound("Profile");
    if (!profile.avatarStorageObjectId && !profile.avatarUrl) return { removed: false };
    const now = await dbNow(tx);
    await tx.profile.update({ where: { id: profile.id }, data: { avatarStorageObjectId: null, avatarUrl: null } });
    if (profile.avatarStorageObjectId) await tx.storageObject.updateMany({
      where: { id: profile.avatarStorageObjectId, status: "ATTACHED" },
      data: { status: "DELETE_PENDING", deleteRequestedAt: now, nextAttemptAt: now },
    });
    return { removed: true };
  });
}

/**
 * One-time cutover path for an inventoried legacy message attachment. The
 * caller may read only the linked inventory key. Sanitization/moderation and
 * the provider PUT occur before the final row locks; the exact attachment is
 * compare-and-swapped so a concurrent message deletion always wins safely.
 */
export async function replaceLegacyMessageAttachment(
  input: {
    attachmentId: string;
    expectedStorageObjectId: string;
    messageId: string;
    conversationId: string;
    ownerId: string;
    upload: { data: Uint8Array; mimeType: AcceptedImageMime };
  },
  provider: StorageProvider = getStorageProvider(),
) {
  const objectId = randomUUID();
  const { image, evaluation } = await prepareImage(input.ownerId, "MESSAGE_IMAGE", objectId, input.upload.data, input.upload.mimeType);
  const objectKey = opaqueObjectKey();
  const inventory = await executeModeratedMutation({
    database: { $transaction: serializablePairTransaction },
    evaluate: async () => evaluation,
    subject: { type: "STORAGE_OBJECT", id: objectId },
    authorize: async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Message" WHERE "id" = ${input.messageId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "MessageAttachment" WHERE "id" = ${input.attachmentId} FOR UPDATE`;
      const attachment = await tx.messageAttachment.findFirst({
        where: {
          id: input.attachmentId,
          messageId: input.messageId,
          storageObjectId: input.expectedStorageObjectId,
          message: {
            senderId: input.ownerId,
            conversationId: input.conversationId,
            deletedAt: null,
            conversation: { status: "ACTIVE" },
            sender: { status: "ACTIVE" },
          },
        },
        select: { id: true },
      });
      if (!attachment) throw conflict("The legacy message attachment changed during reconciliation");
    },
    publish: async (tx) => {
      const now = await dbNow(tx);
      return tx.storageObject.create({ data: {
        id: objectId,
        ownerId: input.ownerId,
        conversationId: input.conversationId,
        purpose: "MESSAGE_IMAGE",
        status: "PENDING_UPLOAD",
        provider: provider.name,
        objectKey,
        fileName: "shared-image.webp",
        mimeType: "image/webp",
        sanitizerVersion: image.sanitizerVersion,
        width: image.width,
        height: image.height,
        sizeBytes: image.sizeBytes,
        checksum: image.checksum,
        expiresAt: new Date(now.getTime() + PENDING_TTL_MS),
      } });
    },
    evidence: imageEvidence(image),
  });

  try {
    await provider.put(objectKey, {
      data: image.bytes,
      contentType: "image/webp",
      fileName: "shared-image.webp",
      ownerId: input.ownerId,
    });
    await serializablePairTransaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Message" WHERE "id" = ${input.messageId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "MessageAttachment" WHERE "id" = ${input.attachmentId} FOR UPDATE`;
      const attachment = await tx.messageAttachment.findFirst({
        where: {
          id: input.attachmentId,
          messageId: input.messageId,
          storageObjectId: input.expectedStorageObjectId,
          message: {
            senderId: input.ownerId,
            conversationId: input.conversationId,
            deletedAt: null,
            conversation: { status: "ACTIVE" },
            sender: { status: "ACTIVE" },
          },
        },
        select: { id: true },
      });
      if (!attachment) throw conflict("The legacy message attachment changed during reconciliation");
      const now = await dbNow(tx);
      const attached = await tx.storageObject.updateMany({
        where: {
          id: inventory.id,
          ownerId: input.ownerId,
          conversationId: input.conversationId,
          purpose: "MESSAGE_IMAGE",
          status: "PENDING_UPLOAD",
        },
        data: { status: "ATTACHED", attachedAt: now, expiresAt: null, lastErrorCode: null },
      });
      if (attached.count !== 1) throw conflict("The reconciled message image is no longer available");
      await tx.messageAttachment.update({
        where: { id: input.attachmentId },
        data: {
          storageObjectId: inventory.id,
          objectKey: null,
          fileName: null,
          mimeType: null,
          sizeBytes: null,
        },
      });
      await tx.storageObject.updateMany({
        where: { id: input.expectedStorageObjectId, status: "ATTACHED" },
        data: {
          status: "DELETE_PENDING",
          deleteRequestedAt: now,
          nextAttemptAt: now,
          expiresAt: null,
          claimId: null,
          claimFencingToken: null,
          claimExpiresAt: null,
        },
      });
    });
  } catch (error) {
    await markForCleanup(inventory.id, error instanceof ApiError ? error.code : "RECONCILIATION_FINALIZE_FAILED");
    throw error;
  }
  return {
    id: inventory.id,
    url: `/api/media/${inventory.id}`,
    mimeType: "image/webp" as const,
    sizeBytes: image.sizeBytes,
    width: image.width,
    height: image.height,
  };
}

export async function stageConversationImage(
  userId: string,
  conversationId: string,
  upload: { data: Uint8Array; mimeType: AcceptedImageMime },
  provider: StorageProvider = getStorageProvider(),
) {
  return stageConversationAttachment(userId, conversationId, { ...upload, fileName: "shared-image.webp" }, provider);
}

export async function stageConversationAttachment(
  userId: string,
  conversationId: string,
  upload: { data: Uint8Array; mimeType: string; fileName: string },
  provider: StorageProvider = getStorageProvider(),
) {
  await prisma.$transaction((tx) => authorizeConversation(tx, userId, conversationId, { lock: false }));
  const objectId = randomUUID();
  const file = isMessageFileMime(upload.mimeType) ? validateMessageFile(upload) : null;
  if (!file && !["image/jpeg", "image/png", "image/webp"].includes(upload.mimeType)) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Unsupported attachment type");
  const prepared = file ? null : await prepareImage(userId, "MESSAGE_IMAGE", objectId, upload.data, upload.mimeType as AcceptedImageMime);
  const image = file ?? prepared!.image;
  const purpose = file ? "MESSAGE_FILE" : "MESSAGE_IMAGE";
  const fileName = file?.fileName ?? "shared-image.webp";
  const mimeType = image.mimeType;
  const evaluation = prepared?.evaluation ?? await evaluateContent({ actorId: userId, surface: "MESSAGE", sourceId: objectId, content: fileName });
  const evidence = prepared ? imageEvidence(prepared.image) : { content: fileName, context: "File attachment metadata only; binary content has not been malware-scanned." };
  const objectKey = file ? `private/${randomUUID()}.${file.extension}` : opaqueObjectKey();
  const inventory = await executeModeratedMutation({
    evaluate: async () => evaluation,
    subject: { type: "STORAGE_OBJECT", id: objectId },
    authorize: async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${conversationId}`}, 0))`;
      await authorizeConversation(tx, userId, conversationId, { lock: true });
    },
    publish: async (tx) => {
      const now = await dbNow(tx);
      const [live, attempts] = await Promise.all([
        tx.storageObject.count({ where: { ownerId: userId, conversationId, purpose: { in: ["MESSAGE_IMAGE", "MESSAGE_FILE"] }, OR: [
          { status: "PENDING_UPLOAD" },
          { status: "STAGED", expiresAt: { gt: now } },
        ] } }),
        tx.storageObject.count({ where: { ownerId: userId, conversationId, purpose: { in: ["MESSAGE_IMAGE", "MESSAGE_FILE"] }, createdAt: { gte: new Date(now.getTime() - 60 * 60_000) } } }),
      ]);
      if (live >= STAGED_LIMIT) throw new ApiError(429, "RATE_LIMITED", "Remove a staged attachment before uploading another");
      if (attempts >= HOURLY_STAGE_ATTEMPT_LIMIT) throw new ApiError(429, "RATE_LIMITED", "Attachment upload limit reached. Try again later");
      return tx.storageObject.create({ data: {
        id: objectId,
        ownerId: userId,
        conversationId,
        purpose,
        status: "PENDING_UPLOAD",
        provider: provider.name,
        objectKey,
        fileName,
        mimeType,
        sanitizerVersion: image.sanitizerVersion,
        width: image.width,
        height: image.height,
        sizeBytes: image.sizeBytes,
        checksum: image.checksum,
        expiresAt: new Date(now.getTime() + PENDING_TTL_MS),
      } });
    },
    evidence,
  });
  try {
    await provider.put(objectKey, { data: image.bytes, contentType: mimeType, fileName, ownerId: userId });
    const staged = await serializablePairTransaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${conversationId}`}, 0))`;
      await authorizeConversation(tx, userId, conversationId, { lock: true });
      const now = await dbNow(tx);
      const updated = await tx.storageObject.updateMany({
        where: { id: inventory.id, ownerId: userId, conversationId, purpose, status: "PENDING_UPLOAD" },
        data: { status: "STAGED", expiresAt: new Date(now.getTime() + STAGING_TTL_MS), lastErrorCode: null },
      });
      if (updated.count !== 1) throw conflict("The staged image is no longer available");
      return tx.storageObject.findUniqueOrThrow({ where: { id: inventory.id }, select: { expiresAt: true } });
    });
    return {
      id: inventory.id,
      mimeType,
      fileName,
      sizeBytes: image.sizeBytes,
      width: image.width,
      height: image.height,
      previewUrl: `/api/media/${inventory.id}`,
      expiresAt: staged.expiresAt,
    };
  } catch (error) {
    await markForCleanup(inventory.id, error instanceof ApiError ? error.code : "UPLOAD_FINALIZE_FAILED");
    throw error;
  }
}

export async function abandonStagedImage(userId: string, conversationId: string, objectId: string): Promise<{ removed: true }> {
  return serializablePairTransaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${conversationId}`}, 0))`;
    await authorizeConversation(tx, userId, conversationId, { lock: true });
    const now = await dbNow(tx);
    const changed = await tx.storageObject.updateMany({
      where: { id: objectId, ownerId: userId, conversationId, purpose: { in: ["MESSAGE_IMAGE", "MESSAGE_FILE"] }, status: "STAGED", expiresAt: { gt: now } },
      data: { status: "DELETE_PENDING", deleteRequestedAt: now, nextAttemptAt: now, expiresAt: null },
    });
    if (changed.count !== 1) throw notFound("Staged image");
    return { removed: true };
  });
}

type AuthorizedObject = Readonly<{
  id: string;
  purpose: StoragePurpose;
  provider: string;
  objectKey: string;
  sizeBytes: number;
  checksum: string;
  updatedAt: Date;
  mimeType: string;
  fileName: string | null;
}>;

async function currentDatabaseTime(): Promise<Date> {
  const [row] = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  if (!row) throw new Error("Database clock unavailable");
  return row.now;
}

async function requireSafeMediaPair(viewerId: string, ownerId: string): Promise<void> {
  if (viewerId === ownerId) return;
  const [blocked, unsafeReport] = await Promise.all([
    prisma.block.count({ where: { OR: [{ blockerId: viewerId, blockedId: ownerId }, { blockerId: ownerId, blockedId: viewerId }] } }),
    prisma.report.count({ where: {
      status: { in: ["OPEN", "REVIEWING"] },
      reason: { in: [...SAFETY_REPORT_REASONS] },
      OR: [{ reporterId: viewerId, reportedUserId: ownerId }, { reporterId: ownerId, reportedUserId: viewerId }],
    } }),
  ]);
  if (blocked || unsafeReport) throw notFound("Media");
}

async function authorizeMediaRead(viewerId: string | undefined, objectId: string): Promise<AuthorizedObject> {
  await assertModeratedSubjectVisible("STORAGE_OBJECT", objectId);
  const object = await prisma.storageObject.findUnique({
    where: { id: objectId },
    include: {
      owner: { select: { id: true, status: true, emailVerifiedAt: true, onboardingCompleted: true, preference: true, profilePrivacy: true, profile: { select: { id: true, avatarStorageObjectId: true } } } },
      attachment: { include: { message: { select: { id: true, deletedAt: true, conversationId: true, createdAt: true } } } },
    },
  });
  if (!object || !object.sanitizerVersion) throw notFound("Media");
  if (object.purpose === "MESSAGE_FILE") {
    if (object.sanitizerVersion !== MESSAGE_FILE_VALIDATION_VERSION || !isMessageFileMime(object.mimeType) || object.width !== null || object.height !== null) throw notFound("Media");
  } else if (!object.width || !object.height) throw notFound("Media");
  if (object.ownerId) await assertModeratedSubjectVisible("USER", object.ownerId);
  if (object.status === "STAGED") {
    const now = await currentDatabaseTime();
    if (!viewerId || object.ownerId !== viewerId || !object.conversationId || !object.expiresAt || object.expiresAt <= now) throw notFound("Media");
    await prisma.$transaction((tx) => authorizeConversation(tx, viewerId, object.conversationId!, { lock: false }));
  } else if (object.status !== "ATTACHED") throw notFound("Media");
  if (object.purpose === "PROFILE_AVATAR") {
    if (!object.owner || object.owner.profile?.avatarStorageObjectId !== object.id) throw notFound("Media");
    await assertModeratedSubjectVisible("PROFILE", object.owner.profile.id);
    const owner = object.owner;
    const visibility = (owner.profilePrivacy.find(({ field }) => field === "avatarUrl")?.visibility ?? owner.preference?.defaultProfileVisibility ?? "PUBLIC") as ProfileUploadVisibility;
    const connected = viewerId && viewerId !== owner.id
      ? Boolean(await prisma.connection.count({ where: { status: "ACTIVE", OR: [{ userAId: viewerId, userBId: owner.id }, { userAId: owner.id, userBId: viewerId }] } }))
      : false;
    const blocked = viewerId && viewerId !== owner.id
      ? Boolean(await prisma.block.count({ where: { OR: [{ blockerId: viewerId, blockedId: owner.id }, { blockerId: owner.id, blockedId: viewerId }] } }))
      : false;
    const ownerAccessible = owner.status === "ACTIVE" && Boolean(owner.emailVerifiedAt) && owner.onboardingCompleted && !blocked;
    if (!canReadProfileUpload({ viewerId, ownerId: owner.id, ownerAccessible, visibility, connected })) throw notFound("Media");
  } else if (object.status === "ATTACHED") {
    if (!viewerId || !object.attachment || object.attachment.message.deletedAt || object.attachment.message.conversationId !== object.conversationId) throw notFound("Media");
    await assertModeratedSubjectVisible("MESSAGE", object.attachment.message.id);
    if (!object.ownerId) throw notFound("Media");
    await requireSafeMediaPair(viewerId, object.ownerId);
    const conversation = await prisma.$transaction((tx) => authorizeConversation(tx, viewerId, object.attachment!.message.conversationId, { lock: false }));
    const viewer = conversation.participants.find(({ userId }) => userId === viewerId);
    if (!viewer || !isMessageInHistory(object.attachment.message.createdAt, viewer.historyClearedAt)) throw notFound("Media");
  }
  return {
    id: object.id,
    purpose: object.purpose,
    provider: object.provider,
    objectKey: object.objectKey,
    sizeBytes: object.sizeBytes,
    checksum: object.checksum,
    updatedAt: object.updatedAt,
    mimeType: object.mimeType,
    fileName: object.fileName,
  };
}

export async function readPrivateMedia(viewerId: string | undefined, objectId: string): Promise<{ bytes: Uint8Array; headers: Record<string, string> }> {
  const authorized = await authorizeMediaRead(viewerId, objectId);
  const file = await getStorageProvider(authorized.provider).read(authorized.objectKey);
  if (!file) throw notFound("Media");
  if (authorized.purpose === "MESSAGE_FILE") {
    if (file.contentType !== authorized.mimeType || file.data.byteLength !== authorized.sizeBytes
      || createHash("sha256").update(file.data).digest("hex") !== authorized.checksum) throw notFound("Media");
  } else verifyStoredImage(authorized, file);
  const reauthorized = await authorizeMediaRead(viewerId, objectId);
  if (
    reauthorized.objectKey !== authorized.objectKey
    || reauthorized.checksum !== authorized.checksum
    || reauthorized.sizeBytes !== authorized.sizeBytes
    || reauthorized.updatedAt.getTime() !== authorized.updatedAt.getTime()
  ) throw notFound("Media");
  return { bytes: file.data, headers: authorized.purpose === "MESSAGE_FILE" && isMessageFileMime(authorized.mimeType)
    ? privateFileHeaders(authorized.mimeType, authorized.fileName ?? "attachment", file.data.byteLength)
    : privateImageHeaders(authorized.purpose, file.data.byteLength) };
}

export function sanitizeAttachmentAltText(value: string): string {
  if (value.length > 500) throw badRequest("Image description is too long");
  const cleaned = sanitizePlainText(value, 500);
  if (cleaned.length > 500) throw badRequest("Image description is too long");
  return cleaned;
}
