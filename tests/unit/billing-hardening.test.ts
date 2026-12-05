const { db, provider, transactionState } = vi.hoisted(() => {
  const state = { active: false };
  const paymentProvider = {
    name: "stripe-compatible",
    getPrice: vi.fn(),
    createCheckout: vi.fn(),
    getCheckout: vi.fn(),
    expireCheckout: vi.fn(),
    getSubscription: vi.fn(),
    createSubscription: vi.fn(),
    cancelSubscription: vi.fn(),
    handleWebhook: vi.fn(),
    createPortal: vi.fn(),
  };
  const database = {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    user: { findUnique: vi.fn(), update: vi.fn() },
    plan: { findUnique: vi.fn(), findMany: vi.fn() },
    referral: { count: vi.fn() },
    subscription: {
      findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(),
      create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(),
    },
    billingCheckoutAttempt: {
      create: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(),
    },
    paymentWebhookReceipt: { create: vi.fn(), findUnique: vi.fn() },
    auditLog: { create: vi.fn() },
  };
  return { db: database, provider: paymentProvider, transactionState: state };
});

vi.mock("@/lib/db/prisma", () => ({ prisma: db }));
vi.mock("@/lib/config/env", () => ({
  getEnv: () => ({ NEXT_PUBLIC_APP_URL: "https://nexion.example", PAYMENT_PROVIDER: "stripe-compatible" }),
}));
vi.mock("@/server/providers/payment", () => ({ getPaymentProvider: () => provider }));

import { applyProviderSubscriptionObservation, cancelSubscription, createCheckout, processPaymentWebhook } from "@/server/services/billing-service";

const subscriptionObservation = {
  externalId: "sub_owned",
  customerId: "cus_owned",
  userId: "user1",
  planCode: "PRO",
  status: "ACTIVE",
  currentPeriodStart: new Date("2026-09-01T00:00:00.000Z"),
  currentPeriodEnd: new Date("2026-10-01T00:00:00.000Z"),
  cancelAtPeriodEnd: true,
} as const;

beforeEach(() => {
  vi.resetAllMocks();
  transactionState.active = false;
  provider.name = "stripe-compatible";
  db.$transaction.mockImplementation(async (callback: (tx: typeof db) => Promise<unknown>) => {
    transactionState.active = true;
    try { return await callback(db); }
    finally { transactionState.active = false; }
  });
  db.$queryRaw.mockResolvedValue([{ id: "user1", now: new Date("2026-09-30T10:00:00.000Z") }]);
  db.user.findUnique.mockResolvedValue({ email: "member@example.com", planCode: "FREE", status: "ACTIVE" });
  db.plan.findUnique.mockImplementation(async ({ where }: { where: { code?: string; id?: string } }) => {
    const code = where.code ?? "PRO";
    return { id: code === "FREE" ? "plan_free" : "plan_pro", code, active: true };
  });
  db.subscription.findFirst.mockResolvedValue(null);
  db.subscription.findMany.mockResolvedValue([]);
  db.subscription.findUnique.mockResolvedValue(null);
  db.billingCheckoutAttempt.findFirst.mockResolvedValue(null);
  db.billingCheckoutAttempt.create.mockResolvedValue({
    id: "attempt_1", userId: "user1", planId: "plan_pro", provider: "stripe-compatible",
    idempotencyKey: "checkout_key", revision: 1n, status: "RESERVED",
  });
  db.billingCheckoutAttempt.findUnique.mockResolvedValue({
    id: "attempt_1", userId: "user1", planId: "plan_pro", provider: "stripe-compatible",
    providerCheckoutId: null, providerSubscriptionId: null, firstCompletedObservedAt: null,
    idempotencyKey: "checkout_key", revision: 1n, status: "RESERVED",
  });
  db.billingCheckoutAttempt.updateMany.mockResolvedValue({ count: 1 });
  provider.createCheckout.mockImplementation(async () => {
    if (transactionState.active) throw new Error("provider invoked inside transaction");
    return { id: "cs_owned", checkoutUrl: "https://checkout.stripe.com/owned", status: "open", expiresAt: 2_000_000_000 };
  });
  provider.cancelSubscription.mockImplementation(async () => {
    if (transactionState.active) throw new Error("provider invoked inside transaction");
    return subscriptionObservation;
  });
  provider.handleWebhook.mockResolvedValue({
    eventId: "evt_owned", eventCreatedAt: new Date("2026-09-30T09:59:00.000Z"),
    type: "customer.subscription.updated", subscriptionId: "sub_owned",
  });
  db.paymentWebhookReceipt.create.mockResolvedValue({ id: "receipt_1" });
});

describe("billing reserve/fetch/apply boundaries", () => {
  it("creates a durable checkout reservation before invoking the provider outside the transaction", async () => {
    await expect(createCheckout("user1", "PRO")).resolves.toMatchObject({ id: "cs_owned", subscription: null });

    expect(provider.createCheckout).toHaveBeenCalledTimes(1);
    expect(db.billingCheckoutAttempt.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: "user1", planId: "plan_pro", status: "RESERVED" }),
    }));
    expect(db.billingCheckoutAttempt.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "attempt_1", revision: 1n }),
      data: expect.objectContaining({ providerCheckoutId: "cs_owned", status: "OPEN", revision: { increment: 1 } }),
    }));
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("invokes cancellation outside the transaction and applies only the reserved subscription revision", async () => {
    db.subscription.findFirst.mockResolvedValue({
      id: "local_sub", userId: "user1", planId: "plan_pro", provider: "stripe-compatible",
      providerCustomerId: "cus_owned", providerSubscriptionId: "sub_owned", billingStatus: "ACTIVE",
      currentPeriodStart: subscriptionObservation.currentPeriodStart,
      currentPeriodEnd: subscriptionObservation.currentPeriodEnd,
      cancelAtPeriodEnd: false, reconciliationRevision: 7n,
      plan: { code: "PRO" },
    });
    db.subscription.updateMany.mockResolvedValue({ count: 1 });
    const local = {
      id: "local_sub", userId: "user1", planId: "plan_pro", provider: "stripe-compatible",
      providerCustomerId: "cus_owned", providerSubscriptionId: "sub_owned", billingStatus: "ACTIVE",
      currentPeriodStart: subscriptionObservation.currentPeriodStart,
      currentPeriodEnd: subscriptionObservation.currentPeriodEnd,
      cancelAtPeriodEnd: false, reconciliationRevision: 7n,
      lastObservedProviderEventAt: null, lastObservedProviderEventId: null,
      plan: { id: "plan_pro", code: "PRO" },
    };
    db.subscription.findUnique.mockResolvedValue(local);
    db.subscription.findMany
      .mockResolvedValueOnce([local])
      .mockResolvedValueOnce([{ userId: "user1" }])
      .mockResolvedValueOnce([{ id: "local_sub", plan: { id: "plan_pro", code: "PRO" } }]);

    await expect(cancelSubscription("user1")).resolves.toMatchObject({ subscriptionId: "local_sub", cancelAtPeriodEnd: true });

    expect(provider.cancelSubscription).toHaveBeenCalledWith("sub_owned", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(db.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "local_sub", reconciliationRevision: 7n }),
    }));
  });
});

describe("signed webhook durable capture", () => {
  it("returns after idempotently persisting the verified receipt without provider enrichment", async () => {
    await expect(processPaymentWebhook("signed-payload", "t=1,v1=abc")).resolves.toEqual({ received: true });

    expect(db.paymentWebhookReceipt.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        provider: "stripe-compatible",
        providerEventId: "evt_owned",
        subscriptionExternalId: "sub_owned",
        status: "PENDING",
        payloadDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
        signatureDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    }));
    expect(provider.getSubscription).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("revision-aware subscription observations", () => {
  const reservation = {
    userId: "user1", provider: "stripe-compatible", subscriptionId: "local_sub",
    providerSubscriptionId: "sub_owned", providerCustomerId: "cus_owned", reconciliationRevision: 7n,
  } as const;
  const local = {
    id: "local_sub", userId: "user1", planId: "plan_pro", provider: "stripe-compatible",
    providerCustomerId: "cus_owned", providerSubscriptionId: "sub_owned", billingStatus: "ACTIVE",
    currentPeriodStart: subscriptionObservation.currentPeriodStart,
    currentPeriodEnd: subscriptionObservation.currentPeriodEnd,
    cancelAtPeriodEnd: false, reconciliationRevision: 7n,
    lastObservedProviderEventAt: new Date("2026-09-30T10:05:00.000Z"),
    lastObservedProviderEventId: "evt_newer",
  };

  it("ignores an older ACTIVE observation after a newer cancellation event", async () => {
    db.subscription.findUnique.mockResolvedValue({ ...local, billingStatus: "CANCELLED" });
    db.subscription.findMany.mockResolvedValue([{ userId: "user1" }]);

    const result = await applyProviderSubscriptionObservation(db as never, {
      reservation,
      external: { ...subscriptionObservation, status: "ACTIVE", cancelAtPeriodEnd: false },
      observedAt: new Date("2026-09-30T10:00:00.000Z"),
      observationId: "evt_older",
    });

    expect(result).toMatchObject({ outcome: "IGNORED", changed: false });
    expect(db.subscription.updateMany).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("applies a newer cancellation after an older ACTIVE observation", async () => {
    db.subscription.findUnique.mockResolvedValue({
      ...local,
      lastObservedProviderEventAt: new Date("2026-09-30T09:00:00.000Z"),
      lastObservedProviderEventId: "evt_old_active",
    });
    db.subscription.findMany
      .mockResolvedValueOnce([{ userId: "user1" }])
      .mockResolvedValueOnce([]);
    db.subscription.updateMany.mockResolvedValue({ count: 1 });

    const result = await applyProviderSubscriptionObservation(db as never, {
      reservation,
      external: { ...subscriptionObservation, status: "CANCELLED" },
      observedAt: new Date("2026-09-30T10:10:00.000Z"),
      observationId: "evt_cancelled",
    });

    expect(result).toMatchObject({ outcome: "APPLIED", changed: true });
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: "user1" }, data: { planId: "plan_free", planCode: "FREE" } });
  });

  it("quarantines a provider customer mismatch without mutating entitlement", async () => {
    db.subscription.findUnique.mockResolvedValue(local);

    const result = await applyProviderSubscriptionObservation(db as never, {
      reservation,
      external: { ...subscriptionObservation, customerId: "cus_attacker" },
      observedAt: new Date("2026-09-30T10:10:00.000Z"),
      observationId: "evt_bad_customer",
    });

    expect(result).toEqual({ outcome: "QUARANTINED", changed: false, errorCode: "CUSTOMER_OWNERSHIP_MISMATCH" });
    expect(db.subscription.updateMany).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("stores a future trial observation without granting the mirrored paid plan before its start", async () => {
    db.subscription.findUnique.mockResolvedValue({ ...local, lastObservedProviderEventAt: null, lastObservedProviderEventId: null });
    db.subscription.findMany.mockResolvedValueOnce([{ userId: "user1" }]).mockResolvedValueOnce([]);
    db.subscription.updateMany.mockResolvedValue({ count: 1 });
    const result = await applyProviderSubscriptionObservation(db as never, {
      reservation,
      external: { ...subscriptionObservation, status: "TRIALING", currentPeriodStart: new Date("2026-10-02T00:00:00Z"), currentPeriodEnd: new Date("2026-11-02T00:00:00Z") },
      observedAt: new Date("2026-09-30T10:10:00.000Z"), observationId: "evt_future_trial",
    });
    expect(result).toMatchObject({ outcome: "APPLIED" });
    expect(db.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {
      userId: "user1", provider: "stripe-compatible", billingStatus: { in: ["ACTIVE", "TRIALING"] },
      currentPeriodStart: { lte: new Date("2026-09-30T10:00:00.000Z") }, currentPeriodEnd: { gt: new Date("2026-09-30T10:00:00.000Z") },
    } }));
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: "user1" }, data: { planId: "plan_free", planCode: "FREE" } });
  });

  it("fails closed when two subscriptions would be simultaneously entitled", async () => {
    db.subscription.findUnique.mockResolvedValue({ ...local, lastObservedProviderEventAt: null, lastObservedProviderEventId: null });
    db.subscription.findMany
      .mockResolvedValueOnce([{ userId: "user1" }])
      .mockResolvedValueOnce([
        { id: "local_sub", plan: { id: "plan_pro", code: "PRO" } },
        { id: "other_sub", plan: { id: "plan_elite", code: "ELITE" } },
      ]);
    db.subscription.updateMany.mockResolvedValue({ count: 1 });

    const result = await applyProviderSubscriptionObservation(db as never, {
      reservation,
      external: { ...subscriptionObservation, status: "ACTIVE" },
      observedAt: new Date("2026-09-30T10:10:00.000Z"),
      observationId: "evt_second_active",
    });

    expect(result).toMatchObject({ outcome: "QUARANTINED", errorCode: "MULTIPLE_ENTITLED_SUBSCRIPTIONS" });
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: "user1" }, data: { planId: "plan_free", planCode: "FREE" } });
    expect(db.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { reconciliationErrorCode: "MULTIPLE_ENTITLED_SUBSCRIPTIONS" } }));
  });
});
