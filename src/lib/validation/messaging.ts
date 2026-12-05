import { z } from "zod";

const messageAttachmentSchema = z.object({
  id: z.string().trim().min(1).max(191),
  altText: z.string().trim().max(500),
}).strict();

export const messageSchema = z.object({
  body: z.string().trim().max(5_000).default(""),
  replyToId: z.string().min(1).optional(),
  clientMutationId: z.string().uuid(),
  attachments: z.array(messageAttachmentSchema).max(4).default([]),
}).strict().superRefine((input, context) => {
  if (!input.body && input.attachments.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "A message or image is required", path: ["body"] });
  }
  if (new Set(input.attachments.map(({ id }) => id)).size !== input.attachments.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Each staged image may be used once", path: ["attachments"] });
  }
});
export const messageEditSchema = z.object({ body: z.string().trim().max(5_000) }).strict();

export const REACTION_EMOJIS = ["👍", "❤️", "😂", "🎉", "👀", "🙏"] as const;
const reactionEmojiSchema = z.enum(REACTION_EMOJIS);
export const reactionSchema = z.object({ emoji: reactionEmojiSchema }).strict();
export function isAllowedReactionEmoji(value: string): value is (typeof REACTION_EMOJIS)[number] {
  return reactionEmojiSchema.safeParse(value).success;
}
export const typingSchema = z.object({
  typing: z.boolean(),
  clientInstanceKey: z.string().uuid(),
}).strict();
export const muteSchema = z.object({ mutedUntil: z.string().datetime().nullable().optional() }).strict();
export const conversationInboxSchema = z.object({
  starred: z.boolean().optional(),
  archived: z.boolean().optional(),
  folder: z.enum(["FOCUSED", "OTHER"]).optional(),
  markedUnread: z.boolean().optional(),
}).strict().refine((input) => Object.values(input).some((value) => value !== undefined), {
  message: "Choose an inbox setting to update",
});
export type ConversationInboxInput = z.infer<typeof conversationInboxSchema>;
export const conversationDeleteSchema = z.object({ clientMutationId: z.string().uuid() }).strict();
export const anonymousIntroductionSchema = z.object({
  matchId: z.string().min(1),
  relationshipType: z.enum(["FRIENDSHIP", "MENTORSHIP", "ENTREPRENEURSHIP", "JOB", "COLLABORATION", "LEARNING", "LOCAL_ACTIVITY", "TRAVEL", "NETWORKING"]),
  sharedContext: z.string().trim().min(10).max(1_000),
  durationMinutes: z.number().int().min(5).max(30),
}).strict();

export const anonymousBlockSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();
