import { createHmac } from "node:crypto";
import { getPaymentProvider, StripeCompatibleProvider, verifyStripeEvent } from "@/server/providers/payment";
import { resetEnvForTests } from "@/lib/config/env";
import { getRegionalPlanPrice, PRICING_CURRENCIES } from "@/domain/plans/pricing";

const webhookSecret = "whsec_unit_test_secret";
const timestamp = 1_800_000_000;
function signed(payload: string, time = timestamp) { return `t=${time},v1=${createHmac("sha256", webhookSecret).update(`${time}.${payload}`).digest("hex")}`; }
const event = JSON.stringify({ id: "evt_test", created: timestamp, type: "customer.subscription.updated", data: { object: { id: "sub_test" } } });
const subscription = { id: "sub_test", customer: "cus_test", status: "active", cancel_at_period_end: false, latest_invoice: { paid: true, status: "paid" }, current_period_start: timestamp, current_period_end: timestamp + 86400, metadata: { nexusUserId: "user1" }, items: { data: [{ price: { id: "price_pro" } }] } };

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("PAYMENT_PROVIDER", "stripe-compatible");
  vi.stubEnv("PAYMENT_SECRET", "sk_test_unit_test_key");
  vi.stubEnv("PAYMENT_WEBHOOK_SECRET", webhookSecret);
  vi.stubEnv("PAYMENT_PRICE_PRO", "price_pro");
  vi.stubEnv("PAYMENT_PRICE_ELITE", "price_elite");
  vi.stubEnv("PAYMENT_PRICE_BUSINESS", "price_business");
  resetEnvForTests();
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetEnvForTests(); });

describe("Stripe webhook authenticity", () => {
  it("accepts a valid signature and extracts only a subscription identifier", () => {
    expect(verifyStripeEvent(event, signed(event), webhookSecret, timestamp * 1000)).toEqual({ eventId: "evt_test", eventCreatedAt: new Date(timestamp * 1000), type: "customer.subscription.updated", subscriptionId: "sub_test" });
  });
  it("supports multiple signatures during endpoint secret rotation", () => {
    expect(verifyStripeEvent(event, `${signed(event)},v1=${"0".repeat(64)}`, webhookSecret, timestamp * 1000).subscriptionId).toBe("sub_test");
  });
  it.each([null, "t=bad,v1=broken", `t=${timestamp},v1=bad`, `t=${timestamp},v1=${"0".repeat(64)}`])("rejects missing or forged signatures: %s", (signature) => {
    expect(() => verifyStripeEvent(event, signature, webhookSecret, timestamp * 1000)).toThrow();
  });
  it("rejects tampered payloads and replayed or future-dated deliveries", () => {
    expect(() => verifyStripeEvent(event.replace("updated", "deleted"), signed(event), webhookSecret, timestamp * 1000)).toThrow("Invalid payment webhook signature");
    expect(() => verifyStripeEvent(event, signed(event, timestamp - 301), webhookSecret, timestamp * 1000)).toThrow("expired");
    expect(() => verifyStripeEvent(event, signed(event, timestamp + 301), webhookSecret, timestamp * 1000)).toThrow("expired");
  });
  it("does not interpret arbitrary event object IDs as subscriptions", () => {
    const payload = JSON.stringify({ id: "evt_other", created: timestamp, type: "customer.updated", data: { object: { id: "cus_test" } } });
    expect(verifyStripeEvent(payload, signed(payload), webhookSecret, timestamp * 1000)).not.toHaveProperty("subscriptionId");
  });
  it.each([{ subscription: "sub_test" }, { parent: { subscription_details: { subscription: "sub_test" } } }])("handles invoice events across Stripe API versions", (object) => {
    const payload = JSON.stringify({ id: "evt_invoice", created: timestamp, type: "invoice.paid", data: { object: { id: "in_test", ...object } } });
    expect(verifyStripeEvent(payload, signed(payload), webhookSecret, timestamp * 1000).subscriptionId).toBe("sub_test");
  });
});

describe("Stripe payment adapter", () => {
  it("retains the exact configured charge currency despite a different display preference", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ id: "price_pro", active: true, currency: "inr", unit_amount: 99900, recurring: { interval: "month", interval_count: 1 } }));
    vi.stubGlobal("fetch", fetcher);
    await expect(getPaymentProvider().getPrice("PRO", { preferredCurrency: "EUR" })).resolves.toEqual({ amount: 99900, currency: "INR", interval: "month" });
    expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.stripe.com/v1/prices/price_pro");
  });

  it("uses a configured monthly price, account identity and an idempotent hosted checkout", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ id: "price_pro", active: true, currency: "inr", unit_amount: 99900, recurring: { interval: "month", interval_count: 1 } })).mockResolvedValueOnce(Response.json({ id: "cs_test_checkout", url: "https://checkout.stripe.com/c/pay/test", expires_at: timestamp, status: "open" }));
    vi.stubGlobal("fetch", fetcher);
    const result = await getPaymentProvider().createCheckout({ userId: "user1", email: "member@example.com", planCode: "PRO", successUrl: "https://nexus.example/billing?billing=success", cancelUrl: "https://nexus.example/billing?billing=cancelled", idempotencyKey: "checkout-attempt-1" });
    expect(result.checkoutUrl).toBe("https://checkout.stripe.com/c/pay/test");
    const [, request] = fetcher.mock.calls[1]!;
    const body = new URLSearchParams(request.body);
    expect(body.get("mode")).toBe("subscription");
    expect(body.get("line_items[0][price]")).toBe("price_pro");
    expect(body.get("subscription_data[metadata][nexusUserId]")).toBe("user1");
    expect(body.get("success_url")).toBe("https://nexus.example/billing?billing=success");
    expect(request.headers["Idempotency-Key"]).toBe("checkout-attempt-1");
  });
  it("rejects invalid annual prices before creating a checkout", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ id: "price_pro", active: true, currency: "usd", unit_amount: 1000, recurring: { interval: "year", interval_count: 1 } }));
    vi.stubGlobal("fetch", fetcher);
    await expect(new StripeCompatibleProvider().getPrice("PRO")).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("schedules cancellation without deleting the paid subscription immediately", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ...subscription, cancel_at_period_end: true }));
    vi.stubGlobal("fetch", fetcher);
    await expect(getPaymentProvider().cancelSubscription("sub_test")).resolves.toMatchObject({ status: "ACTIVE", cancelAtPeriodEnd: true, planCode: "PRO" });
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: "POST", body: "cancel_at_period_end=true&expand%5B%5D=latest_invoice" });
  });
  it.each([["active", "ACTIVE"], ["trialing", "TRIALING"], ["past_due", "PAST_DUE"], ["unpaid", "PAST_DUE"], ["canceled", "CANCELLED"], ["incomplete", "PAST_DUE"], ["incomplete_expired", "EXPIRED"]])("maps %s to %s", async (status, expected) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...subscription, status })));
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toMatchObject({ status: expected, userId: "user1" });
  });
  it("derives entitlement from the billed price and rejects unknown prices", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...subscription, metadata: { nexusUserId: "user1", planCode: "BUSINESS" } })));
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toMatchObject({ planCode: "PRO" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...subscription, items: { data: [{ price: { id: "price_unknown" } }] } })));
    await expect(getPaymentProvider().getSubscription("sub_test")).rejects.toThrow("unrecognized billing price");
  });
  it.each([null, { paid: false, status: "open" }, { paid: false, status: "void" }])("does not grant active access before an asynchronous payment has actually succeeded", async (latestInvoice) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...subscription, latest_invoice: latestInvoice })));
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toMatchObject({ status: "PAST_DUE" });
  });
  it("allows an explicit trial without requiring a paid invoice", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...subscription, status: "trialing", latest_invoice: null })));
    await expect(getPaymentProvider().getSubscription("sub_test")).resolves.toMatchObject({ status: "TRIALING" });
  });
  it("does not expose provider errors or API credentials to users", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: { message: "secret private details" } }, { status: 401 })));
    await expect(getPaymentProvider().getPrice("PRO")).rejects.toThrow("Billing is temporarily unavailable");
  });
  it("uses the configured Business price for checkout and verified entitlement", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "price_business", active: true, currency: "inr", unit_amount: 499900, recurring: { interval: "month", interval_count: 1 } }))
      .mockResolvedValueOnce(Response.json({ id: "cs_business", url: "https://checkout.stripe.com/c/pay/business", expires_at: timestamp, status: "open" }))
      .mockResolvedValueOnce(Response.json({ ...subscription, items: { data: [{ price: { id: "price_business" } }] } }));
    vi.stubGlobal("fetch", fetcher);
    const provider = new StripeCompatibleProvider();
    await provider.createCheckout({ userId: "user1", email: "member@example.com", planCode: "BUSINESS", successUrl: "https://nexion.example/billing", cancelUrl: "https://nexion.example/billing", idempotencyKey: "business-1" });
    expect(new URLSearchParams(fetcher.mock.calls[1]![1].body).get("line_items[0][price]")).toBe("price_business");
    await expect(provider.getSubscription("sub_test")).resolves.toMatchObject({ planCode: "BUSINESS", status: "ACTIVE" });
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: "error", cache: "no-store" });
  });
  it.each([
    "http://checkout.stripe.com/c/pay/test", "https://user@checkout.stripe.com/c/pay/test",
    "https://checkout.stripe.com:444/c/pay/test", "https://checkout.stripe.com.evil.test/c/pay/test",
    "https://checkout.stripe.com\\evil/c/pay/test", " https://checkout.stripe.com/c/pay/test",
  ])("rejects unsafe refreshed hosted checkout URL %s", async (url) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "cs_test", url, expires_at: timestamp, status: "open" })));
    await expect(new StripeCompatibleProvider().getCheckout("cs_test")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });
  it.each(["http://billing.stripe.com/session/test", "https://user@billing.stripe.com/session/test", "https://billing.stripe.com:444/session/test", "https://billing.stripe.com.evil.test/session/test"])("rejects unsafe customer portal URL %s", async (url) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ url })));
    await expect(new StripeCompatibleProvider().createPortal("cus_test", "https://nexion.example/billing")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });
  it("preserves provider opaque URL fragments on the exact secure hosted origin", async () => {
    const url = "https://checkout.stripe.com/c/pay/test?locale=en#opaque-token";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "cs_test", url, expires_at: timestamp, status: "open" })));
    await expect(new StripeCompatibleProvider().getCheckout("cs_test")).resolves.toMatchObject({ checkoutUrl: url });
  });
  it.each([
    { id: "cs_other", url: "https://checkout.stripe.com/c/pay/test", expires_at: timestamp, status: "open" },
    { id: "cs_test", url: null, expires_at: timestamp, status: "open" },
    { id: "cs_test", url: null, expires_at: -1, status: "expired" },
  ])("rejects checkout identity or lifecycle mismatches %#", async (session) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(session)));
    await expect(new StripeCompatibleProvider().getCheckout("cs_test")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });
  it("recovers an idempotent completed checkout with a nullable URL without granting access", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "price_pro", active: true, currency: "inr", unit_amount: 99900, recurring: { interval: "month", interval_count: 1 } }))
      .mockResolvedValueOnce(Response.json({ id: "cs_test", url: null, expires_at: timestamp, status: "complete", subscription: "sub_test" }));
    vi.stubGlobal("fetch", fetcher);
    await expect(new StripeCompatibleProvider().createCheckout({ userId: "user1", email: "member@example.com", planCode: "PRO", successUrl: "https://nexion.example/billing", cancelUrl: "https://nexion.example/billing", idempotencyKey: "same-attempt" })).resolves.toEqual({ id: "cs_test", checkoutUrl: "", expiresAt: timestamp, status: "complete", subscriptionId: "sub_test" });
  });
  it.each([{ id: "price_other", unit_amount: 1000 }, { id: "price_pro", unit_amount: 0 }])("rejects mismatched or zero-cost paid plan prices %#", async (fields) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...fields, active: true, currency: "usd", recurring: { interval: "month", interval_count: 1 } })));
    await expect(new StripeCompatibleProvider().getPrice("PRO")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });
  it("does not confirm expiry unless the provider confirms the requested checkout is expired", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "cs_test", url: null, expires_at: timestamp, status: "complete", subscription: "sub_test" })));
    await expect(new StripeCompatibleProvider().expireCheckout("cs_test")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });
  it("rejects mismatched fetched or cancelled subscription identity", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ ...subscription, id: "sub_other" })));
    await expect(new StripeCompatibleProvider().getSubscription("sub_test")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
    await expect(new StripeCompatibleProvider().cancelSubscription("sub_test")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });
  it("does not call the provider for malformed identities or an already-aborted caller", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const provider = new StripeCompatibleProvider();
    await expect(provider.getCheckout("../checkout")).rejects.toMatchObject({ status: 400 });
    await expect(provider.expireCheckout("not-a-checkout")).rejects.toMatchObject({ status: 400 });
    await expect(provider.getSubscription("cs_test")).rejects.toMatchObject({ status: 400 });
    await expect(provider.createPortal("sub_test", "https://nexion.example/billing")).rejects.toMatchObject({ status: 400 });
    await expect(provider.getPrice("PRO", { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("demo billing", () => {
  beforeEach(() => { vi.stubEnv("PAYMENT_PROVIDER", "mock"); resetEnvForTests(); });
  it.each(PRICING_CURRENCIES)("returns numeric %s catalog prices without contacting a payment service", async (currency) => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const provider = getPaymentProvider();
    for (const code of ["PRO", "ELITE", "BUSINESS"] as const) {
      await expect(provider.getPrice(code, { preferredCurrency: currency })).resolves.toEqual(getRegionalPlanPrice(code, currency));
    }
    expect(provider.name).toBe("mock");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("defaults mock prices to USD without inventing a location", async () => {
    await expect(getPaymentProvider().getPrice("PRO")).resolves.toEqual(getRegionalPlanPrice("PRO", "USD"));
  });
  it("honors a cancelled mock price request", async () => {
    await expect(getPaymentProvider().getPrice("PRO", { signal: AbortSignal.abort() })).rejects.toThrow();
  });
  it("preserves existing success query parameters", async () => {
    const result = await getPaymentProvider().createCheckout({ userId: "u1", email: "member@example.com", planCode: "PRO", successUrl: "http://localhost:3000/billing?billing=success", cancelUrl: "http://localhost:3000/billing", idempotencyKey: "demo" });
    const url = new URL(result.checkoutUrl);
    expect(url.searchParams.get("billing")).toBe("success");
    expect(url.searchParams.get("mock_checkout")).toBe("pro");
  });
  it("cancels persisted subscriptions after a provider instance restart", async () => {
    const subscription = await getPaymentProvider().createSubscription("u1", "PRO");
    await expect(getPaymentProvider().cancelSubscription(subscription.externalId)).resolves.toMatchObject({ cancelAtPeriodEnd: true });
  });
  it("rejects public webhooks when demo billing is selected", async () => {
    await expect(getPaymentProvider().handleWebhook(event, signed(event))).rejects.toMatchObject({ status: 404 });
  });
});
