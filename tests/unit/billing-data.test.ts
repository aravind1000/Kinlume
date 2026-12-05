import { describe, expect, it } from "vitest";
import { PLAN_LIMITS } from "@/domain/plans/limits";
import { billingDestination, billingFeatures, billingUsage, formatBillingDate, formatBillingPrice, parseBilling, parseBillingAction, type Billing, type BillingSubscription } from "@/components/nexus/billing-data";

const origin = "http://localhost:3100";
function fixture(): Billing {
  return {
    provider: "mock", subscriptionCycles: null, planCode: "FREE", generatedAt: "2050-10-01T12:00:00.000Z", canManage: false, canCancel: false,
    checkoutStatus: "AVAILABLE", checkoutPlanCode: null, managedSubscription: null, subscriptions: [],
    limits: { ...PLAN_LIMITS.FREE }, baseLimits: { ...PLAN_LIMITS.FREE }, referralBonuses: { DAILY_DISCOVERY: 0, AI_QUERY: 0, ADVANCED_SEARCH: 0, HUMAN_COMPILER: 0, OPPORTUNITY_FEATURE: 0 },
    plans: (["FREE", "PRO", "ELITE", "BUSINESS"] as const).map((code) => ({ code, name: code[0] + code.slice(1).toLowerCase(), limits: PLAN_LIMITS[code], available: true, launchStatus: "AVAILABLE", price: null })),
    usageRecords: billingFeatures.map(({ key }) => ({ type: key, quantity: key === "DAILY_DISCOVERY" ? 2 : 0, windowStart: "2050-10-01T00:00:00.000Z", windowEnd: key === "DAILY_DISCOVERY" ? "2050-10-02T00:00:00.000Z" : "2050-11-01T00:00:00.000Z" })),
  };
}
function paidFixture(): Billing {
  const subscription: BillingSubscription = { id: "billing-subscription", provider: "mock", billingStatus: "ACTIVE", createdAt: "2050-10-01T00:00:00.000Z", currentPeriodStart: "2050-10-01T00:00:00.000Z", currentPeriodEnd: "2050-11-01T00:00:00.000Z", cancelAtPeriodEnd: false, plan: { code: "PRO", name: "Pro" } };
  return { ...fixture(), planCode: "PRO", canCancel: true, limits: { ...PLAN_LIMITS.PRO }, baseLimits: { ...PLAN_LIMITS.PRO }, managedSubscription: subscription, subscriptions: [subscription] };
}
function checkout(overrides: Record<string, unknown> = {}) {
  return { id: "checkout-1", provider: "mock", checkoutUrl: `${origin}/billing?billing=success&mock_checkout=pro`, expiresAt: 2_548_248_000, status: "complete", subscription: { id: "billing-subscription" }, ...overrides };
}

describe("billing snapshot boundary", () => {
  it("accepts complete server snapshots without deriving allowances from the client catalog", () => {
    const data = fixture(); data.baseLimits.DAILY_DISCOVERY = 8; data.referralBonuses.DAILY_DISCOVERY = 10; data.limits.DAILY_DISCOVERY = 18;
    expect(parseBilling(data)).toEqual(data); expect(parseBilling(paidFixture())).toEqual(paidFixture());
  });

  const corruptions: [string, (data: Billing) => void][] = [
    ["missing meter", (data) => { data.usageRecords.pop(); }],
    ["duplicate meter", (data) => { data.usageRecords[1] = data.usageRecords[0]!; }],
    ["negative usage", (data) => { data.usageRecords[0]!.quantity = -1; }],
    ["fractional usage", (data) => { data.usageRecords[0]!.quantity = 1.5; }],
    ["unsafe usage integer", (data) => { data.usageRecords[0]!.quantity = Number.MAX_SAFE_INTEGER + 1; }],
    ["future window", (data) => { data.usageRecords[0]!.windowStart = "2050-10-02T00:00:00.000Z"; }],
    ["expired window", (data) => { data.usageRecords[0]!.windowEnd = data.generatedAt; }],
    ["invalid timestamp", (data) => { data.generatedAt = "not a date"; }],
    ["negative limit", (data) => { data.limits.DAILY_DISCOVERY = -1; }],
    ["unexplained bonus", (data) => { data.limits.DAILY_DISCOVERY = 99; }],
    ["mismatched bonus", (data) => { data.referralBonuses.AI_QUERY = 20; }],
    ["unsupported bonus", (data) => { data.referralBonuses.HUMAN_COMPILER = 1; data.limits.HUMAN_COMPILER = data.baseLimits.HUMAN_COMPILER! + 1; }],
    ["duplicate plan", (data) => { data.plans[1] = data.plans[0]!; }],
    ["unavailable marked available", (data) => { data.plans[1]!.launchStatus = "UNAVAILABLE"; }],
    ["live price missing", (data) => { data.provider = "stripe-compatible"; }],
    ["demo portal permission", (data) => { data.canManage = true; }],
    ["cancel without a subscription", (data) => { data.canCancel = true; }],
    ["resumable checkout missing plan", (data) => { data.checkoutStatus = "RETRY_SAME_PLAN"; }],
    ["resumable free checkout", (data) => { data.checkoutStatus = "RETRY_SAME_PLAN"; data.checkoutPlanCode = "FREE"; }],
    ["unexpected finite term", (data) => { data.subscriptionCycles = 120; }],
  ];
  it.each(corruptions)("rejects %s", (_, mutate) => { const data = fixture(); mutate(data); expect(parseBilling(data)).toBeNull(); });
  it.each([null, {}, [], { provider: "mock" }])("rejects incomplete payload %j", (data) => { expect(parseBilling(data)).toBeNull(); });

  it("accepts Business checkout and requires a priced finite Razorpay subscription without portal permissions", () => {
    const data = fixture(); data.checkoutStatus = "RETRY_SAME_PLAN"; data.checkoutPlanCode = "BUSINESS";
    expect(parseBilling(data)).toEqual(data);
    data.provider = "razorpay"; data.subscriptionCycles = 120;
    data.plans = data.plans.map((plan) => ({ ...plan, price: plan.code === "FREE" ? null : { amount: 99900, currency: "INR", interval: "month" } }));
    expect(parseBilling(data)).toEqual(data);
    expect(parseBilling({ ...data, subscriptionCycles: null })).toBeNull();
    expect(parseBilling({ ...data, canManage: true })).toBeNull();
    data.plans[3]!.price = null; expect(parseBilling(data)).toBeNull();
  });

  it("rejects invalid managed-subscription periods, status and cancellation authority", () => {
    const data = paidFixture(); data.managedSubscription!.currentPeriodEnd = data.managedSubscription!.currentPeriodStart; expect(parseBilling(data)).toBeNull();
    const cancelled = paidFixture(); cancelled.managedSubscription!.cancelAtPeriodEnd = true; expect(parseBilling(cancelled)).toBeNull();
    const foreign = paidFixture(); foreign.managedSubscription!.provider = "stripe-compatible"; expect(parseBilling(foreign)).toBeNull();
    const inactive = paidFixture(); inactive.managedSubscription!.billingStatus = "EXPIRED"; expect(parseBilling(inactive)).toBeNull();
    const duplicates = paidFixture(); duplicates.subscriptions.push(duplicates.subscriptions[0]!); expect(parseBilling(duplicates)).toBeNull();
  });

  it("computes bounded remaining amounts and preserves unlimited limits", () => {
    const data = fixture(); expect(billingUsage(data, "DAILY_DISCOVERY")).toMatchObject({ quantity: 2, limit: 5, remaining: 3, base: 5, bonus: 0 });
    data.usageRecords[0]!.quantity = 9; expect(billingUsage(data, "DAILY_DISCOVERY").remaining).toBe(0);
    data.limits.DAILY_DISCOVERY = null; data.baseLimits.DAILY_DISCOVERY = null; expect(billingUsage(data, "DAILY_DISCOVERY").remaining).toBeNull();
  });

  it("formats prices with currency minor units and dates in an explicit UTC timezone", () => {
    expect(formatBillingPrice({ amount: 99900, currency: "INR", interval: "month" })).toContain("999.00");
    expect(formatBillingPrice({ amount: 1200, currency: "JPY", interval: "month" })).toContain("1,200");
    expect(formatBillingPrice({ amount: 1200, currency: "USD", interval: "month" })).toBe("$12.00");
    expect(formatBillingDate("2050-10-01T23:00:00-04:00")).toBe("Oct 2, 2050");
    expect(formatBillingDate("2050-10-01T23:00:00-04:00", true)).toContain("3:00");
  });
});

describe("billing navigation and mutation responses", () => {
  it.each([
    ["BHD", 12_340, 12.34], ["JOD", 12_340, 12.34], ["KWD", 12_340, 12.34],
    ["OMR", 12_340, 12.34], ["TND", 12_340, 12.34], ["UGX", 500, 5], ["ISK", 500, 5],
    ["HUF", 12_345, 123.45], ["TWD", 12_345, 123.45],
  ] as const)("formats %s charge units without using payout or display-unit assumptions", (currency, amount, majorUnits) => {
    expect(formatBillingPrice({ amount, currency, interval: "month" })).toBe(new Intl.NumberFormat("en", { style: "currency", currency }).format(majorUnits));
  });
  it("permits only same-origin successful mock billing returns and matching HTTPS provider hosts", () => {
    expect(billingDestination("/billing?billing=success&mock_checkout=pro", "mock", "checkout", origin)).toBe(`${origin}/billing?billing=success&mock_checkout=pro`);
    expect(billingDestination("https://checkout.stripe.com/c/pay/123", "stripe-compatible", "checkout", origin)).toBe("https://checkout.stripe.com/c/pay/123");
    expect(billingDestination("https://billing.stripe.com/p/session/123", "stripe-compatible", "portal", origin)).toBe("https://billing.stripe.com/p/session/123");
  });

  it.each([
    "javascript:alert(1)", "//checkout.stripe.com/checkout", "https://checkout.stripe.com.attacker.test/pay", "https://attacker.test/billing?billing=success",
    "https://user:secret@checkout.stripe.com/pay", "http://checkout.stripe.com/pay", "https://checkout.stripe.com:444/pay", "https://checkout.stripe.com/pay#fragment", "https://billing.stripe.com/pay", "https://checkout.stripe.com\\@attacker.test/pay",
  ])("blocks unsafe checkout destination %s", (url) => { expect(billingDestination(url, "stripe-compatible", "checkout", origin)).toBeNull(); });
  it.each(["/settings", "/billing", "/billing?billing=cancelled", "http://localhost:3101/billing?billing=success", "//localhost:3100/billing?billing=success", "/billing?billing=success#fragment"])("rejects unrelated mock destination %s", (url) => {
    expect(billingDestination(url, "mock", "checkout", origin)).toBeNull();
  });
  it("rejects mock portal navigation", () => { expect(billingDestination(`${origin}/billing?billing=success`, "mock", "portal", origin)).toBeNull(); });

  it.each(["https://rzp.io/i/z3b1R61A9", "https://rzp.io/rzp/Dqdqx3h", "https://rzp.io/rzp/Dqdqx3h/"])("allows only official hosted Razorpay subscription URLs: %s", (url) => {
    expect(billingDestination(url, "razorpay", "checkout", origin)).toBe(url);
    expect(billingDestination(url, "razorpay", "portal", origin)).toBeNull();
  });
  it.each(["http://rzp.io/i/abc", "https://rzp.io.attacker.test/i/abc", "https://user:secret@rzp.io/i/abc", "https://rzp.io:444/i/abc", "https://rzp.io/i/abc?next=https://evil.test", "https://rzp.io/i/abc#fragment", "//rzp.io/i/abc", "https://rzp.io/anything/abc", "https://rzp.io/i/", "https://checkout.stripe.com/c/pay/123", "https://rzp.io/../i/abc", " https://rzp.io/i/abc", "https://rzp.io/i/ab\nc"])("blocks unsafe Razorpay destinations: %s", (url) => {
    expect(billingDestination(url, "razorpay", "checkout", origin)).toBeNull();
  });

  it("requires a confirmed complete mock checkout and a stored subscription id", () => {
    const data = fixture(); expect(parseBillingAction(checkout(), "checkout", data, origin)).toEqual({ destination: `${origin}/billing?billing=success&mock_checkout=pro`, subscriptionId: "billing-subscription" });
    for (const input of [{}, checkout({ provider: "stripe-compatible" }), checkout({ status: "open" }), checkout({ status: "expired" }), checkout({ subscription: null }), checkout({ expiresAt: -1 })]) expect(parseBillingAction(input, "checkout", data, origin)).toBeNull();
  });
  it("allows only open live checkout sessions and validated live portals", () => {
    const data = fixture(); data.provider = "stripe-compatible";
    const input = checkout({ provider: "stripe-compatible", status: "open", checkoutUrl: "https://checkout.stripe.com/c/pay/123", subscription: null });
    expect(parseBillingAction(input, "checkout", data, origin)).toMatchObject({ destination: "https://checkout.stripe.com/c/pay/123" });
    expect(parseBillingAction({ ...input, status: "complete" }, "checkout", data, origin)).toBeNull();
    expect(parseBillingAction({ portalUrl: "https://billing.stripe.com/p/session/123" }, "portal", data, origin)).toEqual({ destination: "https://billing.stripe.com/p/session/123" });
    expect(parseBillingAction({ portalUrl: "https://attacker.test" }, "portal", data, origin)).toBeNull();
  });
  it("requires cancellation confirmation for exactly the managed subscription and billing period", () => {
    const data = paidFixture(); const result = { subscriptionId: "billing-subscription", cancelAtPeriodEnd: true, currentPeriodEnd: "2050-11-01T00:00:00.000Z" };
    expect(parseBillingAction(result, "cancel", data, origin)).toEqual(result);
    for (const input of [{}, { ...result, subscriptionId: "someone-else" }, { ...result, cancelAtPeriodEnd: false }, { ...result, currentPeriodEnd: "invalid" }, { ...result, currentPeriodEnd: "2050-12-01T00:00:00.000Z" }]) expect(parseBillingAction(input, "cancel", data, origin)).toBeNull();
  });
});
