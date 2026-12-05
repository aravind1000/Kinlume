import type { Prisma } from "@prisma/client";
const mock = vi.hoisted(() => ({ provider: "stripe-compatible" }));
vi.mock("@/lib/config/env", () => ({ getEnv: () => ({ PAYMENT_PROVIDER: mock.provider }) }));
vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));
// This suite exercises the transaction helper with a fake client; avoid loading
// Prisma's generated runtime and its automatic local .env discovery.
vi.mock("@prisma/client", () => ({ Prisma: {} }));
import { resolveMeteredBillingPlan } from "@/server/services/billing-entitlements";
import { consumeUsageWithClient } from "@/server/services/usage-service";

function fixture() {
  const client = { subscription: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) }, usageRecord: { findUnique: vi.fn().mockResolvedValue({ quantity: 20 }), upsert: vi.fn() }, referral: { count: vi.fn().mockResolvedValue(0) } };
  return { client, tx: client as unknown as Prisma.TransactionClient };
}
beforeEach(() => { mock.provider = "stripe-compatible"; });

describe("paid-through entitlement boundary", () => {
  it("requires an active/trialing period ending strictly after now", async () => {
    const { client, tx } = fixture();
    client.subscription.findFirst.mockResolvedValue({ id: "expired_stripe_sub" });
    await expect(resolveMeteredBillingPlan(tx, "user1", "PRO")).resolves.toBe("FREE");
    expect(client.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "user1", provider: "stripe-compatible", billingStatus: { in: ["ACTIVE", "TRIALING"] }, currentPeriodStart: { lte: expect.any(Date) }, currentPeriodEnd: { gt: expect.any(Date) } }, take: 2 }));
  });
  it("uses the live stored subscription's plan when its paid period is valid", async () => {
    const { client, tx } = fixture();
    client.subscription.findMany.mockResolvedValue([{ plan: { code: "ELITE" } }]);
    await expect(resolveMeteredBillingPlan(tx, "user1", "PRO")).resolves.toBe("ELITE");
  });
  it("does not change explicit plan grants with no Stripe subscription", async () => {
    const { client, tx } = fixture();
    client.subscription.findFirst.mockResolvedValue(null);
    await expect(resolveMeteredBillingPlan(tx, "user1", "ELITE")).resolves.toBe("ELITE");
  });
  it("preserves an explicit demo plan grant with no mock subscription", async () => {
    mock.provider = "mock";
    const { client, tx } = fixture();
    client.subscription.findFirst.mockResolvedValue(null);
    await expect(resolveMeteredBillingPlan(tx, "user1", "PRO")).resolves.toBe("PRO");
    expect(client.subscription.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: "user1", provider: "mock" }) }));
  });
  it.each([false, true])("keeps a current mock entitlement until its paid-through date (scheduled cancellation: %s)", async (cancelAtPeriodEnd) => {
    mock.provider = "mock";
    const { client, tx } = fixture();
    client.subscription.findMany.mockResolvedValue([{ plan: { code: "ELITE" }, cancelAtPeriodEnd }]);
    await expect(resolveMeteredBillingPlan(tx, "user1", "PRO")).resolves.toBe("ELITE");
    expect(client.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ provider: "mock", currentPeriodEnd: { gt: expect.any(Date) } }) }));
  });
  it("returns Free for expired mock subscriptions even if the user plan mirror is stale", async () => {
    mock.provider = "mock";
    const { client, tx } = fixture();
    client.subscription.findFirst.mockResolvedValue({ id: "expired_mock_sub" });
    await expect(resolveMeteredBillingPlan(tx, "user1", "PRO")).resolves.toBe("FREE");
  });
  it("enforces Free usage limits when a renewal webhook is missing", async () => {
    const { client, tx } = fixture();
    client.subscription.findFirst.mockResolvedValue({ id: "expired_stripe_sub" });
    await expect(consumeUsageWithClient(tx, "user1", "PRO", "AI_QUERY", 1)).rejects.toMatchObject({ code: "PLAN_LIMIT_REACHED", message: expect.stringContaining("FREE plan") });
    expect(client.usageRecord.upsert).not.toHaveBeenCalled();
  });
  it.each(["mock", "stripe-compatible"])("fails closed when two current %s subscriptions disagree", async (provider) => {
    mock.provider = provider;
    const { client, tx } = fixture();
    client.subscription.findMany.mockResolvedValue([{ plan: { code: "PRO" } }, { plan: { code: "ELITE" } }]);
    await expect(resolveMeteredBillingPlan(tx, "user1", "ELITE")).resolves.toBe("FREE");
    expect(client.subscription.findFirst).not.toHaveBeenCalled();
  });
  it.each(["mock", "stripe-compatible"])("does not grant a future %s trial before its current period starts", async (provider) => {
    mock.provider = provider;
    const { client, tx } = fixture();
    const futureStart = new Date(Date.now() + 86_400_000);
    client.subscription.findFirst.mockResolvedValue({ id: "future_trial" });
    client.subscription.findMany.mockImplementation(async ({ where }: { where: { currentPeriodStart: { lte: Date } } }) =>
      futureStart <= where.currentPeriodStart.lte ? [{ plan: { code: "PRO" } }] : [],
    );
    await expect(resolveMeteredBillingPlan(tx, "user1", "PRO")).resolves.toBe("FREE");
    expect(client.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ provider, currentPeriodStart: { lte: expect.any(Date) } }) }));
  });
});
