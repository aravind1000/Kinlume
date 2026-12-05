import type { PlanCode, Prisma } from "@prisma/client";
import { getEnv } from "@/lib/config/env";

/** Enforce the paid-through date without a payment network call on hot paths. */
export async function resolveMeteredBillingPlan(tx: Prisma.TransactionClient, userId: string, fallback: PlanCode): Promise<PlanCode> {
  const provider = getEnv().PAYMENT_PROVIDER;
  const now = new Date();
  const active = await tx.subscription.findMany({
    where: { userId, provider, billingStatus: { in: ["ACTIVE", "TRIALING"] }, currentPeriodStart: { lte: now }, currentPeriodEnd: { gt: now } },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 2, select: { plan: { select: { code: true } } },
  });
  // Conflicting current entitlements need reconciliation. Never choose one
  // arbitrarily or fall back to a stale paid plan mirrored on the user row.
  if (active.length > 1) return "FREE";
  if (active.length === 1) return active[0]!.plan.code;
  const managed = await tx.subscription.findFirst({ where: { userId, ...(provider === "mock" ? { provider } : {}) }, select: { id: true } });
  // Preserve explicit grants, but never turn a previous mock/other-provider
  // subscription into paid access just because the selected gateway changed.
  return managed ? "FREE" : fallback;
}
