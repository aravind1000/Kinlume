import { z } from "zod";

const identifier = z.string().trim().min(1).max(191);

export const blockedAccountsQuerySchema = z.object({
  cursor: z.string().min(1).max(1_024).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();

// Keep the existing userId contract while preventing an ambiguous target.
export const unblockAccountSchema = z.union([
  z.object({ blockId: identifier }).strict(),
  z.object({ userId: identifier }).strict(),
]);
