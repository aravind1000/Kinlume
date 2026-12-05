import { createHash, randomBytes } from "node:crypto";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: {
    $queryRaw: vi.fn(), $executeRaw: vi.fn(),
    user: { findFirst: vi.fn() }, post: { findFirst: vi.fn() },
    storageObject: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn(), aggregate: vi.fn() },
    postImage: { findMany: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
  },
  sanitize: vi.fn(), evaluate: vi.fn(), visible: vi.fn(), readable: vi.fn(),
  provider: { name: "memory", put: vi.fn(), read: vi.fn(), remove: vi.fn(), upload: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: mocks.db }));
vi.mock("@/server/providers/storage", () => ({ getStorageProvider: () => mocks.provider }));
vi.mock("@/server/services/image-sanitizer", async (original) => ({ ...await original<typeof import("@/server/services/image-sanitizer")>(), sanitizeImage: mocks.sanitize }));
vi.mock("@/server/services/moderation-policy", () => ({ evaluateImageContent: mocks.evaluate }));
vi.mock("@/server/services/moderation-projection-service", () => ({ assertModeratedSubjectVisible: mocks.visible }));
vi.mock("@/server/services/feed-service", () => ({ assertSignalReadable: mocks.readable }));
vi.mock("@/server/services/pair-lifecycle", () => ({ serializablePairTransaction: (work: (db: Prisma.TransactionClient) => Promise<unknown>) => work(mocks.db as unknown as Prisma.TransactionClient) }));
vi.mock("@/server/services/moderated-mutation-service", () => ({ executeModeratedMutation: async (input: {
  evaluate: () => Promise<{ decision: string }>;
  authorize: (db: Prisma.TransactionClient) => Promise<void>;
  publish: (db: Prisma.TransactionClient) => Promise<unknown>;
}) => {
  const evaluation = await input.evaluate();
  await input.authorize(mocks.db as unknown as Prisma.TransactionClient);
  if (evaluation.decision === "HOLD") throw new Error("Content held");
  return input.publish(mocks.db as unknown as Prisma.TransactionClient);
} }));

import { abandonFeedImage, attachFeedImages, feedImageModerationEvidence, projectFeedImages, readFeedImage, stageFeedImage } from "@/server/services/feed-media-service";
import { SANITIZER_VERSION, type SanitizedImage } from "@/server/services/image-sanitizer";

const now = new Date("2026-10-03T12:00:00Z");
const bytes = Buffer.from([82, 73, 70, 70, 1, 2, 3]);
const checksum = createHash("sha256").update(bytes).digest("hex");
const image = { bytes, mimeType: "image/webp", width: 320, height: 200, sizeBytes: bytes.length, checksum, sanitizerVersion: SANITIZER_VERSION } satisfies SanitizedImage;
const inventory = { id: "image-1", ownerId: "owner", purpose: "POST_IMAGE", status: "STAGED", conversationId: null,
  provider: "memory", objectKey: "private/opaque.webp", mimeType: image.mimeType, sanitizerVersion: SANITIZER_VERSION,
  width: 320, height: 200, sizeBytes: bytes.length, checksum, expiresAt: new Date(now.getTime() + 60_000), updatedAt: now, postImage: null };
const db = mocks.db as unknown as Prisma.TransactionClient;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.db.$queryRaw.mockResolvedValue([{ now }]);
  mocks.db.user.findFirst.mockResolvedValue({ id: "owner" });
  mocks.db.post.findFirst.mockResolvedValue({ id: "post-1" });
  mocks.db.storageObject.count.mockResolvedValue(0);
  mocks.db.storageObject.aggregate.mockResolvedValue({ _sum: { sizeBytes: 0 } });
  mocks.db.storageObject.create.mockImplementation(async ({ data }: { data: unknown }) => data);
  mocks.db.storageObject.updateMany.mockResolvedValue({ count: 1 });
  mocks.db.storageObject.findUnique.mockResolvedValue(inventory);
  mocks.db.storageObject.findMany.mockResolvedValue([inventory]);
  mocks.db.postImage.findMany.mockResolvedValue([]);
  mocks.sanitize.mockResolvedValue(image);
  mocks.evaluate.mockResolvedValue({ decision: "ALLOW" });
  mocks.provider.read.mockResolvedValue({ data: bytes, contentType: "image/webp" });
});

describe("Feed photo staging and inventory", () => {
  it("keeps review evidence below the encrypted envelope limit without weakening full-image moderation", async () => {
    const largeBytes = await sharp(randomBytes(512 * 512 * 3), { raw: { width: 512, height: 512, channels: 3 } }).webp({ quality: 90 }).toBuffer();
    expect(largeBytes.byteLength).toBeGreaterThan(44 * 1024);
    const evidence = await feedImageModerationEvidence({ ...image, bytes: largeBytes, sizeBytes: largeBytes.byteLength, width: 512, height: 512 });
    expect(Buffer.byteLength(JSON.stringify(evidence))).toBeLessThan(65_536);
    expect(JSON.parse(evidence.context)).toMatchObject({ thumbnail: true, checksum });
    const preview = await sharp(Buffer.from(evidence.content, "base64")).metadata();
    expect(preview.format).toBe("webp");
    expect(preview.width).toBeLessThanOrEqual(160);
    expect(preview.height).toBeLessThanOrEqual(160);
  });

  it("uses only sanitized bytes, checks moderation, and stages an opaque private reference", async () => {
    const uploaded = await stageFeedImage("owner", { data: bytes, mimeType: "image/png" });
    expect(mocks.evaluate).toHaveBeenCalledWith(expect.objectContaining({ surface: "POST_IMAGE", bytes, actorId: "owner" }));
    expect(mocks.db.storageObject.create).toHaveBeenCalledWith({ data: expect.objectContaining({ purpose: "POST_IMAGE", status: "PENDING_UPLOAD", mimeType: "image/webp", checksum }) });
    expect(mocks.provider.put).toHaveBeenCalledWith(expect.stringMatching(/^private\/[a-f0-9-]+\.webp$/), { data: bytes, contentType: "image/webp", fileName: "signal-image.webp", ownerId: "owner" });
    expect(uploaded).toMatchObject({ url: `/api/feed/images/${uploaded.id}`, width: 320, height: 200, altText: "", expiresAt: new Date(now.getTime() + 30 * 60_000) });
    expect(uploaded).not.toHaveProperty("objectKey");
  });

  it("denies inactive users before decoding or storing any content", async () => {
    mocks.db.user.findFirst.mockResolvedValue(null);
    await expect(stageFeedImage("owner", { data: bytes, mimeType: "image/png" })).rejects.toMatchObject({ status: 404 });
    expect(mocks.sanitize).not.toHaveBeenCalled();
    expect(mocks.provider.put).not.toHaveBeenCalled();
  });

  it("does not write inventory or blobs for held images", async () => {
    mocks.evaluate.mockResolvedValue({ decision: "HOLD" });
    await expect(stageFeedImage("owner", { data: bytes, mimeType: "image/png" })).rejects.toThrow("held");
    expect(mocks.db.storageObject.create).not.toHaveBeenCalled();
    expect(mocks.provider.put).not.toHaveBeenCalled();
  });

  it.each(["staged", "hourly", "bytes"])("enforces the %s quota under the owner lock", async (kind) => {
    if (kind === "staged") mocks.db.storageObject.count.mockResolvedValueOnce(8);
    if (kind === "hourly") mocks.db.storageObject.count.mockResolvedValueOnce(0).mockResolvedValueOnce(20);
    if (kind === "bytes") mocks.db.storageObject.aggregate.mockResolvedValue({ _sum: { sizeBytes: 100 * 1024 * 1024 } });
    await expect(stageFeedImage("owner", { data: bytes, mimeType: "image/png" })).rejects.toMatchObject({ status: 429 });
    expect(mocks.db.storageObject.create).not.toHaveBeenCalled();
    expect(mocks.provider.put).not.toHaveBeenCalled();
  });

  it("queues provider failures for cleanup without exposing provider details in inventory", async () => {
    mocks.provider.put.mockRejectedValue(new Error("Secret provider address"));
    await expect(stageFeedImage("owner", { data: bytes, mimeType: "image/png" })).rejects.toThrow();
    expect(mocks.db.storageObject.updateMany).toHaveBeenLastCalledWith({ where: expect.objectContaining({ purpose: "POST_IMAGE" }), data: expect.objectContaining({ status: "DELETE_PENDING", lastErrorCode: "FEED_IMAGE_UPLOAD_FAILED" }) });
  });

  it("abandon only matches an owner's unattached staged photo", async () => {
    await expect(abandonFeedImage("owner", "image-1")).resolves.toEqual({ removed: true });
    expect(mocks.db.storageObject.updateMany).toHaveBeenCalledWith({ where: { id: "image-1", ownerId: "owner", purpose: "POST_IMAGE", status: "STAGED", postImage: null }, data: expect.objectContaining({ status: "DELETE_PENDING" }) });
    mocks.db.storageObject.updateMany.mockResolvedValue({ count: 0 });
    await expect(abandonFeedImage("owner", "other")).rejects.toMatchObject({ status: 404 });
  });
});

describe("Feed photo attachment boundaries", () => {
  it.each([
    { ownerId: "someone-else" }, { purpose: "MESSAGE_IMAGE" }, { sanitizerVersion: null },
    { expiresAt: now }, { status: "DELETE_PENDING" }, { postImage: { postId: "other-post" }, status: "ATTACHED" },
  ])("rejects an invalid photo before deleting existing attachments: %j", async (override) => {
    mocks.db.storageObject.findMany.mockResolvedValue([{ ...inventory, ...override }]);
    await expect(attachFeedImages(db, "owner", "post-1", [{ id: "image-1" }])).rejects.toMatchObject({ status: 404 });
    expect(mocks.db.postImage.deleteMany).not.toHaveBeenCalled();
    expect(mocks.db.storageObject.update).not.toHaveBeenCalled();
  });

  it("rejects more than four photos, duplicate references and oversized alt text", async () => {
    for (const inputs of [Array.from({ length: 5 }, (_, i) => ({ id: String(i) })), [{ id: "one" }, { id: "one" }], [{ id: "one", altText: "x".repeat(501) }]]) {
      await expect(attachFeedImages(db, "owner", "post-1", inputs)).rejects.toMatchObject({ status: 400 });
    }
    expect(mocks.db.postImage.deleteMany).not.toHaveBeenCalled();
  });

  it("attaches owned stages and cleans alt text in the same post transaction", async () => {
    await attachFeedImages(db, "owner", "post-1", [{ id: "image-1", altText: "  Diagram <b>one</b>  " }]);
    expect(mocks.db.storageObject.update).toHaveBeenCalledWith({ where: { id: "image-1" }, data: expect.objectContaining({ status: "ATTACHED", expiresAt: null, deleteRequestedAt: null }) });
    expect(mocks.db.postImage.create).toHaveBeenCalledWith({ data: { postId: "post-1", storageObjectId: "image-1", position: 0, altText: "Diagram one" } });
  });

  it("retains only images already belonging to this post and queues removed images", async () => {
    mocks.db.postImage.findMany.mockResolvedValue([{ storageObjectId: "image-1" }, { storageObjectId: "removed" }]);
    mocks.db.storageObject.findMany.mockResolvedValue([{ ...inventory, status: "ATTACHED", expiresAt: null, postImage: { postId: "post-1" } }]);
    await attachFeedImages(db, "owner", "post-1", [{ id: "image-1" }]);
    expect(mocks.db.storageObject.updateMany).toHaveBeenCalledWith({ where: { id: { in: ["removed"] }, purpose: "POST_IMAGE" }, data: expect.objectContaining({ status: "DELETE_PENDING" }) });
  });
});

describe("Feed image privacy and revocation", () => {
  it("serves only owner stages with strict private, non-sniffable headers", async () => {
    const result = await readFeedImage("owner", "image-1");
    expect(result.bytes).toEqual(bytes);
    expect(result.headers).toMatchObject({ "cache-control": "private, no-store, max-age=0", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", vary: "Cookie" });
    expect(mocks.db.storageObject.findUnique).toHaveBeenCalledTimes(2);
    expect(mocks.readable).not.toHaveBeenCalled();
  });

  it("denies foreign and expired stages before the blob is fetched", async () => {
    await expect(readFeedImage("outsider", "image-1")).rejects.toMatchObject({ status: 404 });
    mocks.db.storageObject.findUnique.mockResolvedValue({ ...inventory, expiresAt: now });
    await expect(readFeedImage("owner", "image-1")).rejects.toMatchObject({ status: 404 });
    expect(mocks.provider.read).not.toHaveBeenCalled();
  });

  it("delegates attached reads to the feed ACL both before and after storage access", async () => {
    mocks.db.storageObject.findUnique.mockResolvedValue({ ...inventory, status: "ATTACHED", postImage: { postId: "post-1" } });
    await readFeedImage("reader", "image-1");
    expect(mocks.readable).toHaveBeenCalledTimes(2);
    expect(mocks.readable).toHaveBeenCalledWith(mocks.db, "reader", "post-1");
  });

  it("withholds bytes if post access is revoked during the provider read", async () => {
    mocks.db.storageObject.findUnique.mockResolvedValue({ ...inventory, status: "ATTACHED", postImage: { postId: "post-1" } });
    mocks.readable.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Post blocked"));
    await expect(readFeedImage("reader", "image-1")).rejects.toThrow("blocked");
    expect(mocks.provider.read).toHaveBeenCalledOnce();
  });

  it("rejects changed object versions and checksum-corrupted storage responses", async () => {
    mocks.db.storageObject.findUnique.mockResolvedValueOnce(inventory).mockResolvedValueOnce({ ...inventory, updatedAt: new Date(now.getTime() + 1) });
    await expect(readFeedImage("owner", "image-1")).rejects.toMatchObject({ status: 404 });
    mocks.provider.read.mockResolvedValue({ data: Buffer.from("bad"), contentType: "image/webp" });
    await expect(readFeedImage("owner", "image-1")).rejects.toMatchObject({ status: 404 });
  });

  it("projects only eligible images, excludes moderated photos and never exposes inventory", () => {
    const row = { position: 0, altText: "Diagram", storageObject: { ...inventory, status: "ATTACHED" } };
    expect(projectFeedImages([row])).toEqual([{ id: "image-1", url: "/api/feed/images/image-1", mimeType: "image/webp", width: 320, height: 200, sizeBytes: bytes.length, position: 0, altText: "Diagram" }]);
    expect(projectFeedImages([row], new Set(["image-1"]))).toEqual([]);
    expect(projectFeedImages([{ ...row, storageObject: { ...row.storageObject, status: "DELETE_PENDING" } }])).toEqual([]);
    expect(JSON.stringify(projectFeedImages([row]))).not.toMatch(/objectKey|ownerId|checksum|provider/);
  });
});
