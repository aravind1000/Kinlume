import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getEnv } from "@/lib/config/env";
import { ApiError, badRequest } from "@/lib/http/errors";
import { measureOperation } from "@/lib/observability";
import type { CheckoutRecord, CheckoutRequest, PaidPlan, PaymentEvent, PaymentProvider, PaymentRequestOptions, PlanPrice, PriceRequestOptions, SubscriptionRecord } from "./payment";

const subscriptionId = z.string().regex(/^sub_[A-Za-z0-9]+$/);
const planId = z.string().regex(/^plan_[A-Za-z0-9]+$/);
const timestamp = z.number().int().positive().max(8_640_000_000_000);
const subscriptionSchema = z.object({
  id: subscriptionId, entity: z.literal("subscription"), plan_id: planId,
  customer_id: z.string().regex(/^cust_[A-Za-z0-9]+$/).nullish(),
  status: z.enum(["created", "authenticated", "active", "pending", "halted", "paused", "cancelled", "completed", "expired"]),
  current_start: timestamp.nullish(), current_end: timestamp.nullish(), ended_at: timestamp.nullish(),
  created_at: timestamp, expire_by: timestamp.nullish(), short_url: z.string().nullish(),
  quantity: z.literal(1), paid_count: z.number().int().nonnegative(),
  notes: z.object({ nexusUserId: z.string().min(1).max(128), nexusCheckoutKey: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
});
type RazorpaySubscription = z.infer<typeof subscriptionSchema>;
const invoiceSchema = z.object({
  id: z.string().regex(/^inv_[A-Za-z0-9]+$/), subscription_id: subscriptionId,
  customer_id: z.string(), status: z.string(), payment_id: z.string().nullable(),
  amount: z.number().int().nonnegative(), amount_paid: z.number().int().nonnegative(), amount_due: z.number().int().nonnegative(),
  currency: z.string(), billing_start: timestamp.nullable(), billing_end: timestamp.nullable(),
});

function unavailable(): ApiError {
  return new ApiError(503, "PROVIDER_ERROR", "Billing is temporarily unavailable. Please try again shortly.");
}

function hostedUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw unavailable(); }
  if (value.trim() !== value || /[\\\x00-\x20]/.test(value) || url.protocol !== "https:" || url.hostname !== "rzp.io"
    || url.port || url.username || url.password || url.search || url.hash || !/^\/(?:i|rzp)\/[A-Za-z0-9]+\/?$/.test(url.pathname)) {
    throw unavailable();
  }
  return url.href;
}

/** Validate the exact bytes signed by Razorpay, never a re-serialized payload. */
export function verifyRazorpayEvent(payload: string, signature: string | null, secret: string, now = Date.now()): PaymentEvent {
  if (!secret || !signature || !/^[a-fA-F0-9]{64}$/.test(signature)) throw badRequest("Invalid payment webhook signature");
  const expected = createHmac("sha256", secret).update(payload, "utf8").digest();
  if (!timingSafeEqual(Buffer.from(signature, "hex"), expected)) throw badRequest("Invalid payment webhook signature");
  let json: unknown;
  try { json = JSON.parse(payload) as unknown; } catch { throw badRequest("Invalid payment webhook payload"); }
  const parsed = z.object({
    entity: z.literal("event"), event: z.string().min(1).max(100), created_at: timestamp,
    payload: z.record(z.unknown()),
  }).safeParse(json);
  if (!parsed.success || parsed.data.created_at > Math.floor(now / 1000) + 300) throw badRequest("Invalid payment webhook event");
  const event = parsed.data;
  let resourceId: string | undefined;
  const resource = z.object({ entity: z.record(z.unknown()) });
  if (event.event.startsWith("subscription.")) {
    const subscription = resource.safeParse(event.payload.subscription);
    const id = subscriptionId.safeParse(subscription.success ? subscription.data.entity.id : undefined);
    if (!id.success) throw badRequest("Invalid payment webhook subscription");
    resourceId = id.data;
  } else if (event.event.startsWith("invoice.")) {
    const invoice = resource.safeParse(event.payload.invoice);
    const id = subscriptionId.safeParse(invoice.success ? invoice.data.entity.subscription_id : undefined);
    if (id.success) resourceId = id.data;
  }
  return {
    // The event-id header is not part of the HMAC. Hash the verified body instead
    // so a replay cannot bypass durable deduplication by changing that header.
    eventId: `razorpay-${createHash("sha256").update(payload, "utf8").digest("hex")}`,
    eventCreatedAt: new Date(event.created_at * 1000), type: event.event,
    ...(resourceId ? { subscriptionId: resourceId } : {}),
  };
}

export class RazorpayPaymentProvider implements PaymentProvider {
  readonly name = "razorpay";
  readonly supportsIdempotentCheckout = false;
  readonly supportsCustomerPortal = false;

  private configuredPlan(code: PaidPlan): string {
    const env = getEnv();
    const id = { PRO: env.PAYMENT_PRICE_PRO, ELITE: env.PAYMENT_PRICE_ELITE, BUSINESS: env.PAYMENT_PRICE_BUSINESS }[code];
    if (!id || !planId.safeParse(id).success) throw unavailable();
    return id;
  }

  private async request<T>(path: string, parse: (value: unknown) => T, options?: PaymentRequestOptions, body?: Record<string, unknown>): Promise<T> {
    try {
      return await measureOperation("provider.payment", { provider: this.name }, async () => {
        const env = getEnv();
        if (!env.PAYMENT_KEY_ID || !env.PAYMENT_SECRET) throw unavailable();
        const deadline = AbortSignal.timeout(10_000);
        const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
        signal.throwIfAborted();
        const response = await fetch(`https://api.razorpay.com/v1/${path}`, {
          method: body ? "POST" : "GET", redirect: "error", cache: "no-store", signal,
          headers: {
            Authorization: `Basic ${Buffer.from(`${env.PAYMENT_KEY_ID}:${env.PAYMENT_SECRET}`, "utf8").toString("base64")}`,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw unavailable(); }
        return parse(await response.json() as unknown);
      });
    } catch { throw unavailable(); }
  }

  async getPrice(code: PaidPlan, options?: PriceRequestOptions): Promise<PlanPrice> {
    // Preserve the actual billed currency even when the display preference
    // differs; the configured plan is also authoritative for invoice checks.
    const expected = this.configuredPlan(code);
    return this.request(`plans/${encodeURIComponent(expected)}`, (value) => {
      const plan = z.object({ id: z.literal(expected), entity: z.literal("plan"), period: z.literal("monthly"), interval: z.literal(1),
        item: z.object({ active: z.literal(true), amount: z.number().int().positive(), currency: z.string().regex(/^[A-Z]{3}$/) }),
      }).parse(value);
      return { amount: plan.item.amount, currency: plan.item.currency, interval: "month" };
    }, options);
  }

  private async fetchSubscription(id: string, options?: PaymentRequestOptions): Promise<RazorpaySubscription> {
    if (!subscriptionId.safeParse(id).success) throw badRequest("Invalid payment subscription");
    return this.request(`subscriptions/${encodeURIComponent(id)}`, (value) => {
      const subscription = subscriptionSchema.parse(value);
      if (subscription.id !== id) throw unavailable();
      return subscription;
    }, options);
  }

  private checkout(subscription: RazorpaySubscription): CheckoutRecord {
    const waiting = ["created", "authenticated"].includes(subscription.status);
    const expired = ["expired", "cancelled"].includes(subscription.status) && subscription.paid_count === 0;
    return {
      id: subscription.id,
      checkoutUrl: waiting ? hostedUrl(subscription.short_url ?? "") : "",
      // We always create with expire_by. Do not invent an expiry for legacy subscriptions.
      expiresAt: subscription.expire_by ?? subscription.created_at,
      status: expired ? "expired" : waiting ? "open" : "complete",
      ...(!waiting && !expired ? { subscriptionId: subscription.id } : {}),
    };
  }

  async createCheckout(input: CheckoutRequest, options?: PaymentRequestOptions): Promise<CheckoutRecord> {
    await this.getPrice(input.planCode, options);
    const key = createHash("sha256").update(input.idempotencyKey, "utf8").digest("hex");
    const expectedPlan = this.configuredPlan(input.planCode);
    // Razorpay does not document idempotency for subscription creation. The
    // service must persist its launch fence and never replay an ambiguous POST.
    return this.request("subscriptions", (value) => {
      const subscription = subscriptionSchema.parse(value);
      if (subscription.plan_id !== expectedPlan || subscription.notes.nexusUserId !== input.userId
        || subscription.notes.nexusCheckoutKey !== key || subscription.status !== "created" || !subscription.expire_by) throw unavailable();
      return this.checkout(subscription);
    }, options, {
      plan_id: expectedPlan, quantity: 1, total_count: getEnv().PAYMENT_SUBSCRIPTION_CYCLES,
      customer_notify: true, expire_by: Math.floor(Date.now() / 1000) + 3600,
      notes: { nexusUserId: input.userId, nexusCheckoutKey: key },
    });
  }

  async getCheckout(id: string, options?: PaymentRequestOptions): Promise<CheckoutRecord> {
    return this.checkout(await this.fetchSubscription(id, options));
  }

  async expireCheckout(id: string, options?: PaymentRequestOptions): Promise<void> {
    const subscription = await this.fetchSubscription(id, options);
    if (!["expired", "cancelled", "completed"].includes(subscription.status)) {
      // Immediate cancellation can race a customer authorising a payment. Do
      // not turn checkout cleanup into an unintended subscription cancellation.
      throw badRequest("This checkout must expire or be reviewed before choosing another plan");
    }
  }

  async createSubscription(): Promise<SubscriptionRecord> {
    throw badRequest("Complete secure checkout to start a subscription");
  }

  private async paidForPeriod(subscription: RazorpaySubscription, code: PaidPlan, options?: PaymentRequestOptions): Promise<boolean> {
    if (!subscription.current_start || !subscription.current_end || subscription.paid_count === 0) return false;
    const price = await this.getPrice(code, options);
    // Pagination is bounded to the supported 120-cycle subscription horizon.
    // Match period + customer + subscription, not merely the latest paid invoice.
    for (let skip = 0; skip < 200; skip += 100) {
      const invoices = await this.request(`invoices?subscription_id=${encodeURIComponent(subscription.id)}&count=100&skip=${skip}`,
        (value) => z.object({ entity: z.literal("collection"), items: z.array(invoiceSchema).max(100) }).parse(value).items, options);
      if (invoices.some((invoice) => invoice.subscription_id === subscription.id && invoice.customer_id === subscription.customer_id
        && invoice.status === "paid" && /^pay_[A-Za-z0-9]+$/.test(invoice.payment_id ?? "")
        && invoice.amount >= price.amount && invoice.amount_paid >= invoice.amount && invoice.amount_due === 0
        && invoice.currency === price.currency && invoice.billing_start === subscription.current_start && invoice.billing_end === subscription.current_end)) return true;
      if (invoices.length < 100) break;
    }
    return false;
  }

  private async record(subscription: RazorpaySubscription, options?: PaymentRequestOptions): Promise<SubscriptionRecord> {
    const code = (["PRO", "ELITE", "BUSINESS"] as const).find((candidate) => this.configuredPlan(candidate) === subscription.plan_id);
    if (!code || !subscription.customer_id) throw unavailable();
    const start = subscription.current_start;
    const end = subscription.current_end;
    if (!start || !end || end <= start) throw unavailable();
    const terminal = ["cancelled", "completed", "expired"].includes(subscription.status);
    const potentiallyEntitled = subscription.status === "active" || (terminal && end * 1000 > Date.now());
    const paid = potentiallyEntitled && await this.paidForPeriod(subscription, code, options);
    const status = paid ? "ACTIVE" : subscription.status === "cancelled" ? "CANCELLED" : terminal ? "EXPIRED" : "PAST_DUE";
    return {
      externalId: subscription.id, customerId: subscription.customer_id, userId: subscription.notes.nexusUserId,
      planCode: code, status, currentPeriodStart: new Date(start * 1000), currentPeriodEnd: new Date(end * 1000),
      // Scheduled cancellation is not reliably represented in fetched Razorpay
      // entities. The service preserves successful local cancellation receipts.
      cancelAtPeriodEnd: terminal,
    };
  }

  async getSubscription(id: string, options?: PaymentRequestOptions): Promise<SubscriptionRecord> {
    return this.record(await this.fetchSubscription(id, options), options);
  }

  async cancelSubscription(id: string, options?: PaymentRequestOptions): Promise<SubscriptionRecord> {
    const before = await this.getSubscription(id, options);
    if (before.cancelAtPeriodEnd) return before;
    await this.request(`subscriptions/${encodeURIComponent(id)}/cancel`, (value) => {
      const subscription = subscriptionSchema.parse(value);
      if (subscription.id !== id || subscription.notes.nexusUserId !== before.userId
        || subscription.customer_id !== before.customerId || subscription.plan_id !== this.configuredPlan(before.planCode!)
        || !["active", "pending", "halted", "paused", "cancelled"].includes(subscription.status)) throw unavailable();
      return subscription;
    }, options, { cancel_at_cycle_end: true });
    return { ...before, cancelAtPeriodEnd: true };
  }

  async createPortal(): Promise<{ portalUrl: string }> {
    throw badRequest("Razorpay does not provide a customer billing portal for this integration. Cancel renewal in Kinlume or contact support.");
  }

  async handleWebhook(payload: string, signature: string | null): Promise<PaymentEvent> {
    const secret = getEnv().PAYMENT_WEBHOOK_SECRET;
    if (!secret) throw unavailable();
    return verifyRazorpayEvent(payload, signature, secret);
  }
}
