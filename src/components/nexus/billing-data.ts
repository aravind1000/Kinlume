import { z } from "zod";

export const billingFeatures = [
  { key: "DAILY_DISCOVERY", label: "Daily discoveries", period: "day", href: "/discover", description: "New people revealed through discovery." },
  { key: "AI_QUERY", label: "AI conversations", period: "month", href: "/agent", description: "Queries to your Kinlume Agent." },
  { key: "ADVANCED_SEARCH", label: "Advanced searches", period: "month", href: "/search", description: "Network-wide searches for people, opportunities, and communities." },
  { key: "HUMAN_COMPILER", label: "Team compilations", period: "month", href: "/compiler", description: "Candidate teams built around an objective." },
  { key: "OPPORTUNITY_FEATURE", label: "Opportunity posts", period: "month", href: "/opportunities", description: "Opportunities you create for the network." },
] as const;
const planCode = z.enum(["FREE", "PRO", "ELITE", "BUSINESS"]);
const feature = z.enum(["DAILY_DISCOVERY", "AI_QUERY", "ADVANCED_SEARCH", "HUMAN_COMPILER", "OPPORTUNITY_FEATURE"]);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const timestamp = z.string().datetime({ offset: true });
const limits = z.object({ DAILY_DISCOVERY: count.nullable(), AI_QUERY: count.nullable(), ADVANCED_SEARCH: count.nullable(), HUMAN_COMPILER: count.nullable(), OPPORTUNITY_FEATURE: count.nullable() });
const bonuses = z.object({ DAILY_DISCOVERY: count, AI_QUERY: count, ADVANCED_SEARCH: count, HUMAN_COMPILER: count, OPPORTUNITY_FEATURE: count });
const price = z.object({ amount: count, currency: z.string().regex(/^[A-Z]{3}$/), interval: z.literal("month") });
const subscription = z.object({
  id: z.string().min(1), provider: z.string().min(1), billingStatus: z.enum(["ACTIVE", "TRIALING", "PAST_DUE", "CANCELLED", "EXPIRED"]),
  currentPeriodStart: timestamp, currentPeriodEnd: timestamp, createdAt: timestamp, cancelAtPeriodEnd: z.boolean(),
  plan: z.object({ code: planCode, name: z.string().min(1) }),
}).refine((row) => Date.parse(row.currentPeriodStart) < Date.parse(row.currentPeriodEnd), "Invalid subscription period");
const billingSchema = z.object({
  provider: z.enum(["mock", "stripe-compatible", "razorpay"]), planCode, generatedAt: timestamp,
  subscriptionCycles: count.positive().nullable().default(null),
  canManage: z.boolean(), canCancel: z.boolean(), limits, baseLimits: limits, referralBonuses: bonuses,
  checkoutStatus: z.enum(["AVAILABLE", "MANAGE_SUBSCRIPTION", "PENDING", "REVIEW_REQUIRED", "RETRY_SAME_PLAN"]),
  checkoutPlanCode: planCode.nullable(),
  managedSubscription: subscription.nullable(), subscriptions: z.array(subscription).max(5),
  plans: z.array(z.object({ code: planCode, name: z.string().min(1), limits, price: price.nullable(), available: z.boolean(), launchStatus: z.enum(["AVAILABLE", "UNAVAILABLE", "COMING_SOON"]) })).min(1).max(4),
  usageRecords: z.array(z.object({ type: feature, quantity: count, windowStart: timestamp, windowEnd: timestamp })).length(5),
}).superRefine((data, context) => {
  const invalid = (message: string) => context.addIssue({ code: "custom", message });
  if (new Set(data.plans.map((row) => row.code)).size !== data.plans.length) invalid("Duplicate plans");
  if (new Set(data.subscriptions.map((row) => row.id)).size !== data.subscriptions.length) invalid("Duplicate subscriptions");
  if (new Set(data.usageRecords.map((row) => row.type)).size !== 5) invalid("Missing usage meters");
  if (data.plans.some((row) => row.available !== (row.launchStatus === "AVAILABLE"))) invalid("Invalid plan availability");
  if (data.provider !== "mock" && data.plans.some((row) => row.available && row.code !== "FREE" && row.price === null)) invalid("Missing purchasable price");
  if (data.provider !== "stripe-compatible" && data.canManage) invalid("Provider has no payment portal");
  if (data.provider === "razorpay" && data.subscriptionCycles === null || data.provider !== "razorpay" && data.subscriptionCycles !== null) invalid("Invalid recurring term");
  if (data.referralBonuses.ADVANCED_SEARCH || data.referralBonuses.HUMAN_COMPILER || data.referralBonuses.OPPORTUNITY_FEATURE) invalid("Unsupported referral allowance");
  if (data.canCancel && (!data.managedSubscription || data.managedSubscription.provider !== data.provider || data.managedSubscription.cancelAtPeriodEnd)) invalid("Invalid cancellation permission");
  if (data.managedSubscription && !["ACTIVE", "TRIALING", "PAST_DUE"].includes(data.managedSubscription.billingStatus)) invalid("Invalid managed subscription");
  if (data.checkoutStatus === "RETRY_SAME_PLAN" && !["PRO", "ELITE", "BUSINESS"].includes(data.checkoutPlanCode ?? "")) invalid("Missing resumable plan");
  for (const row of data.usageRecords) {
    if (Date.parse(row.windowStart) > Date.parse(data.generatedAt) || Date.parse(row.windowEnd) <= Date.parse(data.generatedAt)) invalid("Usage outside current window");
  }
  for (const { key } of billingFeatures) {
    const base = data.baseLimits[key];
    const expected = base === null ? null : base + data.referralBonuses[key];
    if (data.limits[key] !== expected || (expected !== null && !Number.isSafeInteger(expected))) invalid("Allowance mismatch");
  }
});
export type Billing = z.infer<typeof billingSchema>;
export type BillingPlan = Billing["plans"][number];
export type BillingSubscription = z.infer<typeof subscription>;
export type BillingPrice = z.infer<typeof price>;
export function parseBilling(payload: unknown): Billing | null {
  const parsed = billingSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}
// Charge minor units, not payout rules or Intl's display precision:
// https://docs.stripe.com/currencies (ISK and UGX retain two-decimal API amounts).
const zeroDecimalCurrencies = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "VND", "VUV", "XAF", "XOF", "XPF"]);
const threeDecimalCurrencies = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);
export function formatBillingPrice(value: BillingPrice, locale = "en"): string {
  const currency = value.currency.toUpperCase();
  const divisor = zeroDecimalCurrencies.has(currency) ? 1 : threeDecimalCurrencies.has(currency) ? 1000 : 100;
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(value.amount / divisor);
}
export function formatBillingDate(value: string, includeTime = false): string {
  return new Intl.DateTimeFormat("en", { dateStyle: "medium", ...(includeTime ? { timeStyle: "short" as const } : {}), timeZone: "UTC" }).format(new Date(value));
}
export function billingUsage(billing: Billing, key: typeof billingFeatures[number]["key"]) {
  const record = billing.usageRecords.find((item) => item.type === key)!;
  const limit = billing.limits[key];
  return { ...record, limit, base: billing.baseLimits[key], bonus: billing.referralBonuses[key], remaining: limit === null ? null : Math.max(0, limit - record.quantity) };
}
export function billingDestination(value: unknown, provider: Billing["provider"], action: "checkout" | "portal", origin: string): string | null {
  if (typeof value !== "string" || !value || value.trim() !== value || /[\u0000-\u0020\u007f]/.test(value) || value.startsWith("//") || value.includes("\\")) return null;
  try {
    const url = new URL(value, origin);
    if (url.username || url.password || url.hash) return null;
    if (provider === "mock") return action === "checkout" && url.origin === origin && url.pathname === "/billing" && url.searchParams.get("billing") === "success" ? url.href : null;
    if (provider === "razorpay") return action === "checkout" && /^https:\/\/rzp\.io\/(?:i|rzp)\/[A-Za-z0-9]+\/?$/.test(value) ? url.href : null;
    return url.protocol === "https:" && !url.port && url.hostname === (action === "checkout" ? "checkout.stripe.com" : "billing.stripe.com") ? url.href : null;
  } catch { return null; }
}
export function parseBillingAction(payload: unknown, action: "checkout" | "portal" | "cancel", billing: Billing, origin: string) {
  if (action === "cancel") {
    const result = z.object({ subscriptionId: z.string().min(1), cancelAtPeriodEnd: z.literal(true), currentPeriodEnd: timestamp }).safeParse(payload);
    return result.success && result.data.subscriptionId === billing.managedSubscription?.id && result.data.currentPeriodEnd === billing.managedSubscription.currentPeriodEnd ? result.data : null;
  }
  if (action === "portal") {
    const result = z.object({ portalUrl: z.string() }).safeParse(payload);
    const destination = result.success ? billingDestination(result.data.portalUrl, billing.provider, "portal", origin) : null;
    return destination ? { destination } : null;
  }
  const result = z.object({ id: z.string().min(1), provider: z.string(), checkoutUrl: z.string(), expiresAt: count.positive(), status: z.enum(["open", "complete", "expired"]), subscription: z.object({ id: z.string().min(1) }).nullable() }).safeParse(payload);
  if (!result.success || result.data.provider !== billing.provider) return null;
  const destination = billingDestination(result.data.checkoutUrl, billing.provider, "checkout", origin);
  if (!destination || result.data.status === "expired" || (billing.provider === "mock" ? result.data.status !== "complete" || !result.data.subscription : result.data.status !== "open")) return null;
  return { destination, subscriptionId: result.data.subscription?.id };
}
