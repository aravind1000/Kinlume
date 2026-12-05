import { getReferralAllowance, getUsageWindow, METERED_FEATURES } from "@/domain/plans";

it("uses midnight UTC even when the caller's calendar date has a different timezone", () => {
  const now = new Date("2026-10-01T01:00:00+05:30");
  expect(getUsageWindow("DAILY_DISCOVERY", now)).toEqual({ start: new Date("2026-09-30T00:00:00Z"), end: new Date("2026-10-01T00:00:00Z") });
});

it.each(METERED_FEATURES.filter((type) => type !== "DAILY_DISCOVERY"))("resets %s on the next UTC month including the year boundary", (type) => {
  expect(getUsageWindow(type, new Date("2026-12-31T23:59:59Z"))).toEqual({ start: new Date("2026-12-01T00:00:00Z"), end: new Date("2027-01-01T00:00:00Z") });
});

it("respects leap-year February rather than using a fixed 30-day usage window", () => {
  expect(getUsageWindow("AI_QUERY", new Date("2028-02-29T23:59:59Z"))).toEqual({ start: new Date("2028-02-01T00:00:00Z"), end: new Date("2028-03-01T00:00:00Z") });
});

it("uses the same rewarded-referral multipliers for metering and billing", () => {
  expect(METERED_FEATURES.map((type) => getReferralAllowance(type, 2))).toEqual([10, 40, 0, 0, 0]);
});
