import {
  DETERMINISTIC_MATCH_VERSION,
  DeterministicMatchStrategy,
  deriveSerendipity,
  evaluateMatchEligibility,
  scoreMatch,
  type MatchCandidate,
  type MatchSignals,
} from "@/domain/matching";

const perfectSignals: MatchSignals = {
  goalCompatibility: 1,
  complementarySkills: 1,
  sharedInterests: 1,
  intentCompatibility: 1,
  timingCompatibility: 1,
  communicationCompatibility: 1,
  reciprocity: 1,
  geography: 1,
  serendipity: 1,
};

function candidate(
  id: string,
  overrides: Partial<MatchCandidate> = {},
): MatchCandidate {
  return {
    id,
    signals: perfectSignals,
    eligibility: {
      candidateId: id,
      accountActive: true,
      discoverable: true,
      discoveryMode: "VISIBLE",
      blockedByViewer: false,
      blockedViewer: false,
      reportedUnsafe: false,
      privacyAllowsMatching: true,
      ageSafetyCompatible: true,
    },
    ...overrides,
  };
}

describe("deterministic match scoring", () => {
  it("implements the documented weighted formula on a 0..100 scale", () => {
    const result = scoreMatch({
      goalCompatibility: 1,
      complementarySkills: 1,
      sharedInterests: 0,
      intentCompatibility: 1,
      timingCompatibility: 0,
      communicationCompatibility: 1,
      reciprocity: 1,
      geography: 1,
      serendipity: 0,
    });

    expect(result.score).toBe(80);
    expect(result.algorithmVersion).toBe(DETERMINISTIC_MATCH_VERSION);
    expect(result.contributions).toHaveLength(9);
  });

  it("clamps malformed signal values instead of leaking invalid scores", () => {
    const result = scoreMatch({
      ...perfectSignals,
      goalCompatibility: 4,
      sharedInterests: -2,
      timingCompatibility: Number.NaN,
    });

    expect(result.score).toBe(82);
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
  });

  it("returns 100 for full compatibility", () => {
    expect(scoreMatch(perfectSignals).score).toBe(100);
  });

  it("derives stable but pair-dependent serendipity", () => {
    expect(deriveSerendipity("viewer-1", "candidate-1")).toBe(
      deriveSerendipity("candidate-1", "viewer-1"),
    );
    expect(deriveSerendipity("viewer-1", "candidate-1")).not.toBe(
      deriveSerendipity("viewer-1", "candidate-2"),
    );
  });
});

describe("match eligibility", () => {
  it("rejects blocked, unsafe, opted-out, and privacy-incompatible users", () => {
    const decision = evaluateMatchEligibility({
      candidateId: "candidate",
      accountActive: true,
      discoverable: true,
      discoveryMode: "OPTED_OUT",
      blockedByViewer: false,
      blockedViewer: true,
      reportedUnsafe: true,
      privacyAllowsMatching: false,
      ageSafetyCompatible: true,
    });

    expect(decision.eligible).toBe(false);
    expect(decision.reasons).toEqual([
      "DISCOVERY_DISABLED",
      "BLOCKED",
      "UNSAFE_REPORT",
      "PRIVACY_RESTRICTED",
    ]);
  });

  it("allows a safe, mutually visible candidate", () => {
    expect(evaluateMatchEligibility(candidate("safe").eligibility)).toEqual({
      eligible: true,
      reasons: [],
    });
  });
});

describe("replaceable match strategy", () => {
  it("filters ineligible candidates, enforces score threshold, and ranks deterministically", () => {
    const blocked = candidate("blocked", {
      eligibility: {
        ...candidate("blocked").eligibility,
        blockedByViewer: true,
      },
    });
    const medium = candidate("medium", {
      signals: { ...perfectSignals, goalCompatibility: 0, complementarySkills: 0 },
    });
    const weak = candidate("weak", {
      signals: Object.fromEntries(
        Object.keys(perfectSignals).map((key) => [key, 0.2]),
      ) as unknown as MatchSignals,
    });

    const ranked = new DeterministicMatchStrategy().rank(
      [medium, blocked, candidate("excellent"), weak],
      { minimumScore: 55, limit: 2 },
    );

    expect(ranked.map(({ candidateId }) => candidateId)).toEqual(["excellent", "medium"]);
    expect(ranked.every(({ algorithmVersion }) => algorithmVersion === "deterministic-v4")).toBe(
      true,
    );
  });

  it("uses candidate id as a stable tie-breaker", () => {
    const ranked = new DeterministicMatchStrategy().rank([
      candidate("z-user"),
      candidate("a-user"),
    ]);

    expect(ranked.map(({ candidateId }) => candidateId)).toEqual(["a-user", "z-user"]);
  });
});
