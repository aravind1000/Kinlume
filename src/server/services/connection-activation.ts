import { Prisma } from "@prisma/client";

export async function applyConnectionActivationEffects(
  tx: Prisma.TransactionClient,
  input: {
    connectionId: string;
    userAId: string;
    userBId: string;
    matchId?: string;
    matchIds?: readonly string[];
    source: "identified-request" | "anonymous-reveal";
  },
) {
  const now = new Date();
  if (input.matchId) {
    await tx.match.update({ where: { id: input.matchId }, data: { status: "ACCEPTED", acceptedAt: now } });
  } else if (input.matchIds?.length) {
      const matchIds = [...input.matchIds].sort();
      await tx.$queryRaw`SELECT "id" FROM "Match" WHERE "id" IN (${Prisma.join(matchIds)}) ORDER BY "id" FOR UPDATE`;
      await tx.match.updateMany({ where: { id: { in: matchIds }, status: { in: ["GENERATED", "SHOWN", "VIEWED", "SAVED"] } }, data: { status: "ACCEPTED", acceptedAt: now } });
  }
  await tx.analyticsEvent.createMany({ data: [
    { userId: input.userAId, type: "CONNECTION_CREATED", metadata: { connectionId: input.connectionId, source: input.source } },
    { userId: input.userBId, type: "CONNECTION_CREATED", metadata: { connectionId: input.connectionId, source: input.source } },
  ] });
  const referralRows = await tx.referral.findMany({
    where: { recipientId: { in: [input.userAId, input.userBId] }, status: { in: ["ONBOARDED", "ACTIVE"] }, rewardedAt: null },
    select: { id: true, status: true, activatedAt: true },
    orderBy: { id: "asc" },
  });
  if (referralRows.length) {
    const referralIds = referralRows.map(({ id }) => id);
    await tx.$queryRaw`SELECT "id" FROM "Referral" WHERE "id" IN (${Prisma.join(referralIds)}) ORDER BY "id" FOR UPDATE`;
    for (const referral of referralRows) {
      await tx.referral.updateMany({
        where: { id: referral.id, status: referral.status, rewardedAt: null },
        data: {
          status: "REWARDED",
          rewardType: "EXTRA_DISCOVERIES",
          rewardedAt: now,
          ...(!referral.activatedAt ? { activatedAt: now } : {}),
        },
      });
    }
  }

  for (const [recipient, actor] of [[input.userAId, input.userBId], [input.userBId, input.userAId]] as const) {
    const existingSignal = await tx.reputationSignal.findFirst({ where: { userId: recipient, type: "SUCCESSFUL_CONNECTION", referenceId: input.connectionId }, select: { id: true } });
    if (existingSignal) continue;
    await tx.reputationSignal.create({ data: { userId: recipient, actorId: actor, category: "RELIABILITY", type: "SUCCESSFUL_CONNECTION", points: 2, referenceId: input.connectionId, metadata: { source: input.source } } });
    await tx.reputation.upsert({ where: { userId_category: { userId: recipient, category: "RELIABILITY" } }, create: { userId: recipient, category: "RELIABILITY", score: 52, signalCount: 1 }, update: { score: { increment: 2 }, signalCount: { increment: 1 } } });
  }
}
