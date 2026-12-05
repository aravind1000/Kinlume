export type ReputationCategory =
  | "ENGINEERING"
  | "DESIGN"
  | "MENTORING"
  | "ENTREPRENEURSHIP"
  | "COMMUNITY"
  | "RELIABILITY";

export type ReputationSignalType =
  | "SUCCESSFUL_CONNECTION"
  | "POSITIVE_CONNECTION_FEEDBACK"
  | "COMPLETED_COLLABORATION"
  | "COMMUNITY_CONTRIBUTION"
  | "EXPERT_ANSWER"
  | "EVENT_PARTICIPATION"
  | "VERIFIED_SKILL"
  | "PROJECT_COMPLETION"
  | "RELIABILITY_EVENT"
  | "VALID_REPORT";

export interface ReputationSignal {
  category: ReputationCategory;
  type: ReputationSignalType;
  /** Optional multiplier, clamped to 0..2 to prevent a single event dominating. */
  strength?: number;
}

export interface CategoryReputation {
  category: ReputationCategory;
  score: number;
  signalCount: number;
  displayable: boolean;
}

export interface ReputationResult {
  trustScore: number;
  categories: CategoryReputation[];
}

const CATEGORIES: readonly ReputationCategory[] = [
  "ENGINEERING",
  "DESIGN",
  "MENTORING",
  "ENTREPRENEURSHIP",
  "COMMUNITY",
  "RELIABILITY",
];

const SIGNAL_POINTS: Readonly<Record<ReputationSignalType, number>> = Object.freeze({
  SUCCESSFUL_CONNECTION: 2,
  POSITIVE_CONNECTION_FEEDBACK: 4,
  COMPLETED_COLLABORATION: 6,
  COMMUNITY_CONTRIBUTION: 2,
  EXPERT_ANSWER: 3,
  EVENT_PARTICIPATION: 1,
  VERIFIED_SKILL: 4,
  PROJECT_COMPLETION: 5,
  RELIABILITY_EVENT: 3,
  VALID_REPORT: -8,
});

const TRUST_WEIGHTS: Readonly<Record<ReputationCategory, number>> = Object.freeze({
  ENGINEERING: 0.15,
  DESIGN: 0.15,
  MENTORING: 0.15,
  ENTREPRENEURSHIP: 0.15,
  COMMUNITY: 0.15,
  RELIABILITY: 0.25,
});

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function calculateReputation(
  signals: readonly ReputationSignal[],
  minimumSignalsToDisplay = 3,
): ReputationResult {
  const categories = CATEGORIES.map((category): CategoryReputation => {
    const categorySignals = signals.filter((signal) => signal.category === category);
    const points = categorySignals.reduce((total, signal) => {
      const strength = clamp(signal.strength ?? 1, 0, 2);
      return total + SIGNAL_POINTS[signal.type] * strength;
    }, 0);

    return {
      category,
      score: Math.round(clamp(50 + points, 0, 100)),
      signalCount: categorySignals.length,
      displayable: categorySignals.length >= minimumSignalsToDisplay,
    };
  });

  const trustScore = Math.round(
    categories.reduce(
      (total, category) => total + category.score * TRUST_WEIGHTS[category.category],
      0,
    ),
  );

  return { trustScore, categories };
}

/** Public projections deliberately contain no raw moderation/report signal data. */
export function toPublicReputation(result: ReputationResult): ReputationResult {
  return {
    trustScore: result.trustScore,
    categories: result.categories.filter(({ displayable }) => displayable),
  };
}
