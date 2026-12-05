import { MatchStatus, Prisma, type Match } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import {
  buildMatchEvidence, DeterministicMatchStrategy, describeStrongestFactors,
  deriveFeedbackWeights, MATCH_FACTOR_KEYS, matchingSearchTerms as retrievalTerms, normalizeMatchText, scoreMatch, textSimilarity,
} from "@/domain/matching";
import type { MatchCandidate, MatchSignals, MatchingProfile, MatchScore, MatchFeedbackObservation } from "@/domain/matching";
import { conflict, notFound } from "@/lib/http/errors";
import { getPlanLimits } from "@/domain/plans";
import { consumeUsageWithClient } from "./usage-service";
import { resolveMeteredBillingPlan } from "./billing-entitlements";
import { discoverableUserWhere } from "./user-eligibility";
import { matchingGraphInclude, matchingProfile, publicMatchingCandidate, type MatchingGraphUser } from "./matching-graph";
import { isAnonymousIntroductionAvailable } from "./anonymous-introduction-service";
import { DECLINED_REQUEST_COOLDOWN_DAYS, SAFETY_REPORT_REASONS } from "./pair-lifecycle";
import { activeRestrictionSet, moderationExcludedUserIds } from "./moderation-projection-service";
import { matchingNamesWhere as namesWhere, retrieveMatchingCandidates } from "./matching-retrieval";

const ACTIVE_MATCH_STATES: MatchStatus[] = ["GENERATED", "SHOWN", "VIEWED", "SAVED"];
const MAX_RESULTS = 200;

function boundedLimit(value: number, fallback = 20, maximum = MAX_RESULTS) {
  return Number.isFinite(value) ? Math.max(0, Math.min(maximum, Math.floor(value))) : fallback;
}

function todayUtc(): Date {
  const date = new Date();
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

async function transaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: "Serializable", timeout: 20_000 });
    } catch (error) {
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2034" || (error.code === "P2010" && ["40001", "40P01"].includes(String(error.meta?.code))));
      if (!retryable || attempt === 2) throw error;
    }
  }
  throw new Error("Recommendation transaction retry exhausted");
}

/** Filtering happens before each retrieval limit, and again at persistence time. */
export function recommendationCandidateWhere(userId: string, exclude: readonly string[] = []): Prisma.UserWhereInput {
  const declinedSince = new Date(Date.now() - DECLINED_REQUEST_COOLDOWN_DAYS * 24 * 60 * 60_000);
  return {
    ...discoverableUserWhere(userId), id: { notIn: [userId, ...exclude] },
    preference: { is: { messagingPermission: "REQUESTS", defaultProfileVisibility: { not: "PRIVATE" } } },
    submittedReports: { none: { reportedUserId: userId, status: { in: ["OPEN", "REVIEWING"] }, reason: { in: [...SAFETY_REPORT_REASONS] } } },
    connectionsAsA: { none: { userBId: userId, status: "ACTIVE" } },
    connectionsAsB: { none: { userAId: userId, status: "ACTIVE" } },
    receivedConnectionRequests: { none: { senderId: userId, OR: [{ status: "PENDING" }, { status: "DECLINED", respondedAt: { gte: declinedSince } }] } },
    sentConnectionRequests: { none: { receiverId: userId, OR: [{ status: "PENDING" }, { status: "DECLINED", respondedAt: { gte: declinedSince } }] } },
    candidateMatches: { none: { userId, status: "DECLINED" } },
  };
}

async function requireViewer(userId: string) {
  const viewer = await prisma.user.findFirst({ where: { id: userId, status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true }, include: matchingGraphInclude });
  if (!viewer) throw notFound("User");
  return viewer;
}

async function retrieveCandidates(viewer: MatchingGraphUser, exclude: readonly string[]) {
  return retrieveMatchingCandidates(viewer, recommendationCandidateWhere(viewer.id, exclude));
}

function historicalSignals(value: Prisma.JsonValue): Partial<MatchSignals> | null {
  if (!Array.isArray(value)) return null;
  const result: Partial<MatchSignals> = {};
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const { factor, normalizedValue } = entry;
    if (typeof factor !== "string" || !MATCH_FACTOR_KEYS.some((key) => key === factor) || typeof normalizedValue !== "number" || !Number.isFinite(normalizedValue)) continue;
    result[factor as keyof MatchSignals] = Math.max(0, Math.min(1, normalizedValue));
  }
  return Object.keys(result).length ? result : null;
}

/** Only this viewer's authenticated latest-per-connection feedback is trusted. */
async function viewerFeedback(userId: string): Promise<MatchFeedbackObservation[]> {
  const now = Date.now();
  const feedback = await prisma.connectionFeedback.findMany({
    where: { userId, createdAt: { gte: new Date(now - 730 * 86_400_000), lte: new Date(now) }, connection: { OR: [{ userAId: userId }, { userBId: userId }] } },
    include: { connection: { select: { userAId: true, userBId: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 50,
  });
  if (feedback.length < 3) return [];
  const peerId = (entry: (typeof feedback)[number]) => entry.connection.userAId === userId ? entry.connection.userBId : entry.connection.userAId;
  const matches = await prisma.match.findMany({
    where: { userId, candidateId: { in: feedback.map(peerId) }, acceptedAt: { not: null } },
    orderBy: [{ acceptedAt: "desc" }, { recommendationDate: "desc" }],
    distinct: ["candidateId"], select: { candidateId: true, breakdown: true },
  });
  const byPeer = new Map(matches.map((match) => [match.candidateId, historicalSignals(match.breakdown)]));
  const outcomes = { EXTREMELY_USEFUL: 1, USEFUL: 0.6, NEUTRAL: 0, NOT_USEFUL: -0.6, BAD_MATCH: -1 };
  return feedback.flatMap((entry) => {
    const signals = byPeer.get(peerId(entry));
    // Whole days keep a stored recommendation stable between refreshes instead
    // of rewriting its breakdown for millisecond-level aging differences.
    return signals ? [{ signals, outcome: outcomes[entry.rating], ageDays: Math.floor((now - entry.createdAt.getTime()) / 86_400_000) }] : [];
  });
}

function candidateEvidence(viewer: MatchingProfile, candidate: MatchingGraphUser): MatchCandidate {
  return {
    id: candidate.id, ...buildMatchEvidence(viewer, matchingProfile(candidate)),
    eligibility: {
      candidateId: candidate.id, accountActive: true, discoverable: true, discoveryMode: "VISIBLE",
      blockedByViewer: false, blockedViewer: false, reportedUnsafe: false,
      privacyAllowsMatching: true, ageSafetyCompatible: true,
    },
  };
}

function scoreEvidence(viewer: MatchingGraphUser, candidate: MatchingGraphUser, feedback: MatchFeedbackObservation[] = []) {
  const evidence = buildMatchEvidence(matchingProfile(viewer), matchingProfile(candidate));
  return scoreMatch(evidence.signals, { observedFactors: evidence.observedFactors, weights: deriveFeedbackWeights(feedback) });
}

function explanationFields(viewer: MatchingGraphUser, candidate: MatchingGraphUser, labels: string[]) {
  const candidatePublic = publicMatchingCandidate(candidate);
  const viewerPublic = publicMatchingCandidate(viewer);
  const sharedObjective = viewerPublic.goals.find((goal) => candidatePublic.goals.some((other) => normalizeMatchText(goal) === normalizeMatchText(other))) ?? null;
  return {
    explanation: labels.length ? `Your available profile signals support ${labels.slice(0, 2).join(" and ")}.` : "There is not enough current matching evidence yet. Add a specific goal and what you need or can offer.",
    sharedObjective,
    complementaryValue: labels[0] ?? null,
    potentialOutcome: "A conversation may reveal a useful collaboration; this score does not predict success.",
    suggestedNextStep: sharedObjective ? `Compare one concrete next step for ${sharedObjective}.` : "Ask about one current goal, the help each person needs, and a small next step.",
  };
}

function projectMatch(
  record: Match,
  viewer: MatchingGraphUser,
  candidate: MatchingGraphUser,
  score: MatchScore,
  restrictedStorageObjectIds: ReadonlySet<string> = new Set(),
) {
  const labels = describeStrongestFactors(score.strongestFactors);
  // Stored prose/arbitrary JSON can outlive privacy changes. Reconstruct safe
  // explanations rather than trying to find every former secret with regexes.
  return {
    id: record.id, userId: record.userId, candidateId: record.candidateId,
    score: score.score, breakdown: score.contributions,
    confidence: score.confidence, evidenceCount: score.evidenceCount, algorithmVersion: score.algorithmVersion,
    status: record.status, recommendationDate: record.recommendationDate,
    shownAt: record.shownAt, viewedAt: record.viewedAt, acceptedAt: record.acceptedAt,
    declinedAt: record.declinedAt, createdAt: record.createdAt, updatedAt: record.updatedAt,
    ...explanationFields(viewer, candidate, labels),
    candidate: publicMatchingCandidate(candidate, restrictedStorageObjectIds), why: labels,
  };
}

export async function generateMatches(userId: string, requestedLimit = 20, excludedCandidateIds: readonly string[] = []) {
  const limit = boundedLimit(requestedLimit);
  if (!limit) return [];
  const [viewer, moderationExcluded, storageRestrictions] = await Promise.all([
    requireViewer(userId),
    moderationExcludedUserIds(),
    activeRestrictionSet(["STORAGE_OBJECT"]),
  ]);
  const exclusions = [...new Set([...excludedCandidateIds, ...moderationExcluded])];
  if (viewer.discoveryMode === "OPTED_OUT") return [];
  const [candidates, existing, feedback] = await Promise.all([
    retrieveCandidates(viewer, exclusions),
    prisma.match.findMany({
      where: { userId, status: { in: ACTIVE_MATCH_STATES }, candidate: recommendationCandidateWhere(userId, exclusions) },
      orderBy: [{ recommendationDate: "desc" }, { createdAt: "desc" }], take: 500,
      include: { candidate: { include: matchingGraphInclude } },
    }),
    viewerFeedback(userId),
  ]);
  const byId = new Map([...candidates, ...existing.map(({ candidate }) => candidate)].map((candidate) => [candidate.id, candidate]));
  const previous = new Map<string, (typeof existing)[number]>();
  const retentionPriority = (record: Match) => record.status === "SAVED" ? 3 : record.shownAt || record.viewedAt ? 2 : 1;
  for (const record of existing) {
    const prior = previous.get(record.candidateId);
    if (!prior || retentionPriority(record) > retentionPriority(prior)) previous.set(record.candidateId, record);
  }
  const ranked = new DeterministicMatchStrategy().rank([...byId.values()].map((candidate) => candidateEvidence(matchingProfile(viewer), candidate)), { limit, minimumScore: 20, feedback });
  // Preserve saved profiles even if their current fit changes; safety still wins.
  const saved = [...previous.values()].filter(({ status }) => status === "SAVED");
  const selected = [...saved.map((record) => ({ candidateId: record.candidateId, ...scoreEvidence(viewer, record.candidate, feedback) })),
    ...ranked.filter((rank) => !saved.some((record) => record.candidateId === rank.candidateId))].slice(0, limit);
  return transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
    const [eligible, currentViewer] = await Promise.all([
      tx.user.findMany({ where: { AND: [recommendationCandidateWhere(userId, exclusions), { id: { in: selected.map(({ candidateId }) => candidateId) } }] }, include: matchingGraphInclude }),
      tx.user.findFirst({ where: { id: userId, status: "ACTIVE", discoveryMode: { not: "OPTED_OUT" } }, include: matchingGraphInclude }),
    ]);
    if (!currentViewer) return [];
    const eligibleById = new Map(eligible.map((candidate) => [candidate.id, candidate]));
    const output: ReturnType<typeof projectMatch>[] = [];
    for (const rank of selected) {
      const candidate = eligibleById.get(rank.candidateId);
      if (!candidate) continue;
      const old = previous.get(rank.candidateId);
      const currentScore = scoreEvidence(currentViewer, candidate, feedback);
      const currentEvidence = buildMatchEvidence(matchingProfile(currentViewer), matchingProfile(candidate));
      if (old?.status !== "SAVED" && (!currentEvidence.hasCoreEvidence || currentScore.score < 20)) continue;
      const fields = { score: currentScore.score, breakdown: currentScore.contributions, algorithmVersion: currentScore.algorithmVersion,
        ...explanationFields(currentViewer, candidate, describeStrongestFactors(currentScore.strongestFactors)) };
      let record: Match;
      if (old) {
        // Preserve curated historical data. Automatic scores refresh in place,
        // retaining IDs, saved state and once-only discovery accounting.
        if (old.algorithmVersion.startsWith("deterministic-") && (old.score !== fields.score || old.algorithmVersion !== fields.algorithmVersion || old.explanation !== fields.explanation || JSON.stringify(old.breakdown) !== JSON.stringify(fields.breakdown))) await tx.match.updateMany({ where: { id: old.id, status: { in: ACTIVE_MATCH_STATES } }, data: fields });
        const current = await tx.match.findUnique({ where: { id: old.id } });
        if (!current || !ACTIVE_MATCH_STATES.includes(current.status)) continue;
        record = current;
      } else {
        record = await tx.match.upsert({
          where: { userId_candidateId_recommendationDate: { userId, candidateId: candidate.id, recommendationDate: todayUtc() } },
          create: { userId, candidateId: candidate.id, recommendationDate: todayUtc(), ...fields }, update: {},
        });
        if (!ACTIVE_MATCH_STATES.includes(record.status)) continue;
      }
      output.push(projectMatch(record, currentViewer, candidate, currentScore, storageRestrictions.ids("STORAGE_OBJECT")));
    }
    return output; // Preserve diversity-aware slate order, do not re-sort by score.
  });
}

export async function listMatches(userId: string, limit = 20) {
  return generateMatches(userId, limit);
}

/** Revisiting saved people never generates recommendations or spends discovery allowance. */
export async function listSavedMatches(userId: string, requestedLimit = 20) {
  const [viewer, moderationExcluded, storageRestrictions] = await Promise.all([
    requireViewer(userId),
    moderationExcludedUserIds(),
    activeRestrictionSet(["STORAGE_OBJECT"]),
  ]);
  const [records, feedback, effectivePlan, current, bonuses] = await Promise.all([
    viewer.discoveryMode === "OPTED_OUT" ? Promise.resolve([]) : prisma.match.findMany({
      where: {
        userId, status: "SAVED",
        candidate: {
          ...discoverableUserWhere(userId),
          id: { notIn: [...moderationExcluded] },
          preference: { is: { defaultProfileVisibility: { not: "PRIVATE" } } },
          submittedReports: { none: { reportedUserId: userId, status: { in: ["OPEN", "REVIEWING"] }, reason: { in: [...SAFETY_REPORT_REASONS] } } },
        },
      },
      distinct: ["candidateId"],
      orderBy: [{ updatedAt: "desc" }, { recommendationDate: "desc" }, { id: "asc" }],
      take: boundedLimit(requestedLimit),
      include: { candidate: { include: matchingGraphInclude } },
    }),
    viewerFeedback(userId),
    resolveMeteredBillingPlan(prisma, userId, viewer.planCode),
    prisma.usageRecord.findUnique({ where: { userId_type_windowStart: { userId, type: "DAILY_DISCOVERY", windowStart: todayUtc() } } }),
    prisma.referral.count({ where: { inviterId: userId, status: "REWARDED", rewardType: "EXTRA_DISCOVERIES" } }),
  ]);
  // Project only the viewer's relationship state for already-authorized saved
  // candidates. Grouping pending requests bounds legacy duplicate rows without
  // loading request content; the two batched lookups never become per-card reads.
  const candidateIds = [...new Set(records.map(({ candidateId }) => candidateId))];
  const [pendingRequests, connections] = candidateIds.length ? await Promise.all([
    prisma.connectionRequest.groupBy({
      by: ["senderId", "receiverId"],
      where: { status: "PENDING", OR: [
        { senderId: userId, receiverId: { in: candidateIds } },
        { receiverId: userId, senderId: { in: candidateIds } },
      ] },
      orderBy: [{ senderId: "asc" }, { receiverId: "asc" }],
      take: candidateIds.length * 2,
    }),
    prisma.connection.findMany({
      where: { status: "ACTIVE", OR: [
        { userAId: userId, userBId: { in: candidateIds } },
        { userBId: userId, userAId: { in: candidateIds } },
      ] },
      select: { userAId: true, userBId: true },
      take: candidateIds.length * 2,
    }),
  ]) : [[], []];
  const connectionStates = new Map<string, "OUTGOING_PENDING" | "INCOMING_PENDING" | "CONNECTED">();
  for (const request of pendingRequests) {
    const incoming = request.receiverId === userId;
    const peerId = incoming ? request.senderId : request.receiverId;
    // If a legacy pair has requests in both directions, offer review instead
    // of letting either member attempt another request.
    if (incoming || !connectionStates.has(peerId)) connectionStates.set(peerId, incoming ? "INCOMING_PENDING" : "OUTGOING_PENDING");
  }
  for (const connection of connections) connectionStates.set(connection.userAId === userId ? connection.userBId : connection.userAId, "CONNECTED");
  const configuredLimit = getPlanLimits(effectivePlan).DAILY_DISCOVERY;
  const limit = configuredLimit === null ? null : configuredLimit + bonuses * 5;
  const used = current?.quantity ?? 0;
  return {
    matches: records.map((record) => ({
      ...projectMatch(record, viewer, record.candidate, scoreEvidence(viewer, record.candidate, feedback), storageRestrictions.ids("STORAGE_OBJECT")),
      connectionState: connectionStates.get(record.candidateId) ?? "AVAILABLE",
    })),
    usage: { used, remaining: limit === null ? null : Math.max(0, limit - used), limit },
  };
}

/** Read-only objective-specific recall, independent of general discovery top N. */
export async function findTeamCandidates(userId: string, requiredSkills: string[], requestedLimit = 100) {
  const limit = boundedLimit(requestedLimit, 100);
  const [viewer, moderationExcluded, storageRestrictions] = await Promise.all([
    requireViewer(userId),
    moderationExcludedUserIds(),
    activeRestrictionSet(["STORAGE_OBJECT"]),
  ]);
  if (!limit || !requiredSkills.length || viewer.discoveryMode === "OPTED_OUT") return [];
  const base: Prisma.UserWhereInput = {
    ...discoverableUserWhere(userId), id: { notIn: [userId, ...moderationExcluded] },
    preference: { is: { defaultProfileVisibility: { not: "PRIVATE" } } },
    submittedReports: { none: { reportedUserId: userId, status: { in: ["OPEN", "REVIEWING"] }, reason: { in: [...SAFETY_REPORT_REASONS] } } },
  };
  // Per-requirement lanes keep abundant skills from crowding out rare roles.
  const lanes = await Promise.all([...new Set(requiredSkills)].slice(0, 24).map((skill) => prisma.user.findMany({
    where: { AND: [base, { skills: { some: { visibility: "PUBLIC", skill: namesWhere(retrievalTerms([skill])) } } }] },
    include: matchingGraphInclude, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 50,
  })));
  const scored = [...new Map(lanes.flat().map((candidate) => [candidate.id, candidate])).values()]
    .map((candidate) => ({ candidate: publicMatchingCandidate(candidate, storageRestrictions.ids("STORAGE_OBJECT")), score: scoreEvidence(viewer, candidate).score }))
    .map((entry) => ({ ...entry, roleEvidence: Math.max(0, ...requiredSkills.flatMap((need) => entry.candidate.skills.map((skill) => textSimilarity(need, skill)))) }))
    .filter(({ roleEvidence }) => roleEvidence >= 0.5)
    .sort((left, right) => right.roleEvidence - left.roleEvidence || right.score - left.score || left.candidate.id.localeCompare(right.candidate.id));
  const perRequirement = [...new Set(requiredSkills)].slice(0, 24).map((requirement) => scored
    .map((entry) => ({ entry, fit: Math.max(0, ...entry.candidate.skills.map((skill) => textSimilarity(requirement, skill))) }))
    .filter(({ fit }) => fit >= 0.8)
    .sort((left, right) => right.fit - left.fit || right.entry.score - left.entry.score || left.entry.candidate.id.localeCompare(right.entry.candidate.id)));
  const selected = new Map<string, (typeof scored)[number]>();
  // Fair per-requirement rounds preserve rare-role recall at the final pool cap.
  for (let round = 0; selected.size < limit && perRequirement.some((lane) => lane.length > round); round += 1) {
    for (const lane of perRequirement) {
      const item = lane[round]?.entry;
      if (item && selected.size < limit) selected.set(item.candidate.id, item);
    }
  }
  for (const entry of scored) if (selected.size < limit) selected.set(entry.candidate.id, entry);
  return [...selected.values()].map(({ candidate, score }) => ({ candidate, score }));
}

export async function showMatches(userId: string, requestedLimit = 20) {
  const [matches, feedback, moderationExcluded, storageRestrictions] = await Promise.all([
    listMatches(userId, boundedLimit(requestedLimit)),
    viewerFeedback(userId),
    moderationExcludedUserIds(),
    activeRestrictionSet(["STORAGE_OBJECT"]),
  ]);
  return transaction(async (tx) => {
    // Claim cards and charge together. Concurrent tabs/retries cannot charge the
    // same GENERATED card twice or exceed the remaining daily allowance.
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
    const user = await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, include: matchingGraphInclude });
    if (!user) throw notFound("User");
    const effectivePlan = await resolveMeteredBillingPlan(tx, userId, user.planCode);
    const [current, bonuses, currentMatches] = await Promise.all([
      tx.usageRecord.findUnique({ where: { userId_type_windowStart: { userId, type: "DAILY_DISCOVERY", windowStart: todayUtc() } } }),
      tx.referral.count({ where: { inviterId: userId, status: "REWARDED", rewardType: "EXTRA_DISCOVERIES" } }),
      tx.match.findMany({ where: { userId, id: { in: matches.map(({ id }) => id) }, status: { in: ACTIVE_MATCH_STATES }, candidate: recommendationCandidateWhere(userId, [...moderationExcluded]) }, include: { candidate: { include: matchingGraphInclude } } }),
    ]);
    const configuredLimit = getPlanLimits(effectivePlan).DAILY_DISCOVERY;
    const limit = configuredLimit === null ? null : configuredLimit + bonuses * 5;
    const available = limit === null ? matches.length : Math.max(0, limit - (current?.quantity ?? 0));
    const states = new Map(currentMatches.filter((match) => user.discoveryMode !== "OPTED_OUT" && (match.status === "SAVED" || (buildMatchEvidence(matchingProfile(user), matchingProfile(match.candidate)).hasCoreEvidence && scoreEvidence(user, match.candidate, feedback).score >= 20))).map((match) => [match.id, match]));
    const fresh = matches.filter(({ id }) => states.get(id)?.status === "GENERATED").slice(0, available);
    let usage = { used: current?.quantity ?? 0, remaining: limit === null ? null : available, limit };
    const now = new Date();
    if (fresh.length) {
      const charged = await consumeUsageWithClient(tx, userId, user.planCode, "DAILY_DISCOVERY", fresh.length);
      usage = { used: charged.used, remaining: charged.remaining, limit: charged.limit };
      await tx.match.updateMany({ where: { id: { in: fresh.map(({ id }) => id) }, userId, status: "GENERATED" }, data: { status: "SHOWN", shownAt: now } });
    }
    const freshIds = new Set(fresh.map(({ id }) => id));
    return {
      matches: matches.flatMap((match) => {
        const currentState = states.get(match.id);
        if (!currentState || (currentState.status === "GENERATED" && !freshIds.has(match.id))) return [];
        const record = { ...currentState, status: freshIds.has(match.id) ? MatchStatus.SHOWN : currentState.status, shownAt: freshIds.has(match.id) ? now : currentState.shownAt };
        return [projectMatch(record, user, currentState.candidate, scoreEvidence(user, currentState.candidate, feedback), storageRestrictions.ids("STORAGE_OBJECT"))];
      }), usage,
    };
  });
}

export async function viewMatch(userId: string, matchId: string) {
  const [feedback, moderationExcluded, storageRestrictions] = await Promise.all([
    viewerFeedback(userId),
    moderationExcludedUserIds(),
    activeRestrictionSet(["STORAGE_OBJECT"]),
  ]);
  const detail = await transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
    const viewer = await tx.user.findFirst({ where: { id: userId, status: "ACTIVE", emailVerifiedAt: { not: null }, onboardingCompleted: true, discoveryMode: { not: "OPTED_OUT" } }, include: matchingGraphInclude });
    if (!viewer) throw notFound("User");
    const match = await tx.match.findFirst({ where: {
      id: matchId, userId, status: { notIn: ["DECLINED", "EXPIRED"] },
      candidate: { ...discoverableUserWhere(userId), id: { notIn: [...moderationExcluded] }, preference: { is: { defaultProfileVisibility: { not: "PRIVATE" } } }, submittedReports: { none: { reportedUserId: userId, status: { in: ["OPEN", "REVIEWING"] }, reason: { in: [...SAFETY_REPORT_REASONS] } } } },
    }, include: { candidate: { include: matchingGraphInclude } } });
    if (!match) throw notFound("Match");
    if (match.status === "GENERATED" && (!buildMatchEvidence(matchingProfile(viewer), matchingProfile(match.candidate)).hasCoreEvidence || scoreEvidence(viewer, match.candidate, feedback).score < 20)) throw notFound("Match");
    const [pending, connected] = await Promise.all([
      tx.connectionRequest.findFirst({ where: { status: "PENDING", OR: [{ senderId: userId, receiverId: match.candidateId }, { senderId: match.candidateId, receiverId: userId }] }, select: { senderId: true } }),
      tx.connection.findFirst({ where: { status: "ACTIVE", OR: [{ userAId: userId, userBId: match.candidateId }, { userAId: match.candidateId, userBId: userId }] }, select: { id: true } }),
    ]);
    const connectionState = connected ? "CONNECTED" : pending ? pending.senderId === userId ? "OUTGOING_PENDING" : "INCOMING_PENDING" : "AVAILABLE";
    const project = (record: Match) => ({
      ...projectMatch(record, viewer, match.candidate, scoreEvidence(viewer, match.candidate, feedback), storageRestrictions.ids("STORAGE_OBJECT")),
      connectionState,
    });
    if (!match.viewedAt) {
      const now = new Date();
      if (match.status === "GENERATED") await consumeUsageWithClient(tx, userId, viewer.planCode, "DAILY_DISCOVERY", 1);
      const data = { viewedAt: now, ...(match.status === "GENERATED" ? { shownAt: now } : {}), ...(match.status === "GENERATED" || match.status === "SHOWN" ? { status: MatchStatus.VIEWED } : {}) };
      const changed = await tx.match.updateMany({ where: { id: match.id, status: match.status, viewedAt: null }, data });
      if (changed.count) {
        await tx.analyticsEvent.create({ data: { userId, type: "MATCH_VIEWED", metadata: { matchId } } });
        return project({ ...match, ...data });
      }
    }
    return project(match);
  });
  return { ...detail, anonymousIntroductionAvailable: await isAnonymousIntroductionAvailable(userId, matchId) };
}

export async function declineMatch(userId: string, matchId: string) {
  return transaction(async (tx) => {
    const match = await tx.match.findFirst({ where: { id: matchId, userId } });
    if (!match) throw notFound("Match");
    if (match.status === "DECLINED") return { declined: true };
    if (!ACTIVE_MATCH_STATES.includes(match.status)) throw conflict("This match can no longer be declined");
    await tx.match.updateMany({ where: { userId, candidateId: match.candidateId, status: { in: ACTIVE_MATCH_STATES } }, data: { status: "DECLINED", declinedAt: new Date() } });
    await tx.analyticsEvent.create({ data: { userId, type: "MATCH_DECLINED", metadata: { matchId } } });
    return { declined: true };
  });
}

export async function setMatchSaved(userId: string, matchId: string, saved: boolean) {
  if (!saved) {
    // Removing one's own bookmark must work after a peer becomes private or
    // blocks the viewer, and must not count as opening a fresh discovery card.
    const match = await prisma.match.findFirst({ where: { id: matchId, userId }, select: { status: true } });
    if (!match) throw notFound("Match");
    if (!ACTIVE_MATCH_STATES.includes(match.status)) throw conflict("This match can no longer be changed");
    await prisma.match.updateMany({ where: { id: matchId, userId, status: "SAVED" }, data: { status: "VIEWED" } });
    return { matchId, saved: false };
  }
  await viewMatch(userId, matchId);
  const result = await prisma.match.updateMany({ where: { id: matchId, userId, status: { in: ACTIVE_MATCH_STATES } }, data: { status: "SAVED" } });
  if (!result.count) throw conflict("This match can no longer be changed");
  return { matchId, saved };
}
