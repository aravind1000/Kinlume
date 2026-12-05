import { z } from "zod";

const notificationCategorySchema = z.enum([
  "CONNECTIONS",
  "MESSAGES",
  "OPPORTUNITIES",
  "CIRCLES",
  "EVENTS",
  "CONSTELLATIONS",
  "RECOMMENDATIONS",
  "SECURITY",
  "LEGAL",
]);
const notificationDeliveryModeSchema = z.enum(["IMMEDIATE", "DAILY", "WEEKLY", "OFF"]);
const preferenceRevisionSchema = z.string().regex(/^[1-9]\d{0,18}$/).refine(
  (value) => BigInt(value) <= 9_223_372_036_854_775_807n,
  "Revision is outside the supported range",
);

export const notificationPreferencePatchSchema = z.object({
  revision: preferenceRevisionSchema,
  globalEmailUnsubscribed: z.boolean().optional(),
  quietHoursStartMinute: z.number().int().min(0).max(1_439).nullable().optional(),
  quietHoursEndMinute: z.number().int().min(0).max(1_439).nullable().optional(),
  categories: z.array(z.object({
    category: notificationCategorySchema,
    mode: notificationDeliveryModeSchema,
  }).strict()).min(1).max(9).optional(),
}).strict().superRefine((value, context) => {
  const hasStart = Object.hasOwn(value, "quietHoursStartMinute");
  const hasEnd = Object.hasOwn(value, "quietHoursEndMinute");
  if (hasStart !== hasEnd) {
    context.addIssue({ code: "custom", message: "Quiet-hour start and end must be updated together" });
  } else if (hasStart && hasEnd) {
    const start = value.quietHoursStartMinute;
    const end = value.quietHoursEndMinute;
    if ((start === null) !== (end === null) || (start !== null && start === end)) {
      context.addIssue({ code: "custom", message: "Quiet hours must be a null pair or a non-equal minute interval" });
    }
  }

  const categories = value.categories ?? [];
  if (new Set(categories.map(({ category }) => category)).size !== categories.length) {
    context.addIssue({ code: "custom", message: "Notification categories must be unique", path: ["categories"] });
  }
  for (const [index, preference] of categories.entries()) {
    if (["SECURITY", "LEGAL"].includes(preference.category) && preference.mode !== "IMMEDIATE") {
      context.addIssue({ code: "custom", message: "Essential email is always immediate", path: ["categories", index, "mode"] });
    }
  }
  if (
    value.globalEmailUnsubscribed === undefined
    && !hasStart
    && categories.length === 0
  ) {
    context.addIssue({ code: "custom", message: "At least one notification preference change is required" });
  }
});

export const notificationUnsubscribeSchema = z.object({
  token: z.string().min(1).max(2_048).refine((value) => !/[\u0000-\u001F\u007F]/u.test(value), "Token contains control characters"),
}).strict();

export const checkoutSchema = z.object({ planCode: z.enum(["PRO", "ELITE", "BUSINESS"]) });
export const referralInviteSchema = z.object({ email: z.string().trim().max(254).email().transform((value) => value.toLowerCase()) }).strict();

const analyticsMetadataValue = z.union([z.string().max(500), z.number().finite(), z.boolean(), z.null()]);
export const analyticsEventSchema = z.object({
  type: z.enum(["DISCOVERY_VIEWED", "MATCH_VIEWED", "MATCH_DECLINED", "CONVERSATION_RATED"]),
  metadata: z.record(z.string().max(80), analyticsMetadataValue).optional(),
}).refine((value) => JSON.stringify(value.metadata ?? {}).length <= 5_000, "Analytics metadata is too large");
