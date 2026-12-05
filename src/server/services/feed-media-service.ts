import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import sharp from "sharp";
import { MAX_FEED_IMAGES, type FeedImageDto, type FeedImageInput } from "@/domain/feed-images";
import { prisma } from "@/lib/db/prisma";
import { ApiError, badRequest, conflict, notFound } from "@/lib/http/errors";
import { getStorageProvider, type StorageProvider } from "@/server/providers/storage";
import { ImageSanitizationError, SANITIZER_VERSION, sanitizeImage, type AcceptedImageMime, type SanitizedImage } from "./image-sanitizer";
import { executeModeratedMutation } from "./moderated-mutation-service";
import { evaluateImageContent } from "./moderation-policy";
import { assertModeratedSubjectVisible } from "./moderation-projection-service";
import { privateImageHeaders, sanitizeAttachmentAltText, verifyStoredImage } from "./private-media-service";
import { serializablePairTransaction } from "./pair-lifecycle";

const STAGING_TTL_MS = 30 * 60_000;
const PENDING_TTL_MS = 10 * 60_000;
const STAGED_LIMIT = 8;
const HOURLY_UPLOAD_LIMIT = 20;
const OWNER_BYTE_LIMIT = 100 * 1024 * 1024;
const MAX_EVIDENCE_IMAGE_BYTES = 44 * 1024;

type Database = Prisma.TransactionClient;
export type FeedImageProjection = Readonly<{
  position: number;
  altText: string;
  storageObject: null | Readonly<{
    id: string; purpose: string; status: string; mimeType: string;
    sanitizerVersion: string | null; width: number | null; height: number | null; sizeBytes: number;
  }>;
}>;

export const feedImageInclude = {
  orderBy: { position: "asc" },
  include: { storageObject: { select: {
    id: true, purpose: true, status: true, mimeType: true, sanitizerVersion: true,
    width: true, height: true, sizeBytes: true,
  } } },
} as const;

function validImage(object: NonNullable<FeedImageProjection["storageObject"]>): boolean {
  return object.purpose === "POST_IMAGE" && object.mimeType === "image/webp" && object.sanitizerVersion === SANITIZER_VERSION
    && Number.isInteger(object.width) && Number.isInteger(object.height)
    && (object.width ?? 0) >= 1 && (object.width ?? 0) <= 2048 && (object.height ?? 0) >= 1 && (object.height ?? 0) <= 2048
    && Number.isInteger(object.sizeBytes) && object.sizeBytes >= 1 && object.sizeBytes <= 2 * 1024 * 1024;
}

export function projectFeedImages(rows: readonly FeedImageProjection[], restrictedStorageIds: ReadonlySet<string> = new Set()): FeedImageDto[] {
  return rows.flatMap(({ position, altText, storageObject: object }) => {
    if (!object || object.status !== "ATTACHED" || !validImage(object) || restrictedStorageIds.has(object.id)
      || !Number.isInteger(position) || position < 0 || position >= MAX_FEED_IMAGES) return [];
    return [{ id: object.id, url: `/api/feed/images/${encodeURIComponent(object.id)}`, mimeType: "image/webp" as const,
      width: object.width!, height: object.height!, sizeBytes: object.sizeBytes, altText, position }];
  }).sort((left, right) => left.position - right.position).slice(0, MAX_FEED_IMAGES);
}

async function databaseNow(db: Database): Promise<Date> {
  const [row] = await db.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  if (!row) throw new Error("Database clock unavailable");
  return row.now;
}

async function requireActiveMember(db: Database, userId: string): Promise<void> {
  await assertModeratedSubjectVisible("USER", userId, db);
  if (!await db.user.findFirst({ where: { id: userId, status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true }, select: { id: true } })) throw notFound("Member");
}

/** Writers use one owner -> post -> storage lock order for staging and attachment. */
export async function lockFeedImageOwner(db: Database, userId: string): Promise<void> {
  await db.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`feed-images:${userId}`}, 0))`;
  await requireActiveMember(db, userId);
}

async function requestCleanup(objectId: string): Promise<void> {
  await serializablePairTransaction(async (db) => {
    const now = await databaseNow(db);
    await db.storageObject.updateMany({ where: { id: objectId, purpose: "POST_IMAGE", status: { in: ["PENDING_UPLOAD", "STAGED"] } },
      data: { status: "DELETE_PENDING", expiresAt: null, deleteRequestedAt: now, nextAttemptAt: now, lastErrorCode: "FEED_IMAGE_UPLOAD_FAILED" } });
  }).catch(() => undefined); // The pending upload TTL remains a durable cleanup fallback.
}

/** Bounded encrypted review evidence; classification always uses the full image. */
export async function feedImageModerationEvidence(image: SanitizedImage): Promise<{ content: string; context: string }> {
  const thumbnail = image.bytes.byteLength > MAX_EVIDENCE_IMAGE_BYTES;
  const bytes = thumbnail
    ? await sharp(image.bytes, { limitInputPixels: 2048 * 2048, failOn: "warning" }).timeout({ seconds: 5 })
      .resize({ width: 160, height: 160, fit: "inside", withoutEnlargement: true }).webp({ quality: 60 }).toBuffer()
    : image.bytes;
  // Keep the base64 content plus its JSON envelope safely below 64 KiB.
  if (bytes.byteLength > MAX_EVIDENCE_IMAGE_BYTES) throw new ApiError(503, "PROVIDER_ERROR", "Image review preparation is unavailable. Try again shortly.");
  return { content: bytes.toString("base64"), context: JSON.stringify({ mimeType: "image/webp", width: image.width, height: image.height, checksum: image.checksum, thumbnail }) };
}

export async function stageFeedImage(
  userId: string,
  upload: { data: Uint8Array; mimeType: AcceptedImageMime },
  provider: StorageProvider = getStorageProvider(),
): Promise<Omit<FeedImageDto, "position"> & { expiresAt: Date }> {
  await requireActiveMember(prisma, userId);
  let image: SanitizedImage;
  try { image = await sanitizeImage(upload.data, upload.mimeType); }
  catch (error) {
    if (error instanceof ImageSanitizationError) {
      if (error.code === "SANITIZER_BUSY") throw new ApiError(503, "PROVIDER_ERROR", "Image processing is busy. Try again shortly.");
      throw badRequest("Choose a valid, non-animated JPEG, PNG, or WebP image up to 8 MiB.");
    }
    throw error;
  }
  const id = randomUUID();
  const objectKey = `private/${randomUUID()}.webp`;
  const evaluation = await evaluateImageContent({ actorId: userId, surface: "POST_IMAGE", bytes: image.bytes, sourceId: id });
  const evidence = evaluation.decision === "ALLOW" ? undefined : await feedImageModerationEvidence(image);
  await executeModeratedMutation({
    database: { $transaction: serializablePairTransaction },
    evaluate: async () => evaluation,
    subject: { type: "STORAGE_OBJECT", id },
    authorize: (db) => lockFeedImageOwner(db, userId),
    evidence,
    publish: async (db) => {
      const now = await databaseNow(db);
      const [staged, attempts, usage] = await Promise.all([
        db.storageObject.count({ where: { ownerId: userId, purpose: "POST_IMAGE", OR: [{ status: "PENDING_UPLOAD", expiresAt: { gt: now } }, { status: "STAGED", expiresAt: { gt: now } }] } }),
        db.storageObject.count({ where: { ownerId: userId, purpose: "POST_IMAGE", createdAt: { gte: new Date(now.getTime() - 60 * 60_000) } } }),
        db.storageObject.aggregate({ where: { ownerId: userId, purpose: "POST_IMAGE", status: { in: ["ATTACHED", "STAGED", "PENDING_UPLOAD"] } }, _sum: { sizeBytes: true } }),
      ]);
      if (staged >= STAGED_LIMIT) throw new ApiError(429, "RATE_LIMITED", "Publish or remove draft photos before uploading more.");
      if (attempts >= HOURLY_UPLOAD_LIMIT) throw new ApiError(429, "RATE_LIMITED", "Photo upload limit reached. Try again later.");
      if ((usage._sum.sizeBytes ?? 0) + image.sizeBytes > OWNER_BYTE_LIMIT) throw new ApiError(429, "RATE_LIMITED", "Your Feed photo storage is full. Remove unused photos before uploading more.");
      return db.storageObject.create({ data: { id, ownerId: userId, purpose: "POST_IMAGE", status: "PENDING_UPLOAD", provider: provider.name,
        objectKey, fileName: "signal-image.webp", mimeType: image.mimeType, sanitizerVersion: image.sanitizerVersion,
        width: image.width, height: image.height, sizeBytes: image.sizeBytes, checksum: image.checksum,
        expiresAt: new Date(now.getTime() + PENDING_TTL_MS) } });
    },
  });
  try {
    await provider.put(objectKey, { data: image.bytes, contentType: image.mimeType, fileName: "signal-image.webp", ownerId: userId });
    const expiresAt = await serializablePairTransaction(async (db) => {
      await lockFeedImageOwner(db, userId);
      await assertModeratedSubjectVisible("STORAGE_OBJECT", id, db);
      const now = await databaseNow(db);
      const expires = new Date(now.getTime() + STAGING_TTL_MS);
      const changed = await db.storageObject.updateMany({
        where: { id, ownerId: userId, purpose: "POST_IMAGE", status: "PENDING_UPLOAD", expiresAt: { gt: now } }, data: { status: "STAGED", expiresAt: expires },
      });
      if (changed.count !== 1) throw conflict("This upload is no longer available. Upload the photo again.");
      return expires;
    });
    return { id, url: `/api/feed/images/${encodeURIComponent(id)}`, mimeType: "image/webp", width: image.width,
      height: image.height, sizeBytes: image.sizeBytes, altText: "", expiresAt };
  } catch (error) { await requestCleanup(id); throw error; }
}

export async function abandonFeedImage(userId: string, id: string): Promise<{ removed: true }> {
  return serializablePairTransaction(async (db) => {
    await lockFeedImageOwner(db, userId);
    const now = await databaseNow(db);
    const changed = await db.storageObject.updateMany({ where: { id, ownerId: userId, purpose: "POST_IMAGE", status: "STAGED", postImage: null },
      data: { status: "DELETE_PENDING", expiresAt: null, deleteRequestedAt: now, nextAttemptAt: now } });
    if (changed.count !== 1) throw notFound("Draft photo");
    return { removed: true };
  });
}

/** Called inside the post mutation transaction; never accepts another post's image. */
export async function attachFeedImages(db: Database, userId: string, postId: string, images: readonly FeedImageInput[]): Promise<void> {
  if (images.length > MAX_FEED_IMAGES || new Set(images.map(({ id }) => id)).size !== images.length
    || images.some(({ id }) => !id || id.length > 200)) throw badRequest("Choose up to four distinct photos.");
  const inputs = images.map((image) => ({ id: image.id, altText: sanitizeAttachmentAltText(image.altText ?? "") }));
  await lockFeedImageOwner(db, userId);
  await db.$queryRaw`SELECT "id" FROM "Post" WHERE "id" = ${postId} FOR UPDATE`;
  const post = await db.post.findFirst({ where: { id: postId, authorId: userId, repostOfId: null }, select: { id: true } });
  if (!post) throw notFound("Signal");
  await assertModeratedSubjectVisible("POST", postId, db);
  const existing = await db.postImage.findMany({ where: { postId }, select: { storageObjectId: true } });
  const ids = [...new Set([...inputs.map(({ id }) => id), ...existing.map(({ storageObjectId }) => storageObjectId)])].sort();
  if (ids.length) await db.$queryRaw`SELECT "id" FROM "StorageObject" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
  const now = await databaseNow(db);
  const objects = inputs.length ? await db.storageObject.findMany({ where: { id: { in: inputs.map(({ id }) => id) } }, include: { postImage: { select: { postId: true } } } }) : [];
  const lookup = new Map(objects.map((object) => [object.id, object]));
  for (const { id } of inputs) {
    const object = lookup.get(id);
    if (!object || object.ownerId !== userId || !validImage(object) || object.conversationId !== null
      || !(object.status === "STAGED" && object.expiresAt && object.expiresAt > now && !object.postImage
        || object.status === "ATTACHED" && object.postImage?.postId === postId)) throw notFound("Draft photo");
    await assertModeratedSubjectVisible("STORAGE_OBJECT", id, db);
  }
  // Rebuild positions atomically. The detach trigger queues old objects;
  // retained objects are reattached before any cleanup worker can claim them.
  await db.postImage.deleteMany({ where: { postId } });
  const removedIds = existing.map(({ storageObjectId }) => storageObjectId).filter((id) => !inputs.some((input) => input.id === id));
  if (removedIds.length) await db.storageObject.updateMany({ where: { id: { in: removedIds }, purpose: "POST_IMAGE" },
    data: { status: "DELETE_PENDING", expiresAt: null, deleteRequestedAt: now, nextAttemptAt: now } });
  for (const [position, input] of inputs.entries()) {
    await db.storageObject.update({ where: { id: input.id }, data: { status: "ATTACHED", attachedAt: now, expiresAt: null,
      deleteRequestedAt: null, nextAttemptAt: null, lastErrorCode: null } });
    await db.postImage.create({ data: { postId, storageObjectId: input.id, position, altText: input.altText } });
  }
}

export async function deleteFeedImages(db: Database, postIds: readonly string[]): Promise<void> {
  if (!postIds.length) return;
  const rows = await db.postImage.findMany({ where: { postId: { in: [...postIds] } }, select: { storageObjectId: true } });
  await db.postImage.deleteMany({ where: { postId: { in: [...postIds] } } });
  if (!rows.length) return;
  const now = await databaseNow(db);
  await db.storageObject.updateMany({ where: { id: { in: rows.map(({ storageObjectId }) => storageObjectId) }, purpose: "POST_IMAGE" },
    data: { status: "DELETE_PENDING", expiresAt: null, deleteRequestedAt: now, nextAttemptAt: now } });
}

async function authorizeRead(userId: string, id: string) {
  await requireActiveMember(prisma, userId);
  await assertModeratedSubjectVisible("STORAGE_OBJECT", id);
  const object = await prisma.storageObject.findUnique({ where: { id }, include: { postImage: { select: { postId: true } } } });
  if (!object || !object.ownerId || !validImage(object) || object.conversationId !== null) throw notFound("Photo");
  await requireActiveMember(prisma, object.ownerId);
  if (object.status === "STAGED") {
    if (object.ownerId !== userId || object.postImage || !object.expiresAt || object.expiresAt <= await databaseNow(prisma)) throw notFound("Photo");
  } else if (object.status === "ATTACHED" && object.postImage) {
    // Import at call time so the feed's DTO projector can depend on this module.
    const { assertSignalReadable } = await import("./feed-service");
    await assertSignalReadable(prisma, userId, object.postImage.postId);
  } else throw notFound("Photo");
  return object;
}

export async function readFeedImage(userId: string, id: string): Promise<{ bytes: Uint8Array; headers: Record<string, string> }> {
  const before = await authorizeRead(userId, id);
  const file = await getStorageProvider(before.provider).read(before.objectKey);
  if (!file) throw notFound("Photo");
  verifyStoredImage(before, file);
  const after = await authorizeRead(userId, id);
  if (before.objectKey !== after.objectKey || before.checksum !== after.checksum || before.sizeBytes !== after.sizeBytes
    || before.updatedAt.getTime() !== after.updatedAt.getTime() || before.postImage?.postId !== after.postImage?.postId) throw notFound("Photo");
  return { bytes: file.data, headers: { ...privateImageHeaders("POST_IMAGE", file.data.byteLength), "content-disposition": 'inline; filename="signal-image.webp"' } };
}
