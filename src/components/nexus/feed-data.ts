import { z } from "zod";
import { SIGNAL_KINDS, type SignalPost, type SignalComment } from "@/domain/feed";

const identifier = z.string().min(1).max(191);
const date = z.string().datetime({ offset: true });
const count = z.number().int().nonnegative();
export const signalAuthorSchema = z.object({ id: identifier, profile: z.object({ firstName: z.string().nullable(), lastName: z.string().nullable(), headline: z.string().nullable(), avatarUrl: z.string().nullable() }) });
const viewer = z.object({ canEdit: z.boolean(), canDelete: z.boolean(), canComment: z.boolean(), canReact: z.boolean(), canReport: z.boolean() });
const reaction = z.object({ count, active: z.boolean() });
export const feedImageSchema = z.object({ id: identifier, url: z.string().regex(/^\/api\/feed\/images\/[a-zA-Z0-9_-]+$/), mimeType: z.literal("image/webp"), width: z.number().int().positive().max(2048), height: z.number().int().positive().max(2048), sizeBytes: z.number().int().positive().max(2097152), altText: z.string().max(500), position: z.number().int().min(0).max(3) });
export const feedImageUploadSchema = z.object({ image: feedImageSchema.omit({ position: true }).extend({ expiresAt: date }) });
const basePost = z.object({
  id: identifier, kind: z.enum(SIGNAL_KINDS), sanitizedBody: z.string(), topics: z.array(z.string()).max(5), linkUrl: z.string().nullable(),
  visibility: z.enum(["PUBLIC", "CONNECTIONS_ONLY", "PRIVATE"]), createdAt: date, editedAt: date.nullable(),
  isResolved: z.boolean(), commentsLocked: z.boolean(), author: signalAuthorSchema,
  viewer: viewer.extend({ canRepost: z.boolean(), canHelp: z.boolean(), connectionStatus: z.enum(["NONE", "CONNECTED", "PENDING_SENT", "PENDING_RECEIVED"]) }),
  reaction, saved: z.boolean(), images: z.array(feedImageSchema).max(4), _count: z.object({ comments: count, reposts: count }),
});
// Reposts contain one original only; reject recursive/unbounded payloads.
export const signalPostSchema: z.ZodType<SignalPost> = basePost.extend({ original: basePost.nullable().optional() });
export const signalCommentSchema: z.ZodType<SignalComment> = z.object({ id: identifier, postId: identifier, parentId: identifier.nullable(), sanitizedBody: z.string(), createdAt: date, editedAt: date.nullable(), author: signalAuthorSchema, viewer, reaction, _count: z.object({ replies: count }) });
export const signalFeedSchema = z.object({ posts: z.array(signalPostSchema).max(50), nextCursor: z.string().nullable() });
export const signalCommentsSchema = z.object({ comments: z.array(signalCommentSchema).max(50), nextCursor: z.string().nullable() });
export const signalReceiptSchema = z.object({ post: signalPostSchema });
export const commentReceiptSchema = z.object({ comment: signalCommentSchema });
export const deletionReceiptSchema = z.object({ deleted: z.literal(true) });
export const signalConnectionReceiptSchema = z.object({ request: z.object({ id: identifier, senderId: identifier, receiverId: identifier, status: z.literal("PENDING"), relationshipType: z.literal("COLLABORATION") }) });

export function validated<T>(schema: z.ZodType<T>, payload: unknown): T {
  const result = schema.safeParse(payload);
  if (!result.success) throw new Error("The server returned an unconfirmed feed response.");
  return result.data;
}
