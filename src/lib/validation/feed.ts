import { z } from "zod";
import { FEED_VIEWS, SIGNAL_KINDS } from "@/domain/feed";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { MAX_FEED_IMAGES } from "@/domain/feed-images";

const plainText = (maximum: number) => z.string().trim().max(maximum).transform((value) => sanitizePlainText(value, maximum)).pipe(z.string().min(1, "Write something before publishing"));
const topics = z.array(plainText(40)).max(5).transform((values) => [...new Set(values.map((value) => value.toLowerCase()))]);
const images = z.array(z.object({ id: z.string().min(1).max(200), altText: z.string().trim().max(500).transform((value) => sanitizePlainText(value, 500)).optional() }).strict()).max(MAX_FEED_IMAGES)
  .refine((values) => new Set(values.map((value) => value.id)).size === values.length, "Choose each image only once");
const link = z.string().trim().max(2_000).url().refine((value) => {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !/[\u0000-\u0020\u007f]/.test(value);
  } catch { return false; }
}, "Use a complete http or https link without credentials");
export const signalCreateSchema = z.object({
  body: plainText(5_000), kind: z.enum(SIGNAL_KINDS).default("UPDATE"), topics: topics.default([]),
  linkUrl: link.nullable().optional(), visibility: z.enum(["PUBLIC", "CONNECTIONS_ONLY", "PRIVATE"]).default("PUBLIC"),
  images: images.optional(),
}).strict();
export const signalUpdateSchema = signalCreateSchema.partial().extend({ isResolved: z.boolean().optional(), commentsLocked: z.boolean().optional() })
  .strict().refine((value) => Object.values(value).some((item) => item !== undefined), "Provide a field to update");
export const signalRepostSchema = z.object({ commentary: z.string().trim().max(5_000).transform((value) => sanitizePlainText(value, 5_000)).optional() }).strict();
export const signalCommentCreateSchema = z.object({ body: plainText(3_000), parentId: z.string().min(1).max(200).optional() }).strict();
export const signalCommentUpdateSchema = z.object({ body: plainText(3_000) }).strict();
const pagination = { cursor: z.string().min(1).max(600).optional(), limit: z.coerce.number().int().min(1).max(30).default(15) };
export const signalFeedQuerySchema = z.object({ view: z.enum(FEED_VIEWS).default("all"), kind: z.enum(SIGNAL_KINDS).optional(), q: z.string().trim().max(200).optional(), ...pagination }).strict();
export const signalCommentQuerySchema = z.object({ parentId: z.string().min(1).max(200).optional(), ...pagination }).strict();
export type SignalCreateInput = z.infer<typeof signalCreateSchema>;
export type SignalUpdateInput = z.infer<typeof signalUpdateSchema>;
export type SignalFeedQuery = z.infer<typeof signalFeedQuerySchema>;
export type SignalCommentQuery = z.infer<typeof signalCommentQuerySchema>;
