import { buildMatchEvidence, DeterministicMatchStrategy, matchingSearchTerms, scoreMatch, textSimilarity, type MatchCandidate, type MatchingProfile } from "@/domain/matching";

function rank(left: MatchingProfile, right: MatchingProfile) {
  const evidence = buildMatchEvidence(left, right);
  const candidate: MatchCandidate = { id: "candidate", ...evidence, eligibility: {
    candidateId: "candidate", accountActive: true, discoverable: true, discoveryMode: "VISIBLE",
    blockedByViewer: false, blockedViewer: false, reportedUnsafe: false, privacyAllowsMatching: true, ageSafetyCompatible: true,
  } };
  return { evidence, ranked: new DeterministicMatchStrategy().rank([candidate], { minimumScore: 20 }) };
}

describe("focused meaningful matching recall", () => {
  it("surfaces an expert for one of many needs without claiming full reciprocal coverage", () => {
    const { evidence, ranked } = rank({ needs: ["React", "Python", "Product design", "Kubernetes", "Marketing", "Sales"], skills: ["Writing"] }, { skills: ["K8s"] });
    expect(evidence.signals.complementarySkills).toBe(1);
    expect(evidence.reciprocalFit.viewerReceives).toBeCloseTo(1 / 6);
    expect(evidence.signals.reciprocity).toBe(0);
    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toMatchObject({ score: 22, confidence: 0.22 });
  });
  it("finds a meaningful shared goal across two otherwise different full profiles", () => {
    const { evidence, ranked } = rank({ goals: ["Launch education startup", "Learn Japanese", "Run marathon", "Learn piano"] },
      { goals: ["Raise investment", "Travel Europe", "Launch education start-up", "Write novel"] });
    expect(evidence.signals.goalCompatibility).toBe(1);
    expect(ranked[0]).toMatchObject({ score: 22, confidence: 0.22 });
  });
  it("understands ordinary request wording without inferring a capability", () => {
    const { ranked } = rank({ needs: ["I would like someone who can help me with product design"] }, { offers: ["Product design"] });
    expect(ranked).toHaveLength(1);
    expect(rank({ needs: ["I would like someone who can help me"] }, { skills: ["React"] }).ranked).toEqual([]);
    expect(rank({ needs: ["I need Java"] }, { skills: ["JavaScript"] }).ranked).toEqual([]);
  });
  it.each([["Back-end", "backend"], ["Front end", "frontend"], ["Full-stack", "fullstack"]])("keeps %s recall and scoring aligned", (left, right) => {
    expect(textSimilarity(left, right)).toBe(1);
    expect(matchingSearchTerms([right]).map((term) => term.toLowerCase())).toContain(left.toLowerCase());
  });
  it("still ranks mutual benefit ahead of a one-way exact need match", () => {
    const viewer = { needs: ["React", "Kubernetes"], skills: ["Product design"] };
    const oneWay = buildMatchEvidence(viewer, { skills: ["K8s"] });
    const reciprocal = buildMatchEvidence(viewer, { skills: ["K8s"], needs: ["Product design"] });
    expect(scoreMatch(reciprocal.signals, reciprocal).score).toBeGreaterThan(scoreMatch(oneWay.signals, oneWay).score);
    expect(reciprocal.reciprocalFit).toEqual({ viewerReceives: 0.5, candidateReceives: 1 });
  });
  it("does not fabricate fit for negative, unrelated, empty or logistics-only profiles", () => {
    for (const [left, right] of [
      [{ needs: ["React"] }, { offers: ["I cannot offer React"] }],
      [{ goals: ["Learn Japanese"] }, { goals: ["Build warehouse"] }],
      [{}, {}],
      [{ city: "Chennai", country: "India" }, { city: "Chennai", country: "India" }],
    ] as const) expect(rank(left, right).ranked).toEqual([]);
  });
});
