import {
  buildMatchEvidence,
  deriveFeedbackWeights,
  DeterministicMatchStrategy,
  MATCH_WEIGHTS,
  scoreMatch,
  type MatchCandidate,
  type MatchFeedbackObservation,
  type MatchSignals,
} from "@/domain/matching";

const zero = buildMatchEvidence({}, {}).signals;
const full: MatchSignals = Object.fromEntries(Object.keys(zero).map((key) => [key, 1])) as MatchSignals;
function candidate(id: string, signals: MatchSignals = full, overrides: Partial<MatchCandidate> = {}): MatchCandidate {
  return { id, signals, eligibility: {
    candidateId: id, accountActive: true, discoverable: true, discoveryMode: "VISIBLE",
    blockedByViewer: false, blockedViewer: false, reportedUnsafe: false, privacyAllowsMatching: true,
    ageSafetyCompatible: true,
  }, ...overrides };
}

describe("deterministic v2 slate ranking", () => {
  const strategy = new DeterministicMatchStrategy();

  it("deduplicates identities deterministically and keeps the strongest eligible snapshot", () => {
    const rows = [candidate("same", { ...full, goalCompatibility: 0 }), candidate("same"), candidate("other")];
    const forward = strategy.rank(rows);
    expect(forward).toEqual(strategy.rank([...rows].reverse()));
    expect(forward.map(({ candidateId }) => candidateId)).toEqual(["other", "same"]);
    expect(forward.find(({ candidateId }) => candidateId === "same")?.score).toBe(100);
  });

  it("fails closed on conflicting duplicate safety snapshots or mismatched identity", () => {
    const blocked = candidate("same");
    blocked.eligibility.blockedByViewer = true;
    const mismatch = candidate("mismatch");
    mismatch.eligibility.candidateId = "someone-else";
    expect(strategy.rank([candidate("same"), blocked, mismatch])).toEqual([]);
  });

  it("requires real core evidence even when callers choose a zero score threshold", () => {
    const logistics = { ...zero, timingCompatibility: 1, communicationCompatibility: 1, geography: 1, serendipity: 1 };
    expect(strategy.rank([candidate("empty", zero), candidate("coincidence", logistics)], { minimumScore: 0 })).toEqual([]);
    expect(strategy.rank([candidate("unconsented", full, { observedFactors: [] })], { minimumScore: 0 })).toEqual([]);
  });

  it("admits genuine cold-start evidence without claiming high confidence", () => {
    const evidence = buildMatchEvidence({ goals: ["Launch SaaS", "Find mentors"] }, { goals: ["Launch SaaS"] });
    const [ranked] = strategy.rank([candidate("new-member", evidence.signals, evidence)], { minimumScore: 20 });
    expect(ranked).toMatchObject({ candidateId: "new-member", score: 22, confidence: 0.22, evidenceCount: 1 });
  });

  it("reranks equally relevant repeats for topic variety without reducing score truthfulness", () => {
    const rows = [candidate("a", full, { diversityKeys: ["skill:design"] }),
      candidate("b", full, { diversityKeys: ["skill:design"] }),
      candidate("c", full, { diversityKeys: ["skill:python"] })];
    const ranked = strategy.rank(rows);
    expect(ranked.map(({ candidateId }) => candidateId)).toEqual(["a", "c", "b"]);
    expect(ranked.map(({ score }) => score)).toEqual([100, 100, 100]);
    expect(ranked[2]?.diversityPenalty).toBe(3);
    expect(strategy.rank([...rows].reverse())).toEqual(ranked);
  });

  it("never trades a material relevance gap for diversity", () => {
    const rows = [candidate("a", full, { diversityKeys: ["skill:design"] }),
      candidate("b", full, { diversityKeys: ["skill:design"] }),
      candidate("c", { ...full, timingCompatibility: 0 }, { diversityKeys: ["skill:python"] })];
    expect(strategy.rank(rows, { diversityStrength: 1_000 }).map(({ candidateId }) => candidateId))
      .toEqual(["a", "b", "c"]);
    expect(strategy.rank(rows, { diversityStrength: 0 }).every(({ diversityPenalty }) => diversityPenalty === 0)).toBe(true);
  });

  it("handles NaN, infinities, negatives and fractional options with finite bounded output", () => {
    expect(strategy.rank([candidate("safe")], { minimumScore: Number.NaN, limit: Number.NaN })).toHaveLength(1);
    expect(strategy.rank([candidate("safe")], { limit: -5 })).toEqual([]);
    expect(strategy.rank([candidate("a"), candidate("b")], { limit: 1.9 })).toHaveLength(1);
    expect(strategy.rank([candidate("safe")], { minimumScore: Number.POSITIVE_INFINITY })).toHaveLength(1);
    const many = Array.from({ length: 120 }, (_, i) => candidate(`member-${i}`));
    expect(strategy.rank(many, { limit: 1_000 })).toHaveLength(100);
  });

  it("never promotes zero-valued factors as strongest reasons", () => {
    expect(scoreMatch(zero).strongestFactors).toEqual([]);
    expect(scoreMatch({ ...zero, goalCompatibility: 1 }).strongestFactors).toEqual(["goalCompatibility"]);
  });
});

describe("bounded explicit feedback personalization", () => {
  const observation: MatchFeedbackObservation = { signals: { ...zero, complementarySkills: 1 }, outcome: 1 };

  it("does not personalize from one or two observations or malformed feedback", () => {
    expect(deriveFeedbackWeights([observation])).toEqual(MATCH_WEIGHTS);
    expect(deriveFeedbackWeights([observation, observation])).toEqual(MATCH_WEIGHTS);
    expect(deriveFeedbackWeights([{ signals: full, outcome: Number.NaN }, { signals: {}, outcome: 1 }])).toEqual(MATCH_WEIGHTS);
  });

  it("raises useful capability evidence, reverses negative outcomes, and remains normalized", () => {
    const positive = deriveFeedbackWeights(Array(20).fill(observation));
    const negative = deriveFeedbackWeights(Array(20).fill({ ...observation, outcome: -1 }));
    expect(positive.complementarySkills).toBeGreaterThan(MATCH_WEIGHTS.complementarySkills);
    expect(negative.complementarySkills).toBeLessThan(MATCH_WEIGHTS.complementarySkills);
    expect(Object.values(positive).reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(1);
    expect(scoreMatch(full, { weights: positive }).score).toBe(100);
  });

  it("caps changes within 15 percent even for extreme, repeated positive or negative feedback", () => {
    for (const outcome of [-1_000, 1_000]) {
      const weights = deriveFeedbackWeights(Array(1_000).fill({ ...observation, outcome }));
      for (const [factor, weight] of Object.entries(weights)) {
        const base = MATCH_WEIGHTS[factor as keyof typeof MATCH_WEIGHTS];
        expect(weight).toBeGreaterThanOrEqual(base * 0.85);
        expect(weight).toBeLessThanOrEqual(base * 1.15);
      }
    }
  });

  it("cannot bypass safety or fabricate missing factors", () => {
    const blocked = candidate("blocked");
    blocked.eligibility.blockedViewer = true;
    expect(new DeterministicMatchStrategy().rank([blocked], { feedback: Array(100).fill(observation) })).toEqual([]);
    const score = scoreMatch(full, { observedFactors: ["goalCompatibility"], weights: deriveFeedbackWeights(Array(20).fill(observation)) });
    expect(score.strongestFactors).toEqual(["goalCompatibility"]);
    expect(score.score).toBeLessThan(25);
    expect(score.evidenceCount).toBe(1);
  });

  it("guards scorer weights against non-finite or overflowing input", () => {
    const invalid = Object.fromEntries(Object.keys(zero).map((key) => [key, Number.MAX_VALUE])) as MatchSignals;
    expect(scoreMatch(full, { weights: invalid }).score).toBe(100);
    expect(scoreMatch(full, { weights: zero }).score).toBe(100);
    expect(scoreMatch({ ...zero, goalCompatibility: Number.NaN }, { observedFactors: ["goalCompatibility"] }))
      .toMatchObject({ score: 0, confidence: 0, evidenceCount: 0 });
  });
});
