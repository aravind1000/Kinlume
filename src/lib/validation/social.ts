import { z } from "zod";
import { visibilitySchema } from "./profile";
import { sanitizePlainText } from "@/lib/security/sanitize";

export const graphExchangeSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1_000).optional(),
  timeframe: z.string().trim().max(120).optional(),
  availability: z.string().trim().max(120).optional(),
  visibility: visibilitySchema.default("MATCHING_ONLY"),
});

export const journeyCreateSchema = z.object({
  type: z.enum(["STARTUP", "LEARNING", "FITNESS", "CREATIVE", "CAREER", "PROJECT", "OTHER"]),
  title: z.string().trim().max(160).transform((value) => sanitizePlainText(value, 160).trim()).pipe(z.string().min(3)),
  description: z.string().trim().max(3_000).transform((value) => sanitizePlainText(value, 3_000).trim()).pipe(z.string().min(10)),
  visibility: visibilitySchema.default("PUBLIC"),
}).strict();

export const journeyPostSchema = z.object({
  body: z.string().trim().max(5_000).transform((value) => sanitizePlainText(value, 5_000).trim()).pipe(z.string().min(1)),
  progress: z.number().int().min(0).max(100).nullable().optional(),
}).strict();
export const journeyUpdateSchema = journeyCreateSchema.partial().extend({ visibility: visibilitySchema.optional(), completed: z.boolean().optional() }).strict()
  .refine((value) => Object.values(value).some((field) => field !== undefined), "Provide a field to update");
export const journeyDirectorySchema = z.object({
  q: z.string().trim().max(200).optional(),
  type: journeyCreateSchema.shape.type.optional(),
  view: z.enum(["explore", "mine", "following"]).default("explore"),
  status: z.enum(["active", "completed", "all"]).default("all"),
  limit: z.coerce.number().int().min(1).max(50).default(12),
  cursor: z.string().min(1).max(1_000).optional(),
}).strict();
export const journeyHistorySchema = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20), cursor: z.string().min(1).max(1_000).optional() }).strict();
export type JourneyCreateInput = z.infer<typeof journeyCreateSchema>;
export type JourneyUpdateInput = z.infer<typeof journeyUpdateSchema>;
export type JourneyPostInput = z.infer<typeof journeyPostSchema>;
export type JourneyDirectoryInput = z.infer<typeof journeyDirectorySchema>;
export type JourneyHistoryInput = z.infer<typeof journeyHistorySchema>;

export const expertProfileSchema = z.object({
  enabled: z.boolean(),
  summary: z.string().trim().max(2_000).nullable().optional(),
  currency: z.string().trim().length(3).toUpperCase().default("USD"),
  services: z.array(z.object({
    type: z.enum(["ASK_ME_ANYTHING", "CONSULTATION", "MENTORING", "CODE_REVIEW", "RESUME_REVIEW", "PRODUCT_REVIEW", "STRATEGY_CONSULTATION"]),
    title: z.string().trim().min(3).max(140),
    durationMinutes: z.number().int().positive().max(480).nullable().optional(),
    priceMinor: z.number().int().nonnegative().max(100_000_000).nullable().optional(),
    enabled: z.boolean().default(true),
  })).max(10).default([]),
});
