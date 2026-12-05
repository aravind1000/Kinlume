import { calculateReputation, toPublicReputation } from "@/domain/reputation";

describe("Kinlume TrustScore", () => {
  it("starts neutral and does not expose categories without enough evidence", () => {
    const result = calculateReputation([]);

    expect(result.trustScore).toBe(50);
    expect(result.categories).toHaveLength(6);
    expect(toPublicReputation(result).categories).toEqual([]);
  });

  it("rewards verified outcomes more than passive activity", () => {
    const collaboration = calculateReputation([
      { category: "ENGINEERING", type: "COMPLETED_COLLABORATION" },
    ]);
    const attendance = calculateReputation([
      { category: "ENGINEERING", type: "EVENT_PARTICIPATION" },
    ]);

    const engineering = (result: ReturnType<typeof calculateReputation>) =>
      result.categories.find(({ category }) => category === "ENGINEERING")?.score;

    expect(engineering(collaboration)).toBeGreaterThan(engineering(attendance) ?? 0);
  });

  it("weights reliability most heavily in the aggregate trust score", () => {
    const reliability = calculateReputation([
      { category: "RELIABILITY", type: "PROJECT_COMPLETION", strength: 2 },
    ]);
    const design = calculateReputation([
      { category: "DESIGN", type: "PROJECT_COMPLETION", strength: 2 },
    ]);

    expect(reliability.trustScore).toBeGreaterThan(design.trustScore);
  });

  it("caps signal strength and category scores to resist gaming", () => {
    const result = calculateReputation(
      Array.from({ length: 100 }, () => ({
        category: "MENTORING" as const,
        type: "POSITIVE_CONNECTION_FEEDBACK" as const,
        strength: 100,
      })),
    );

    expect(result.categories.find(({ category }) => category === "MENTORING")?.score).toBe(100);
    expect(result.trustScore).toBeLessThanOrEqual(100);
  });

  it("applies validated safety signals without exposing raw moderation data", () => {
    const result = calculateReputation([
      { category: "RELIABILITY", type: "RELIABILITY_EVENT" },
      { category: "RELIABILITY", type: "RELIABILITY_EVENT" },
      { category: "RELIABILITY", type: "VALID_REPORT" },
    ]);
    const publicResult = toPublicReputation(result);

    expect(result.categories.find(({ category }) => category === "RELIABILITY")?.score).toBe(48);
    expect(publicResult.categories).toHaveLength(1);
    expect(JSON.stringify(publicResult)).not.toContain("VALID_REPORT");
  });
});
