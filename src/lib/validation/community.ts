import { z } from "zod";
import { sanitizePlainText } from "@/lib/security/sanitize";

export const circleCreateSchema = z.object({
  name: z.string().trim().min(3).max(100),
  description: z.string().trim().min(20).max(3_000),
  category: z.string().trim().min(2).max(80),
  rules: z.string().trim().min(10).max(3_000),
  visibility: z.enum(["PUBLIC", "PRIVATE", "INVITE_ONLY"]).default("PUBLIC"),
  tags: z.array(z.string().trim().min(1).max(40)).max(15).default([]),
});

export const circlePostSchema = z.object({
  type: z.enum(["UPDATE", "QUESTION", "POLL", "DISCUSSION", "ACHIEVEMENT"]).default("DISCUSSION"),
  title: z.string().trim().max(180).optional(),
  body: z.string().trim().min(1).max(8_000),
});
export const commentSchema = z.object({ body: z.string().trim().min(1).max(3_000) });

export const circleDiscussionQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  type: circlePostSchema.shape.type.removeDefault().optional(),
  view: z.enum(["all", "mine", "saved", "unanswered"]).default("all"),
  sort: z.enum(["newest", "oldest"]).default("newest"),
  cursor: z.string().min(1).max(400).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
}).strict();
export const circleDiscussionCommentQuerySchema = z.object({
  parentId: z.string().min(1).max(200).optional(),
  cursor: z.string().min(1).max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();
export const circleDiscussionUpdateSchema = z.object({
  title: z.string().trim().max(180).optional(),
  body: z.string().trim().min(1).max(8_000).optional(),
  type: circlePostSchema.shape.type.removeDefault().optional(),
  isPinned: z.boolean().optional(),
  isLocked: z.boolean().optional(),
  isResolved: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Provide at least one field to update");
export const circleDiscussionCommentSchema = commentSchema.extend({ parentId: z.string().min(1).max(200).optional() }).strict();
export const circleDiscussionCommentUpdateSchema = commentSchema.strict();
export const circleDiscussionReactionSchema = z.object({ active: z.boolean() }).strict();
export const circleDiscussionSaveSchema = z.object({ saved: z.boolean() }).strict();
export type CircleDiscussionUpdate = z.infer<typeof circleDiscussionUpdateSchema>;

const eventFields = z.object({
  circleId: z.string().min(1).optional(),
  title: z.string().trim().max(160).transform((value) => sanitizePlainText(value, 160)).pipe(z.string().min(4)),
  description: z.string().trim().max(5_000).transform((value) => sanitizePlainText(value, 5_000)).pipe(z.string().min(20)),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime().optional(),
  timezone: z.string().trim().min(1).max(80).refine((value) => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }, "Choose a valid timezone"),
  location: z.string().trim().max(200).optional(),
  meetingUrl: z.string().url().max(2_000).refine((value) => ["http:", "https:"].includes(new URL(value).protocol), "Use an http or https meeting URL").optional(),
  mode: z.enum(["ONLINE", "OFFLINE", "HYBRID"]),
  capacity: z.number().int().positive().max(100_000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(15).default([]),
});
const eventDirectoryDate = z.union([z.string().date(), z.string().datetime({ offset: true })]);
export const eventDirectoryQuerySchema = z.object({
  view: z.enum(["recommended", "attending", "hosting", "past"]).default("recommended"),
  mode: z.enum(["ONLINE", "OFFLINE", "HYBRID"]).optional(),
  q: z.string().trim().max(200).optional(),
  from: eventDirectoryDate.transform((value) => new Date(value).toISOString()).optional(),
  to: eventDirectoryDate.transform((value) => new Date(new Date(value).getTime() + (value.length === 10 ? 86_400_000 : 0)).toISOString()).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(12),
  cursor: z.string().min(1).max(1_000).optional(),
}).strict().refine((value) => !value.from || !value.to || value.from < value.to, { message: "End date must be after start date", path: ["to"] });
export type EventDirectoryQuery = z.infer<typeof eventDirectoryQuerySchema>;
export const eventCreateSchema = eventFields
  .refine((value) => new Date(value.startsAt) > new Date(), { message: "Event start must be in the future", path: ["startsAt"] })
  .refine((value) => !value.endsAt || new Date(value.endsAt) > new Date(value.startsAt), { message: "Event end must be after its start", path: ["endsAt"] });

export const eventUpdateSchema = eventFields.omit({ circleId: true }).partial().extend({
  endsAt: eventFields.shape.endsAt.nullable(),
  location: eventFields.shape.location.nullable(),
  meetingUrl: eventFields.shape.meetingUrl.nullable(),
  capacity: eventFields.shape.capacity.nullable(),
}).strict().refine((value) => Object.values(value).some((field) => field !== undefined), "Provide at least one field to update")
  .refine((value) => !value.startsAt || new Date(value.startsAt) > new Date(), { message: "Event start must be in the future", path: ["startsAt"] })
  .refine((value) => !value.startsAt || !value.endsAt || new Date(value.endsAt) > new Date(value.startsAt), { message: "Event end must be after its start", path: ["endsAt"] });
export type UpdateEventInput = z.infer<typeof eventUpdateSchema>;

export const eventRsvpSchema = z.object({ status: z.enum(["RSVP", "DECLINED", "CANCELLED"]).default("RSVP") });
