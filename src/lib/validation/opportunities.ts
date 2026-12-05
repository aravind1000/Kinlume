import { z } from "zod";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { visibilitySchema } from "./profile";

export const opportunityExtractSchema = z.object({
  text: z.string().trim().min(10).max(8_000),
}).strict();
const opportunityFields = z.object({
  type: z.enum(["JOB", "FREELANCE", "MENTORSHIP", "COFOUNDER", "PROJECT", "EVENT", "COMPETITION", "COLLABORATION", "LEARNING"]),
  title: z.string().trim().max(140).transform((value) => sanitizePlainText(value, 140)).pipe(z.string().min(4)),
  description: z.string().trim().max(8_000).transform((value) => sanitizePlainText(value, 8_000)).pipe(z.string().min(20)),
  skills: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  budgetMin: z.number().nonnegative().max(100_000_000).optional(),
  budgetMax: z.number().nonnegative().max(100_000_000).optional(),
  currency: z.string().trim().length(3).toUpperCase().optional(),
  deadline: z.string().datetime().optional(),
  location: z.string().trim().max(160).optional(),
  remote: z.boolean().default(true),
  visibility: visibilitySchema.default("PUBLIC"),
  applicationLimit: z.number().int().positive().max(100_000).optional(),
});

export const opportunityCreateSchema = opportunityFields.refine((value) => value.budgetMin === undefined || value.budgetMax === undefined || value.budgetMax >= value.budgetMin, {
  message: "Maximum budget must be greater than or equal to minimum budget",
  path: ["budgetMax"],
});

export const opportunityApplySchema = z.object({ message: z.string().trim().max(2_000).optional() });

export const opportunityStatusSchema = z.object({ status: z.enum(["OPEN", "PAUSED", "CLOSED", "FILLED", "CANCELLED"]) }).strict();
export const opportunityUpdateSchema = opportunityFields.partial().extend({
  budgetMin: opportunityFields.shape.budgetMin.nullable(),
  budgetMax: opportunityFields.shape.budgetMax.nullable(),
  currency: opportunityFields.shape.currency.nullable(),
  deadline: opportunityFields.shape.deadline.nullable(),
  location: opportunityFields.shape.location.nullable(),
  applicationLimit: opportunityFields.shape.applicationLimit.nullable(),
  status: opportunityStatusSchema.shape.status.optional(),
}).strict().refine((value) => Object.values(value).some((field) => field !== undefined), "Provide at least one field to update")
  .refine((value) => value.budgetMin == null || value.budgetMax == null || value.budgetMax >= value.budgetMin, {
    message: "Maximum budget must be greater than or equal to minimum budget", path: ["budgetMax"],
  });
export type UpdateOpportunityInput = z.infer<typeof opportunityUpdateSchema>;
export const applicationReviewSchema = z.object({ status: z.enum(["REVIEWING", "SHORTLISTED", "ACCEPTED", "REJECTED", "WITHDRAWN"]) }).strict();
