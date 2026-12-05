import { createHash, randomUUID } from "node:crypto";
import { Prisma, type BillingStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getPlanLimits, getReferralAllowance, getUsageWindow, METERED_FEATURES } from "@/domain/plans";
import type { PricingCurrency } from "@/domain/plans/pricing";
import { ApiError, badRequest, conflict, notFound } from "@/lib/http/errors";
import {
  getPaymentProvider,
  type CheckoutRecord,
  type PaidPlan,
  type PaymentProvider,
  type SubscriptionRecord,
} from "@/server/providers/payment";
import { getEnv } from "@/lib/config/env";
import { resolveMeteredBillingPlan } from "./billing-entitlements";

const managedStatuses: BillingStatus[] = ["ACTIVE", "TRIALING", "PAST_DUE"];
const entitledStatuses: BillingStatus[] = ["ACTIVE", "TRIALING"];
const providerTimeoutMs = 10_000;

const subscriptionSummarySelect = {
  id: true, provider: true, billingStatus: true, currentPeriodStart: true, currentPeriodEnd: true,
  createdAt: true, cancelAtPeriodEnd: true, plan: { select: { code: true, name: true } },
} satisfies Prisma.SubscriptionSelect;

export type BillingCheckoutAvailability = "AVAILABLE" | "MANAGE_SUBSCRIPTION" | "PENDING" | "REVIEW_REQUIRED" | "RETRY_SAME_PLAN";

type CheckoutReservation = Readonly<{
  kind: "CREATE" | "REFRESH";
  id: string;
  revision: bigint;
  idempotencyKey: string;
  userId: string;
  email: string;
  planId: string;
  planCode: PaidPlan;
  providerCheckoutId: string | null;
  providerCustomerId: string | null;
}>;

export type SubscriptionObservationReservation = Readonly<{
  userId: string;
  provider: string;
  subscriptionId: string | null;
  providerSubscriptionId: string;
  providerCustomerId: string | null;
  reconciliationRevision: bigint | null;
}>;

export type SubscriptionObservationResult = Readonly<{
  outcome: "APPLIED" | "IGNORED" | "STALE" | "FENCED" | "QUARANTINED";
  changed: boolean;
  subscriptionId?: string;
  errorCode?: string;
}>;

type ObservationGuard = (tx: Prisma.TransactionClient, now: Date) => Promise<boolean>;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function paymentProviderError(message = "Billing is temporarily unavailable. Please try again shortly."): ApiError {
  return new ApiError(503, "PROVIDER_ERROR", message);
}

async function lockBillingUser(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
  if (!rows.length) throw notFound("User");
}

async function databaseClock(tx: Pick<Prisma.TransactionClient, "$queryRaw">): Promise<Date> {
  const rows = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`;
  const now = rows[0]?.now;
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error("PostgreSQL returned an invalid billing clock");
  return now;
}

function checkoutStatus(checkout: CheckoutRecord): "OPEN" | "COMPLETED" | "EXPIRED" {
  return checkout.status === "open" ? "OPEN" : checkout.status === "complete" ? "COMPLETED" : "EXPIRED";
}

function nextBillingCheck(now: Date, status: "OPEN" | "COMPLETED" | "EXPIRED"): Date {
  if (status === "OPEN") return new Date(now.getTime() + (5 * 60_000));
  if (status === "COMPLETED") return new Date(now.getTime() + 30_000);
  return new Date(now.getTime() + (24 * 60 * 60_000));
}

function providerSignal(): AbortSignal {
  return AbortSignal.timeout(providerTimeoutMs);
}

function observationIsOlder(currentAt: Date | null, currentId: string | null, observedAt: Date, observationId: string): boolean {
  if (!currentAt) return false;
  const difference = observedAt.getTime() - currentAt.getTime();
  return difference < 0 || (difference === 0 && observationId <= (currentId ?? ""));
}

/**
 * The single revision-aware subscription apply boundary used by direct
 * cancellation, signed webhook receipts, and scheduled reconciliation.
 * Provider I/O must be complete before this function is called.
 */
export async function applyProviderSubscriptionObservation(
  tx: Prisma.TransactionClient,
  input: Readonly<{
    reservation: SubscriptionObservationReservation;
    external: SubscriptionRecord;
    observedAt: Date;
    observationId: string;
    guard?: ObservationGuard;
  }>,
): Promise<SubscriptionObservationResult> {
  const now = await databaseClock(tx);
  if (input.guard && !(await input.guard(tx, now))) return { outcome: "FENCED", changed: false };

  const { reservation, external } = input;
  if (
    external.externalId !== reservation.providerSubscriptionId
    || !external.userId
    || external.userId !== reservation.userId
    || !external.planCode
    || !external.currentPeriodStart
    || !external.currentPeriodEnd
    || external.currentPeriodEnd.getTime() <= external.currentPeriodStart.getTime()
    || !external.customerId.trim()
  ) return { outcome: "QUARANTINED", changed: false, errorCode: "PROVIDER_IDENTITY_MISMATCH" };

  const plan = await tx.plan.findUnique({ where: { code: external.planCode } });
  if (!plan?.active) return { outcome: "QUARANTINED", changed: false, errorCode: "PLAN_PRICE_MISMATCH" };

  const current = reservation.subscriptionId
    ? await tx.subscription.findUnique({ where: { id: reservation.subscriptionId } })
    : await tx.subscription.findUnique({ where: { providerSubscriptionId: external.externalId } });
  if (reservation.subscriptionId) {
    if (
      !current
      || current.userId !== reservation.userId
      || current.provider !== reservation.provider
      || current.providerSubscriptionId !== reservation.providerSubscriptionId
      || current.reconciliationRevision !== reservation.reconciliationRevision
    ) return { outcome: "STALE", changed: false };
  } else if (current) return { outcome: "STALE", changed: false };

  if (
    (reservation.providerCustomerId && reservation.providerCustomerId !== external.customerId)
    || (current?.providerCustomerId && current.providerCustomerId !== external.customerId)
  ) return { outcome: "QUARANTINED", changed: false, errorCode: "CUSTOMER_OWNERSHIP_MISMATCH" };

  const customerOwners = await tx.subscription.findMany({
    where: { provider: reservation.provider, providerCustomerId: external.customerId },
    take: 2,
    select: { userId: true },
  });
  if (customerOwners.some(({ userId }) => userId !== reservation.userId)) {
    return { outcome: "QUARANTINED", changed: false, errorCode: "CUSTOMER_OWNERSHIP_MISMATCH" };
  }

  if (current && observationIsOlder(current.lastObservedProviderEventAt, current.lastObservedProviderEventId, input.observedAt, input.observationId)) {
    return { outcome: "IGNORED", changed: false, subscriptionId: current.id };
  }

  const data = {
    planId: plan.id,
    providerCustomerId: external.customerId,
    billingStatus: external.status,
    currentPeriodStart: external.currentPeriodStart,
    currentPeriodEnd: external.currentPeriodEnd,
    // Razorpay's fetch response does not expose cancel_at_cycle_end. Preserve
    // our confirmed cancellation; there is no application resume operation.
    cancelAtPeriodEnd: external.cancelAtPeriodEnd || (reservation.provider === "razorpay" && current?.cancelAtPeriodEnd === true),
    lastObservedProviderEventAt: input.observedAt,
    lastObservedProviderEventId: input.observationId,
    lastObservedAt: now,
    lastReconciledAt: now,
    nextReconcileAt: new Date(now.getTime() + (5 * 60_000)),
    reconciliationErrorCode: null,
    claimId: null,
    claimHolderId: null,
    claimFencingToken: null,
    claimedAt: null,
    claimExpiresAt: null,
  } satisfies Prisma.SubscriptionUncheckedUpdateInput;

  let subscriptionId: string;
  let changed = true;
  if (current) {
    changed = current.planId !== plan.id
      || current.providerCustomerId !== external.customerId
      || current.billingStatus !== external.status
      || current.cancelAtPeriodEnd !== external.cancelAtPeriodEnd
      || current.currentPeriodStart.getTime() !== external.currentPeriodStart.getTime()
      || current.currentPeriodEnd.getTime() !== external.currentPeriodEnd.getTime();
    const updated = await tx.subscription.updateMany({
      where: {
        id: current.id,
        userId: reservation.userId,
        provider: reservation.provider,
        providerSubscriptionId: reservation.providerSubscriptionId,
        reconciliationRevision: reservation.reconciliationRevision!,
      },
      data: { ...data, reconciliationRevision: { increment: 1 } },
    });
    if (updated.count !== 1) return { outcome: "STALE", changed: false };
    subscriptionId = current.id;
  } else {
    try {
      const created = await tx.subscription.create({
        data: {
          ...data,
          userId: reservation.userId,
          provider: reservation.provider,
          providerSubscriptionId: external.externalId,
          reconciliationRevision: 1,
        },
        select: { id: true },
      });
      subscriptionId = created.id;
    } catch (error) {
      if (isUniqueViolation(error)) return { outcome: "STALE", changed: false };
      throw error;
    }
  }

  const entitled = await tx.subscription.findMany({
    where: { userId: reservation.userId, provider: reservation.provider, billingStatus: { in: entitledStatuses }, currentPeriodStart: { lte: now }, currentPeriodEnd: { gt: now } },
    orderBy: [{ currentPeriodEnd: "desc" }, { id: "asc" }],
    take: 2,
    select: { id: true, plan: { select: { id: true, code: true } } },
  });
  const freePlan = await tx.plan.findUnique({ where: { code: "FREE" } });
  if (!freePlan) throw notFound("Free plan");
  if (entitled.length > 1) {
    await tx.user.update({ where: { id: reservation.userId }, data: { planId: freePlan.id, planCode: "FREE" } });
    await tx.subscription.updateMany({
      where: { userId: reservation.userId, provider: reservation.provider, billingStatus: { in: entitledStatuses } },
      data: { reconciliationErrorCode: "MULTIPLE_ENTITLED_SUBSCRIPTIONS" },
    });
    return { outcome: "QUARANTINED", changed, subscriptionId, errorCode: "MULTIPLE_ENTITLED_SUBSCRIPTIONS" };
  }
  const entitledPlan = entitled[0]?.plan ?? freePlan;
  await tx.user.update({ where: { id: reservation.userId }, data: { planId: entitledPlan.id, planCode: entitledPlan.code } });
  return { outcome: "APPLIED", changed, subscriptionId };
}

export async function getBillingOverview(userId: string, currency: PricingCurrency = "USD") {
  const provider = getPaymentProvider();
  const now = new Date();
  const windows = METERED_FEATURES.map((type) => ({ type, ...getUsageWindow(type, now) }));
  const [user, plans, discoveryBonuses, aiBonuses, managed, billingCustomer, checkout] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: {
      status: true, planCode: true,
      subscriptions: { orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 5, select: subscriptionSummarySelect },
      usageRecords: { where: { OR: windows.map(({ type, start }) => ({ type, windowStart: start })) }, select: { type: true, quantity: true, windowStart: true } },
    } }),
    prisma.plan.findMany({ where: { active: true } }),
    prisma.referral.count({ where: { inviterId: userId, status: "REWARDED", rewardType: "EXTRA_DISCOVERIES" } }),
    prisma.referral.count({ where: { inviterId: userId, status: "REWARDED", rewardType: "EXTRA_AI_USAGE" } }),
    prisma.subscription.findMany({ where: { userId, billingStatus: { in: managedStatuses } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 2, select: { ...subscriptionSummarySelect, providerSubscriptionId: true } }),
    prisma.subscription.findFirst({ where: { userId, provider: provider.name, providerCustomerId: { not: null } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], select: { id: true } }),
    prisma.billingCheckoutAttempt.findFirst({ where: { userId, provider: provider.name, status: { in: ["RESERVED", "OPEN", "COMPLETED", "FAILED", "QUARANTINED"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { status: true, expiresAt: true, plan: { select: { code: true } } } }),
  ]);
  if (!user || user.status !== "ACTIVE") throw notFound("User");
  const catalog = await Promise.all((["FREE", "PRO", "ELITE", "BUSINESS"] as const).flatMap((code) => {
    const plan = plans.find((item) => item.code === code);
    if (!plan) return [];
    return [(async () => {
      if (code === "FREE") return { code, name: plan.name, limits: getPlanLimits(code), price: null, available: true, launchStatus: "AVAILABLE" as const };
      try {
        const price = await provider.getPrice(code, { signal: providerSignal(), preferredCurrency: currency });
        const available = price !== null || provider.name === "mock";
        return { code, name: plan.name, limits: getPlanLimits(code), price, available, launchStatus: available ? "AVAILABLE" as const : "UNAVAILABLE" as const };
      } catch {
        return { code, name: plan.name, limits: getPlanLimits(code), price: null, available: false, launchStatus: "UNAVAILABLE" as const };
      }
    })()];
  }));
  const effectivePlan = await resolveMeteredBillingPlan(prisma, userId, user.planCode);
  const baseLimits = getPlanLimits(effectivePlan);
  const referralBonuses = {
    DAILY_DISCOVERY: getReferralAllowance("DAILY_DISCOVERY", discoveryBonuses),
    AI_QUERY: getReferralAllowance("AI_QUERY", aiBonuses),
    ADVANCED_SEARCH: 0, HUMAN_COMPILER: 0, OPPORTUNITY_FEATURE: 0,
  };
  const limits = { ...baseLimits };
  for (const type of METERED_FEATURES) {
    if (limits[type] !== null) limits[type] += referralBonuses[type];
  }
  const subscription = managed.length === 1 ? managed[0]! : null;
  const canManage = provider.name === "stripe-compatible" && billingCustomer !== null;
  const canCancel = !!subscription && subscription.provider === provider.name && !!subscription.providerSubscriptionId && !subscription.cancelAtPeriodEnd;
  const managedSubscription = subscription ? {
    id: subscription.id, provider: subscription.provider, billingStatus: subscription.billingStatus,
    currentPeriodStart: subscription.currentPeriodStart, currentPeriodEnd: subscription.currentPeriodEnd,
    createdAt: subscription.createdAt, cancelAtPeriodEnd: subscription.cancelAtPeriodEnd, plan: subscription.plan,
  } : null;
  let checkoutStatus: BillingCheckoutAvailability = "AVAILABLE";
  if (managed.length > 1 || (subscription && subscription.provider !== provider.name)) checkoutStatus = "REVIEW_REQUIRED";
  else if (subscription && provider.name !== "mock") checkoutStatus = "MANAGE_SUBSCRIPTION";
  else if (checkout?.status === "QUARANTINED") checkoutStatus = "REVIEW_REQUIRED";
  else if (checkout?.status === "COMPLETED") checkoutStatus = "PENDING";
  else if (checkout && (checkout.status !== "OPEN" || (checkout.expiresAt && checkout.expiresAt > now))) checkoutStatus = "RETRY_SAME_PLAN";
  return {
    planCode: effectivePlan, provider: provider.name, plans: catalog, limits, baseLimits, referralBonuses,
    subscriptionCycles: provider.name === "razorpay" ? getEnv().PAYMENT_SUBSCRIPTION_CYCLES : null,
    generatedAt: now.toISOString(), subscriptions: user.subscriptions, managedSubscription, canManage, canCancel,
    checkoutStatus, checkoutPlanCode: checkoutStatus === "RETRY_SAME_PLAN" || checkoutStatus === "PENDING" ? checkout?.plan.code ?? null : null,
    usageRecords: windows.map(({ type, start, end }) => ({
      type, quantity: user.usageRecords.find((record) => record.type === type && record.windowStart.getTime() === start.getTime())?.quantity ?? 0,
      windowStart: start, windowEnd: end,
    })),
  };
}

async function reserveCheckout(userId: string, planCode: PaidPlan, provider: PaymentProvider): Promise<CheckoutReservation> {
  return prisma.$transaction(async (tx) => {
    await lockBillingUser(tx, userId);
    const now = await databaseClock(tx);
    const [user, plan, current, prior, previous] = await Promise.all([
      tx.user.findUnique({ where: { id: userId }, select: { email: true, planCode: true, status: true } }),
      tx.plan.findUnique({ where: { code: planCode } }),
      tx.subscription.findFirst({ where: { userId, billingStatus: { in: managedStatuses } }, orderBy: { createdAt: "desc" } }),
      tx.billingCheckoutAttempt.findFirst({ where: { userId, provider: provider.name, status: { in: ["RESERVED", "OPEN", "COMPLETED", "FAILED", "QUARANTINED"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
      tx.subscription.findFirst({ where: { userId, provider: provider.name }, orderBy: { createdAt: "desc" } }),
    ]);
    if (!user || user.status !== "ACTIVE") throw notFound("User");
    if (!plan?.active) throw notFound("Plan");
    const effectivePlan = await resolveMeteredBillingPlan(tx, userId, user.planCode);
    if (effectivePlan === planCode) throw conflict("You are already on this plan");
    if (current && current.provider !== provider.name) throw conflict("An existing subscription uses another provider. Contact support before starting a new subscription.");
    if (current && provider.name !== "mock") throw conflict(provider.name === "razorpay"
      ? "Cancel your current renewal and wait until the paid period ends before choosing another plan."
      : "Use Manage billing to change your existing subscription or update its payment method");
    if (prior?.status === "COMPLETED") throw conflict("Your payment is being confirmed. Refresh your plan in a moment before starting another checkout.");
    if (prior?.status === "QUARANTINED") throw conflict("This billing attempt needs support review before another checkout can start.");
    if (prior?.status === "FAILED") {
      if (provider.name === "razorpay" && !prior.providerCheckoutId) throw conflict("The previous payment request needs review. It will not be retried automatically to avoid a duplicate subscription.");
      const priorPlan = await tx.plan.findUnique({ where: { id: prior.planId } });
      if (priorPlan?.code !== planCode) throw conflict("A previous checkout is still being reconciled. Retry the same plan or contact support.");
      const rearmed = await tx.billingCheckoutAttempt.updateMany({
        where: { id: prior.id, revision: prior.revision, OR: [{ claimId: null }, { claimExpiresAt: { lte: now } }] },
        data: { status: "RESERVED", lastErrorCode: null, nextCheckAt: now, revision: { increment: 1 }, claimId: null, claimHolderId: null, claimFencingToken: null, claimedAt: null, claimExpiresAt: null },
      });
      if (rearmed.count !== 1) throw conflict("Billing reconciliation is already checking this checkout. Retry in a moment.");
      return { kind: prior.providerCheckoutId ? "REFRESH" : "CREATE", id: prior.id, revision: prior.revision + 1n, idempotencyKey: prior.idempotencyKey, userId, email: user.email, planId: plan.id, planCode, providerCheckoutId: prior.providerCheckoutId, providerCustomerId: prior.providerCustomerId ?? previous?.providerCustomerId ?? null };
    }
    if (prior?.status === "RESERVED") {
      if (provider.name === "razorpay") throw conflict("Checkout is already being prepared. Wait and refresh; do not start another subscription.");
      const priorPlan = await tx.plan.findUnique({ where: { id: prior.planId } });
      if (priorPlan?.code !== planCode) throw conflict("Another checkout is being prepared. Retry in a moment.");
      return { kind: "CREATE", id: prior.id, revision: prior.revision, idempotencyKey: prior.idempotencyKey, userId, email: user.email, planId: plan.id, planCode, providerCheckoutId: null, providerCustomerId: prior.providerCustomerId ?? previous?.providerCustomerId ?? null };
    }
    if (prior?.status === "OPEN" && prior.providerCheckoutId && (provider.name === "razorpay" || (prior.expiresAt && prior.expiresAt > now))) {
      const priorPlan = await tx.plan.findUnique({ where: { id: prior.planId } });
      if (priorPlan?.code !== planCode) throw conflict("An existing checkout is still open. Finish or cancel it before choosing another plan.");
      return { kind: "REFRESH", id: prior.id, revision: prior.revision, idempotencyKey: prior.idempotencyKey, userId, email: user.email, planId: plan.id, planCode, providerCheckoutId: prior.providerCheckoutId, providerCustomerId: prior.providerCustomerId ?? previous?.providerCustomerId ?? null };
    }
    if (prior) {
      await tx.billingCheckoutAttempt.updateMany({
        where: { id: prior.id, revision: prior.revision },
        data: { status: "EXPIRED", revision: { increment: 1 }, lastCheckedAt: now, nextCheckAt: new Date(now.getTime() + (24 * 60 * 60_000)), claimId: null, claimHolderId: null, claimFencingToken: null, claimedAt: null, claimExpiresAt: null },
      });
    }
    const id = randomUUID();
    const attempt = await tx.billingCheckoutAttempt.create({ data: { id, idempotencyKey: `nexion-checkout-v1:${id}`, userId, planId: plan.id, provider: provider.name, providerCustomerId: provider.name === "razorpay" ? null : previous?.providerCustomerId ?? null, status: "RESERVED", nextCheckAt: provider.name === "razorpay" ? new Date(now.getTime() + 60_000) : now } });
    return { kind: "CREATE", id: attempt.id, revision: attempt.revision, idempotencyKey: attempt.idempotencyKey, userId, email: user.email, planId: plan.id, planCode, providerCheckoutId: null, providerCustomerId: attempt.providerCustomerId };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000, maxWait: 10_000 });
}

async function applyCheckoutObservation(reservation: CheckoutReservation, checkout: CheckoutRecord): Promise<boolean> {
  if (reservation.providerCheckoutId && checkout.id !== reservation.providerCheckoutId) throw paymentProviderError();
  if (!checkout.id.trim() || !Number.isSafeInteger(checkout.expiresAt) || checkout.expiresAt <= 0) throw paymentProviderError();
  const status = checkoutStatus(checkout);
  return prisma.$transaction(async (tx) => {
    await lockBillingUser(tx, reservation.userId);
    const now = await databaseClock(tx);
    const user = await tx.user.findUnique({ where: { id: reservation.userId }, select: { status: true } });
    if (!user || user.status !== "ACTIVE") return false;
    const current = await tx.billingCheckoutAttempt.findUnique({ where: { id: reservation.id } });
    if (!current || current.userId !== reservation.userId || current.revision !== reservation.revision) return false;
    if (current.providerCheckoutId && current.providerCheckoutId !== checkout.id) return false;
    const updated = await tx.billingCheckoutAttempt.updateMany({
      where: { id: reservation.id, userId: reservation.userId, revision: reservation.revision },
      data: { providerCheckoutId: checkout.id, providerSubscriptionId: checkout.subscriptionId ?? current.providerSubscriptionId, status, expiresAt: new Date(checkout.expiresAt * 1000), firstCompletedObservedAt: status === "COMPLETED" ? current.firstCompletedObservedAt ?? now : current.firstCompletedObservedAt, lastCheckedAt: now, nextCheckAt: nextBillingCheck(now, status), lastErrorCode: null, attemptCount: { increment: 1 }, revision: { increment: 1 } },
    });
    return updated.count === 1;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000, maxWait: 10_000 });
}

async function failCheckoutReservation(reservation: CheckoutReservation, code: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const now = await databaseClock(tx);
    await tx.billingCheckoutAttempt.updateMany({ where: { id: reservation.id, userId: reservation.userId, revision: reservation.revision }, data: { status: "FAILED", lastErrorCode: code, nextCheckAt: new Date(now.getTime() + 60_000), attemptCount: { increment: 1 }, revision: { increment: 1 } } });
  });
}

async function settleMockCheckout(
  reservation: CheckoutReservation,
  checkout: CheckoutRecord,
  provider: PaymentProvider,
): Promise<{ id: string }> {
  const stage = await prisma.$transaction(async (tx) => {
    await lockBillingUser(tx, reservation.userId);
    const observedAt = await databaseClock(tx);
    const [user, attempt] = await Promise.all([
      tx.user.findUnique({ where: { id: reservation.userId }, select: { status: true } }),
      tx.billingCheckoutAttempt.findUnique({ where: { id: reservation.id } }),
    ]);
    if (!user || user.status !== "ACTIVE" || !attempt || attempt.userId !== reservation.userId || attempt.planId !== reservation.planId || attempt.providerCheckoutId !== checkout.id || attempt.status !== "COMPLETED") {
      throw conflict("The local billing attempt changed before it could be settled");
    }
    return { revision: attempt.revision, observedAt };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000, maxWait: 10_000 });

  const created = await provider.createSubscription(reservation.userId, reservation.planCode, { signal: providerSignal() });
  const external: SubscriptionRecord = {
    ...created,
    userId: reservation.userId,
    planCode: reservation.planCode,
    customerId: created.customerId || `mock-customer-${reservation.userId}`,
    currentPeriodStart: created.currentPeriodStart ?? stage.observedAt,
    currentPeriodEnd: created.currentPeriodEnd ?? new Date(stage.observedAt.getTime() + 30 * 24 * 60 * 60_000),
  };
  return prisma.$transaction(async (tx) => {
    await lockBillingUser(tx, reservation.userId);
    const current = await tx.billingCheckoutAttempt.findUnique({ where: { id: reservation.id } });
    if (!current || current.revision !== stage.revision || current.status !== "COMPLETED" || current.providerCheckoutId !== checkout.id) {
      throw conflict("The local billing attempt changed before it could be settled");
    }
    // Demo plan changes replace only this account's mock subscription. Retire
    // the old entitlement atomically with the verified replacement; on failure
    // this transaction rolls back both changes and preserves the old plan.
    await tx.subscription.updateMany({
      where: { userId: reservation.userId, provider: "mock", billingStatus: { in: managedStatuses } },
      data: { billingStatus: "CANCELLED", cancelAtPeriodEnd: false, reconciliationRevision: { increment: 1 } },
    });
    const applied = await applyProviderSubscriptionObservation(tx, {
      reservation: {
        userId: reservation.userId,
        provider: provider.name,
        subscriptionId: null,
        providerSubscriptionId: external.externalId,
        providerCustomerId: reservation.providerCustomerId,
        reconciliationRevision: null,
      },
      external,
      observedAt: stage.observedAt,
      observationId: `mock-checkout:${reservation.id}:${stage.revision}`,
    });
    if (applied.outcome !== "APPLIED" || !applied.subscriptionId) throw paymentProviderError("The local billing subscription could not be settled");
    const now = await databaseClock(tx);
    const finalized = await tx.billingCheckoutAttempt.updateMany({
      where: { id: reservation.id, userId: reservation.userId, revision: stage.revision, status: "COMPLETED" },
      data: { status: "RECONCILED", providerCustomerId: external.customerId, providerSubscriptionId: external.externalId, reconciledAt: now, lastCheckedAt: now, nextCheckAt: new Date(now.getTime() + 24 * 60 * 60_000), revision: { increment: 1 } },
    });
    if (finalized.count !== 1) throw conflict("The local billing attempt changed before it could be settled");
    await tx.auditLog.create({ data: { actorId: reservation.userId, action: "SUBSCRIPTION_CREATED", entityType: "Subscription", entityId: applied.subscriptionId, metadata: { planCode: reservation.planCode, provider: provider.name } } });
    return { id: applied.subscriptionId };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000, maxWait: 10_000 });
}

export async function createCheckout(userId: string, planCode: PaidPlan) {
  const provider = getPaymentProvider();
  const reservation = await reserveCheckout(userId, planCode, provider);
  let checkout: CheckoutRecord;
  try {
    checkout = reservation.kind === "REFRESH"
      ? await provider.getCheckout(reservation.providerCheckoutId!, { signal: providerSignal() })
      : await provider.createCheckout({ userId: reservation.userId, email: reservation.email, planCode: reservation.planCode, ...(reservation.providerCustomerId ? { customerId: reservation.providerCustomerId } : {}), successUrl: `${getEnv().NEXT_PUBLIC_APP_URL}/billing?billing=success`, cancelUrl: `${getEnv().NEXT_PUBLIC_APP_URL}/billing?billing=cancelled`, idempotencyKey: reservation.idempotencyKey }, { signal: providerSignal() });
  } catch (error) {
    await failCheckoutReservation(reservation, "PROVIDER_REQUEST_FAILED").catch(() => undefined);
    throw error instanceof ApiError ? error : paymentProviderError();
  }
  const applied = await applyCheckoutObservation(reservation, checkout);
  if (!applied) {
    const settled = await prisma.billingCheckoutAttempt.findUnique({
      where: { id: reservation.id },
      select: { userId: true, planId: true, providerCheckoutId: true, status: true },
    });
    const sameProviderResult = settled?.userId === reservation.userId
      && settled.planId === reservation.planId
      && settled.providerCheckoutId === checkout.id
      && ((checkout.status === "open" && settled.status === "OPEN") || (checkout.status === "complete" && ["COMPLETED", "RECONCILED"].includes(settled.status)) || (checkout.status === "expired" && settled.status === "EXPIRED"));
    if (!sameProviderResult) throw conflict("Billing changed while the checkout was being prepared. Refresh your plan and try again.");
  }
  if (provider.name === "mock" && checkout.status === "complete") {
    const subscription = await settleMockCheckout(reservation, checkout, provider);
    return { ...checkout, provider: provider.name, subscription };
  }
  if (checkout.status === "complete" && provider.name !== "mock") throw conflict("Your payment is being confirmed. Refresh your plan in a moment before starting another checkout.");
  return { ...checkout, provider: provider.name, subscription: null };
}

export async function cancelSubscription(userId: string) {
  const provider = getPaymentProvider();
  const reservation = await prisma.$transaction(async (tx): Promise<SubscriptionObservationReservation & { currentPeriodEnd: Date; planCode: PaidPlan; currentPeriodStart: Date; reservedAt: Date }> => {
    await lockBillingUser(tx, userId);
    const user = await tx.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (!user || user.status !== "ACTIVE") throw notFound("User");
    const reservedAt = await databaseClock(tx);
    const subscriptions = await tx.subscription.findMany({ where: { userId, billingStatus: { in: managedStatuses } }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 2, include: { plan: { select: { code: true } } } });
    if (!subscriptions.length) throw notFound("Active subscription");
    if (subscriptions.length > 1) throw conflict("Billing requires review before this subscription can be changed");
    const subscription = subscriptions[0]!;
    if (subscription.provider !== provider.name) throw paymentProviderError("The billing provider for this subscription is unavailable");
    if (!subscription.providerSubscriptionId) throw paymentProviderError();
    return { userId, provider: subscription.provider, subscriptionId: subscription.id, providerSubscriptionId: subscription.providerSubscriptionId, providerCustomerId: subscription.providerCustomerId, reconciliationRevision: subscription.reconciliationRevision, currentPeriodEnd: subscription.currentPeriodEnd, currentPeriodStart: subscription.currentPeriodStart, planCode: subscription.plan.code as PaidPlan, reservedAt };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000, maxWait: 10_000 });

  let external = await provider.cancelSubscription(reservation.providerSubscriptionId, { signal: providerSignal() });
  if (provider.name === "mock") {
    external = { ...external, userId, planCode: reservation.planCode, customerId: reservation.providerCustomerId ?? (external.customerId || `mock-customer-${userId}`), currentPeriodStart: reservation.currentPeriodStart, currentPeriodEnd: reservation.currentPeriodEnd, cancelAtPeriodEnd: true };
  }
  if (!external.cancelAtPeriodEnd) throw paymentProviderError("The billing provider did not confirm cancellation");
  const result = await prisma.$transaction(async (tx) => {
    await lockBillingUser(tx, userId);
    const applied = await applyProviderSubscriptionObservation(tx, { reservation, external, observedAt: reservation.reservedAt, observationId: `cancel:${randomUUID()}` });
    if (applied.outcome === "APPLIED") {
      await tx.auditLog.create({ data: { actorId: userId, action: "SUBSCRIPTION_CANCELLATION_SCHEDULED", entityType: "Subscription", entityId: reservation.subscriptionId! } });
    }
    return applied;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000, maxWait: 10_000 });
  if (result.outcome === "STALE") throw conflict("Billing changed while cancellation was being scheduled. Refresh and try again.");
  if (result.outcome !== "APPLIED") throw paymentProviderError("Billing ownership could not be verified");
  return { subscriptionId: reservation.subscriptionId!, cancelAtPeriodEnd: true, currentPeriodEnd: reservation.currentPeriodEnd };
}

export async function createBillingPortal(userId: string) {
  const provider = getPaymentProvider();
  if (provider.name !== "stripe-compatible") throw badRequest("This payment provider does not offer a customer billing portal. Manage cancellation from Plans and billing.");
  const subscription = await prisma.subscription.findFirst({ where: { userId, provider: provider.name, providerCustomerId: { not: null } }, orderBy: { createdAt: "desc" } });
  if (!subscription?.providerCustomerId) throw notFound("Billing account");
  return provider.createPortal(subscription.providerCustomerId, `${getEnv().NEXT_PUBLIC_APP_URL}/billing`, { signal: providerSignal() });
}

export async function processPaymentWebhook(payload: string, signature: string | null) {
  const provider = getPaymentProvider();
  const event = await provider.handleWebhook(payload, signature);
  const status = event.subscriptionId ? "PENDING" as const : "IGNORED" as const;
  const processedAt = status === "IGNORED" ? await databaseClock(prisma) : null;
  const payloadDigest = createHash("sha256").update(payload, "utf8").digest("hex");
  const signatureDigest = createHash("sha256").update(signature ?? "", "utf8").digest("hex");
  try {
    await prisma.paymentWebhookReceipt.create({
      data: { provider: provider.name, providerEventId: event.eventId, providerEventCreatedAt: event.eventCreatedAt, eventType: event.type, payloadDigest, signatureDigest, subscriptionExternalId: event.subscriptionId ?? null, status, ...(processedAt ? { processedAt } : {}) },
    });
    return status === "IGNORED" ? { received: true, ignored: true } : { received: true };
  } catch (error) {
    if (isUniqueViolation(error)) {
      const existing = await prisma.paymentWebhookReceipt.findUnique({
        where: { provider_providerEventId: { provider: provider.name, providerEventId: event.eventId } },
        select: { providerEventCreatedAt: true, eventType: true, payloadDigest: true, subscriptionExternalId: true },
      });
      const exactDuplicate = existing
        && existing.providerEventCreatedAt.getTime() === event.eventCreatedAt.getTime()
        && existing.eventType === event.type
        && existing.payloadDigest === payloadDigest
        && existing.subscriptionExternalId === (event.subscriptionId ?? null);
      if (exactDuplicate) return { received: true, duplicate: true };
      throw conflict("Payment webhook event identity could not be verified");
    }
    throw error;
  }
}
