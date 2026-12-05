export type ProductPlan = "FREE" | "PRO" | "ELITE" | "BUSINESS";

export type MeteredFeature =
  | "DAILY_DISCOVERY"
  | "AI_QUERY"
  | "ADVANCED_SEARCH"
  | "HUMAN_COMPILER"
  | "OPPORTUNITY_FEATURE";

export type FeatureLimits = Readonly<Record<MeteredFeature, number | null>>;

export const PLAN_LIMITS: Readonly<Record<ProductPlan, FeatureLimits>> = Object.freeze({
  FREE: Object.freeze({
    DAILY_DISCOVERY: 5,
    AI_QUERY: 20,
    ADVANCED_SEARCH: 10,
    HUMAN_COMPILER: 2,
    OPPORTUNITY_FEATURE: 3,
  }),
  PRO: Object.freeze({
    DAILY_DISCOVERY: 20,
    AI_QUERY: 200,
    ADVANCED_SEARCH: 200,
    HUMAN_COMPILER: 20,
    OPPORTUNITY_FEATURE: 20,
  }),
  ELITE: Object.freeze({
    DAILY_DISCOVERY: 50,
    AI_QUERY: 1_000,
    ADVANCED_SEARCH: null,
    HUMAN_COMPILER: 100,
    OPPORTUNITY_FEATURE: 100,
  }),
  BUSINESS: Object.freeze({
    DAILY_DISCOVERY: null,
    AI_QUERY: null,
    ADVANCED_SEARCH: null,
    HUMAN_COMPILER: null,
    OPPORTUNITY_FEATURE: null,
  }),
});

export interface UsageDecision {
  allowed: boolean;
  limit: number | null;
  used: number;
  requested: number;
  remaining: number | null;
}

export function getPlanLimits(plan: ProductPlan): FeatureLimits {
  return PLAN_LIMITS[plan];
}

export function evaluateUsage(
  plan: ProductPlan,
  feature: MeteredFeature,
  used: number,
  requested = 1,
  bonusAllowance = 0,
): UsageDecision {
  const safeUsed = Math.max(0, Math.floor(used));
  const safeRequested = Math.max(0, Math.floor(requested));
  const configuredLimit = PLAN_LIMITS[plan][feature];
  const limit = configuredLimit === null ? null : configuredLimit + Math.max(0, bonusAllowance);

  if (limit === null) {
    return {
      allowed: true,
      limit,
      used: safeUsed,
      requested: safeRequested,
      remaining: null,
    };
  }

  const remaining = Math.max(0, limit - safeUsed);
  return {
    allowed: safeRequested <= remaining,
    limit,
    used: safeUsed,
    requested: safeRequested,
    remaining,
  };
}
