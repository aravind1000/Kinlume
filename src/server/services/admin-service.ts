import type { AccountStatus, ModerationActionType, Prisma, ReportStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { forbidden } from "@/lib/http/errors";
import type { SessionRole } from "@/lib/auth/session";

export function assertAdminUserActionAllowed(
  actorRole: SessionRole,
  targetRole: SessionRole,
  action: "SUSPEND" | "BAN" | "RESTORE" | "FLAG" | "WARN",
): void {
  if (actorRole === "MODERATOR") {
    if (!["FLAG", "WARN"].includes(action)) throw forbidden("Only administrators can change account status");
    if (targetRole !== "USER") throw forbidden("Moderators cannot act on equal or higher privileged accounts");
  }
  if (actorRole === "ADMIN" && targetRole === "ADMIN" && ["SUSPEND", "BAN", "RESTORE"].includes(action)) {
    throw forbidden("Administrators cannot change another administrator's account status");
  }
}

function since(days: number): Date { return new Date(Date.now() - days * 24 * 60 * 60_000); }

type AdminUserProjectionInput = {
  id: string;
  role: string;
  status: string;
  onboardingCompleted: boolean;
  planCode: string;
  createdAt: Date;
  lastActiveAt: Date | null;
  profile: ({ firstName?: string | null; lastName?: string | null; headline?: string | null } & Record<string, unknown>) | null;
  moderationActions?: Array<({ id?: string; type?: ModerationActionType; createdAt?: Date } & Record<string, unknown>)>;
  _count: { receivedReports: number };
};

export function projectAdminUserSummary(row: AdminUserProjectionInput & Record<string, unknown>) {
  const first = row.profile?.firstName?.trim() || "Kinlume";
  const last = row.profile?.lastName?.trim() || "member";
  const actions = row.moderationActions ?? [];
  const selectedAccountAction = actions.find(({ type }) => type === "BAN") ?? actions.find(({ type }) => type === "SUSPEND") ?? null;
  const effectiveAccountAction = selectedAccountAction?.id && selectedAccountAction.type && selectedAccountAction.createdAt
    ? { id: selectedAccountAction.id, type: selectedAccountAction.type, createdAt: selectedAccountAction.createdAt }
    : null;
  return {
    id: row.id,
    displayName: `${first} ${last ? `${last[0]}.` : ""}`.trim(),
    initials: `${first[0] ?? "N"}${last[0] ?? ""}`.toUpperCase(),
    headline: row.profile?.headline?.trim() || null,
    role: row.role,
    status: row.status,
    planCode: row.planCode,
    onboardingCompleted: row.onboardingCompleted,
    reportCount: row._count.receivedReports,
    createdAt: row.createdAt,
    lastActiveAt: row.lastActiveAt,
    effectiveAccountAction,
  };
}

type AdminReportProjectionInput = {
  id: string;
  targetType: string;
  targetId: string;
  reason: string;
  status: string;
  createdAt: Date;
  actions?: Array<({ id?: string; type?: ModerationActionType; subjectType?: string | null; createdAt?: Date } & Record<string, unknown>)>;
  reportedUser: null | {
    id: string;
    role: string;
    status: string;
    profile: { firstName?: string | null; lastName?: string | null; headline?: string | null } | null;
  };
};

export function projectAdminReportSummary(row: AdminReportProjectionInput & Record<string, unknown>) {
  const first = row.reportedUser?.profile?.firstName?.trim() || "Reported";
  const last = row.reportedUser?.profile?.lastName?.trim() || "member";
  const actions = row.actions ?? [];
  const selectedAction = actions.find(({ type }) => type === "BAN")
    ?? actions.find(({ type }) => type === "SUSPEND")
    ?? actions.find(({ type }) => type === "REMOVE_CONTENT")
    ?? null;
  const effectiveAction = selectedAction?.id && selectedAction.type && selectedAction.createdAt
    ? { id: selectedAction.id, type: selectedAction.type, subjectType: selectedAction.subjectType ?? null, createdAt: selectedAction.createdAt }
    : null;
  return {
    id: row.id,
    targetType: row.targetType,
    targetId: row.targetId,
    reason: row.reason,
    status: row.status,
    createdAt: row.createdAt,
    subject: row.reportedUser ? {
      id: row.reportedUser.id,
      displayName: `${first} ${last ? `${last[0]}.` : ""}`.trim(),
      headline: row.reportedUser.profile?.headline?.trim() || null,
      role: row.reportedUser.role,
      status: row.reportedUser.status,
    } : null,
    effectiveAction,
  };
}

export async function listAdminUsers(input: { status?: AccountStatus; query?: string; limit: number }) {
  const users = await prisma.user.findMany({
    where: {
      ...(input.status ? { status: input.status } : {}),
      ...(input.query ? { OR: [
        { email: { contains: input.query, mode: "insensitive" as const } },
        { profile: { is: { firstName: { contains: input.query, mode: "insensitive" as const } } } },
        { profile: { is: { lastName: { contains: input.query, mode: "insensitive" as const } } } },
      ] } : {}),
    },
    select: {
      id: true,
      role: true,
      status: true,
      onboardingCompleted: true,
      planCode: true,
      createdAt: true,
      lastActiveAt: true,
      profile: { select: { firstName: true, lastName: true, headline: true } },
      moderationActions: {
        where: { effective: true, type: { in: ["BAN", "SUSPEND"] } },
        select: { id: true, type: true, createdAt: true },
        orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
        take: 10,
      },
      _count: { select: { receivedReports: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: Math.min(100, Math.max(1, input.limit)),
  });
  return users.map((row) => projectAdminUserSummary(row));
}

export async function adminMetrics() {
  const attributed: Prisma.ReferralWhereInput = { status: { not: "CANCELLED" } };
  const rewarded: Prisma.ReferralWhereInput = { OR: [{ status: "REWARDED" }, { rewardedAt: { not: null } }] };
  const activated: Prisma.ReferralWhereInput = { OR: [{ status: "ACTIVE" }, { activatedAt: { not: null } }, rewarded] };
  const referralOnboarded: Prisma.ReferralWhereInput = { OR: [{ status: "ONBOARDED" }, { onboardedAt: { not: null } }, activated] };
  const registered: Prisma.ReferralWhereInput = { OR: [{ status: "REGISTERED" }, { registeredAt: { not: null } }, referralOnboarded] };
  const [users, newRegistrations, onboarded, matchesGenerated, acceptedMatches, connections, messages, opportunities, applications, acceptedApplications, circles, eventRsvps, openReports, dauRows, wauRows, mauRows, startedConversations, ratedConnectionRows, positiveConnectionRows, circleActivity, constellationsCreated, aiRequests, aiFallbacks, retentionCandidates, referralRegistered, referralOnboardedCount, referralActivated, referralRewarded] = await Promise.all([
    prisma.user.count({ where: { status: "ACTIVE" } }),
    prisma.user.count({ where: { createdAt: { gte: since(30) } } }),
    prisma.user.count({ where: { status: "ACTIVE", onboardingCompleted: true } }),
    prisma.match.count(),
    prisma.match.count({ where: { status: "ACCEPTED" } }),
    prisma.connection.count({ where: { status: "ACTIVE" } }),
    prisma.message.count({ where: { deletedAt: null } }),
    prisma.opportunity.count(),
    prisma.opportunityApplication.count(),
    prisma.opportunityApplication.count({ where: { status: "ACCEPTED" } }),
    prisma.circle.count(),
    prisma.eventAttendee.count({ where: { status: { in: ["RSVP", "ATTENDING"] } } }),
    prisma.report.count({ where: { status: { in: ["OPEN", "REVIEWING"] } } }),
    prisma.analyticsEvent.groupBy({ by: ["userId"], where: { userId: { not: null }, createdAt: { gte: since(1) } } }),
    prisma.analyticsEvent.groupBy({ by: ["userId"], where: { userId: { not: null }, createdAt: { gte: since(7) } } }),
    prisma.analyticsEvent.groupBy({ by: ["userId"], where: { userId: { not: null }, createdAt: { gte: since(30) } } }),
    prisma.conversation.count({ where: { connectionId: { not: null }, messages: { some: { type: "TEXT", deletedAt: null } } } }),
    prisma.connectionFeedback.groupBy({ by: ["connectionId"] }),
    prisma.connectionFeedback.groupBy({ by: ["connectionId"], where: { rating: { in: ["EXTREMELY_USEFUL", "USEFUL"] } } }),
    prisma.circlePost.count({ where: { createdAt: { gte: since(30) } } }),
    prisma.constellation.count({ where: { createdAt: { gte: since(30) } } }),
    prisma.aIRequest.count({ where: { createdAt: { gte: since(30) } } }),
    prisma.aIRequest.count({ where: { createdAt: { gte: since(30) }, usedFallback: true } }),
    prisma.relationship.findMany({ where: { createdAt: { lte: since(30) } }, select: { createdAt: true, lastInteractionAt: true } }),
    prisma.referral.count({ where: { ...attributed, ...registered } }),
    prisma.referral.count({ where: { ...attributed, ...referralOnboarded } }),
    prisma.referral.count({ where: { ...attributed, ...activated } }),
    prisma.referral.count({ where: { ...attributed, ...rewarded } }),
  ]);
  const percent = (numerator: number, denominator: number): number | null => denominator ? Math.round(numerator / denominator * 1_000) / 10 : null;
  const retained30Day = retentionCandidates.filter(({ createdAt, lastInteractionAt }) => lastInteractionAt && lastInteractionAt.getTime() >= createdAt.getTime() + 30 * 24 * 60 * 60_000).length;
  return {
    users: { total: users, newRegistrations, onboardingCompletionRate: users ? Math.round(onboarded / users * 1000) / 10 : 0, dau: dauRows.length, wau: wauRows.length, mau: mauRows.length },
    matching: { generated: matchesGenerated, accepted: acceptedMatches, acceptanceRate: matchesGenerated ? Math.round(acceptedMatches / matchesGenerated * 1000) / 10 : 0, activeConnections: connections },
    engagement: { messages, opportunities, applications, circles, circleActivity30d: circleActivity, eventRsvps, constellationsCreated30d: constellationsCreated },
    ai: { requests30d: aiRequests, fallbacks30d: aiFallbacks, fallbackRate: percent(aiFallbacks, aiRequests) },
    northStar: {
      MeaningfulConnectionsPerActiveUser: mauRows.length ? Math.round(positiveConnectionRows.length / mauRows.length * 100) / 100 : null,
      SuccessfulConnectionRate: percent(positiveConnectionRows.length, connections),
      PositiveConnectionRate: percent(positiveConnectionRows.length, ratedConnectionRows.length),
      ConversationStartRate: percent(startedConversations, connections),
      ConversationCompletionRate: percent(ratedConnectionRows.length, startedConversations),
      OpportunityConversionRate: percent(acceptedApplications, applications),
      "30DayRelationshipRetention": percent(retained30Day, retentionCandidates.length),
    },
    referrals: {
      registered: referralRegistered,
      onboarded: referralOnboardedCount,
      activated: referralActivated,
      rewarded: referralRewarded,
      activationRate: percent(referralActivated, referralRegistered),
    },
    safety: { openReports },
  };
}

export async function listAdminReports(status?: ReportStatus) {
  const reports = await prisma.report.findMany({
    where: status ? { status } : undefined,
    select: {
      id: true,
      targetType: true,
      targetId: true,
      reason: true,
      status: true,
      createdAt: true,
      actions: {
        where: { effective: true, type: { in: ["BAN", "SUSPEND", "REMOVE_CONTENT"] } },
        select: { id: true, type: true, subjectType: true, createdAt: true },
        orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
        take: 10,
      },
      reportedUser: { select: { id: true, role: true, status: true, profile: { select: { firstName: true, lastName: true, headline: true } } } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 100,
  });
  return reports.map((row) => projectAdminReportSummary(row));
}
