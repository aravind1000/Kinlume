import { z } from "zod";
import { visibilitySchema } from "./profile";

export const agentScopeSchema = z.enum(["all", "people", "opportunities", "circles", "events"]);
export type AgentScope = z.infer<typeof agentScopeSchema>;

export const agentQuerySchema = z.object({
  query: z.string().trim().min(3).max(2_000),
  scope: agentScopeSchema.default("all"),
}).strict();

export const compilerSchema = z.object({
  objective: z.string().trim().min(10).max(2_000),
  candidateIds: z.array(z.string().min(1)).max(8).optional(),
});

export const constellationCreateSchema = compilerSchema.extend({
  proposalId: z.string().uuid().optional(),
  visibility: visibilitySchema.default("CONNECTIONS_ONLY"),
  save: z.boolean().default(true),
});

export const constellationInviteSchema = z.object({ userIds: z.array(z.string().min(1)).min(1).max(20) });
export const constellationResponseSchema = z.object({ accept: z.boolean() });

export const constellationMessageSchema = z.object({
  body: z.string().trim().min(1).max(8_000),
  clientMutationId: z.string().uuid(),
}).strict();

export const constellationTaskCreateSchema = z.object({
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().max(2_000).nullable().optional(),
  assigneeId: z.string().min(1).nullable().optional(),
  dueAt: z.string().datetime().nullable().optional(),
}).strict();

export const constellationTaskUpdateSchema = z.object({
  status: z.enum(["TODO", "IN_PROGRESS", "BLOCKED", "DONE"]).optional(),
  assigneeId: z.string().min(1).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Provide a task update");

export const constellationNotesSchema = z.object({
  sharedNotes: z.string().trim().max(20_000).nullable(),
}).strict();
