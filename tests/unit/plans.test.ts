import { evaluateUsage, getPlanLimits } from "@/domain/plans";

describe("plan limits", () => {
  it("enforces the free daily discovery boundary", () => {
    expect(evaluateUsage("FREE", "DAILY_DISCOVERY", 4)).toMatchObject({
      allowed: true,
      limit: 5,
      remaining: 1,
    });
    expect(evaluateUsage("FREE", "DAILY_DISCOVERY", 5)).toMatchObject({
      allowed: false,
      remaining: 0,
    });
  });

  it("does not partially allow a request larger than remaining usage", () => {
    expect(evaluateUsage("PRO", "AI_QUERY", 199, 2)).toMatchObject({
      allowed: false,
      limit: 200,
      remaining: 1,
      requested: 2,
    });
  });

  it("supports referral bonus allowances without changing plan constants", () => {
    expect(evaluateUsage("FREE", "DAILY_DISCOVERY", 5, 1, 3)).toMatchObject({
      allowed: true,
      limit: 8,
      remaining: 3,
    });
    expect(getPlanLimits("FREE").DAILY_DISCOVERY).toBe(5);
  });

  it("represents unlimited business features explicitly", () => {
    expect(evaluateUsage("BUSINESS", "HUMAN_COMPILER", 1_000_000, 50)).toEqual({
      allowed: true,
      limit: null,
      used: 1_000_000,
      requested: 50,
      remaining: null,
    });
  });

  it("normalizes negative counters", () => {
    expect(evaluateUsage("FREE", "OPPORTUNITY_FEATURE", -10, -2)).toMatchObject({
      allowed: true,
      used: 0,
      requested: 0,
      remaining: 3,
    });
  });
});
