import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getUsageWindow, METERED_FEATURES } from "@/domain/plans";
import { parseBilling } from "@/components/nexus/billing-data";
import { CURRENT_LEGAL_DOCUMENTS } from "@/lib/legal";

const testDatabaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
const guarded = (() => {
  if (!testDatabaseUrl || process.env.DATABASE_URL !== testDatabaseUrl || process.env.NEXUS_TEST_PROCESS_TREE !== "1") return false;
  try {
    const url = new URL(testDatabaseUrl); const query = [...url.searchParams];
    return ["postgres:", "postgresql:"].includes(url.protocol)
      && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.pathname === "/nexus_test"
      && (query.length === 0 || (query.length === 1 && query[0]![0] === "schema" && query[0]![1] === "public"));
  } catch { return false; }
})();
if (testDatabaseUrl && !guarded) throw new Error("Billing overview integration requires exactly the opted-in loopback nexus_test database.");

describe.skipIf(!guarded)("Billing overview, usage, and local subscription transitions", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let billing: typeof import("@/server/services/billing-service");
  let route: typeof import("@/app/api/billing/route");
  let sessions: typeof import("@/lib/auth/session");
  const marker = randomUUID(); const userIds: string[] = [];
  let legalDocuments: { id: string }[] = [];
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").origin;

  beforeAll(async () => {
    if (process.env.PAYMENT_PROVIDER !== "mock") throw new Error("These integration transitions require the mock payment provider.");
    ({ prisma } = await import("@/lib/db/prisma")); billing = await import("@/server/services/billing-service");
    route = await import("@/app/api/billing/route"); sessions = await import("@/lib/auth/session");
    legalDocuments = await prisma.legalDocumentVersion.findMany({ where: { OR: Object.values(CURRENT_LEGAL_DOCUMENTS).map(({ kind, version }) => ({ kind, version })) }, select: { id: true } });
    expect(legalDocuments).toHaveLength(Object.keys(CURRENT_LEGAL_DOCUMENTS).length);
  });
  afterAll(async () => {
    if (!prisma) return;
    try {
      await prisma.auditLog.deleteMany({ where: { actorId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally { await prisma.$disconnect(); }
  });
  async function actor(planCode: "FREE" | "PRO" | "ELITE" | "BUSINESS" = "FREE") {
    const plan = await prisma.plan.findUniqueOrThrow({ where: { code: planCode } });
    const identity = `${marker}-${userIds.length}`;
    const now = new Date();
    const user = await prisma.user.create({ data: {
      email: `billing-overview-${identity}@nexus.test`, referralCode: `billing-overview-${identity}`, planId: plan.id, planCode, status: "ACTIVE",
      emailVerifiedAt: now, adultEligibilityConfirmedAt: now, onboardingCompleted: true, onboardingCompletedAt: now,
      legalAcceptances: { create: legalDocuments.map(({ id: documentVersionId }) => ({ documentVersionId, acceptedAt: now, evidenceFormatVersion: 1, evidenceKeyVersion: 1 })) },
    } });
    userIds.push(user.id);
    const token = await sessions.createSessionToken({ userId: user.id, role: "USER", emailVerified: true, onboardingCompleted: true });
    await sessions.persistSession(user.id, token);
    return { id: user.id, token };
  }

  it("requires authentication and binds every billing projection to the signed-in owner", async () => {
    const owner = await actor(); const stranger = await actor();
    await billing.createCheckout(owner.id, "PRO"); await billing.createCheckout(stranger.id, "ELITE");
    const anonymous = await route.GET(new NextRequest(`${origin}/api/billing`), { params: Promise.resolve({}) });
    expect(anonymous.status).toBe(401);
    const response = await route.GET(new NextRequest(`${origin}/api/billing?userId=${stranger.id}`, { headers: { cookie: `nexus_session=${owner.token}` } }), { params: Promise.resolve({}) });
    expect(response.status).toBe(200);
    const text = await response.text();
    const payload = JSON.parse(text) as { data: Awaited<ReturnType<typeof billing.getBillingOverview>> };
    expect(parseBilling(payload.data)).not.toBeNull();
    expect(payload.data.planCode).toBe("PRO"); expect(payload.data.subscriptions).toHaveLength(1);
    expect(payload.data.managedSubscription?.plan.code).toBe("PRO");
    for (const sensitive of ["providerCustomerId", "providerSubscriptionId", "reconciliationRevision", "idempotencyKey", stranger.id]) expect(text).not.toContain(sensitive);
  });

  it("returns zero-use meters and excludes both stale and future usage windows", async () => {
    const owner = await actor(); const now = new Date(); const current = getUsageWindow("AI_QUERY", now);
    await prisma.usageRecord.createMany({ data: [
      { userId: owner.id, type: "AI_QUERY", quantity: 7, windowStart: current.start, windowEnd: current.end },
      { userId: owner.id, type: "AI_QUERY", quantity: 999, windowStart: current.end, windowEnd: getUsageWindow("AI_QUERY", current.end).end },
      { userId: owner.id, type: "DAILY_DISCOVERY", quantity: 88, windowStart: new Date(now.getTime() - 4 * 86_400_000), windowEnd: new Date(now.getTime() - 3 * 86_400_000) },
    ] });
    const overview = await billing.getBillingOverview(owner.id);
    expect(overview.usageRecords.map(({ type }) => type)).toEqual(METERED_FEATURES);
    expect(overview.usageRecords.map(({ quantity }) => quantity)).toEqual([0, 7, 0, 0, 0]);
    expect(overview.usageRecords[1]).toMatchObject({ windowStart: current.start, windowEnd: current.end });
  });

  it("includes only the owner's rewarded referrals and preserves base plan allowances", async () => {
    const owner = await actor(); const stranger = await actor();
    await prisma.referral.createMany({ data: [
      { inviterId: owner.id, code: `${marker}-bonus-one`, status: "REWARDED", rewardType: "EXTRA_DISCOVERIES", rewardedAt: new Date() },
      { inviterId: owner.id, code: `${marker}-bonus-two`, status: "REWARDED", rewardType: "EXTRA_AI_USAGE", rewardedAt: new Date() },
      { inviterId: owner.id, code: `${marker}-bonus-pending`, status: "INVITED", rewardType: "EXTRA_AI_USAGE" },
      { inviterId: stranger.id, code: `${marker}-bonus-stranger`, status: "REWARDED", rewardType: "EXTRA_AI_USAGE", rewardedAt: new Date() },
    ] });
    const overview = await billing.getBillingOverview(owner.id);
    expect(overview.baseLimits).toMatchObject({ DAILY_DISCOVERY: 5, AI_QUERY: 20 });
    expect(overview.limits).toMatchObject({ DAILY_DISCOVERY: 10, AI_QUERY: 40 });
    expect(overview.referralBonuses).toMatchObject({ DAILY_DISCOVERY: 5, AI_QUERY: 20, HUMAN_COMPILER: 0 });
  });

  it("changes a local Pro subscription to Elite atomically and retains a truthful history", async () => {
    const owner = await actor();
    const first = await billing.createCheckout(owner.id, "PRO");
    const second = await billing.createCheckout(owner.id, "ELITE");
    expect(first.subscription?.id).not.toBe(second.subscription?.id);
    const overview = await billing.getBillingOverview(owner.id);
    expect(overview).toMatchObject({ planCode: "ELITE", canCancel: true, canManage: false, managedSubscription: { id: second.subscription?.id, plan: { code: "ELITE" } } });
    expect(overview.subscriptions).toHaveLength(2);
    expect(overview.subscriptions.find(({ id }) => id === first.subscription?.id)?.billingStatus).toBe("CANCELLED");
    expect(await prisma.subscription.count({ where: { userId: owner.id, billingStatus: { in: ["ACTIVE", "TRIALING"] } } })).toBe(1);
  });

  it("purchases Business, exposes its metered allowances, cancels renewal and returns to Free at paid-period expiry", async () => {
    const owner = await actor();
    const checkout = await billing.createCheckout(owner.id, "BUSINESS");
    expect(checkout.provider).toBe("mock");
    const overview = await billing.getBillingOverview(owner.id);
    expect(overview).toMatchObject({ planCode: "BUSINESS", canCancel: true, managedSubscription: { id: checkout.subscription?.id, plan: { code: "BUSINESS" } } });
    const { getPlanLimits } = await import("@/domain/plans");
    expect(overview.baseLimits).toEqual(getPlanLimits("BUSINESS"));
    expect(overview.plans.find(({ code }) => code === "BUSINESS")).toMatchObject({ available: true, launchStatus: "AVAILABLE" });
    await billing.cancelSubscription(owner.id);
    expect(await billing.getBillingOverview(owner.id)).toMatchObject({ planCode: "BUSINESS", canCancel: false, managedSubscription: { cancelAtPeriodEnd: true } });
    await prisma.subscription.update({ where: { id: checkout.subscription!.id }, data: { currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() - 1_000) } });
    expect(await billing.getBillingOverview(owner.id)).toMatchObject({ planCode: "FREE", limits: { AI_QUERY: 20 } });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).planCode).toBe("BUSINESS");
  });

  it("keeps a scheduled mock cancellation effective until period end, then enforces Free despite a stale plan mirror", async () => {
    const owner = await actor(); await billing.createCheckout(owner.id, "PRO");
    const cancellation = await billing.cancelSubscription(owner.id);
    expect(await billing.getBillingOverview(owner.id)).toMatchObject({ planCode: "PRO", canCancel: false, managedSubscription: { id: cancellation.subscriptionId, cancelAtPeriodEnd: true } });
    await prisma.subscription.update({ where: { id: cancellation.subscriptionId }, data: { currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() - 1_000) } });
    expect(await billing.getBillingOverview(owner.id)).toMatchObject({ planCode: "FREE", limits: { AI_QUERY: 20 }, canCancel: false });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).planCode).toBe("PRO");
    await expect(billing.createCheckout(owner.id, "PRO")).resolves.toMatchObject({ provider: "mock", status: "complete" });
    expect((await billing.getBillingOverview(owner.id)).planCode).toBe("PRO");
  });

  it("preserves explicit non-billing grants without fabricating a subscription", async () => {
    const owner = await actor("ELITE");
    expect(await billing.getBillingOverview(owner.id)).toMatchObject({ planCode: "ELITE", managedSubscription: null, subscriptions: [], canCancel: false });
  });

  it("fails closed for conflicting current subscription entitlements instead of choosing a paid plan", async () => {
    const owner = await actor("ELITE");
    const plans = await prisma.plan.findMany({ where: { code: { in: ["PRO", "ELITE"] } } });
    await prisma.subscription.createMany({ data: plans.map((plan) => ({
      userId: owner.id, planId: plan.id, provider: "mock", billingStatus: "ACTIVE" as const,
      providerSubscriptionId: `mock-conflict-${marker}-${plan.code}`, currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() + 86_400_000),
    })) });
    expect(await billing.getBillingOverview(owner.id)).toMatchObject({ planCode: "FREE", checkoutStatus: "REVIEW_REQUIRED", managedSubscription: null, canCancel: false });
  });

  it("does not grant a future trial early even when the user plan mirror already says Pro", async () => {
    const owner = await actor("PRO"); const plan = await prisma.plan.findUniqueOrThrow({ where: { code: "PRO" } });
    await prisma.subscription.create({ data: {
      userId: owner.id, planId: plan.id, provider: "mock", billingStatus: "TRIALING", providerSubscriptionId: `mock-future-trial-${marker}`,
      currentPeriodStart: new Date(Date.now() + 86_400_000), currentPeriodEnd: new Date(Date.now() + 2 * 86_400_000),
    } });
    expect(await billing.getBillingOverview(owner.id)).toMatchObject({ planCode: "FREE", limits: { AI_QUERY: 20 } });
  });

  it("finds an older managed subscription even when five newer ended rows fill the history page", async () => {
    const owner = await actor(); const checkout = await billing.createCheckout(owner.id, "PRO");
    await prisma.subscription.update({ where: { id: checkout.subscription!.id }, data: { createdAt: new Date(Date.now() - 86_400_000) } });
    const plan = await prisma.plan.findUniqueOrThrow({ where: { code: "PRO" } });
    await prisma.subscription.createMany({ data: Array.from({ length: 6 }, (_, index) => ({
      userId: owner.id, planId: plan.id, provider: "mock", billingStatus: "CANCELLED" as const,
      providerSubscriptionId: `mock-history-${marker}-${index}`, currentPeriodStart: new Date(Date.now() - 86_400_000), currentPeriodEnd: new Date(Date.now() - 1_000),
    })) });
    const overview = await billing.getBillingOverview(owner.id);
    expect(overview.subscriptions).toHaveLength(5); expect(overview.subscriptions.some(({ id }) => id === checkout.subscription!.id)).toBe(false);
    expect(overview).toMatchObject({ canCancel: true, managedSubscription: { id: checkout.subscription!.id } });
  });
});
