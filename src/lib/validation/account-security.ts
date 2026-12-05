import { z } from "zod";
import { resetPasswordSchema } from "./auth";

export const accountPasswordSchema = z.object({ currentPassword: z.string().min(1).max(128) }).strict();
export const changePasswordSchema = accountPasswordSchema.extend({ password: resetPasswordSchema.shape.password })
  .refine((input) => input.password !== input.currentPassword, "Choose a different new password");
export const deleteAccountSchema = accountPasswordSchema.extend({ confirmation: z.literal("DELETE") });
