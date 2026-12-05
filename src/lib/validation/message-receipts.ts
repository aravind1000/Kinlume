import { z } from "zod";

export const messageReceiptSchema = z.object({
  messageIds: z.array(z.string().trim().min(1).max(191)).min(1).max(100),
}).strict();
