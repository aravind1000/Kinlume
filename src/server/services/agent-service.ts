import { prisma } from "@/lib/db/prisma";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { answerAgentQueryAudited, proposeConstellation } from "@/ai/services/nexus-ai";
import { agentResponseSchema, type AgentResponse } from "@/ai/schemas";
import { localAgentAnswer, suggestedAgentQueries, type AgentProvenance } from "@/domain/agent-response";
import { retrieveAgentSources, revalidateAgentSources } from "./agent-retrieval";
import { logger } from "@/lib/logging/logger";
import { assignTeamRoles, MAX_TEAM_CANDIDATES, TEAM_ASSIGNMENT_VERSION } from "@/domain/team-assignment";
import { findTeamCandidates } from "./matching-service";
import { consumeUsage, consumeUsageWithClient } from "./usage-service";
import { badRequest, notFound } from "@/lib/http/errors";
import { agentQuerySchema, type AgentScope } from "@/lib/validation/agent";
import { sanitizePlainText } from "@/lib/security/sanitize";
import { evaluateContent } from "./moderation-policy";
import { executeModeratedMutation } from "./moderated-mutation-service";

async function serializableTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retryable || attempt === 2) throw error;
    }
  }
  throw new Error("Serializable transaction retry exhausted");
}

const scopeAction = { people: "SHOW_PEOPLE", opportunities: "SHOW_OPPORTUNITIES", circles: "SHOW_CIRCLES", events: "SHOW_EVENTS" } as const;

export async function queryNexusAgent(userId: string, rawQuery: string, rawScope: AgentScope = "all") {
  const parsed = agentQuerySchema.safeParse({ query: rawQuery, scope: rawScope });
  if (!parsed.success) throw badRequest("Agent query or search scope is invalid");
  const { query, scope } = parsed.data;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { planCode: true } });
  if (!user) throw notFound("User");
  const usage = await consumeUsage(userId, user.planCode, "AI_QUERY");
  const retrieved = await retrieveAgentSources(userId, query, scope);
  const context = { scope, term: retrieved.term };
  // Privacy, blocks, memberships and moderation may change after retrieval.
  // Re-project only the same records before sending any evidence to the model.
  const sources = await revalidateAgentSources(userId, retrieved.sources, scope);
  const generation = await answerAgentQueryAudited(query, sources, userId, context);
  // Validate again at the boundary, including blank answers from alternate providers.
  const parsedResponse = agentResponseSchema.safeParse(generation.response);
  const generated = parsedResponse.success ? parsedResponse.data : localAgentAnswer(query, sources, context);
  const currentSources = await revalidateAgentSources(userId, sources, scope);
  const evidenceChanged = JSON.stringify(currentSources) !== JSON.stringify(sources);
  const allowed = new Map(currentSources.map((source) => [`${source.type}:${source.id}`, source]));
  const allowedIds = new Set(currentSources.map(({ id }) => id));
  const ungrounded = (generated.sources ?? []).some((source) => allowed.get(`${source.type}:${source.id}`)?.label !== source.label)
    || (generated.entityIds ?? []).some((id) => !allowedIds.has(id));
  let action: AgentResponse["action"] = scope === "all" ? generated.action : scopeAction[scope];
  if (scope === "all") {
    const actionType = { SHOW_PEOPLE: "user", SHOW_OPPORTUNITIES: "opportunity", SHOW_CIRCLES: "circle", SHOW_EVENTS: "event" } as const;
    if (action in actionType && !currentSources.some(({ type }) => type === actionType[action as keyof typeof actionType])) action = "NONE";
    if (["RECONNECT", "DRAFT_INTRODUCTION", "BUILD_TEAM"].includes(action)) action = "NONE"; // No corresponding mutation or memory tool was called.
  }
  const unsupportedAction = ["RECONNECT", "DRAFT_INTRODUCTION", "BUILD_TEAM"].includes(generated.action);
  const useFallback = !parsedResponse.success || ungrounded || !currentSources.length
    || evidenceChanged || unsupportedAction || generated.answer.trim().length < 80;
  const fallback = localAgentAnswer(query, currentSources, context);
  const response: AgentResponse = {
    answer: useFallback ? fallback.answer : generated.answer,
    action,
    entityIds: [...allowedIds],
    sources: currentSources.map(({ type, id, label }) => ({ type, id, label })),
    followUps: suggestedAgentQueries(retrieved.term, scope),
  };
  const provenance: AgentProvenance = useFallback && generation.provenance.mode === "AI"
    ? { mode: "FALLBACK", notice: "A local guide is shown because the generated answer lacked enough verified detail for this search." }
    : generation.provenance;
  try {
    await prisma.analyticsEvent.create({ data: { userId, type: "AGENT_QUERY", metadata: { action: response.action, sourceCount: currentSources.length, scope } } });
  } catch {
    // A metrics failure must not discard an already generated and authorized answer.
    logger.warn("agent.analytics.failed");
  }
  return { response, usage, scope, provenance };
}

export async function compileTeam(userId: string, objective: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) throw notFound("User");
  const proposalId = randomUUID();
  const cleanObjective = sanitizePlainText(objective, 2_000);
  const evaluation = await evaluateContent({
    actorId: userId,
    surface: "CONSTELLATION_OBJECTIVE",
    content: cleanObjective,
    sourceId: proposalId,
  });
  const authorize = async (tx: Prisma.TransactionClient) => {
    const current = await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true } });
    if (!current) throw notFound("User");
  };
  if (evaluation.decision === "HOLD") {
    await executeModeratedMutation({
      database: { $transaction: serializableTransaction },
      evaluate: async () => evaluation,
      subject: { type: "CONSTELLATION", id: proposalId },
      evidence: { content: cleanObjective },
      authorize,
      publish: async () => undefined,
    });
    throw new Error("Held Human Compiler objective unexpectedly published");
  }

  const proposal = await proposeConstellation(cleanObjective, userId);
  const matches = await findTeamCandidates(userId, proposal.roles.flatMap(({ requiredSkills }) => requiredSkills), MAX_TEAM_CANDIDATES);
  // Deliberately whitelist the small PUBLIC projection, never a graph or a stored
  // match explanation. Matching-only skills may affect discovery but are not
  // evidence that can be disclosed as a person's qualification for a team role.
  const publicPeople = matches.map(({ score, candidate }) => ({
    score,
    candidate: { id: candidate.id, name: candidate.name, headline: candidate.headline ?? null, skills: [...candidate.skills] },
  }));
  const assignments = assignTeamRoles(proposal.roles, publicPeople.map(({ score, candidate }) => ({
    id: candidate.id, skills: candidate.skills, compatibility: score,
  })));
  const byId = new Map(publicPeople.map((match) => [match.candidate.id, match.candidate]));
  const candidates = assignments.map(({ roleIndex, candidateId, ...assignment }) => {
    const role = proposal.roles[roleIndex]!;
    const selected = candidateId ? byId.get(candidateId) ?? null : null;
    const publicSkills = [...new Set(assignment.skillEvidence.map(({ publicSkill }) => publicSkill))];
    const selectionReason = selected
      ? `Public skill evidence: ${publicSkills.join(", ")}. ${assignment.missingSkills.length ? `Confirm remaining requirements: ${assignment.missingSkills.join(", ")}.` : "Confirm availability and interest together."}`
      : "No available public profile has enough declared skill evidence for this role.";
    return { ...role, ...assignment, candidate: selected, selectionReason };
  });
  const gaps = [...new Set([...proposal.gaps, ...candidates.flatMap(({ candidate, role, requiredSkills, missingSkills }) => {
    if (!requiredSkills.some((skill) => skill.trim())) return [`Clarify required skills for ${role} before selecting a person.`];
    if (!candidate) return [`No strong grounded candidate found for ${role}. Required skills: ${requiredSkills.join(", ")}.`];
    return missingSkills.length ? [`Confirm remaining requirements for ${role}: ${missingSkills.join(", ")}.`] : [];
  })])];
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  const result = { objective: proposal.objective, candidates, gaps, proposalGaps: proposal.gaps, algorithmVersion: TEAM_ASSIGNMENT_VERSION, expiresAt };
  // Save exactly this proposal for a later explicit create action, avoiding a
  // second compiler charge and preserving candidate/role mappings across gaps.
  return executeModeratedMutation({
    database: { $transaction: serializableTransaction },
    evaluate: async () => evaluation,
    subject: { type: "CONSTELLATION", id: proposalId },
    evidence: { content: cleanObjective },
    authorize,
    publish: async (tx) => {
      const current = await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { planCode: true } });
      if (!current) throw notFound("User");
      const usage = await consumeUsageWithClient(tx, userId, current.planCode, "HUMAN_COMPILER");
      await tx.auditLog.create({ data: { id: proposalId, actorId: userId, action: "TEAM_PROPOSAL_CREATED", entityType: "TeamProposal", entityId: proposalId, metadata: result } });
      return { ...result, proposalId, usage };
    },
  });
}
