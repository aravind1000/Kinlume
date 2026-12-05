import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import { ApiError, badRequest } from "@/lib/http/errors";
import { measureOperation } from "@/lib/observability";
import { getRegionalPlanPrice, type PricingCurrency } from "@/domain/plans/pricing";
import { RazorpayPaymentProvider } from "./razorpay-payment";

export type PaidPlan = "PRO" | "ELITE" | "BUSINESS";
export type CheckoutRequest = { userId: string; email: string; planCode: PaidPlan; customerId?: string; successUrl: string; cancelUrl: string; idempotencyKey: string };
export type CheckoutRecord = { id: string; checkoutUrl: string; expiresAt: number; status: "open" | "complete" | "expired"; subscriptionId?: string };
export type SubscriptionRecord = { externalId: string; customerId: string; status: "ACTIVE" | "CANCELLED" | "PAST_DUE" | "TRIALING" | "EXPIRED"; userId?: string; planCode?: PaidPlan; currentPeriodStart?: Date; currentPeriodEnd?: Date; cancelAtPeriodEnd: boolean };
export type PlanPrice = { amount: number; currency: string; interval: "month" };
export type PaymentRequestOptions = Readonly<{ signal?: AbortSignal }>;
export type PriceRequestOptions = PaymentRequestOptions & Readonly<{ preferredCurrency?: PricingCurrency }>;
export type PaymentEvent = { eventId: string; eventCreatedAt: Date; type: string; subscriptionId?: string };

export interface PaymentProvider {
  readonly name: string;
  readonly supportsIdempotentCheckout?: boolean;
  readonly supportsCustomerPortal?: boolean;
  createCheckout(input: CheckoutRequest, options?: PaymentRequestOptions): Promise<CheckoutRecord>;
  getCheckout(id: string, options?: PaymentRequestOptions): Promise<CheckoutRecord>;
  expireCheckout(id: string, options?: PaymentRequestOptions): Promise<void>;
  getPrice(planCode: PaidPlan, options?: PriceRequestOptions): Promise<PlanPrice | null>;
  createSubscription(userId: string, planCode: string, options?: PaymentRequestOptions): Promise<SubscriptionRecord>;
  getSubscription(externalId: string, options?: PaymentRequestOptions): Promise<SubscriptionRecord>;
  cancelSubscription(externalId: string, options?: PaymentRequestOptions): Promise<SubscriptionRecord>;
  createPortal(customerId: string, returnUrl: string, options?: PaymentRequestOptions): Promise<{ portalUrl: string }>;
  handleWebhook(payload: string, signature: string | null): Promise<PaymentEvent>;
}

class MockPaymentProvider implements PaymentProvider {
  readonly name = "mock";
  readonly supportsIdempotentCheckout = true;
  readonly supportsCustomerPortal = false;
  async createCheckout(input: CheckoutRequest): Promise<CheckoutRecord> {
    const url = new URL(input.successUrl);
    url.searchParams.set("mock_checkout", input.planCode.toLowerCase());
    return { id: `mock-checkout-${crypto.randomUUID()}`, checkoutUrl: url.toString(), expiresAt: Math.floor(Date.now() / 1000) + 3600, status: "complete" };
  }
  async getCheckout(): Promise<CheckoutRecord> { throw badRequest("Demo checkout does not require a payment session"); }
  async expireCheckout(): Promise<void> {}
  async getPrice(planCode: PaidPlan, options?: PriceRequestOptions): Promise<PlanPrice> {
    options?.signal?.throwIfAborted();
    return getRegionalPlanPrice(planCode, options?.preferredCurrency);
  }
  async createSubscription(userId: string): Promise<SubscriptionRecord> {
    return { externalId: `mock-sub-${crypto.randomUUID()}`, customerId: `mock-customer-${userId}`, status: "ACTIVE", cancelAtPeriodEnd: false };
  }
  async getSubscription(): Promise<SubscriptionRecord> { throw badRequest("Demo subscriptions are stored in Kinlume"); }
  // The service owns the durable subscription, so cancellation survives restarts.
  async cancelSubscription(externalId: string): Promise<SubscriptionRecord> {
    return { externalId, customerId: "", status: "ACTIVE", cancelAtPeriodEnd: true };
  }
  async createPortal(): Promise<{ portalUrl: string }> { throw badRequest("Demo billing has no invoices or payment methods"); }
  async handleWebhook(): Promise<PaymentEvent> { throw new ApiError(404, "NOT_FOUND", "Payment webhooks are not enabled"); }
}

const stripeId = z.string().regex(/^[a-z]+_[a-zA-Z0-9_]+$/);
const checkoutId = z.string().regex(/^cs_[a-zA-Z0-9_]+$/);
const subscriptionId = z.string().regex(/^sub_[a-zA-Z0-9]+$/);
const providerTimestamp = z.number().int().positive().max(8_640_000_000_000);
const checkoutSchema = z.object({ id: checkoutId, url: z.string().url().nullable(), expires_at: providerTimestamp, status: z.enum(["open", "complete", "expired"]), subscription: subscriptionId.nullish() });
const subscriptionSchema = z.object({
  id: subscriptionId, customer: z.string().regex(/^cus_[a-zA-Z0-9]+$/), status: z.string(), cancel_at_period_end: z.boolean(), metadata: z.record(z.string()).default({}),
  latest_invoice: z.object({ paid: z.boolean(), status: z.string().nullable() }).nullable(),
  current_period_start: providerTimestamp.optional(), current_period_end: providerTimestamp.optional(),
  items: z.object({ data: z.array(z.object({ price: z.object({ id: stripeId }), current_period_start: providerTimestamp.optional(), current_period_end: providerTimestamp.optional() })).length(1) }),
});
const eventSchema = z.object({ id: z.string().regex(/^evt_[a-zA-Z0-9_]+$/), created: providerTimestamp, type: z.string().min(1).max(100), data: z.object({ object: z.record(z.unknown()) }) });
function providerError(): ApiError { return new ApiError(503, "PROVIDER_ERROR", "Billing is temporarily unavailable. Please try again shortly."); }

function stripeHostedUrl(value: string, hostname: "checkout.stripe.com" | "billing.stripe.com"): string {
  const url = new URL(value);
  if (value.trim() !== value || /[\\\x00-\x20]/.test(value) || url.protocol !== "https:" || url.hostname !== hostname
    || url.username || url.password || url.port) throw providerError();
  // Stripe uses opaque query/fragment data in its hosted URLs. Preserve it,
  // but never redirect to another origin, insecure HTTP, or embedded credentials.
  return url.href;
}

function parseCheckout(payload: unknown, expectedId?: string): CheckoutRecord {
  const session = checkoutSchema.parse(payload);
  if (expectedId && session.id !== expectedId) throw providerError();
  if (session.status === "open" && !session.url) throw providerError();
  return { id: session.id, checkoutUrl: session.url ? stripeHostedUrl(session.url, "checkout.stripe.com") : "", expiresAt: session.expires_at,
    status: session.status, ...(session.subscription ? { subscriptionId: session.subscription } : {}) };
}

export function verifyStripeEvent(payload: string, signature: string | null, secret: string, now = Date.now()): PaymentEvent {
  if (!secret || !signature) throw badRequest("Missing payment webhook signature");
  const parts = signature.split(",").map((part) => part.trim().split("=", 2));
  const timestamp = parts.find(([key]) => key === "t")?.[1];
  if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300) throw badRequest("Payment webhook signature has expired");
  const expected = createHmac("sha256", secret).update(`${timestamp}.${payload}`, "utf8").digest();
  const valid = parts.some(([key, value]) => key === "v1" && !!value && /^[a-fA-F0-9]{64}$/.test(value) && timingSafeEqual(Buffer.from(value, "hex"), expected));
  if (!valid) throw badRequest("Invalid payment webhook signature");
  let json: unknown;
  try { json = JSON.parse(payload) as unknown; } catch { throw badRequest("Invalid payment webhook payload"); }
  const result = eventSchema.safeParse(json);
  if (!result.success || result.data.created > Math.floor(now / 1000) + 300) throw badRequest("Invalid payment webhook event");
  const event = result.data;
  const object = event.data.object;
  const invoice = z.object({ subscription: z.string().nullish(), parent: z.object({ subscription_details: z.object({ subscription: z.string().nullish() }).nullish() }).nullish() }).safeParse(object);
  const invoiceSubscription = invoice.success ? invoice.data.subscription ?? invoice.data.parent?.subscription_details?.subscription : undefined;
  const subscriptionId = event.type.startsWith("customer.subscription.") ? object.id : event.type.startsWith("checkout.session.") ? object.subscription : event.type.startsWith("invoice.") ? invoiceSubscription : undefined;
  return {
    eventId: event.id,
    eventCreatedAt: new Date(event.created * 1000),
    type: event.type,
    ...(typeof subscriptionId === "string" && /^sub_[a-zA-Z0-9]+$/.test(subscriptionId) ? { subscriptionId } : {}),
  };
}

export class StripeCompatibleProvider implements PaymentProvider {
  readonly name = "stripe-compatible";
  readonly supportsIdempotentCheckout = true;
  readonly supportsCustomerPortal = true;
  private priceId(planCode: PaidPlan): string {
    const env = getEnv();
    const price = { PRO: env.PAYMENT_PRICE_PRO, ELITE: env.PAYMENT_PRICE_ELITE, BUSINESS: env.PAYMENT_PRICE_BUSINESS }[planCode];
    if (!price) throw providerError();
    return price;
  }
  private async request<T>(
    path: string,
    parse: (payload: unknown) => T,
    data?: Record<string, string>,
    idempotencyKey?: string,
    externalSignal?: AbortSignal,
  ): Promise<T> {
    try {
      return await measureOperation("provider.payment", { provider: "stripe-compatible" }, async () => {
        const secret = getEnv().PAYMENT_SECRET;
        if (!secret) throw providerError();
        const signal = externalSignal ? AbortSignal.any([externalSignal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
        signal.throwIfAborted();
        const response = await fetch(`https://api.stripe.com/v1/${path}`, {
          method: data ? "POST" : "GET",
          redirect: "error",
          cache: "no-store",
          signal,
          headers: { Authorization: `Bearer ${secret}`, "Stripe-Version": "2024-06-20", ...(data ? { "Content-Type": "application/x-www-form-urlencoded" } : {}), ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
          ...(data ? { body: new URLSearchParams(data).toString() } : {}),
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw providerError();
        }
        return parse(await response.json() as unknown);
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === "PROVIDER_ERROR") throw error;
      throw providerError();
    }
  }
  async getPrice(planCode: PaidPlan, options?: PriceRequestOptions): Promise<PlanPrice> {
    // A display preference must never convert or replace the amount charged by
    // the configured provider price. Checkout uses this same immutable price ID.
    const expectedId = this.priceId(planCode);
    return this.request(`prices/${encodeURIComponent(expectedId)}`, (payload) => {
      const price = z.object({ id: z.literal(expectedId), active: z.literal(true), currency: z.string().regex(/^[a-z]{3}$/), unit_amount: z.number().int().positive(), recurring: z.object({ interval: z.literal("month"), interval_count: z.literal(1) }) }).parse(payload);
      return { amount: price.unit_amount, currency: price.currency.toUpperCase(), interval: "month" };
    }, undefined, undefined, options?.signal);
  }
  async createCheckout(input: CheckoutRequest, options?: PaymentRequestOptions): Promise<CheckoutRecord> {
    await this.getPrice(input.planCode, options);
    return this.request("checkout/sessions", (payload) => parseCheckout(payload), {
      mode: "subscription", "line_items[0][price]": this.priceId(input.planCode), "line_items[0][quantity]": "1",
      client_reference_id: input.userId, "subscription_data[metadata][nexusUserId]": input.userId,
      success_url: input.successUrl, cancel_url: input.cancelUrl,
      ...(input.customerId ? { customer: input.customerId } : { customer_email: input.email }),
    }, input.idempotencyKey, options?.signal);
  }
  async getCheckout(id: string, options?: PaymentRequestOptions): Promise<CheckoutRecord> {
    if (!checkoutId.safeParse(id).success) throw badRequest("Invalid payment checkout");
    return this.request(`checkout/sessions/${encodeURIComponent(id)}`, (payload) => parseCheckout(payload, id), undefined, undefined, options?.signal);
  }
  async expireCheckout(id: string, options?: PaymentRequestOptions): Promise<void> {
    if (!checkoutId.safeParse(id).success) throw badRequest("Invalid payment checkout");
    await this.request(`checkout/sessions/${encodeURIComponent(id)}/expire`, (payload) => {
      if (parseCheckout(payload, id).status !== "expired") throw providerError();
    }, {}, undefined, options?.signal);
  }
  async createSubscription(): Promise<SubscriptionRecord> { throw badRequest("Complete secure checkout to start a subscription"); }
  private parseSubscription(payload: unknown, expectedId: string): SubscriptionRecord {
    const subscription = subscriptionSchema.parse(payload);
    if (subscription.id !== expectedId) throw providerError();
    const item = subscription.items.data[0]!;
    const planCode = (["PRO", "ELITE", "BUSINESS"] as const).find((code) => this.priceId(code) === item.price.id);
    if (!planCode) throw new ApiError(503, "PROVIDER_ERROR", "Subscription uses an unrecognized billing price");
    const start = subscription.current_period_start ?? item.current_period_start;
    const end = subscription.current_period_end ?? item.current_period_end;
    if (!start || !end || end <= start) throw providerError();
    // An incomplete first payment may still succeed. Keep it managed until
    // Stripe expires it, so another checkout cannot create a second charge.
    const statuses: Record<string, SubscriptionRecord["status"]> = { active: "ACTIVE", trialing: "TRIALING", past_due: "PAST_DUE", unpaid: "PAST_DUE", paused: "PAST_DUE", canceled: "CANCELLED", incomplete: "PAST_DUE", incomplete_expired: "EXPIRED" };
    // Delayed payment methods can leave Stripe's subscription active even after
    // the first payment fails. Paid invoice state is an independent requirement.
    const status = subscription.status === "active" && !subscription.latest_invoice?.paid ? "PAST_DUE" : statuses[subscription.status] ?? "PAST_DUE";
    return { externalId: subscription.id, customerId: subscription.customer, userId: subscription.metadata.nexusUserId, planCode, status, currentPeriodStart: new Date(start * 1000), currentPeriodEnd: new Date(end * 1000), cancelAtPeriodEnd: subscription.cancel_at_period_end };
  }
  async getSubscription(externalId: string, options?: PaymentRequestOptions): Promise<SubscriptionRecord> {
    if (!subscriptionId.safeParse(externalId).success) throw badRequest("Invalid payment subscription");
    return this.request(`subscriptions/${encodeURIComponent(externalId)}?expand%5B%5D=latest_invoice`, (payload) => this.parseSubscription(payload, externalId), undefined, undefined, options?.signal);
  }
  async cancelSubscription(externalId: string, options?: PaymentRequestOptions): Promise<SubscriptionRecord> {
    if (!subscriptionId.safeParse(externalId).success) throw badRequest("Invalid payment subscription");
    return this.request(`subscriptions/${encodeURIComponent(externalId)}`, (payload) => this.parseSubscription(payload, externalId), { cancel_at_period_end: "true", "expand[]": "latest_invoice" }, undefined, options?.signal);
  }
  async createPortal(customerId: string, returnUrl: string, options?: PaymentRequestOptions): Promise<{ portalUrl: string }> {
    if (!/^cus_[a-zA-Z0-9]+$/.test(customerId)) throw badRequest("Invalid billing customer");
    return this.request("billing_portal/sessions", (payload) => {
      const session = z.object({ url: z.string().url() }).parse(payload);
      return { portalUrl: stripeHostedUrl(session.url, "billing.stripe.com") };
    }, { customer: customerId, return_url: returnUrl }, undefined, options?.signal);
  }
  async handleWebhook(payload: string, signature: string | null): Promise<PaymentEvent> {
    return measureOperation("provider.payment", { provider: "stripe-compatible" }, async () => {
      const secret = getEnv().PAYMENT_WEBHOOK_SECRET;
      if (!secret) throw providerError();
      return verifyStripeEvent(payload, signature, secret);
    });
  }
}

export function getPaymentProvider(): PaymentProvider {
  const provider = getEnv().PAYMENT_PROVIDER;
  if (provider === "razorpay") return new RazorpayPaymentProvider();
  return provider === "stripe-compatible" ? new StripeCompatibleProvider() : new MockPaymentProvider();
}
