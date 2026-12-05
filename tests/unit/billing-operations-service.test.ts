import type { PrismaClient } from "@prisma/client";
import { getBillingOperationsHealth } from "@/server/services/billing-operations-service";

const now = new Date("2026-09-30T12:00:00.000Z");

function fixture(): PrismaClient {
  return {
    $queryRaw: vi.fn(async () => [{ now }]),
    billingCheckoutAttempt: {
      groupBy: vi.fn(async (input: { by: string[] }) => input.by.includes("lastErrorCode")
        ? [{ lastErrorCode: "PROVIDER_TIMEOUT", _count: { _all: 2 } }]
        : [{ status: "OPEN", _count: { _all: 3 } }, { status: "QUARANTINED", _count: { _all: 1 } }]),
      count: vi.fn(async () => 3),
      findFirst: vi.fn(async () => ({ nextCheckAt: new Date("2026-09-30T11:30:00.000Z"), providerCustomerId: "private" })),
    },
    paymentWebhookReceipt: {
      groupBy: vi.fn(async (input: { by: string[] }) => input.by.includes("lastErrorCode")
        ? [{ lastErrorCode: "private@example.com", _count: { _all: 4 } }]
        : [{ status: "PENDING", _count: { _all: 2 } }, { status: "QUARANTINED", _count: { _all: 1 } }]),
      count: vi.fn(async () => 2),
      findFirst: vi.fn(async () => ({ nextReconcileAt: new Date("2026-09-30T11:40:00.000Z"), signatureDigest: "secret" })),
    },
    subscription: {
      count: vi.fn(async () => 4),
      findFirst: vi.fn(async () => ({ nextReconcileAt: new Date("2026-09-30T11:50:00.000Z"), providerCustomerId: "secret" })),
      groupBy: vi.fn(async () => [{ reconciliationErrorCode: "CUSTOMER_OWNERSHIP_MISMATCH", _count: { _all: 1 } }]),
    },
    workerLease: { findUnique: vi.fn(async () => ({ holderId: null, heartbeatAt: null, expiresAt: null, fencingToken: 99n })) },
    workerRun: { findUnique: vi.fn(async () => ({ state: "FAILED", lastStartedAt: new Date("2026-09-30T11:20:00.000Z"), lastCompletedAt: new Date("2026-09-30T11:21:00.000Z"), lastHealthyCheckAt: new Date("2026-09-30T11:00:00.000Z"), lastHealthyApplyAt: new Date("2026-09-30T11:00:00.000Z"), lastInterruptedAt: null, lastErrorCode: "PROVIDER_UNAVAILABLE", lastSummary: { customerId: "secret" } })) },
  } as unknown as PrismaClient;
}

it("returns ADMIN-safe aggregate billing backlog and worker health", async () => {
  const result = await getBillingOperationsHealth(fixture());

  expect(result.healthy).toBe(false);
  expect(result.healthCodes).toEqual(["HEALTHY_APPLY_SLA_EXCEEDED", "HEALTHY_RUN_SLA_EXCEEDED", "LAST_RUN_UNHEALTHY", "OLDEST_DUE_AGE_SLA_EXCEEDED", "QUARANTINED_RECORDS"]);
  expect(result.queue).toMatchObject({ due: { checkouts: 3, webhooks: 2, subscriptions: 4 }, oldestDueAgeSeconds: 1_800 });
  expect(result.queue.errorCodes).toEqual([
    { code: "OTHER", count: 4 },
    { code: "PROVIDER_TIMEOUT", count: 2 },
    { code: "CUSTOMER_OWNERSHIP_MISMATCH", count: 1 },
  ]);
  expect(JSON.stringify(result)).not.toMatch(/private|secret|customerId|signatureDigest|fencingToken/i);
});

it("includes both real gateways in subscription backlog and does not mistake dry-runs for a running apply worker", async () => {
  const database = fixture();
  vi.mocked(database.workerRun.findUnique).mockResolvedValue({ state: "SUCCEEDED", lastHealthyCheckAt: now, lastHealthyApplyAt: null } as never);
  const result = await getBillingOperationsHealth(database);
  expect(database.subscription.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ provider: { in: ["stripe-compatible", "razorpay"] } }) }));
  expect(database.subscription.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ provider: { in: ["stripe-compatible", "razorpay"] } }) }));
  expect(result.healthCodes).toContain("WORKER_NEVER_APPLIED");
  expect(result.healthCodes).not.toContain("HEALTHY_RUN_SLA_EXCEEDED");
  expect(result.healthy).toBe(false);
});
