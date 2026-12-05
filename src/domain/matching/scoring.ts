import type {
  FactorContribution,
  MatchFactor,
  MatchFeedbackObservation,
  MatchScore,
  MatchScoringOptions,
  MatchSignals,
} from "./types";
import { MATCH_FACTOR_KEYS } from "./types";

export const DETERMINISTIC_MATCH_VERSION = "deterministic-v4";

export const MATCH_WEIGHTS = Object.freeze({
  goalCompatibility: 0.22,
  complementarySkills: 0.2,
  sharedInterests: 0.1,
  intentCompatibility: 0.12,
  timingCompatibility: 0.08,
  communicationCompatibility: 0.08,
  reciprocity: 0.15,
  geography: 0.03,
  serendipity: 0.02,
} satisfies Record<MatchFactor, number>);

const FACTOR_LABELS: Record<MatchFactor, string> = {
  goalCompatibility: "compatible goals",
  complementarySkills: "complementary abilities",
  sharedInterests: "shared interests",
  intentCompatibility: "aligned intentions",
  timingCompatibility: "compatible timing",
  communicationCompatibility: "compatible communication preferences",
  reciprocity: "mutual needs and offers",
  geography: "location compatibility",
  serendipity: "new skills or interests alongside a relevant match",
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.min(1, Math.max(0, value));
}

/**
 * Explicit feedback can gently personalize priorities, never safety eligibility.
 * Centered signals avoid "everything is important" feedback reinforcing every
 * weight. A prior of eight neutral observations dampens small samples. Every
 * normalized weight stays within 15% of its reviewed base weight.
 */
export function deriveFeedbackWeights(
  observations: readonly MatchFeedbackObservation[] = [],
): Readonly<Record<MatchFactor, number>> {
  const usable = observations.filter(({ signals, outcome, ageDays }) => Number.isFinite(outcome)
    && outcome !== 0 && (ageDays === undefined || Number.isFinite(ageDays) && ageDays >= 0 && ageDays <= 730)
    && MATCH_FACTOR_KEYS.some((factor) => Number.isFinite(signals[factor])))
    .slice(0, 100);
  if (usable.length < 3) return MATCH_WEIGHTS;
  const adjustments = Object.fromEntries(MATCH_FACTOR_KEYS.map((factor) => [factor, 0])) as Record<MatchFactor, number>;
  let effectiveObservations = 0;
  for (const observation of usable) {
    const present = MATCH_FACTOR_KEYS.filter((factor) => Number.isFinite(observation.signals[factor]));
    const mean = present.reduce((sum, factor) => sum + clamp01(observation.signals[factor]!), 0) / present.length;
    const outcome = Math.max(-1, Math.min(1, observation.outcome));
    // A person's current goals change. Keep older explicit feedback useful but
    // halve its influence every 90 days, without inferring anything from clicks.
    const freshness = 2 ** (-(observation.ageDays ?? 0) / 90);
    effectiveObservations += freshness;
    for (const factor of present) adjustments[factor] += (clamp01(observation.signals[factor]!) - mean) * outcome * freshness;
  }
  // 7% before normalization guarantees less than 15% after normalization, even
  // when every other factor moves in the opposite direction.
  const multipliers = MATCH_FACTOR_KEYS.map((factor) => ({
    factor,
    weight: MATCH_WEIGHTS[factor] * (1 + Math.max(-0.07, Math.min(0.07,
      0.3 * adjustments[factor] / (effectiveObservations + 8)))),
  }));
  const total = multipliers.reduce((sum, { weight }) => sum + weight, 0);
  return Object.fromEntries(multipliers.map(({ factor, weight }) => [factor, weight / total])) as Record<MatchFactor, number>;
}

export function scoreMatch(signals: MatchSignals, options: MatchScoringOptions = {}): MatchScore {
  const suppliedWeights = options.weights ?? MATCH_WEIGHTS;
  const validWeights = MATCH_FACTOR_KEYS.map((factor) => Number.isFinite(suppliedWeights[factor])
    ? Math.max(0, suppliedWeights[factor]) : 0);
  const weightTotal = validWeights.reduce((sum, weight) => sum + weight, 0);
  const observed = new Set((options.observedFactors ?? MATCH_FACTOR_KEYS)
    .filter((factor) => Number.isFinite(signals[factor])));
  const contributions = MATCH_FACTOR_KEYS.map((factor, index) => {
    const weight = Number.isFinite(weightTotal) && weightTotal > 0
      ? (validWeights[index] ?? 0) / weightTotal : MATCH_WEIGHTS[factor];
    const normalizedValue = observed.has(factor) ? clamp01(signals[factor]) : 0;

    return {
      factor,
      normalizedValue,
      weight,
      weightedPoints: normalizedValue * weight * 100,
    } satisfies FactorContribution;
  });

  const score = Math.round(
    contributions.reduce((total, contribution) => total + contribution.weightedPoints, 0),
  );
  const strongestFactors = [...contributions]
    .filter(({ weightedPoints, normalizedValue }) => weightedPoints > 0 && normalizedValue >= 0.35)
    .sort(
      (left, right) =>
        right.weightedPoints - left.weightedPoints || left.factor.localeCompare(right.factor),
    )
    .slice(0, 4)
    .map(({ factor }) => factor);

  return {
    score: Math.min(100, Math.max(0, score)),
    algorithmVersion: DETERMINISTIC_MATCH_VERSION,
    contributions,
    strongestFactors,
    confidence: Math.round(contributions.reduce((sum, contribution) => sum
      + (observed.has(contribution.factor) ? contribution.weight : 0), 0) * 1_000) / 1_000,
    evidenceCount: MATCH_FACTOR_KEYS.filter((factor) => observed.has(factor)).length,
  };
}

export function describeStrongestFactors(factors: readonly MatchFactor[]): string[] {
  return factors.map((factor) => FACTOR_LABELS[factor]);
}

/**
 * Legacy pair hash, retained for compatibility with archived v1 fixtures only.
 * @deprecated Never use identity hashes as quality evidence. V2 uses topic
 * novelty anchored to actual goal/skill evidence in buildMatchEvidence instead.
 */
export function deriveSerendipity(viewerId: string, candidateId: string): number {
  const key = [viewerId, candidateId].sort().join(":");
  let hash = 2_166_136_261;

  for (const character of key) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16_777_619);
  }

  return (hash >>> 0) / 4_294_967_295;
}
