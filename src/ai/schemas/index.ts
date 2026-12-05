import { z } from "zod";

export const userProfileExtractionSchema = z.object({
  headline: z.string().max(160),
  goals: z.array(z.string().max(140)).max(12),
  skills: z.array(z.string().max(80)).max(20),
  interests: z.array(z.string().max(80)).max(20),
  needs: z.array(z.string().max(140)).max(12),
  offers: z.array(z.string().max(140)).max(12),
  intents: z.array(z.string().max(80)).max(10),
});

export const matchExplanationSchema = z.object({
  summary: z.string().max(320),
  reasons: z.array(z.string().max(180)).min(1).max(4),
  mutualGain: z.string().max(240),
  suggestedNextStep: z.string().max(180),
});

export const introductionDraftSchema = z.object({
  greeting: z.string().max(120),
  introduction: z.string().max(700),
  icebreakers: z.array(z.string().max(180)).max(3),
});

export const constellationProposalSchema = z.object({
  objective: z.string().max(2_000),
  roles: z.array(z.object({
    role: z.string().max(100),
    rationale: z.string().max(240),
    requiredSkills: z.array(z.string().max(80)).max(8),
  })).min(2).max(8),
  gaps: z.array(z.string().max(160)).max(6),
});

export const opportunityExtractionSchema = z.object({
  title: z.string().max(140),
  type: z.enum(["JOB", "FREELANCE", "MENTORSHIP", "COFOUNDER", "PROJECT", "EVENT", "COMPETITION", "COLLABORATION", "LEARNING"]),
  skills: z.array(z.string().max(80)).max(15),
  remote: z.boolean(),
  timeframe: z.string().max(100).nullable(),
});

export const conversationSummarySchema = z.object({
  summary: z.string().max(1_000),
  decisions: z.array(z.string().max(240)).max(10),
  actionItems: z.array(z.object({ owner: z.string().max(100), task: z.string().max(240) })).max(10),
  unansweredQuestions: z.array(z.string().max(240)).max(10),
});

export const circleSummarySchema = z.object({
  summary: z.string().max(1_200),
  themes: z.array(z.string().max(120)).max(8),
  unansweredQuestions: z.array(z.string().max(240)).max(10),
  suggestedExperts: z.array(z.string().max(120)).max(8),
});

export const agentResponseSchema = z.object({
  answer: z.string().trim().min(1).max(8_000),
  action: z.enum(["NONE", "SHOW_PEOPLE", "SHOW_OPPORTUNITIES", "SHOW_CIRCLES", "SHOW_EVENTS", "BUILD_TEAM", "RECONNECT", "DRAFT_INTRODUCTION"]),
  entityIds: z.array(z.string()).max(12),
  sources: z.array(z.object({ type: z.string(), id: z.string(), label: z.string() })).max(12),
  followUps: z.array(z.string().max(160)).max(4),
});

export type UserProfileExtraction = z.infer<typeof userProfileExtractionSchema>;
export type MatchExplanation = z.infer<typeof matchExplanationSchema>;
export type IntroductionDraft = z.infer<typeof introductionDraftSchema>;
export type ConstellationProposal = z.infer<typeof constellationProposalSchema>;
export type OpportunityExtraction = z.infer<typeof opportunityExtractionSchema>;
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;
export type CircleSummary = z.infer<typeof circleSummarySchema>;
export type AgentResponse = z.infer<typeof agentResponseSchema>;
