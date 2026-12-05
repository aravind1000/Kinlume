import type { BillingStatus } from "@prisma/client";

const { db, provider } = vi.hoisted(() => ({
  db: {
    user: { findUnique: vi.fn() }, plan: { findMany: vi.fn() }, referral: { count: vi.fn() },
    subscription: { findMany: vi.fn(), findFirst: vi.fn() }, billingCheckoutAttempt: { findFirst: vi.fn() },
  },
  provider: { name: "mock", getPrice: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));
vi.mock("@/lib/config/env", () => ({ getEnv: () => ({ PAYMENT_PROVIDER: provider.name }) }));
vi.mock("@/server/providers/payment", () => ({ getPaymentProvider: () => provider }));
import { getBillingOverview } from "@/server/services/billing-service";
import { getPlanLimits, getUsageWindow, METERED_FEATURES } from "@/domain/plans";
import { getRegionalPlanPrice, type PricingCurrency } from "@/domain/plans/pricing";

const now = new Date("2026-10-01T08:10:00.000Z");
function subscription(status: BillingStatus = "ACTIVE") {
  return { id: "owned_subscription", provider: "mock", billingStatus: status,
    currentPeriodStart: new Date("2026-09-20T00:00:00Z"), currentPeriodEnd: new Date("2026-10-20T00:00:00Z"),
    createdAt: new Date("2026-09-20T00:00:00Z"), cancelAtPeriodEnd: false,
    plan: { code: "PRO", name: "Pro" }, providerSubscriptionId: "external_secret" };
}
beforeEach(() => {
  vi.resetAllMocks(); vi.useFakeTimers(); vi.setSystemTime(now); provider.name = "mock";
  db.user.findUnique.mockResolvedValue({ status: "ACTIVE", planCode: "FREE", subscriptions: [], usageRecords: [] });
  db.plan.findMany.mockResolvedValue(["FREE", "PRO", "ELITE", "BUSINESS"].map((code) => ({ code, name: code, active: true })));
  db.referral.count.mockResolvedValue(0); db.subscription.findMany.mockResolvedValue([]);
  db.subscription.findFirst.mockResolvedValue(null); db.billingCheckoutAttempt.findFirst.mockResolvedValue(null);
  provider.getPrice.mockImplementation(async (code: "PRO" | "ELITE" | "BUSINESS", options: { preferredCurrency: PricingCurrency }) => getRegionalPlanPrice(code, options.preferredCurrency));
});
afterEach(() => { vi.useRealTimers(); });

it("returns numeric regional catalog prices without changing account billing or usage", async () => {
  const overview = await getBillingOverview("owner", "INR");
  expect(overview.provider).toBe("mock");
  expect(overview.planCode).toBe("FREE");
  for (const code of ["PRO", "ELITE", "BUSINESS"] as const) {
    expect(overview.plans.find((plan) => plan.code === code)?.price).toEqual(getRegionalPlanPrice(code, "INR"));
    expect(provider.getPrice).toHaveBeenCalledWith(code, { signal: expect.any(AbortSignal), preferredCurrency: "INR" });
  }
});

it("defaults price lookup to USD without any region preference", async () => {
  const overview = await getBillingOverview("owner");
  expect(overview.plans.find((plan) => plan.code === "PRO")?.price).toEqual(getRegionalPlanPrice("PRO", "USD"));
});

it("retains live provider price and currency when a different preference is requested", async () => {
  provider.name = "stripe-compatible";
  provider.getPrice.mockResolvedValue({ amount: 1375, currency: "EUR", interval: "month" });
  const overview = await getBillingOverview("owner", "JPY");
  expect(overview.plans.find((plan) => plan.code === "PRO")?.price).toEqual({ amount: 1375, currency: "EUR", interval: "month" });
});

it("returns all five current UTC windows, including zero-use meters, without future-window leakage", async () => {
  db.user.findUnique.mockResolvedValue({ status: "ACTIVE", planCode: "FREE", subscriptions: [], usageRecords: [
    { type: "DAILY_DISCOVERY", quantity: 3, windowStart: getUsageWindow("DAILY_DISCOVERY", now).start },
    { type: "AI_QUERY", quantity: 7, windowStart: getUsageWindow("AI_QUERY", now).start },
    { type: "AI_QUERY", quantity: 999, windowStart: new Date("2026-11-01T00:00:00Z") },
  ] });
  const overview = await getBillingOverview("owner");
  expect(overview.generatedAt).toBe(now.toISOString());
  expect(overview.usageRecords.map(({ type }) => type)).toEqual(METERED_FEATURES);
  expect(overview.usageRecords.map(({ quantity }) => quantity)).toEqual([3, 7, 0, 0, 0]);
  expect(overview.usageRecords[0]).toMatchObject({ windowStart: new Date("2026-10-01T00:00:00Z"), windowEnd: new Date("2026-10-02T00:00:00Z") });
  expect(overview.usageRecords[1]).toMatchObject({ windowStart: new Date("2026-10-01T00:00:00Z"), windowEnd: new Date("2026-11-01T00:00:00Z") });
  expect(db.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "owner" }, select: expect.objectContaining({ usageRecords: expect.objectContaining({ where: { OR: METERED_FEATURES.map((type) => ({ type, windowStart: getUsageWindow(type, now).start })) } }) }) }));
});

it("adds only rewarded discovery and AI allowances to the effective limits", async () => {
  db.referral.count.mockImplementation(async ({ where }: { where: { rewardType: string } }) => where.rewardType === "EXTRA_DISCOVERIES" ? 2 : 3);
  const overview = await getBillingOverview("owner");
  expect(overview.baseLimits).toEqual(getPlanLimits("FREE"));
  expect(overview.referralBonuses).toEqual({ DAILY_DISCOVERY: 10, AI_QUERY: 60, ADVANCED_SEARCH: 0, HUMAN_COMPILER: 0, OPPORTUNITY_FEATURE: 0 });
  expect(overview.limits).toEqual({ ...getPlanLimits("FREE"), DAILY_DISCOVERY: 15, AI_QUERY: 80 });
  expect(db.referral.count).toHaveBeenCalledWith({ where: { inviterId: "owner", status: "REWARDED", rewardType: "EXTRA_DISCOVERIES" } });
});

it("does not turn unlimited grants into capped allowances", async () => {
  db.user.findUnique.mockResolvedValue({ status: "ACTIVE", planCode: "BUSINESS", subscriptions: [], usageRecords: [] });
  db.referral.count.mockResolvedValue(3);
  expect((await getBillingOverview("owner")).limits).toEqual(getPlanLimits("BUSINESS"));
});

it.each(["SUSPENDED", "BANNED", "DELETED"])("does not return overview data for a %s account", async (status) => {
  db.user.findUnique.mockResolvedValue({ status, planCode: "FREE", subscriptions: [], usageRecords: [] });
  await expect(getBillingOverview("owner")).rejects.toMatchObject({ status: 404 });
  expect(provider.getPrice).not.toHaveBeenCalled();
});

it("returns a managed subscription outside the newest five history rows without exposing provider identifiers", async () => {
  db.subscription.findMany.mockResolvedValue([subscription()]);
  const overview = await getBillingOverview("owner");
  expect(overview.subscriptions).toEqual([]); expect(overview.canCancel).toBe(true);
  expect(overview.managedSubscription).toMatchObject({ id: "owned_subscription", plan: { code: "PRO" } });
  expect(JSON.stringify(overview)).not.toContain("external_secret");
  expect(JSON.stringify(overview)).not.toContain("providerSubscriptionId");
  expect(db.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "owner", billingStatus: { in: ["ACTIVE", "TRIALING", "PAST_DUE"] } }, take: 2 }));
});

it.each([
  { item: { ...subscription(), cancelAtPeriodEnd: true }, status: "AVAILABLE" },
  { item: { ...subscription(), providerSubscriptionId: null }, status: "AVAILABLE" },
  { item: { ...subscription(), provider: "unavailable-provider" }, status: "REVIEW_REQUIRED" },
])("does not offer cancellation for a scheduled, unaddressable, or wrong-provider subscription", async ({ item, status }) => {
  db.subscription.findMany.mockResolvedValue([item]);
  const overview = await getBillingOverview("owner");
  expect(overview.canCancel).toBe(false); expect(overview.checkoutStatus).toBe(status);
});

it("requires review for multiple managed subscriptions instead of choosing one to cancel", async () => {
  db.subscription.findMany.mockResolvedValue([subscription(), { ...subscription(), id: "second" }]);
  const overview = await getBillingOverview("owner");
  expect(overview).toMatchObject({ managedSubscription: null, canCancel: false, checkoutStatus: "REVIEW_REQUIRED" });
});

it("offers the portal only when an owned billing customer exists, even beyond the history page", async () => {
  provider.name = "stripe-compatible";
  db.subscription.findFirst.mockImplementation(async ({ where }: { where: { providerCustomerId?: unknown } }) => where.providerCustomerId ? { id: "old_billing_customer_record" } : null);
  expect((await getBillingOverview("owner")).canManage).toBe(true);
  expect(db.subscription.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "owner", provider: "stripe-compatible", providerCustomerId: { not: null } }, select: { id: true } }));
  db.subscription.findFirst.mockResolvedValue(null);
  expect((await getBillingOverview("owner")).canManage).toBe(false);
});

it("directs an existing real subscription to managed billing even while payment is overdue", async () => {
  provider.name = "stripe-compatible";
  db.subscription.findMany.mockResolvedValue([{ ...subscription("PAST_DUE"), provider: "stripe-compatible" }]);
  expect(await getBillingOverview("owner")).toMatchObject({ checkoutStatus: "MANAGE_SUBSCRIPTION", canCancel: true });
});

it.each([
  ["RESERVED", "RETRY_SAME_PLAN"], ["OPEN", "RETRY_SAME_PLAN"], ["FAILED", "RETRY_SAME_PLAN"],
  ["COMPLETED", "PENDING"], ["QUARANTINED", "REVIEW_REQUIRED"],
])("projects durable %s checkout state without exposing provider data", async (status, expected) => {
  db.billingCheckoutAttempt.findFirst.mockResolvedValue({ status, expiresAt: new Date(now.getTime() + 60_000), plan: { code: "PRO" } });
  expect(await getBillingOverview("owner")).toMatchObject({ checkoutStatus: expected, checkoutPlanCode: ["PENDING", "RETRY_SAME_PLAN"].includes(expected) ? "PRO" : null });
});

it("does not require resuming an already expired open checkout", async () => {
  db.billingCheckoutAttempt.findFirst.mockResolvedValue({ status: "OPEN", expiresAt: now, plan: { code: "PRO" } });
  expect(await getBillingOverview("owner")).toMatchObject({ checkoutStatus: "AVAILABLE", checkoutPlanCode: null });
});

it("makes provider price failures unavailable without discarding current usage or inventing a price", async () => {
  provider.getPrice.mockRejectedValue(new Error("provider unavailable"));
  const overview = await getBillingOverview("owner");
  expect(overview.plans.find(({ code }) => code === "PRO")).toMatchObject({ price: null, available: false, launchStatus: "UNAVAILABLE" });
  expect(overview.usageRecords).toHaveLength(5);
});
