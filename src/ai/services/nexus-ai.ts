import { getAIProvider } from "@/ai/providers";
import { MockAIProvider } from "@/ai/providers/mock";
import { getEnv } from "@/lib/config/env";
import type { StructuredGenerationRequest, StructuredGenerationResult } from "@/ai/providers/provider";
import { localAgentAnswer, type AgentAnswerContext, type AgentEvidenceSource, type AgentProvenance } from "@/domain/agent-response";
import { AIProviderType, AIRequestStatus, AIPromptCategory } from "@prisma/client";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { planTeamForObjective } from "@/domain/team-planning";
import { prompts } from "@/ai/prompts/versions";
import {
  agentResponseSchema,
  constellationProposalSchema,
  introductionDraftSchema,
  opportunityExtractionSchema,
  userProfileExtractionSchema,
  type AgentResponse,
  type ConstellationProposal,
  type IntroductionDraft,
  type OpportunityExtraction,
  type UserProfileExtraction,
} from "@/ai/schemas";
import {
  fallbackCircleEvidence, fallbackConversationEvidence, finishCircleSummary, finishConversationSummary,
  groundedCircleSchema, groundedConversationSchema, prepareCircleSummary, prepareConversationSummary,
  type CircleSummaryInput, type ConversationSummaryInput, type GroundedCircleSummary, type GroundedConversationSummary,
} from "@/ai/services/grounded-summaries";

type PersonContext = {
  id: string;
  name: string;
  headline?: string | null;
  goals: readonly string[];
  skills: readonly string[];
  needs: readonly string[];
  offers: readonly string[];
};

async function generateAuditedResult<T>(
  request: StructuredGenerationRequest<T>,
  category: AIPromptCategory,
  userId?: string,
): Promise<StructuredGenerationResult<T>> {
  // All application context is private by default, regardless of provider.
  // Only explicitly public/synthetic requests may bypass operator authorization.
  const privacyFallback = request.privateContent !== false && !getEnv().AI_EXTERNAL_PRIVATE_CONTENT && getEnv().AI_PROVIDER !== "mock";
  const result = await (privacyFallback ? new MockAIProvider() : getAIProvider()).generateStructured(request);
  if (privacyFallback) result.fallbackReason = "PRIVATE_CONTENT_DISABLED";
  if (userId) {
    const promptVersion = await prisma.aIPromptVersion.upsert({
      where: { category_version: { category, version: request.promptVersion } },
      create: { category, version: request.promptVersion, template: request.system, schemaName: request.schemaName },
      update: { template: request.system, schemaName: request.schemaName, active: true },
    });
    await prisma.aIRequest.create({
      data: {
        userId,
        promptVersionId: promptVersion.id,
        provider: result.provider === "mock" ? AIProviderType.MOCK : result.provider === "gemini" ? AIProviderType.GEMINI : AIProviderType.OPENAI_COMPATIBLE,
        model: result.model,
        status: result.fallbackUsed ? AIRequestStatus.FALLBACK : AIRequestStatus.SUCCEEDED,
        inputHash: createHash("sha256").update(request.prompt).digest("hex"),
        latencyMs: result.durationMs,
        usedFallback: result.fallbackUsed,
        completedAt: new Date(),
      },
    });
  }
  return result;
}

async function generateAudited<T>(request: StructuredGenerationRequest<T>, category: AIPromptCategory, userId?: string): Promise<T> {
  return (await generateAuditedResult(request, category, userId)).data;
}

export async function extractProfile(freeForm: string, userId?: string): Promise<UserProfileExtraction> {
  const terms = freeForm.split(/[,.\n]/).map((term) => term.trim()).filter(Boolean);
  const matchingTerms = (pattern: RegExp, limit: number, maxLength: number) => terms
    .filter((term) => pattern.test(term))
    .slice(0, limit)
    .map((term) => term.slice(0, maxLength));
  const fallback = (): UserProfileExtraction => ({
    headline: terms[0]?.slice(0, 160) ?? "Exploring meaningful new connections",
    goals: matchingTerms(/build|goal|launch|learn|create/i, 12, 140),
    skills: matchingTerms(/engineer|design|market|product|write|data|lead/i, 20, 80),
    interests: matchingTerms(/interest|enjoy|love|curious|explor/i, 20, 80),
    needs: matchingTerms(/need|looking|seeking|want help/i, 12, 140),
    offers: matchingTerms(/offer|help|mentor|advise|review/i, 12, 140),
    intents: matchingTerms(/friend|mentor|job|collabor|network|learn/i, 10, 80),
  });
  const definition = prompts.profileExtraction;
  return generateAudited({
    schemaName: "UserProfileExtraction",
    schema: userProfileExtractionSchema,
    system: definition.system,
    prompt: freeForm,
    promptVersion: definition.version,
    fallback,
  }, AIPromptCategory.USER_PROFILE_EXTRACTION, userId);
}

export async function draftIntroduction(
  first: PersonContext,
  second: PersonContext,
  reason: string,
  userId?: string,
): Promise<IntroductionDraft> {
  const fallback = (): IntroductionDraft => ({
    greeting: `${first.name}, meet ${second.name}.`,
    introduction: `Kinlume introduced you because ${reason} ${first.name} brings ${first.skills.slice(0, 2).join(" and ") || "relevant experience"}, while ${second.name} brings ${second.skills.slice(0, 2).join(" and ") || "a complementary perspective"}.`,
    icebreakers: ["What are you each focused on this month?", "What would make this conversation useful for both of you?"],
  });
  const definition = prompts.introduction;
  return generateAudited({
    schemaName: "IntroductionDraft",
    schema: introductionDraftSchema,
    system: definition.system,
    prompt: JSON.stringify({ first, second, reason }),
    promptVersion: definition.version,
    fallback,
  }, AIPromptCategory.INTRODUCTION_DRAFT, userId);
}

export async function proposeConstellation(objective: string, userId?: string): Promise<ConstellationProposal> {
  const originalObjective = constellationProposalSchema.shape.objective.parse(objective);
  const fallback = (): ConstellationProposal => planTeamForObjective(objective);
  const definition = prompts.constellation;
  const proposal = await generateAudited({
    schemaName: "ConstellationProposal",
    schema: constellationProposalSchema,
    system: definition.system,
    prompt: objective,
    promptVersion: definition.version,
    fallback,
  }, AIPromptCategory.CONSTELLATION_PROPOSAL, userId);
  // Provider prose must not silently replace or shorten the user's objective.
  return { ...proposal, objective: originalObjective };
}

export async function extractOpportunity(freeForm: string, userId?: string): Promise<OpportunityExtraction> {
  const normalized = freeForm.toLowerCase();
  const types: Array<[RegExp, OpportunityExtraction["type"]]> = [
    [/\b(job|hire|role|position)\b/, "JOB"],
    [/\b(freelance|contract|consulting)\b/, "FREELANCE"],
    [/\b(mentor|mentoring|mentorship)\b/, "MENTORSHIP"],
    [/\b(cofounder|co-founder)\b/, "COFOUNDER"],
    [/\b(event|meetup|conference)\b/, "EVENT"],
    [/\b(competition|challenge|hackathon)\b/, "COMPETITION"],
    [/\b(course|study|learning|learn)\b/, "LEARNING"],
    [/\b(collaborate|collaboration|partner)\b/, "COLLABORATION"],
  ];
  const knownSkills = ["TypeScript", "JavaScript", "Python", "Java", "React", "Next.js", "Node.js", "PostgreSQL", "Kubernetes", "AWS", "Product design", "UX research", "Product strategy", "Marketing", "Growth", "Machine learning"];
  const firstLine = freeForm.split(/\r?\n|[.!?]/)[0]?.trim() ?? "";
  const fallback = (): OpportunityExtraction => ({
    title: (firstLine || "New Kinlume opportunity").slice(0, 140),
    type: types.find(([pattern]) => pattern.test(normalized))?.[1] ?? "PROJECT",
    skills: knownSkills.filter((skill) => normalized.includes(skill.toLowerCase())).slice(0, 15),
    remote: /\b(remote|online|distributed|anywhere)\b/.test(normalized),
    timeframe: freeForm.match(/\b(?:within|for|over|by)\s+[^,.\n]{2,80}/i)?.[0]?.slice(0, 100) ?? null,
  });
  const definition = prompts.opportunityExtraction;
  return generateAudited({
    schemaName: "OpportunityExtraction",
    schema: opportunityExtractionSchema,
    system: definition.system,
    prompt: freeForm,
    promptVersion: definition.version,
    fallback,
  }, AIPromptCategory.OPPORTUNITY_EXTRACTION, userId);
}

export async function summarizeConversation(
  messages: readonly ConversationSummaryInput[],
  userId?: string,
): Promise<GroundedConversationSummary> {
  const context = prepareConversationSummary(messages);
  const definition = prompts.conversationSummary;
  const evidence = await generateAudited({
    schemaName: "GroundedConversationEvidence",
    schema: groundedConversationSchema,
    system: definition.system,
    prompt: JSON.stringify({ messages: context.sources, coverage: context.coverage }),
    promptVersion: definition.version,
    privateContent: true,
    fallback: () => fallbackConversationEvidence(context),
  }, AIPromptCategory.CONVERSATION_SUMMARY, userId);
  return finishConversationSummary(context, evidence);
}

export async function summarizeCircle(
  posts: readonly CircleSummaryInput[],
  groundedExperts: readonly string[],
  userId?: string,
): Promise<GroundedCircleSummary> {
  const context = prepareCircleSummary(posts);
  const experts = [...new Set(groundedExperts.filter((name) => name.trim() && name.length <= 120))].slice(0, 8);
  const definition = prompts.circleSummary;
  const evidence = await generateAudited({
    schemaName: "GroundedCircleEvidence",
    schema: groundedCircleSchema,
    system: definition.system,
    prompt: JSON.stringify({ posts: context.sources, groundedExperts: experts, coverage: context.coverage }),
    promptVersion: definition.version,
    privateContent: true,
    fallback: () => fallbackCircleEvidence(context, experts),
  }, AIPromptCategory.CIRCLE_SUMMARY, userId);
  return finishCircleSummary(context, experts, evidence);
}

export async function answerAgentQuery(
  query: string,
  sources: readonly AgentEvidenceSource[],
  userId?: string,
): Promise<AgentResponse> {
  return (await answerAgentQueryAudited(query, sources, userId)).response;
}

/** The provenance describes the delivered provider result, not a configuration guess. */
export async function answerAgentQueryAudited(
  query: string,
  sources: readonly AgentEvidenceSource[],
  userId?: string,
  context: AgentAnswerContext = { scope: "all", term: "" },
): Promise<{ response: AgentResponse; provenance: AgentProvenance }> {
  const definition = prompts.agent;
  const result = await generateAuditedResult({
    schemaName: "AgentResponse",
    schema: agentResponseSchema,
    system: definition.system,
    prompt: JSON.stringify({ query, scope: context.scope, searchTerm: context.term, sources }),
    promptVersion: definition.version,
    timeoutMs: 25_000,
    maxOutputTokens: 8_192,
    responseRecovery: true,
    fallback: () => localAgentAnswer(query, sources, context),
  }, AIPromptCategory.AGENT_RESPONSE, userId);
  const privateLocal = result.fallbackReason === "PRIVATE_CONTENT_DISABLED";
  const local = privateLocal || getEnv().AI_PROVIDER === "mock";
  const provenance: AgentProvenance = !result.fallbackUsed
    ? { mode: "AI", provider: result.provider }
    : local
      ? { mode: "LOCAL", notice: privateLocal ? "External AI is disabled for application content. This answer uses local, authorized records." : "Local assistant mode. This answer uses authorized records without an external AI call." }
      : { mode: "FALLBACK", notice: "The AI provider did not return a usable answer. Here is a local guide based on authorized records instead." };
  return { response: result.data, provenance };
}
