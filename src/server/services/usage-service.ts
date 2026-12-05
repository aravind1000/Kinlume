import { Prisma, type PlanCode, type UsageType } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { evaluateUsage, getReferralAllowance, getUsageWindow } from "@/domain/plans";
import { planLimit } from "@/lib/http/errors";
import { resolveMeteredBillingPlan } from "./billing-entitlements";

export async function consumeUsageWithClient(
  tx: Prisma.TransactionClient,
  userId: string,
  planCode: PlanCode,
  type: UsageType,
  quantity = 1,
) {
  const { start, end } = getUsageWindow(type);
  const [effectivePlan, current, referralBonuses] = await Promise.all([resolveMeteredBillingPlan(tx, userId, planCode), tx.usageRecord.findUnique({
      where: { userId_type_windowStart: { userId, type, windowStart: start } },
    }), type === "DAILY_DISCOVERY" || type === "AI_QUERY" ? tx.referral.count({ where: { inviterId: userId, status: "REWARDED", rewardType: type === "DAILY_DISCOVERY" ? "EXTRA_DISCOVERIES" : "EXTRA_AI_USAGE" } }) : Promise.resolve(0)]);
    const bonusAllowance = getReferralAllowance(type, referralBonuses);
    const decision = evaluateUsage(effectivePlan, type, current?.quantity ?? 0, quantity, bonusAllowance);
    if (!decision.allowed) {
      throw planLimit(`${type.toLowerCase().replaceAll("_", " ")} limit reached for your ${effectivePlan} plan`);
    }
    const usage = await tx.usageRecord.upsert({
      where: { userId_type_windowStart: { userId, type, windowStart: start } },
      create: { userId, type, windowStart: start, windowEnd: end, quantity },
      update: { quantity: { increment: quantity }, windowEnd: end },
    });
  return { ...decision, used: usage.quantity, remaining: decision.limit === null ? null : Math.max(0, decision.limit - usage.quantity) };
}

export async function consumeUsage(
  userId: string,
  planCode: PlanCode,
  type: UsageType,
  quantity = 1,
) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(
        (tx) => consumeUsageWithClient(tx, userId, planCode, type, quantity),
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2034" || attempt === 2) throw error;
    }
  }
  throw new Error("Usage transaction retry exhausted");
}
