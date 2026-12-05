import { z } from "zod";

export const adminStepUpSchema = z.object({
  password: z.string().min(1).max(1_024),
  scopes: z.array(z.enum(["MODERATION_WRITE", "APPEAL_RESOLVE", "LAUNCH_ACCESS_WRITE", "DEAD_LETTER_RETRY", "ROLE_WRITE"]))
    .min(1).max(5).refine((items) => new Set(items).size === items.length, "Scopes must be unique")
    .optional(),
}).strict();

export const reportSchema = z.object({
  targetType: z.enum(["USER", "MESSAGE", "ANONYMOUS_INTRODUCTION", "CONVERSATION", "POST", "POST_COMMENT", "CIRCLE_POST", "CIRCLE_COMMENT", "OPPORTUNITY", "CIRCLE", "EVENT"]),
  targetId: z.string().min(1),
  reason: z.enum(["SPAM", "HARASSMENT", "HATEFUL_CONTENT", "IMPERSONATION", "SCAM", "UNSAFE_BEHAVIOR", "PRIVACY_VIOLATION", "OTHER"]),
  details: z.string().trim().max(2_000).optional(),
}).strict();

export const blockSchema = z.object({ userId: z.string().min(1), reason: z.string().trim().max(500).optional() });

export const adminUserActionSchema = z.object({
  action: z.enum(["SUSPEND", "BAN", "RESTORE", "FLAG", "WARN"]),
  reason: z.string().trim().min(5).max(1_000),
  expiresAt: z.string().datetime().optional(),
  reversesActionId: z.string().trim().min(1).max(191).optional(),
}).strict().superRefine((input, context) => {
  if (input.action === "RESTORE" && !input.reversesActionId) {
    context.addIssue({ code: "custom", path: ["reversesActionId"], message: "Select the exact moderation action to restore" });
  }
  if (input.action !== "RESTORE" && input.reversesActionId) {
    context.addIssue({ code: "custom", path: ["reversesActionId"], message: "Only restore may reference a reversed action" });
  }
});

export const adminReportActionSchema = z.object({
  status: z.enum(["REVIEWING", "RESOLVED", "DISMISSED"]),
  action: z.enum(["FLAG", "WARN", "SUSPEND", "BAN", "REMOVE_CONTENT", "RESTORE"]).optional(),
  reason: z.string().trim().min(5).max(1_000),
  reversesActionId: z.string().trim().min(1).max(191).optional(),
}).strict().superRefine((input, context) => {
  if (input.action === "RESTORE" && !input.reversesActionId) {
    context.addIssue({ code: "custom", path: ["reversesActionId"], message: "Select the exact moderation action to restore" });
  }
  if (input.action !== "RESTORE" && input.reversesActionId) {
    context.addIssue({ code: "custom", path: ["reversesActionId"], message: "Only restore may reference a reversed action" });
  }
});

export const appealSubmissionSchema = z.object({
  token: z.string().min(16).max(2_048).optional(),
  actionId: z.string().trim().min(1).max(191).optional(),
  reason: z.string().trim().min(10).max(2_000),
}).strict().refine((input) => Boolean(input.token) !== Boolean(input.actionId), {
  message: "Provide exactly one appeal credential",
});

export const appealResolutionSchema = z.object({
  decision: z.enum(["UPHOLD", "OVERTURN"]),
  reason: z.string().trim().min(10).max(2_000),
}).strict();

export const moderationReviewDecisionSchema = z.object({
  decision: z.enum(["DISMISS", "REMOVE"]),
  reason: z.string().trim().min(10).max(1_000),
}).strict();
