import { availabilityCompatibility, buildMatchEvidence, deriveFeedbackWeights, directionalCoverage, matchingSearchTerms, MATCH_WEIGHTS, normalizeMatchText, scoreMatch, textSimilarity, type MatchingProfile } from "@/domain/matching";

describe("v3 reviewed semantic evidence", () => {
  it.each([["K8s", "Kubernetes"], ["Postgres", "PostgreSQL"], ["AWS", "Amazon Web Services"], ["GCP", "Google Cloud Platform"]])("recognizes %s without losing reverse catalog recall", (alias, canonical) => {
    expect(textSimilarity(alias, canonical)).toBe(1);
    expect(matchingSearchTerms([canonical]).map((term) => term.toLowerCase())).toContain(alias.toLowerCase());
  });
  it.each(["(not JavaScript)", "Not: JavaScript", "No—JavaScript", "JavaScript? Never!", "I don’t offer JavaScript", "（Ｎｏ JavaScript）"])("does not reward punctuated or Unicode negation: %s", (value) => {
    expect(textSimilarity(value, "JavaScript")).toBe(0);
    expect(directionalCoverage(["JavaScript"], [value])).toBe(0);
    expect(matchingSearchTerms([value])).toEqual([]);
  });
  it.each([["NoSQL", "NoSQL"], ["Node.js", "NodeJS"], ["Notion", "Notion"]])("does not mistake %s for negation", (left, right) => {
    expect(textSimilarity(left, right)).toBe(1);
  });
  it("resists duplicated labels and repeated keyword stuffing", () => {
    const base = buildMatchEvidence({ needs: ["Kubernetes"], skills: ["UX design"] }, { needs: ["UX design"], skills: ["K8s"] });
    const stuffed = buildMatchEvidence({ needs: Array(100).fill("Kubernetes Kubernetes"), skills: Array(100).fill("UX design") }, { needs: Array(100).fill("UX design design"), skills: Array(100).fill("K8s Kubernetes") });
    expect(stuffed.signals).toEqual(base.signals);
    expect(scoreMatch(stuffed.signals, stuffed)).toEqual(scoreMatch(base.signals, base));
    expect(normalizeMatchText("K8s Postgres AWS")).toBe(normalizeMatchText(normalizeMatchText("K8s Postgres AWS")));
  });
});

describe("v3 conservative schedule evidence", () => {
  const sameZone = { leftTimezone: "Asia/Kolkata", rightTimezone: "Asia/Kolkata" };
  it.each([["Weekdays", "Tuesday"], ["Monday–Friday", "Wednesday"], ["Mon to Fri", "Tue"], ["Weekends", "Sunday"], ["Daily", "Saturday"]])("understands overlap between %s and %s", (left, right) => {
    expect(availabilityCompatibility(left, right)).toBe(1);
    expect(availabilityCompatibility(right, left)).toBe(1);
  });
  it.each([["Mon–Fri", "Saturday"], ["Monday 09:00–10:00", "Monday 10:00–11:00"], ["Monday 9am–11am", "Monday 1pm–3pm"], ["Tuesday 9am–11am", "Wednesday 9am–11am"]])("rejects incompatible schedules %s and %s", (left, right) => {
    expect(availabilityCompatibility(left, right, sameZone)).toBe(0);
  });
  it("uses overlap duration rather than shared clock digits", () => {
    expect(availabilityCompatibility("Monday 09:00–11:00", "Monday 10:00–12:00", sameZone)).toBe(0.5);
    expect(availabilityCompatibility("Monday 9am–11am", "Monday 10am–11am", sameZone)).toBe(1);
    expect(availabilityCompatibility("Monday 12pm–1pm", "Monday 12:00–13:00", sameZone)).toBe(1);
  });
  it.each([
    [{ availability: "Monday 09:00–11:00" }, { availability: "Monday 09:00–11:00" }],
    [{ availability: "Monday 9–10", timezone: "UTC" }, { availability: "Monday 10–11", timezone: "UTC" }],
    [{ availability: "Monday mornings", timezone: "Asia/Kolkata" }, { availability: "Monday mornings", timezone: "America/New_York" }],
    [{ availability: "Monday 09:00–11:00", timezone: "Mars/Unknown" }, { availability: "Monday 09:00–11:00", timezone: "Mars/Unknown" }],
    [{ availability: "Monday 23:00–01:00", timezone: "UTC" }, { availability: "Monday 00:00–01:00", timezone: "UTC" }],
    [{ availability: "Monday mornings; Tuesday evenings" }, { availability: "Monday evenings" }],
    [{ availability: "Monday 09:00–10:00; Tuesday 13:00–14:00", timezone: "UTC" }, { availability: "Tuesday 09:00–10:00", timezone: "UTC" }],
  ])("abstains on unknown timezone, overnight rollover, or ambiguous multi-clause scheduling", (left: MatchingProfile, right: MatchingProfile) => {
    const evidence = buildMatchEvidence(left, right);
    expect(evidence.signals.timingCompatibility).toBe(0);
    expect(evidence.observedFactors).not.toContain("timingCompatibility");
  });
  it("keeps a proven schedule contradiction distinct from missing evidence", () => {
    const evidence = buildMatchEvidence({ availability: "Monday" }, { availability: "Tuesday" });
    expect(evidence.observedFactors).toContain("timingCompatibility");
    expect(evidence.signals.timingCompatibility).toBe(0);
    expect(scoreMatch(evidence.signals, evidence).strongestFactors).not.toContain("timingCompatibility");
  });
});

describe("v3 feedback freshness and invariants", () => {
  const signals = { ...buildMatchEvidence({}, {}).signals, complementarySkills: 1 };
  it("discounts old explicit feedback without fabricating any new evidence", () => {
    const weights = (ageDays: number) => deriveFeedbackWeights(Array(10).fill({ signals, outcome: 1, ageDays }));
    const recent = weights(0); const older = weights(180); const old = weights(730);
    expect(recent.complementarySkills).toBeGreaterThan(older.complementarySkills);
    expect(older.complementarySkills).toBeGreaterThan(old.complementarySkills);
    expect(old.complementarySkills).toBeGreaterThan(MATCH_WEIGHTS.complementarySkills);
    expect(weights(731)).toEqual(MATCH_WEIGHTS);
    expect(weights(-1)).toEqual(MATCH_WEIGHTS);
    expect(weights(Number.NaN)).toEqual(MATCH_WEIGHTS);
    expect(scoreMatch(signals, { weights: recent, observedFactors: [] }).score).toBe(0);
  });
  it("keeps signal symmetry, finite bounds, duplication invariance and confidence across varied profiles", () => {
    const vocabulary = ["Kubernetes", "K8s", "Java", "JavaScript", "UX design", "Postgres", "SQL", "C#", "AI"];
    let seed = 117;
    const choose = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return vocabulary[seed % vocabulary.length]!; };
    const profile = (): MatchingProfile => ({ goals: [choose()], needs: [choose(), choose()], skills: [choose(), choose()], interests: [choose()] });
    for (let index = 0; index < 100; index += 1) {
      const left = profile(); const right = profile();
      const evidence = buildMatchEvidence(left, right); const reverse = buildMatchEvidence(right, left);
      expect(evidence.signals).toEqual(reverse.signals);
      for (const value of Object.values(evidence.signals)) { expect(value).toBeGreaterThanOrEqual(0); expect(value).toBeLessThanOrEqual(1); }
      const score = scoreMatch(evidence.signals, evidence);
      expect(score.algorithmVersion).toBe("deterministic-v4");
      expect(score.score).toBeGreaterThanOrEqual(0); expect(score.score).toBeLessThanOrEqual(100);
      expect(score.confidence).toBeGreaterThanOrEqual(0); expect(score.confidence).toBeLessThanOrEqual(1);
      const repeated = { ...right, skills: [...right.skills!, ...right.skills!] };
      expect(buildMatchEvidence(left, repeated).signals).toEqual(evidence.signals);
    }
  });
});
