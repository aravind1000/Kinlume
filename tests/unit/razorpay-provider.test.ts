import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/config/env";
import { getPaymentProvider, type CheckoutRequest } from "@/server/providers/payment";
import { RazorpayPaymentProvider, verifyRazorpayEvent } from "@/server/providers/razorpay-payment";

const now = 1_800_000_000;
const secret = "test-only-webhook-secret";
const input: CheckoutRequest = {
  userId: "user1", email: "member@example.test", planCode: "PRO", customerId: "cust_previous",
  successUrl: "https://nexion.example/billing?billing=success", cancelUrl: "https://nexion.example/billing?billing=cancelled",
  idempotencyKey: "checkout-attempt-1",
};
const key = createHash("sha256").update(input.idempotencyKey).digest("hex");
const subscription = {
  id: "sub_test", entity: "subscription", plan_id: "plan_pro", customer_id: "cust_test", status: "active",
  current_start: now - 100, current_end: now + 86_400, ended_at: null,
  created_at: now - 200, expire_by: now + 3_600, short_url: "https://rzp.io/rzp/Test123",
  quantity: 1, paid_count: 1, notes: { nexusUserId: "user1", nexusCheckoutKey: key },
};
const plan = { id: "plan_pro", entity: "plan", period: "monthly", interval: 1, item: { active: true, amount: 99900, currency: "INR" } };
const invoice = {
  id: "inv_test", subscription_id: "sub_test", customer_id: "cust_test", status: "paid", payment_id: "pay_test",
  amount: 99900, amount_paid: 99900, amount_due: 0, currency: "INR", billing_start: now - 100, billing_end: now + 86_400,
};
const created = { ...subscription, customer_id: null, status: "created", paid_count: 0, current_start: null, current_end: null };
const signature = (payload: string) => createHmac("sha256", secret).update(payload).digest("hex");
const event = (eventName = "subscription.charged", payload: unknown = { subscription: { entity: { id: "sub_test" } } }) => JSON.stringify({ entity: "event", event: eventName, created_at: now, payload });
const collection = (items: unknown[]) => ({ entity: "collection", count: items.length, items });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now * 1000);
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("PAYMENT_PROVIDER", "razorpay");
  vi.stubEnv("PAYMENT_KEY_ID", "rzp_test_unitkey");
  vi.stubEnv("PAYMENT_SECRET", "test-only-api-secret");
  vi.stubEnv("PAYMENT_WEBHOOK_SECRET", secret);
  vi.stubEnv("PAYMENT_PRICE_PRO", "plan_pro");
  vi.stubEnv("PAYMENT_PRICE_ELITE", "plan_elite");
  vi.stubEnv("PAYMENT_PRICE_BUSINESS", "plan_business");
  vi.stubEnv("PAYMENT_SUBSCRIPTION_CYCLES", "120");
  resetEnvForTests();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetEnvForTests(); });

describe("Razorpay signed webhook parsing", () => {
  it("uses HMAC over the raw body and a signed-content identity for replay deduplication", async () => {
    const payload = event();
    const parsed = await getPaymentProvider().handleWebhook(payload, signature(payload));
    expect(parsed).toEqual({
      eventId: `razorpay-${createHash("sha256").update(payload).digest("hex")}`,
      eventCreatedAt: new Date(now * 1000), type: "subscription.charged", subscriptionId: "sub_test",
    });
    expect(await getPaymentProvider().handleWebhook(payload, signature(payload))).toEqual(parsed);
  });

  it.each([null, "", "0".repeat(64), "f".repeat(63), "z".repeat(64)])("rejects invalid webhook signatures %s", (value) => {
    expect(() => verifyRazorpayEvent(event(), value, secret)).toThrow("Invalid payment webhook signature");
  });

  it("rejects payload tampering, malformed JSON, future events and missing subscription IDs", () => {
    const payload = event();
    expect(() => verifyRazorpayEvent(`${payload} `, signature(payload), secret)).toThrow("signature");
    expect(() => verifyRazorpayEvent("invalid", signature("invalid"), secret)).toThrow("payload");
    const future = JSON.stringify({ ...JSON.parse(payload), created_at: now + 301 });
    expect(() => verifyRazorpayEvent(future, signature(future), secret)).toThrow("event");
    const missing = event("subscription.activated", {});
    expect(() => verifyRazorpayEvent(missing, signature(missing), secret)).toThrow("subscription");
  });

  it("accepts old signed retries for durable deduplication and ignores unrelated entities", () => {
    const payload = event("payment.captured", { payment: { entity: { id: "pay_test" } } });
    expect(verifyRazorpayEvent(payload, signature(payload), secret, (now + 86400) * 1000)).not.toHaveProperty("subscriptionId");
  });

  it("extracts invoice subscription IDs without treating invoice IDs as subscriptions", () => {
    const payload = event("invoice.paid", { invoice: { entity: { id: "inv_test", subscription_id: "sub_test" } } });
    expect(verifyRazorpayEvent(payload, signature(payload), secret).subscriptionId).toBe("sub_test");
    const unrelated = event("invoice.paid", { invoice: { entity: { id: "inv_test" } } });
    expect(verifyRazorpayEvent(unrelated, signature(unrelated), secret)).not.toHaveProperty("subscriptionId");
  });
});

describe("Razorpay payment adapter", () => {
  function mockResponses(...values: unknown[]) {
    const fetcher = vi.fn<typeof fetch>();
    for (const value of values) fetcher.mockResolvedValueOnce(Response.json(value));
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  }

  it("retains the configured plan currency when a different display preference is requested", async () => {
    const fetcher = mockResponses(plan);
    await expect(getPaymentProvider().getPrice("PRO", { preferredCurrency: "USD" })).resolves.toEqual({ amount: 99900, currency: "INR", interval: "month" });
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.razorpay.com/v1/plans/plan_pro");
  });

  it("creates a bounded monthly hosted checkout with durable ownership notes and no false idempotency header", async () => {
    const fetcher = mockResponses(plan, created);
    const provider = getPaymentProvider();
    expect(provider).toBeInstanceOf(RazorpayPaymentProvider);
    expect(provider.supportsIdempotentCheckout).toBe(false);
    expect(provider.supportsCustomerPortal).toBe(false);
    await expect(provider.createCheckout(input)).resolves.toEqual({ id: "sub_test", checkoutUrl: created.short_url, expiresAt: now + 3600, status: "open" });
    expect(fetcher.mock.calls[1]?.[0]).toBe("https://api.razorpay.com/v1/subscriptions");
    const request = fetcher.mock.calls[1]?.[1];
    expect(request).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    const headers = new Headers(request?.headers);
    expect(headers.get("authorization")).toBe(`Basic ${Buffer.from("rzp_test_unitkey:test-only-api-secret").toString("base64")}`);
    expect(headers.has("Idempotency-Key")).toBe(false);
    expect(JSON.parse(request?.body as string)).toEqual({
      plan_id: "plan_pro", quantity: 1, total_count: 120, customer_notify: true, expire_by: now + 3600,
      notes: { nexusUserId: "user1", nexusCheckoutKey: key },
    });
  });

  it.each([
    { ...plan, period: "yearly" }, { ...plan, interval: 2 }, { ...plan, id: "plan_wrong" },
    { ...plan, item: { ...plan.item, active: false } }, { ...plan, item: { ...plan.item, amount: 0 } },
  ])("rejects unsupported or mismatched plan before subscription creation %#", async (value) => {
    const fetcher = mockResponses(value);
    await expect(getPaymentProvider().createCheckout(input)).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    "http://rzp.io/rzp/Test123", "https://rzp.io.evil.test/rzp/Test123", "https://user@rzp.io/rzp/Test123",
    "https://rzp.io:444/rzp/Test123", "https://rzp.io/rzp/Test123?redirect=evil", "https://rzp.io/rzp/Test123#evil",
    "https://rzp.io\\evil/rzp/Test123", "https://rzp.io/unknown/Test123", "not-a-url",
  ])("rejects unsafe hosted checkout URL %s", async (shortUrl) => {
    mockResponses(plan, { ...created, short_url: shortUrl });
    await expect(getPaymentProvider().createCheckout(input)).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });

  it.each([
    { ...created, notes: { nexusUserId: "different", nexusCheckoutKey: key } },
    { ...created, notes: { nexusUserId: "user1", nexusCheckoutKey: "0".repeat(64) } },
    { ...created, quantity: 2 }, { ...created, plan_id: "plan_elite" }, { ...created, expire_by: null },
  ])("rejects checkout responses that do not match its reservation %#", async (value) => {
    mockResponses(plan, value);
    await expect(getPaymentProvider().createCheckout(input)).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });

  it("never repeats an ambiguous create after a transport failure", async () => {
    const fetcher = mockResponses(plan);
    fetcher.mockRejectedValueOnce(new Error("timeout with private-provider-response"));
    await expect(getPaymentProvider().createCheckout(input)).rejects.toThrow("Billing is temporarily unavailable");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("returns confirmed current paid-period access, never trusting status alone", async () => {
    mockResponses(subscription, plan, collection([invoice]));
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toEqual({
      externalId: "sub_test", customerId: "cust_test", userId: "user1", planCode: "PRO", status: "ACTIVE",
      currentPeriodStart: new Date((now - 100) * 1000), currentPeriodEnd: new Date((now + 86400) * 1000), cancelAtPeriodEnd: false,
    });
  });

  it("maps a configured Business plan through hosted checkout and verified current-period payment", async () => {
    const businessPlan = { ...plan, id: "plan_business" };
    const businessCreated = { ...created, plan_id: "plan_business" };
    const businessSubscription = { ...subscription, plan_id: "plan_business" };
    const fetcher = mockResponses(businessPlan, businessCreated, businessSubscription, businessPlan, collection([invoice]));
    await expect(getPaymentProvider().createCheckout({ ...input, planCode: "BUSINESS" })).resolves.toMatchObject({ status: "open" });
    expect(JSON.parse(fetcher.mock.calls[1]?.[1]?.body as string).plan_id).toBe("plan_business");
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toMatchObject({ planCode: "BUSINESS", status: "ACTIVE" });
  });

  it.each([
    { ...invoice, status: "issued" }, { ...invoice, amount_paid: 100 }, { ...invoice, amount_due: 100 },
    { ...invoice, payment_id: null }, { ...invoice, subscription_id: "sub_different" },
    { ...invoice, customer_id: "cust_different" }, { ...invoice, currency: "USD" },
    { ...invoice, billing_start: now - 86400 }, { ...invoice, billing_end: now - 1 },
  ])("does not grant paid access for an unrelated, unpaid, or stale invoice %#", async (value) => {
    mockResponses(subscription, plan, collection([value]));
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toMatchObject({ status: "PAST_DUE" });
  });

  it("does not infer payment from paid_count or active status with no invoices", async () => {
    mockResponses(subscription, plan, collection([]));
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toMatchObject({ status: "PAST_DUE" });
  });

  it("checks a later bounded invoice page if necessary", async () => {
    const fetcher = mockResponses(subscription, plan, collection(Array.from({ length: 100 }, () => ({ ...invoice, status: "issued" }))), collection([invoice]));
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toMatchObject({ status: "ACTIVE" });
    expect(fetcher.mock.calls[3]?.[0]).toBe("https://api.razorpay.com/v1/invoices?subscription_id=sub_test&count=100&skip=100");
  });

  it.each(["pending", "halted", "paused", "authenticated"])("does not grant paid access for %s", async (status) => {
    const fetcher = mockResponses({ ...subscription, status });
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toMatchObject({ status: "PAST_DUE" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("preserves verified final paid-period access after cancellation", async () => {
    mockResponses({ ...subscription, status: "cancelled" }, plan, collection([invoice]));
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toMatchObject({ status: "ACTIVE", cancelAtPeriodEnd: true });
  });

  it("does not invent a billing period or customer before authorisation", async () => {
    mockResponses(created);
    await expect(getPaymentProvider().getSubscription("sub_test")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });

  it("rejects mismatched fetched subscription identity", async () => {
    mockResponses({ ...subscription, id: "sub_wrong" });
    await expect(getPaymentProvider().getSubscription("sub_test")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });

  it("schedules cancellation at cycle end only, preserving paid access", async () => {
    const fetcher = mockResponses(subscription, plan, collection([invoice]), subscription);
    await expect(getPaymentProvider().cancelSubscription("sub_test")).resolves.toMatchObject({ status: "ACTIVE", cancelAtPeriodEnd: true });
    expect(fetcher.mock.calls[3]?.[0]).toBe("https://api.razorpay.com/v1/subscriptions/sub_test/cancel");
    expect(JSON.parse(fetcher.mock.calls[3]?.[1]?.body as string)).toEqual({ cancel_at_cycle_end: true });
  });

  it("does not claim cancellation success when the provider response changes ownership", async () => {
    mockResponses(subscription, plan, collection([invoice]), { ...subscription, customer_id: "cust_other" });
    await expect(getPaymentProvider().cancelSubscription("sub_test")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });

  it("never cancels an open checkout as a cleanup side effect", async () => {
    const fetcher = mockResponses(created);
    await expect(getPaymentProvider().expireCheckout("sub_test")).rejects.toThrow("expire or be reviewed");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[1]?.method).toBe("GET");
  });

  it("distinguishes open authentication, paid checkout and provider-confirmed expiry", async () => {
    mockResponses(created, { ...subscription, status: "authenticated" }, subscription, { ...created, status: "expired" });
    const provider = getPaymentProvider();
    await expect(provider.getCheckout("sub_test")).resolves.toMatchObject({ status: "open" });
    await expect(provider.getCheckout("sub_test")).resolves.toMatchObject({ status: "open" });
    await expect(provider.getCheckout("sub_test")).resolves.toMatchObject({ status: "complete", subscriptionId: "sub_test" });
    await expect(provider.getCheckout("sub_test")).resolves.toMatchObject({ status: "expired" });
  });

  it("has no fabricated customer portal or direct-paid-subscription shortcut", async () => {
    await expect(getPaymentProvider().createPortal("cust_test", "https://nexion.example")).rejects.toThrow("does not provide");
    await expect(getPaymentProvider().createSubscription("user1", "PRO")).rejects.toThrow("Complete secure checkout");
  });

  it("honors an already-aborted caller and sanitizes upstream failures", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    await expect(getPaymentProvider().getPrice("PRO", { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json({ error: { description: "test-only-api-secret private-provider-response" } }, { status: 401 }));
    const promise = getPaymentProvider().getPrice("PRO");
    await expect(promise).rejects.toThrow("Billing is temporarily unavailable");
    await expect(promise).rejects.not.toThrow(/test-only-api-secret|private-provider-response/);
  });
});
