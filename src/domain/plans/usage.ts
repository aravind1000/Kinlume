import type { MeteredFeature } from "./limits";

export const METERED_FEATURES = [
  "DAILY_DISCOVERY", "AI_QUERY", "ADVANCED_SEARCH", "HUMAN_COMPILER", "OPPORTUNITY_FEATURE",
] as const satisfies readonly MeteredFeature[];

/** The same UTC boundaries must drive both enforcement and the billing display. */
export function getUsageWindow(type: MeteredFeature, now = new Date()): { start: Date; end: Date } {
  if (type === "DAILY_DISCOVERY") {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    return { start, end: new Date(start.getTime() + 24 * 60 * 60_000) };
  }
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { start, end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}

export function getReferralAllowance(type: MeteredFeature, rewardedReferrals: number): number {
  return rewardedReferrals * (type === "DAILY_DISCOVERY" ? 5 : type === "AI_QUERY" ? 20 : 0);
}
