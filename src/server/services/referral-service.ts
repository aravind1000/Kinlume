import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { notFound } from "@/lib/http/errors";
import { getEnv } from "@/lib/config/env";
import { lockReferralEmail, referralEmailIdentity } from "./referral-attribution";
import { queueEmail } from "./engagement-outbox";

const publicReferralStatusOrder = ["INVITED", "REGISTERED", "ONBOARDED", "ACTIVE", "REWARDED"] as const;

export async function getReferralOverview(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { referralCode: true } });
  if (!user) throw notFound("User");
  const where = { inviterId: userId, status: { not: "CANCELLED" as const } };
  const rewarded: Prisma.ReferralWhereInput = { OR: [{ status: "REWARDED" }, { rewardedAt: { not: null } }] };
  const activated: Prisma.ReferralWhereInput = { OR: [{ status: "ACTIVE" }, { activatedAt: { not: null } }, rewarded] };
  const onboarded: Prisma.ReferralWhereInput = { OR: [{ status: "ONBOARDED" }, { onboardedAt: { not: null } }, activated] };
  const registered: Prisma.ReferralWhereInput = { OR: [{ status: "REGISTERED" }, { registeredAt: { not: null } }, onboarded] };
  const statusCounts = prisma.referral.groupBy({ by: ["status"], orderBy: { status: "asc" }, where: { inviterId: userId }, _count: { _all: true } });
  const rewardCounts = prisma.referral.groupBy({ by: ["rewardType"], orderBy: { rewardType: "asc" }, where: { ...where, ...rewarded, rewardType: { not: null } }, _count: { _all: true } });
  const [count, registeredCount, onboardedCount, activatedCount, rewardedCount, statuses, rewardGroups, recentActivity] = await prisma.$transaction([
    prisma.referral.count({ where: { inviterId: userId } }),
    prisma.referral.count({ where: { ...where, ...registered } }),
    prisma.referral.count({ where: { ...where, ...onboarded } }),
    prisma.referral.count({ where: { ...where, ...activated } }),
    prisma.referral.count({ where: { ...where, ...rewarded } }),
    statusCounts,
    rewardCounts,
    prisma.referral.findMany({ where: { inviterId: userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 10, select: { id: true, status: true, rewardType: true, createdAt: true, registeredAt: true, onboardedAt: true, activatedAt: true, rewardedAt: true } }),
  ], { isolationLevel: "RepeatableRead" });
  const foldedStatusCounts = statuses.reduce<Record<string, number>>((counts, group) => {
    const status = group.status === "CANCELLED" ? "INVITED" : group.status;
    counts[status] = (counts[status] ?? 0) + group._count._all;
    return counts;
  }, {});
  const counts = publicReferralStatusOrder.reduce<Record<string, number>>((ordered, status) => {
    const value = foldedStatusCounts[status];
    if (value !== undefined) ordered[status] = value;
    return ordered;
  }, {});
  return {
    code: user.referralCode,
    url: `${getEnv().NEXT_PUBLIC_APP_URL}/signup?ref=${encodeURIComponent(user.referralCode)}`,
    count,
    counts,
    milestones: { invited: count, registered: registeredCount, onboarded: onboardedCount, activated: activatedCount, rewarded: rewardedCount },
    rewards: rewardGroups.flatMap((group) => group.rewardType ? [{ type: group.rewardType, count: group._count._all }] : []),
    // Cancellation is internal attribution state. Exposing it after an invite
    // would reveal whether the targeted address already owns an account.
    recentActivity: recentActivity.map((activity) => activity.status === "CANCELLED"
      ? { ...activity, status: "INVITED" as const, rewardType: null, registeredAt: null, onboardedAt: null, activatedAt: null, rewardedAt: null }
      : activity),
  };
}

export async function inviteReferral(userId: string, email: string) {
  const identity = referralEmailIdentity(email);
  const referral = await prisma.$transaction(async (tx) => {
    await lockReferralEmail(tx, identity.hash);
    const user = await tx.user.findUnique({ where: { id: userId, status: "ACTIVE" }, select: { referralCode: true, profile: { select: { firstName: true } } } });
    if (!user) throw notFound("User");
    const existingAccount = await tx.user.findUnique({ where: { email: identity.email }, select: { id: true } });
    // Reuse only unclaimed audit rows. Later invitations cannot overwrite a
    // registered/rewarded attribution belonging to the recipient.
    const reusable = await tx.referral.findFirst({
      where: {
        inviterId: userId, invitedEmailHash: identity.hash, recipientId: null,
        rewardType: null, registeredAt: null, onboardedAt: null, activatedAt: null, rewardedAt: null,
        status: { in: ["INVITED", "CANCELLED"] },
      },
      // INVITED precedes CANCELLED in the enum: prefer an existing pending row
      // over an older cancelled attempt retained by the cleanup migration.
      orderBy: [{ status: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true, inviteRevision: true },
    });
    const status = existingAccount ? "CANCELLED" as const : "INVITED" as const;
    // Reuse the original immutable delivery snapshot. Rebuilding the same job
    // key from a later profile name would correctly collide in the outbox.
    if (reusable?.status === "INVITED" && status === "INVITED") {
      return { id: reusable.id, inviteRevision: reusable.inviteRevision };
    }
    const renewsCancelledInvitation = reusable?.status === "CANCELLED" && status === "INVITED";
    const data = {
      status,
      code: user.referralCode,
      ...(renewsCancelledInvitation ? { inviteRevision: { increment: 1 } } : {}),
    };
    const referral = reusable
      ? await tx.referral.update({ where: { id: reusable.id }, data, select: { id: true, inviteRevision: true } })
      : await tx.referral.create({
          data: { status, code: user.referralCode, inviterId: userId, invitedEmailHash: identity.hash },
          select: { id: true, inviteRevision: true },
        });
    if (status === "INVITED") {
      await queueEmail(tx, {
        idempotencyKey: `email.referral:${referral.id}:${referral.inviteRevision}`,
        recipient: identity.email,
        requestedByUserId: userId,
        category: "CONNECTIONS",
        authorizationType: "REFERRAL",
        sourceId: referral.id,
        templateKey: "REFERRAL_INVITATION",
        templateVersion: 1,
        templateData: {
          inviterName: user.profile?.firstName ?? "Someone",
          referralCode: user.referralCode,
        },
      });
    }
    return referral;
  });
  // This delivery response does not disclose whether an account exists.
  return { id: referral.id, status: "INVITED" as const };
}
