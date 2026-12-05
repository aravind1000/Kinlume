import {
  buildMatchEvidence,
  availabilityCompatibility,
  directionalCoverage,
  hasMeaningfulMatchEvidence,
  matchingSearchTerms,
  normalizeMatchText,
  scoreMatch,
  textSimilarity,
  type MatchingProfile,
} from "@/domain/matching";

describe("reviewable text evidence", () => {
  it.each([
    ["JS", "JavaScript"], ["Type Script", "TS"], ["React.js", "React"],
    ["Node.js", "NodeJS"], ["C++", "cplusplus"], ["C#", "csharp"],
    [".NET", "dotnet"], ["UI design", "user interface designer"],
    ["Co-founder", "cofounder"], ["Artificial intelligence", "AI"],
  ])("recognizes an explicit alias: %s and %s", (left, right) => {
    expect(textSimilarity(left, right)).toBe(1);
  });

  it.each([
    ["Java", "JavaScript"], ["C++", "C#"], ["C", "C++"], ["SQL", "NoSQL"],
    ["Go", "Google"], ["React", "Reactive"], ["Rust", "Trust"],
  ])("does not invent a skill from a substring: %s and %s", (left, right) => {
    expect(textSimilarity(left, right)).toBe(0);
  });

  it("keeps Unicode evidence and canonicalization deterministic", () => {
    expect(textSimilarity("数据 分析", "数据 分析")).toBe(1);
    expect(normalizeMatchText("  PRODUCT design design  ")).toBe("design product");
    expect(normalizeMatchText("React.js, ＴｙｐｅＳｃｒｉｐｔ")).toBe("react typescript");
    expect(normalizeMatchText(normalizeMatchText("C# / Node.js / UI design")))
      .toBe(normalizeMatchText("C# / Node.js / UI design"));
  });

  it("does not give compatibility to missing text or generic request boilerplate", () => {
    expect(textSimilarity("", "")).toBe(0);
    expect(textSimilarity("I need help please", "Looking for help")).toBe(0);
    expect(directionalCoverage([], ["Design"])).toBe(0);
    expect(directionalCoverage(["Design"], [])).toBe(0);
  });

  it("normalizes duplicates before coverage and requires all requested capabilities", () => {
    expect(directionalCoverage(["JS", "javascript", "JavaScript"], ["JS", "JS"])).toBe(1);
    expect(directionalCoverage(["JavaScript", "C#"], ["JavaScript", "JavaScript"])).toBe(0.5);
    expect(directionalCoverage(["Product design"], ["Design"])).toBeCloseTo(2 / 3);
  });

  it("does not turn explicit negative statements into positive capability evidence", () => {
    expect(textSimilarity("Not JavaScript", "JavaScript")).toBe(0);
    expect(textSimilarity("JavaScript", "I don't offer JavaScript")).toBe(0);
    expect(directionalCoverage(["JavaScript"], ["No JavaScript experience"])).toBe(0);
    expect(directionalCoverage(["JavaScript"], ["I don't offer JavaScript"])).toBe(0);
  });
});

describe("bounded alias-aware catalog recall", () => {
  it("preserves punctuated technologies inside natural-language requirements", () => {
    expect(matchingSearchTerms(["Need C++ developer"])).toContain("C++");
    expect(matchingSearchTerms(["Looking for a C# developer"])).toContain("C#");
    expect(matchingSearchTerms(["Need .NET development"])).toContain(".NET");
    expect(matchingSearchTerms(["C++"])).not.toContain("c");
    expect(matchingSearchTerms(["C++"])).not.toContain("C#");
  });

  it.each([
    ["JavaScript", "JS"], ["JS", "JavaScript"], ["TypeScript", "TS"],
    ["React", "React.js"], ["NodeJS", "Node.js"], ["NextJS", "Next.js"],
    ["UI", "User interface"], ["UX", "User experience"], ["dotnet", ".NET"],
  ])("recalls reviewed reverse alias %s -> %s", (value, expected) => {
    expect(matchingSearchTerms([value]).map((term) => term.toLowerCase())).toContain(expected.toLowerCase());
  });

  it("does not expand Java to JavaScript and keeps standalone C/R searchable", () => {
    expect(matchingSearchTerms(["Java"])).toEqual(["Java"]);
    expect(matchingSearchTerms(["JavaScript"])).not.toContain("Java");
    expect(matchingSearchTerms(["C", "R"])).toEqual(["C", "R"]);
    expect(matchingSearchTerms(["I", "A", "Z"])).toEqual([]);
  });

  it("deduplicates case-insensitively, bounds malformed limits and keeps multiple requirements represented", () => {
    const terms = matchingSearchTerms(["JS", "js", "JavaScript", "C#", "C++"]);
    expect(new Set(terms.map((term) => term.toLowerCase())).size).toBe(terms.length);
    expect(matchingSearchTerms(["JavaScript", "C++"], 2)).toEqual(["JavaScript", "C++"]);
    expect(matchingSearchTerms(["JS"], 0)).toEqual([]);
    expect(matchingSearchTerms(["JS"], -1)).toEqual([]);
    expect(matchingSearchTerms(["JS"], Number.NaN)).toEqual(matchingSearchTerms(["JS"]));
    expect(matchingSearchTerms(["JS", "C++"], 1.9)).toHaveLength(1);
    expect(matchingSearchTerms(Array.from({ length: 200 }, (_, index) => `Capability${index}`), 1_000)).toHaveLength(100);
  });

  it("ignores negated or empty evidence and strips SQL wildcard/control text", () => {
    expect(matchingSearchTerms(["", "  ", "I don't offer JavaScript", "No C# experience"])).toEqual([]);
    expect(matchingSearchTerms(["%_\\\u0000"])).toEqual([]);
    expect(matchingSearchTerms(["Need%JavaScript"]).every((term) => !term.includes("%"))).toBe(true);
    expect(matchingSearchTerms(["x".repeat(5_000)]).every((term) => term.length <= 120)).toBe(true);
  });
});

describe("consented graph evidence", () => {
  it("gives completely empty profiles zero fit, zero confidence and no explanations", () => {
    const evidence = buildMatchEvidence({}, {});
    expect(Object.values(evidence.signals)).toEqual(Array(9).fill(0));
    expect(evidence.observedFactors).toEqual([]);
    expect(evidence.hasCoreEvidence).toBe(false);
    const scored = scoreMatch(evidence.signals, evidence);
    expect(scored).toMatchObject({ score: 0, confidence: 0, evidenceCount: 0, strongestFactors: [] });
  });

  it("supports a real single shared-goal cold start without missing-data bonus", () => {
    const evidence = buildMatchEvidence({ goals: ["Launch a SaaS", "Learn Japanese", "Find design partners"] },
      { goals: ["Launch a SaaS"] });
    expect(evidence.signals.goalCompatibility).toBe(1);
    expect(evidence.sharedGoalCount).toBe(1);
    expect(evidence.hasCoreEvidence).toBe(true);
    expect(scoreMatch(evidence.signals, evidence)).toMatchObject({
      score: 22, confidence: 0.22, evidenceCount: 1, strongestFactors: ["goalCompatibility"],
    });
  });

  it("recognizes one-way help while rewarding balanced reciprocal usefulness more", () => {
    const viewer: MatchingProfile = { needs: ["UI design"], skills: ["JavaScript"] };
    const oneWay = buildMatchEvidence(viewer, { skills: ["User interface design"] });
    const reciprocal = buildMatchEvidence(viewer, { skills: ["UI design"], needs: ["JS"] });
    expect(oneWay.signals.complementarySkills).toBe(1);
    expect(oneWay.signals.reciprocity).toBe(0);
    expect(reciprocal.signals.reciprocity).toBe(1);
    expect(reciprocal.reciprocalFit).toEqual({ viewerReceives: 1, candidateReceives: 1 });
    expect(scoreMatch(reciprocal.signals, reciprocal).score)
      .toBeGreaterThan(scoreMatch(oneWay.signals, oneWay).score);
  });

  it("balances reciprocal benefit and is symmetric when profiles are exchanged", () => {
    const viewer = { needs: ["UI design", "JavaScript"], skills: ["Python"] };
    const candidate = { needs: ["Python"], skills: ["UI design"] };
    const forward = buildMatchEvidence(viewer, candidate);
    const reverse = buildMatchEvidence(candidate, viewer);
    expect(forward.signals.reciprocity).toBeCloseTo(2 / 3);
    expect(forward.signals).toEqual(reverse.signals);
    expect(forward.reciprocalFit).toEqual({ viewerReceives: 0.5, candidateReceives: 1 });
  });

  it("recognizes capability offers as well as declared skills", () => {
    expect(buildMatchEvidence({ needs: ["Mentorship"] }, { offers: ["Mentoring"] })
      .signals.complementarySkills).toBe(1);
  });

  it("distinguishes contradictory evidence from unknown data", () => {
    const evidence = buildMatchEvidence({ goals: ["Learn Japanese"] }, { goals: ["Launch SaaS"] });
    expect(evidence.signals.goalCompatibility).toBe(0);
    expect(evidence.observedFactors).toEqual(["goalCompatibility"]);
    expect(scoreMatch(evidence.signals, evidence)).toMatchObject({ score: 0, confidence: 0.22 });
  });

  it("does not rank location/communication/timing-only coincidence as core fit", () => {
    const profile = { city: "Chennai", country: "India", availability: "Weekends", communicationPreferences: ["TEXT"] };
    const evidence = buildMatchEvidence(profile, profile);
    expect(evidence.signals.geography).toBe(1);
    expect(evidence.hasCoreEvidence).toBe(false);
  });

  it("requires country context for identical city names and handles explicit remote compatibility", () => {
    expect(buildMatchEvidence({ city: "London", country: "UK" }, { city: "London", country: "Canada" })
      .signals.geography).toBe(0);
    expect(buildMatchEvidence({ city: "London" }, { city: "London" }).signals.geography).toBe(0);
    expect(buildMatchEvidence({ remoteOkay: true }, { remoteOkay: true }).signals.geography).toBe(0.8);
    expect(buildMatchEvidence({ remoteOkay: false }, { remoteOkay: true }).signals.geography).toBe(0);
  });

  it("does not mistake contradictory schedules for compatible timing", () => {
    expect(availabilityCompatibility("Weekday evenings", "Weekend evenings")).toBe(0);
    expect(availabilityCompatibility("Monday mornings", "Monday nights")).toBe(0);
    expect(availabilityCompatibility("Available now", "Not available now")).toBe(0);
    expect(availabilityCompatibility("Weekends", "Weekends")).toBe(1);
    expect(buildMatchEvidence({ availability: "Weekday evenings" }, { availability: "Weekend evenings" })
      .signals.timingCompatibility).toBe(0);
  });

  it("only adds topic novelty when there is actual purpose fit", () => {
    const viewer = { goals: ["Launch SaaS"], skills: ["JavaScript"], interests: ["AI"] };
    const novel = buildMatchEvidence(viewer, { goals: ["Launch SaaS"], skills: ["Design"], interests: ["Finance"] });
    const unrelated = buildMatchEvidence(viewer, { goals: ["Learn Japanese"], skills: ["Design"], interests: ["Finance"] });
    expect(novel.signals.serendipity).toBe(1);
    expect(unrelated.signals.serendipity).toBe(0);
    expect(novel.diversityKeys).toEqual([...novel.diversityKeys].sort());
  });

  it("rejects malformed core evidence rather than treating Infinity as proof", () => {
    const { signals } = buildMatchEvidence({}, {});
    expect(hasMeaningfulMatchEvidence({ ...signals, goalCompatibility: Number.POSITIVE_INFINITY })).toBe(false);
    expect(hasMeaningfulMatchEvidence({ ...signals, complementarySkills: Number.NaN })).toBe(false);
  });
});
