import type { MatchEvidence, MatchFactor, MatchingProfile, MatchSignals } from "./types";
import { scheduleCompatibility, type ScheduleContext } from "./availability";

// Deliberately small, reviewable equivalences. Similar spelling is not equivalence:
// Java != JavaScript, C != C++, and C++ != C#.
const ALIASES: readonly [RegExp, string][] = [
  [/(?<![\p{L}\p{N}])c\s*\+\s*\+(?![\p{L}\p{N}])/gu, " cplusplus "],
  [/(?<![\p{L}\p{N}])c\s*#(?![\p{L}\p{N}])/gu, " csharp "],
  [/(?<![\p{L}\p{N}])\.net(?![\p{L}\p{N}])/gu, " dotnet "],
  [/\breact(?:\s*\.\s*js|js)\b/gu, " react "],
  [/\bnode(?:\s*\.\s*js|js)\b/gu, " nodejs "],
  [/\bnext(?:\s*\.\s*js|js)\b/gu, " nextjs "],
  [/\b(?:java\s*script|js)\b/gu, " javascript "],
  [/\b(?:type\s*script|ts)\b/gu, " typescript "],
  [/\buser\s+experience\b/gu, " ux "],
  [/\buser\s+interface\b/gu, " ui "],
  [/\bartificial\s+intelligence\b/gu, " ai "],
  [/\bmachine\s+learning\b/gu, " ml "],
  [/\bco[\s-]*founders?\b/gu, " cofounder "],
  [/\bdesign(?:er|ers|ing)?\b/gu, " design "],
  [/\bdevelop(?:er|ers|ment|ing)\b/gu, " development "],
  [/\bmentor(?:s|ing|ship)?\b/gu, " mentor "],
  [/\bstart[\s-]*ups?\b/gu, " startup "],
  [/\bk8s\b/gu, " kubernetes "],
  [/\bpostgres\b/gu, " postgresql "],
  [/\bamazon\s+web\s+services\b/gu, " aws "],
  [/\bgoogle\s+cloud\s+platform\b/gu, " gcp "],
  [/\bback[\s-]*end\b/gu, " backend "],
  [/\bfront[\s-]*end\b/gu, " frontend "],
  [/\bfull[\s-]*stack\b/gu, " fullstack "],
];

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "i", "in", "is",
  "it", "my", "of", "on", "or", "our", "the", "their", "to", "we", "with", "you", "your",
  "help", "helping", "looking", "need", "needs", "offer", "offers", "please", "seeking",
  "want", "wants", "would", "like", "someone", "somebody", "person", "who", "can", "could", "able", "me", "find",
]);

function explicitlyNegated(value: string): boolean {
  return /(?<![\p{L}\p{N}])(?:no|not|never|without|unavailable|cannot|can['’]t|don['’]t|doesn['’]t|isn['’]t|aren['’]t)(?![\p{L}\p{N}])/iu.test(value.normalize("NFKC").slice(0, 2_000));
}

/** Unicode-safe canonical tokens; punctuation never erases technology distinctions. */
export function normalizeMatchText(value: string): string {
  let normalized = value.normalize("NFKC").toLowerCase().slice(0, 2_000);
  for (const [pattern, replacement] of ALIASES) normalized = normalized.replace(pattern, replacement);
  return [...new Set((normalized.match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((token) => !STOP_WORDS.has(token)))].sort().join(" ");
}

// Grouped through normalizeMatchText itself so retrieval cannot silently invent
// a different equivalence table from scoring. These are recall terms, not proof.
const SEARCH_ALIAS_FORMS = [
  "C++", "cplusplus", "C#", "csharp", ".NET", "dotnet",
  "JavaScript", "JS", "Java Script", "TypeScript", "TS", "Type Script",
  "React", "React.js", "ReactJS", "NodeJS", "Node.js", "NextJS", "Next.js",
  "UI", "User interface", "UX", "User experience", "AI", "Artificial intelligence",
  "ML", "Machine learning", "cofounder", "co-founder", "co founder",
  "design", "designer", "designers", "designing", "development", "developer", "developers", "developing",
  "mentor", "mentoring", "mentorship", "startup", "start-up", "start up",
  "K8s", "Kubernetes", "Postgres", "PostgreSQL", "AWS", "Amazon Web Services", "GCP", "Google Cloud Platform",
  "backend", "back-end", "back end", "frontend", "front-end", "front end", "fullstack", "full-stack", "full stack",
] as const;
const SEARCH_ALIASES = new Map<string, string[]>();
for (const form of SEARCH_ALIAS_FORMS) {
  const canonical = normalizeMatchText(form);
  SEARCH_ALIASES.set(canonical, [...(SEARCH_ALIASES.get(canonical) ?? []), form]);
}

/**
 * Bounded catalog recall, including reversible reviewed aliases and meaningful
 * punctuation. The boundary-aware scorer must still verify every returned user.
 * Round-robin terms keep one verbose requirement from consuming the whole cap.
 */
export function matchingSearchTerms(values: readonly string[] = [], maximum = 18): string[] {
  const limit = Number.isFinite(maximum) ? Math.min(100, Math.max(0, Math.floor(maximum))) : 18;
  if (!limit || !Array.isArray(values)) return [];
  const queues = values.slice(0, 200).flatMap((value) => {
    if (typeof value !== "string" || explicitlyNegated(value)) return [];
    // SQL LIKE wildcard/control characters are not useful catalog evidence.
    const raw = value.normalize("NFKC").slice(0, 2_000).replace(/[%_\\\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
    const canonical = normalizeMatchText(raw);
    if (!canonical) return [];
    const tokens = canonical.split(" ");
    const punctuation = raw.match(/(?<![\p{L}\p{N}])(?:c\s*\+\s*\+|c\s*#|\.net|(?:react|node|next)\.js)(?![\p{L}\p{N}])/giu) ?? [];
    const expanded = tokens.flatMap((token) => SEARCH_ALIASES.get(token) ?? [token]);
    return [[...punctuation, raw, ...tokens, ...expanded].filter((term) => term.length <= 120
      && (term.length >= 2 || /^[cr]$/iu.test(term)))];
  });
  const output: string[] = [];
  const seen = new Set<string>();
  for (let position = 0; output.length < limit && queues.some((queue) => position < queue.length); position += 1) {
    for (const queue of queues) {
      const term = queue[position];
      if (!term || seen.has(term.toLowerCase())) continue;
      seen.add(term.toLowerCase());
      output.push(term);
      if (output.length === limit) break;
    }
  }
  return output;
}

function labels(values: readonly string[] = []): string[] {
  return [...new Set(values.slice(0, 200).filter((value) => !explicitlyNegated(value))
    .map(normalizeMatchText).filter(Boolean))].sort();
}

/** Token Dice similarity: no substring, edit-distance, or unreviewed fuzzy aliases. */
export function textSimilarity(left: string, right: string): number {
  // A negative statement is not evidence that a capability or goal is offered.
  // Free-text negation is intentionally conservative instead of guessing scope.
  if (explicitlyNegated(left) || explicitlyNegated(right)) return 0;
  const leftTokens = normalizeMatchText(left).split(" ").filter(Boolean);
  const rightTokens = new Set(normalizeMatchText(right).split(" ").filter(Boolean));
  if (!leftTokens.length || !rightTokens.size) return 0;
  const intersection = leftTokens.filter((token) => rightTokens.has(token)).length;
  return 2 * intersection / (leftTokens.length + rightTokens.size);
}

function availabilityEvidence(left: string, right: string, context: ScheduleContext = {}): number | null {
  if (!normalizeMatchText(left) || !normalizeMatchText(right)) return null;
  if (explicitlyNegated(left) || explicitlyNegated(right)) return 0;
  const schedule = scheduleCompatibility(left, right, context);
  return schedule.structured ? schedule.score : textSimilarity(left, right);
}

/** Unsupported/ambiguous schedules earn no timing bonus. */
export function availabilityCompatibility(left: string, right: string, context: ScheduleContext = {}): number {
  return availabilityEvidence(left, right, context) ?? 0;
}

/** How much of the requested set can the offered set support? Duplicates add no value. */
export function directionalCoverage(
  requirements: readonly string[] = [],
  capabilities: readonly string[] = [],
): number {
  const requested = labels(requirements);
  const available = labels(capabilities);
  if (!requested.length || !available.length) return 0;
  return requested.reduce((total, requirement) => total + Math.max(
    0, ...available.map((capability) => textSimilarity(requirement, capability)),
  ), 0) / requested.length;
}

function balanced(left: number, right: number): number {
  return left > 0 && right > 0 ? 2 * left * right / (left + right) : 0;
}

function sharedCoverage(left: readonly string[], right: readonly string[]): number {
  return balanced(directionalCoverage(left, right), directionalCoverage(right, left));
}

function strongestSharedPurpose(left: readonly string[], right: readonly string[]): number {
  let strongest = 0;
  for (const first of left) {
    for (const second of right) {
      strongest = Math.max(strongest, textSimilarity(first, second));
      if (strongest === 1) return 1;
    }
  }
  return strongest;
}

function samePlace(left: string | null | undefined, right: string | null | undefined): boolean {
  const normalized = left?.normalize("NFKC").trim().toLowerCase();
  return Boolean(normalized && normalized === right?.normalize("NFKC").trim().toLowerCase());
}

/** Core purpose must anchor a recommendation; logistics alone are not relationship fit. */
export function hasMeaningfulMatchEvidence(signals: MatchSignals): boolean {
  return (["goalCompatibility", "complementarySkills", "reciprocity"] as const)
    .some((factor) => Number.isFinite(signals[factor]) && signals[factor] >= 0.35)
    || (Number.isFinite(signals.sharedInterests) && signals.sharedInterests >= 0.5);
}

export function buildMatchEvidence(viewer: MatchingProfile, candidate: MatchingProfile): MatchEvidence {
  const viewerGoals = labels(viewer.goals);
  const candidateGoals = labels(candidate.goals);
  const viewerSkills = labels(viewer.skills);
  const candidateSkills = labels(candidate.skills);
  const viewerNeeds = labels(viewer.needs);
  const candidateNeeds = labels(candidate.needs);
  const viewerCapabilities = labels([...viewerSkills, ...(viewer.offers ?? [])]);
  const candidateCapabilities = labels([...candidateSkills, ...(candidate.offers ?? [])]);
  const viewerInterests = labels(viewer.interests);
  const candidateInterests = labels(candidate.interests);
  const viewerIntents = labels(viewer.intents);
  const candidateIntents = labels(candidate.intents);
  const viewerCommunication = labels(viewer.communicationPreferences);
  const candidateCommunication = labels(candidate.communicationPreferences);
  const viewerReceives = directionalCoverage(viewerNeeds, candidateCapabilities);
  const candidateReceives = directionalCoverage(candidateNeeds, viewerCapabilities);
  // A focused candidate sharing one active goal should not be penalized because
  // the viewer is also pursuing other, unrelated goals.
  // One genuine shared objective matters even when BOTH people have several
  // unrelated goals. Comparing whole-profile averages hid these focused matches.
  const goalCompatibility = strongestSharedPurpose(viewerGoals, candidateGoals);
  // A person can be useful for one current need; they need not solve every need.
  // Keep coverage/reciprocity below unchanged so breadth is still rewarded honestly.
  const complementarySkills = Math.max(viewerReceives, candidateReceives,
    strongestSharedPurpose(viewerNeeds, candidateCapabilities), strongestSharedPurpose(candidateNeeds, viewerCapabilities));
  const sharedInterests = sharedCoverage(viewerInterests, candidateInterests);
  const viewerTopics = labels([...viewerSkills, ...viewerInterests]);
  const candidateTopics = labels([...candidateSkills, ...candidateInterests]);
  const purposeAnchor = Math.max(goalCompatibility, complementarySkills, sharedInterests);
  const sameCountry = samePlace(viewer.country, candidate.country);
  // A city name without a country is ambiguous (e.g. London, UK vs London, Canada).
  const sameCity = sameCountry && samePlace(viewer.city, candidate.city);
  const bothRemote = viewer.remoteOkay === true && candidate.remoteOkay === true;
  const timing = availabilityEvidence(viewer.availability ?? "", candidate.availability ?? "", {
    leftTimezone: viewer.timezone, rightTimezone: candidate.timezone,
  });
  const signals: MatchSignals = {
    goalCompatibility,
    complementarySkills,
    sharedInterests,
    intentCompatibility: sharedCoverage(viewerIntents, candidateIntents),
    timingCompatibility: timing ?? 0,
    communicationCompatibility: sharedCoverage(viewerCommunication, candidateCommunication),
    reciprocity: balanced(viewerReceives, candidateReceives),
    geography: sameCity ? 1 : bothRemote ? 0.8 : sameCountry ? 0.5 : 0,
    serendipity: viewerTopics.length && candidateTopics.length
      ? purposeAnchor * (1 - sharedCoverage(viewerTopics, candidateTopics)) : 0,
  };
  const observedFactors: MatchFactor[] = [];
  if (viewerGoals.length && candidateGoals.length) observedFactors.push("goalCompatibility");
  if ((viewerNeeds.length && candidateCapabilities.length) || (candidateNeeds.length && viewerCapabilities.length)) {
    observedFactors.push("complementarySkills");
  }
  if (viewerInterests.length && candidateInterests.length) observedFactors.push("sharedInterests");
  if (viewerIntents.length && candidateIntents.length) observedFactors.push("intentCompatibility");
  if (timing !== null) {
    observedFactors.push("timingCompatibility");
  }
  if (viewerCommunication.length && candidateCommunication.length) observedFactors.push("communicationCompatibility");
  if (viewerNeeds.length && candidateNeeds.length && viewerCapabilities.length && candidateCapabilities.length) {
    observedFactors.push("reciprocity");
  }
  if ((viewer.country?.trim() && candidate.country?.trim()) || bothRemote) observedFactors.push("geography");
  if (viewerTopics.length && candidateTopics.length && purposeAnchor > 0) observedFactors.push("serendipity");
  return {
    signals,
    observedFactors,
    hasCoreEvidence: hasMeaningfulMatchEvidence(signals),
    diversityKeys: [...candidateGoals.map((goal) => `goal:${goal}`),
      ...candidateSkills.map((skill) => `skill:${skill}`),
      ...candidateInterests.map((interest) => `interest:${interest}`)].sort(),
    sharedGoalCount: viewerGoals.filter((goal) => candidateGoals.includes(goal)).length,
    reciprocalFit: { viewerReceives, candidateReceives },
  };
}
