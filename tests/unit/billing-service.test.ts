import { Prisma } from "@prisma/client";

const { db, provider } = vi.hoisted(() => ({
  db: {
    $transaction: vi.fn(), $queryRaw: vi.fn(),
    user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    plan: { findUnique: vi.fn(), findMany: vi.fn() },
    referral: { count: vi.fn() },
    subscription: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    billingCheckoutAttempt: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    paymentWebhookReceipt: { create: vi.fn(), findUnique: vi.fn(), count: vi.fn() },
    auditLog: { create: vi.fn() },
  },
  provider: { name: "stripe-compatible", getPrice: vi.fn(), createCheckout: vi.fn(), getCheckout: vi.fn(), expireCheckout: vi.fn(), getSubscription: vi.fn(), createSubscription: vi.fn(), cancelSubscription: vi.fn(), handleWebhook: vi.fn(), createPortal: vi.fn() },
}));

vi.mock("@/lib/db/prisma", () => ({ prisma: db }));
vi.mock("@/lib/config/env", () => ({ getEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://nexion.example", PAYMENT_PROVIDER: "stripe-compatible" }) }));
vi.mock("@/server/providers/payment", () => ({ getPaymentProvider: () => provider }));

import { cancelSubscription, createBillingPortal, createCheckout, getBillingOverview, processPaymentWebhook } from "@/server/services/billing-service";
import { checkoutSchema } from "@/lib/validation/account";

const now = new Date("2026-09-30T10:00:00.000Z");
const attempt = {
  id: "attempt_1", idempotencyKey: "nexion-checkout-v1:attempt_1", userId: "user1", planId: "plan_pro",
  provider: "stripe-compatible", providerCheckoutId: null, providerCustomerId: null, providerSubscriptionId: null,
  status: "RESERVED", expiresAt: null, firstCompletedObservedAt: null, revision: 1n,
};

beforeEach(() => {
  vi.resetAllMocks();
  provider.name = "stripe-compatible";
  db.$transaction.mockImplementation(async (callback: (tx: typeof db) => Promise<unknown>) => callback(db));
  db.$queryRaw.mockResolvedValue([{ id: "user1", now }]);
  db.user.findUnique.mockResolvedValue({ email: "member@example.com", planCode: "FREE", status: "ACTIVE" });
  db.plan.findUnique.mockImplementation(async ({ where }: { where: { code?: string; id?: string } }) => {
    const code = where.code ?? (where.id === "plan_elite" ? "ELITE" : "PRO");
    return { id: code === "FREE" ? "plan_free" : code === "ELITE" ? "plan_elite" : "plan_pro", code, name: code, active: true };
  });
  db.plan.findMany.mockResolvedValue([]);
  db.referral.count.mockResolvedValue(0);
  db.subscription.findFirst.mockResolvedValue(null);
  db.subscription.findMany.mockResolvedValue([]);
  db.subscription.findUnique.mockResolvedValue(null);
  db.billingCheckoutAttempt.findFirst.mockResolvedValue(null);
  db.billingCheckoutAttempt.create.mockResolvedValue(attempt);
  db.billingCheckoutAttempt.findUnique.mockResolvedValue(attempt);
  db.billingCheckoutAttempt.updateMany.mockResolvedValue({ count: 1 });
  db.paymentWebhookReceipt.create.mockResolvedValue({ id: "receipt_1" });
  provider.createCheckout.mockResolvedValue({ id: "cs_owned", checkoutUrl: "https://checkout.stripe.com/owned", expiresAt: 2_000_000_000, status: "open" });
  provider.getCheckout.mockResolvedValue({ id: "cs_owned", checkoutUrl: "https://checkout.stripe.com/owned", expiresAt: 2_000_000_000, status: "open" });
  provider.handleWebhook.mockResolvedValue({ eventId: "evt_owned", eventCreatedAt: now, type: "customer.subscription.updated", subscriptionId: "sub_owned" });
});

it("offers Business in the authenticated overview using its actual provider price", async () => {
  db.user.findUnique.mockResolvedValue({ status: "ACTIVE", planCode: "FREE", subscriptions: [], usageRecords: [] });
  db.plan.findMany.mockResolvedValue((["FREE", "PRO", "ELITE", "BUSINESS"] as const).map((code) => ({ code, name: code, active: true })));
  provider.getPrice.mockResolvedValue({ amount: 1375, currency: "EUR", interval: "month" });

  const overview = await getBillingOverview("user1");

  expect(overview.plans.find((plan) => plan.code === "BUSINESS")).toMatchObject({ available: true, price: { amount: 1375, currency: "EUR", interval: "month" }, launchStatus: "AVAILABLE" });
  expect(provider.getPrice.mock.calls.map(([code]) => code)).toEqual(["PRO", "ELITE", "BUSINESS"]);
});

it("accepts Business checkout and keeps entitlement tied to confirmed provider state", async () => {
  expect(checkoutSchema.safeParse({ planCode: "BUSINESS" }).success).toBe(true);
  await expect(createCheckout("user1", "BUSINESS")).resolves.toMatchObject({ id: "cs_owned" });
  expect(provider.createCheckout).toHaveBeenCalledWith(expect.objectContaining({ planCode: "BUSINESS" }), expect.any(Object));
  expect(db.user.update).not.toHaveBeenCalled();
});

it("can repurchase an expired stored plan after its effective entitlement has returned to Free", async () => {
  db.user.findUnique.mockResolvedValue({ email: "member@example.com", status: "ACTIVE", planCode: "PRO" });
  db.subscription.findFirst.mockImplementation(async ({ where }: { where: { billingStatus?: unknown } }) =>
    where.billingStatus ? null : { id: "expired_owned", providerCustomerId: "cus_owned" },
  );
  db.billingCheckoutAttempt.create.mockResolvedValue({ ...attempt, providerCustomerId: "cus_owned" });

  await expect(createCheckout("user1", "PRO")).resolves.toMatchObject({ id: "cs_owned" });
  expect(provider.createCheckout).toHaveBeenCalledWith(expect.objectContaining({ customerId: "cus_owned", planCode: "PRO" }), expect.any(Object));
});

it("refreshes an existing durable open attempt instead of creating a second checkout", async () => {
  const openAttempt = { ...attempt, status: "OPEN", providerCheckoutId: "cs_owned", expiresAt: new Date("2033-05-18T03:33:20.000Z") };
  db.billingCheckoutAttempt.findFirst.mockResolvedValue(openAttempt);
  db.billingCheckoutAttempt.findUnique.mockResolvedValue(openAttempt);

  await expect(createCheckout("user1", "PRO")).resolves.toMatchObject({ id: "cs_owned" });

  expect(provider.getCheckout).toHaveBeenCalledWith("cs_owned", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(provider.createCheckout).not.toHaveBeenCalled();
});

it("retries an unresolved failed checkout with the same provider idempotency key", async () => {
  const failedAttempt = { ...attempt, status: "FAILED", revision: 3n, lastErrorCode: "PROVIDER_TIMEOUT" };
  db.billingCheckoutAttempt.findFirst.mockResolvedValue(failedAttempt);
  db.billingCheckoutAttempt.findUnique.mockResolvedValue({ ...failedAttempt, status: "RESERVED", revision: 4n });

  await expect(createCheckout("user1", "PRO")).resolves.toMatchObject({ id: "cs_owned" });

  expect(db.billingCheckoutAttempt.create).not.toHaveBeenCalled();
  expect(provider.createCheckout).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: failedAttempt.idempotencyKey }), expect.any(Object));
  expect(db.billingCheckoutAttempt.updateMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ id: failedAttempt.id, revision: 3n }),
    data: expect.objectContaining({ status: "RESERVED", revision: { increment: 1 } }),
  }));
});

it("never grants entitlement from a completed browser checkout response", async () => {
  provider.createCheckout.mockResolvedValue({ id: "cs_owned", checkoutUrl: "", expiresAt: 2_000_000_000, status: "complete", subscriptionId: "sub_owned" });

  await expect(createCheckout("user1", "PRO")).rejects.toThrow("payment is being confirmed");

  expect(db.user.update).not.toHaveBeenCalled();
  expect(db.subscription.create).not.toHaveBeenCalled();
  expect(db.billingCheckoutAttempt.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "COMPLETED" }) }));
});

it("settles the local mock provider through the same revision-aware apply boundary", async () => {
  provider.name = "mock";
  provider.createCheckout.mockResolvedValue({ id: "mock_checkout", checkoutUrl: "https://nexion.example/billing?billing=success", expiresAt: 2_000_000_000, status: "complete" });
  provider.createSubscription.mockResolvedValue({ externalId: "mock_sub", customerId: "mock_customer", status: "ACTIVE", cancelAtPeriodEnd: false });
  const completedAttempt = { ...attempt, provider: "mock", providerCheckoutId: "mock_checkout", status: "COMPLETED", revision: 2n };
  db.billingCheckoutAttempt.findUnique
    .mockResolvedValueOnce({ ...attempt, provider: "mock" })
    .mockResolvedValueOnce(completedAttempt)
    .mockResolvedValueOnce(completedAttempt);
  db.subscription.create.mockResolvedValue({ id: "local_mock_sub" });
  db.subscription.findMany
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: "local_mock_sub", plan: { id: "plan_pro", code: "PRO" } }]);

  await expect(createCheckout("user1", "PRO")).resolves.toMatchObject({ provider: "mock", subscription: { id: "local_mock_sub" } });

  expect(provider.createSubscription).toHaveBeenCalledWith("user1", "PRO", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(db.subscription.updateMany).toHaveBeenCalledWith({
    where: { userId: "user1", provider: "mock", billingStatus: { in: ["ACTIVE", "TRIALING", "PAST_DUE"] } },
    data: { billingStatus: "CANCELLED", cancelAtPeriodEnd: false, reconciliationRevision: { increment: 1 } },
  });
  expect(db.user.update).toHaveBeenCalledWith({ where: { id: "user1" }, data: { planId: "plan_pro", planCode: "PRO" } });
  expect(db.billingCheckoutAttempt.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "RECONCILED", reconciledAt: now }) }));
});

it("does not call a different provider when cancelling an owned subscription", async () => {
  db.subscription.findMany.mockResolvedValue([{ id: "sub_other", provider: "mock", providerSubscriptionId: "mock_sub", reconciliationRevision: 1n, plan: { code: "PRO" } }]);
  await expect(cancelSubscription("user1")).rejects.toMatchObject({ status: 503 });
  expect(provider.cancelSubscription).not.toHaveBeenCalled();
});

it("opens only the signed-in account billing customer with a bounded request", async () => {
  db.subscription.findFirst.mockResolvedValue({ providerCustomerId: "cus_owned" });

  await createBillingPortal("user1");

  expect(db.subscription.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: "user1", provider: "stripe-compatible" }) }));
  expect(provider.createPortal).toHaveBeenCalledWith("cus_owned", "https://nexion.example/billing", expect.objectContaining({ signal: expect.any(AbortSignal) }));
});

it("captures a verified webhook and returns before provider enrichment", async () => {
  await expect(processPaymentWebhook("payload", "signature")).resolves.toEqual({ received: true });
  expect(db.paymentWebhookReceipt.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ providerEventId: "evt_owned", status: "PENDING" }) }));
  expect(provider.getSubscription).not.toHaveBeenCalled();
});

it("acknowledges duplicate provider event IDs without a second enrichment path", async () => {
  db.paymentWebhookReceipt.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "6.19.3" }));
  db.paymentWebhookReceipt.findUnique.mockResolvedValue({
    providerEventCreatedAt: now,
    eventType: "customer.subscription.updated",
    payloadDigest: "239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5",
    signatureDigest: "1a2fc26dc7ea5a2a4748b7cb2b1ef193d96ab2c99f93092f69e63075b28d1278",
    subscriptionExternalId: "sub_owned",
  });
  await expect(processPaymentWebhook("payload", "signature")).resolves.toEqual({ received: true, duplicate: true });
  expect(provider.getSubscription).not.toHaveBeenCalled();
});

it("accepts a verified redelivery when only the delivery signature changed", async () => {
  db.paymentWebhookReceipt.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "6.19.3" }));
  db.paymentWebhookReceipt.findUnique.mockResolvedValue({
    providerEventCreatedAt: now,
    eventType: "customer.subscription.updated",
    payloadDigest: "239f59ed55e737c77147cf55ad0c1b030b6d7ee748a7426952f9b852d5a935e5",
    subscriptionExternalId: "sub_owned",
  });

  await expect(processPaymentWebhook("payload", "rotated-delivery-signature")).resolves.toEqual({ received: true, duplicate: true });
});

it("rejects a provider event ID reused with different immutable content", async () => {
  db.paymentWebhookReceipt.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "6.19.3" }));
  db.paymentWebhookReceipt.findUnique.mockResolvedValue({
    providerEventCreatedAt: now,
    eventType: "customer.subscription.deleted",
    payloadDigest: "0".repeat(64),
    signatureDigest: "1".repeat(64),
    subscriptionExternalId: "sub_other",
  });

  await expect(processPaymentWebhook("payload", "signature")).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  expect(provider.getSubscription).not.toHaveBeenCalled();
});

it("durably ignores signed events that do not address a subscription", async () => {
  provider.handleWebhook.mockResolvedValue({ eventId: "evt_customer", eventCreatedAt: now, type: "customer.updated" });
  await expect(processPaymentWebhook("payload", "signature")).resolves.toEqual({ received: true, ignored: true });
  expect(db.paymentWebhookReceipt.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "IGNORED", processedAt: now }) }));
});
