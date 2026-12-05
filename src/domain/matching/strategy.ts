import { evaluateMatchEligibility } from "./eligibility";
import { hasMeaningfulMatchEvidence } from "./evidence";
import { DETERMINISTIC_MATCH_VERSION, deriveFeedbackWeights, scoreMatch } from "./scoring";
import type {
  MatchCandidate,
  MatchSignals,
  MatchStrategy,
  MatchStrategyOptions,
  RankedMatch,
} from "./types";

function finiteOption(value: number | undefined, fallback: number, maximum: number): number {
  return Number.isFinite(value) ? Math.min(maximum, Math.max(0, value!)) : fallback;
}

function topicSimilarity(left: readonly string[] = [], right: readonly string[] = []): number {
  const leftKeys = new Set(left.filter(Boolean));
  const rightKeys = new Set(right.filter(Boolean));
  if (!leftKeys.size || !rightKeys.size) return 0;
  const intersection = [...leftKeys].filter((key) => rightKeys.has(key)).length;
  return intersection / (leftKeys.size + rightKeys.size - intersection);
}

function byCompatibility(left: RankedMatch, right: RankedMatch): number {
  return right.score - left.score || right.confidence - left.confidence
    || left.candidateId.localeCompare(right.candidateId);
}

export class DeterministicMatchStrategy implements MatchStrategy {
  public readonly version = DETERMINISTIC_MATCH_VERSION;

  public rank(
    candidates: readonly MatchCandidate[],
    options: MatchStrategyOptions = {},
  ): RankedMatch[] {
    const limit = Math.floor(finiteOption(options.limit, 20, 100));
    const minimumScore = finiteOption(options.minimumScore, 55, 100);
    const diversityStrength = finiteOption(options.diversityStrength, 3, 5);
    const weights = deriveFeedbackWeights(options.feedback);
    const groups = new Map<string, MatchCandidate[]>();
    for (const candidate of candidates) {
      if (!candidate.id || candidate.eligibility.candidateId !== candidate.id) continue;
      groups.set(candidate.id, [...(groups.get(candidate.id) ?? []), candidate]);
    }
    const pool: { match: RankedMatch; keys: readonly string[] }[] = [];
    for (const [id, group] of groups) {
      // Conflicting duplicate snapshots fail closed: a safe copy cannot override
      // a block or privacy restriction on another copy of the same identity.
      if (group.some(({ eligibility }) => !evaluateMatchEligibility(eligibility).eligible)) continue;
      const alternatives = group
        .filter(({ signals, hasCoreEvidence }) => hasCoreEvidence !== false && hasMeaningfulMatchEvidence(signals))
        .map(({ signals, observedFactors, diversityKeys }) => ({
          match: { candidateId: id, ...scoreMatch(signals, { observedFactors, weights }), diversityPenalty: 0 },
          keys: [...new Set(diversityKeys ?? [])].sort(),
        }))
        .filter(({ match }) => match.score >= minimumScore && hasMeaningfulMatchEvidence(
          Object.fromEntries(match.contributions.map(({ factor, normalizedValue }) => [factor, normalizedValue])) as MatchSignals,
        ))
        .sort((left, right) => byCompatibility(left.match, right.match)
          || left.keys.join("\u0000").localeCompare(right.keys.join("\u0000"))
          || JSON.stringify(left.match.contributions).localeCompare(JSON.stringify(right.match.contributions)));
      if (alternatives[0]) pool.push(alternatives[0]);
    }
    const selected: typeof pool = [];
    while (pool.length && selected.length < limit) {
      for (const entry of pool) {
        entry.match.diversityPenalty = selected.length
          ? Math.max(...selected.map(({ keys }) => topicSimilarity(entry.keys, keys))) * diversityStrength : 0;
      }
      pool.sort((left, right) => (right.match.score - right.match.diversityPenalty)
        - (left.match.score - left.match.diversityPenalty) || byCompatibility(left.match, right.match));
      selected.push(pool.shift()!);
    }
    return selected.map(({ match }) => ({ ...match, diversityPenalty: Math.round(match.diversityPenalty * 100) / 100 }));
  }
}
