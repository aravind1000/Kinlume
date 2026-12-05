import { z } from "zod";
import { normalizeEmail } from "@/lib/security/sanitize";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const password = z
  .string()
  .min(10, "Password must contain at least 10 characters")
  .max(128)
  .regex(/[a-z]/, "Password must contain a lowercase letter")
  .regex(/[A-Z]/, "Password must contain an uppercase letter")
  .regex(/[0-9]/, "Password must contain a number");

export const legalAcceptanceSchema = z.object({
  adultConfirmed: z.literal(true),
  termsVersion: z.literal(CURRENT_LEGAL_DOCUMENTS.TERMS.version),
  privacyVersion: z.literal(CURRENT_LEGAL_DOCUMENTS.PRIVACY.version),
});

export const registerSchema = z.object({
  email: z.string().email().transform(normalizeEmail),
  password,
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  referralCode: z.string().trim().min(1).max(32).optional(),
  invitationCode: z.string().trim().min(43).max(128).regex(/^[A-Za-z0-9_-]+$/, "Invitation code is invalid").optional(),
  ...legalAcceptanceSchema.shape,
});

export const loginSchema = z.object({
  email: z.string().email().transform(normalizeEmail),
  password: z.string().min(1).max(128),
});

export const requestPasswordResetSchema = z.object({
  email: z.string().email().transform(normalizeEmail),
});

export const resetPasswordSchema = z.object({ token: z.string().min(20), password });
export const verifyEmailSchema = z.object({ token: z.string().min(20) });
