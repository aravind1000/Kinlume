import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const payment = vi.hoisted(() => ({
  provider: {
    name: "mock",
    getPrice: vi.fn(),
    createCheckout: vi.fn(),
    getCheckout: vi.fn(),
    expireCheckout: vi.fn(),
    getSubscription: vi.fn(),
    createSubscription: vi.fn(),
    cancelSubscription: vi.fn(),
    handleWebhook: vi.fn(),
    createPortal: vi.fn(),
  },
}));

vi.mock("@/server/providers/payment", () => ({ getPaymentProvider: () => payment.provider }));

const databaseUrl = process.env.NEXUS_TEST_DATABASE_URL;
if (databaseUrl && new URL(databaseUrl).pathname !== "/nexus_test") {
  throw new Error("Billing hardening integration tests require the disposable nexus_test database.");
}

describe.skipIf(!databaseUrl)("durable billing concurrency and webhook capture", () => {
  let prisma: typeof import("@/lib/db/prisma").prisma;
  let createCheckout: typeof import("@/server/services/billing-service").createCheckout;
  let processPaymentWebhook: typeof import("@/server/services/billing-service").processPaymentWebhook;
  const marker = crypto.randomUUID();
  const userIds: string[] = [];
  const eventIds: string[] = [];

  beforeAll(async () => {
    if (process.env.NEXUS_TEST_PROCESS_TREE !== "1") {
      throw new Error("Billing integration tests require the guarded test process tree.");
    }
    process.env.DATABASE_URL = databaseUrl;
    ({ prisma } = await import("@/lib/db/prisma"));
    ({ createCheckout, processPaymentWebhook } = await import("@/server/services/billing-service"));
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.paymentWebhookReceipt.deleteMany({ where: { providerEventId: { in: eventIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("allows one durable mock settlement under concurrent checkout requests", async () => {
    payment.provider.name = "mock";
    const [free, pro] = await Promise.all([
      prisma.plan.findUniqueOrThrow({ where: { code: "FREE" } }),
      prisma.plan.findUniqueOrThrow({ where: { code: "PRO" } }),
    ]);
    const user = await prisma.user.create({ data: {
      email: `billing-race-${marker}@nexus.test`,
      referralCode: `billing-race-${marker}`,
      planId: free.id,
      planCode: "FREE",
    } });
    userIds.push(user.id);
    const checkoutId = `mock-checkout-${marker}`;
    const subscriptionId = `mock-sub-${marker}`;
    payment.provider.createCheckout.mockResolvedValue({
      id: checkoutId,
      checkoutUrl: `http://localhost:3000/billing?mock_checkout=pro`,
      expiresAt: 2_000_000_000,
      status: "complete",
    });
    payment.provider.createSubscription.mockResolvedValue({
      externalId: subscriptionId,
      customerId: `mock-customer-${marker}`,
      status: "ACTIVE",
      cancelAtPeriodEnd: false,
    });

    const results = await Promise.allSettled([
      createCheckout(user.id, "PRO"),
      createCheckout(user.id, "PRO"),
    ]);

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const storedUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(storedUser).toMatchObject({ planId: pro.id, planCode: "PRO" });
    expect(await prisma.subscription.findMany({ where: { userId: user.id } })).toEqual([
      expect.objectContaining({ provider: "mock", providerSubscriptionId: subscriptionId, billingStatus: "ACTIVE", planId: pro.id }),
    ]);
    expect(await prisma.billingCheckoutAttempt.findMany({ where: { userId: user.id } })).toEqual([
      expect.objectContaining({ providerCheckoutId: checkoutId, providerSubscriptionId: subscriptionId, status: "RECONCILED" }),
    ]);
  });

  it("accepts a valid signature rotation for an exact event replay but rejects event-ID payload collisions", async () => {
    payment.provider.name = "stripe-compatible";
    const providerEventId = `evt_${marker.replaceAll("-", "")}`;
    eventIds.push(providerEventId);
    const event = {
      eventId: providerEventId,
      eventCreatedAt: new Date("2026-09-30T10:00:00.000Z"),
      type: "customer.subscription.updated",
      subscriptionId: `sub_${marker.replaceAll("-", "")}`,
    };
    payment.provider.handleWebhook.mockResolvedValue(event);

    await expect(processPaymentWebhook("same-signed-event", "t=1,v1=first")).resolves.toEqual({ received: true });
    await expect(processPaymentWebhook("same-signed-event", "t=2,v1=rotated")).resolves.toEqual({ received: true, duplicate: true });
    await expect(processPaymentWebhook("different-payload-same-id", "t=3,v1=valid")).rejects.toMatchObject({ status: 409, code: "CONFLICT" });

    expect(await prisma.paymentWebhookReceipt.count({ where: { provider: "stripe-compatible", providerEventId } })).toBe(1);
  });
});
