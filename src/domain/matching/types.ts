export const MATCH_FACTOR_KEYS = [
  "goalCompatibility",
  "complementarySkills",
  "sharedInterests",
  "intentCompatibility",
  "timingCompatibility",
  "communicationCompatibility",
  "reciprocity",
  "geography",
  "serendipity",
] as const;

export type MatchFactor = (typeof MATCH_FACTOR_KEYS)[number];

/** Every signal is normalized to the inclusive 0..1 range. */
export type MatchSignals = Record<MatchFactor, number>;

export interface FactorContribution {
  [key: string]: string | number;
  factor: MatchFactor;
  normalizedValue: number;
  weight: number;
  weightedPoints: number;
}

export interface MatchScore {
  /** An explainable compatibility index, not a probability of a successful relationship. */
  score: number;
  algorithmVersion: string;
  contributions: FactorContribution[];
  strongestFactors: MatchFactor[];
  /** Weighted coverage of factors for which both profiles supplied evidence. */
  confidence: number;
  evidenceCount: number;
}

/** Only consented, matching-visible fields should be supplied by the server. */
export interface MatchingProfile {
  goals?: readonly string[];
  skills?: readonly string[];
  interests?: readonly string[];
  needs?: readonly string[];
  offers?: readonly string[];
  intents?: readonly string[];
  communicationPreferences?: readonly string[];
  availability?: string | null;
  /** Consented matching-only timezone context; never included in explanations. */
  timezone?: string | null;
  city?: string | null;
  country?: string | null;
  remoteOkay?: boolean;
}

export interface MatchEvidence {
  signals: MatchSignals;
  observedFactors: MatchFactor[];
  /** Server-side topic keys for slate diversity, never profile-quality claims. */
  diversityKeys: string[];
  sharedGoalCount: number;
  hasCoreEvidence: boolean;
  reciprocalFit: { viewerReceives: number; candidateReceives: number };
}

export interface MatchFeedbackObservation {
  signals: Partial<MatchSignals>;
  /** Explicit viewer feedback in -1..1; do not infer this from dwell time or clicks. */
  outcome: number;
  /** Computed by the server from authoritative feedback time, never client input. */
  ageDays?: number;
}

export interface MatchScoringOptions {
  observedFactors?: readonly MatchFactor[];
  weights?: Readonly<Record<MatchFactor, number>>;
}

export interface MatchEligibility {
  candidateId: string;
  isSelf?: boolean;
  accountActive: boolean;
  discoverable: boolean;
  discoveryMode: "VISIBLE" | "HIDDEN" | "OPTED_OUT";
  blockedByViewer: boolean;
  blockedViewer: boolean;
  reportedUnsafe: boolean;
  privacyAllowsMatching: boolean;
  ageSafetyCompatible: boolean;
}

export type IneligibilityReason =
  | "SELF"
  | "ACCOUNT_INACTIVE"
  | "NOT_DISCOVERABLE"
  | "DISCOVERY_DISABLED"
  | "BLOCKED"
  | "UNSAFE_REPORT"
  | "PRIVACY_RESTRICTED"
  | "AGE_SAFETY_INCOMPATIBLE";

export interface MatchCandidate {
  id: string;
  signals: MatchSignals;
  eligibility: MatchEligibility;
  observedFactors?: readonly MatchFactor[];
  diversityKeys?: readonly string[];
  hasCoreEvidence?: boolean;
}

export interface RankedMatch extends MatchScore {
  candidateId: string;
  /** Small slate-level adjustment; the displayed compatibility score is unchanged. */
  diversityPenalty: number;
}

export interface MatchStrategyOptions {
  limit?: number;
  minimumScore?: number;
  feedback?: readonly MatchFeedbackObservation[];
  /** Maximum compatibility-point penalty for repeated topics, bounded to 0..5. */
  diversityStrength?: number;
}

export interface MatchStrategy {
  readonly version: string;
  rank(candidates: readonly MatchCandidate[], options?: MatchStrategyOptions): RankedMatch[];
}
