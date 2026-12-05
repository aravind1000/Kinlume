import { z } from "zod";
import { normalizeEmail } from "@/lib/security/sanitize";

const identifier = z.string().trim().min(1).max(191);
const isoDateTime = z.string().datetime();

export const createLaunchCohortSchema = z.object({
  name: z.string().trim().min(1).max(120),
  capacity: z.number().int().min(1).max(1_000_000),
  startsAt: isoDateTime,
  endsAt: isoDateTime.optional(),
}).strict().superRefine((input, context) => {
  if (input.endsAt && new Date(input.endsAt) <= new Date(input.startsAt)) {
    context.addIssue({
      code: "custom",
      path: ["endsAt"],
      message: "End time must be after start time",
    });
  }
});

export const closeLaunchCohortSchema = z.object({
  cohortId: identifier,
}).strict();

export const createLaunchInvitationSchema = z.object({
  cohortId: identifier,
  email: z.string().trim().email().transform(normalizeEmail).optional(),
  expiresAt: isoDateTime.optional(),
  maxUses: z.number().int().min(1).max(1_000_000).default(1),
}).strict();

export const revokeLaunchInvitationSchema = z.object({
  invitationId: identifier,
}).strict();

export type CreateLaunchCohortInput = z.output<typeof createLaunchCohortSchema>;
export type CreateLaunchInvitationInput = z.output<typeof createLaunchInvitationSchema>;
