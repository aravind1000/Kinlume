import { z } from "zod";

export const connectionRequestSchema = z.object({
  receiverId: z.string().min(1),
  relationshipType: z.enum(["FRIENDSHIP", "MENTORSHIP", "ENTREPRENEURSHIP", "JOB", "COLLABORATION", "LEARNING", "LOCAL_ACTIVITY", "TRAVEL", "NETWORKING"]),
  reason: z.string().trim().min(10).max(500),
  commonGround: z.string().trim().max(500).optional(),
  message: z.string().trim().max(1_000).optional(),
});

export const matchActionSchema = z.object({
  relationshipType: connectionRequestSchema.shape.relationshipType.default("COLLABORATION"),
  reason: z.string().trim().min(5).max(500).default("Kinlume identified a strong, mutually useful match."),
  message: z.string().trim().max(1_000).optional(),
});

export const feedbackSchema = z.object({
  rating: z.enum(["EXTREMELY_USEFUL", "USEFUL", "NEUTRAL", "NOT_USEFUL", "BAD_MATCH"]),
  reason: z.string().trim().max(1_000).optional(),
});

export const introductionSchema = z.object({ introduction: z.string().trim().min(10).max(2_000) });

// A connection row can be reused after fresh consent. The timestamp binds a
// removal confirmation to the exact lifecycle the member reviewed.
export const connectionRemovalSchema = z.object({
  connectedAt: z.string().datetime({ offset: true }),
}).strict();
