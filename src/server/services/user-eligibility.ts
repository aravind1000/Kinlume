import { Prisma } from "@prisma/client";

function unsafeReportFilter(viewerId: string): Prisma.ReportListRelationFilter {
  return {
    none: {
      reporterId: viewerId,
      status: { in: ["OPEN", "REVIEWING"] },
      reason: { in: ["HARASSMENT", "SCAM", "UNSAFE_BEHAVIOR", "IMPERSONATION"] },
    },
  };
}

/** Conditions required before another member's public content may be surfaced. */
export function publicActorWhere(viewerId: string): Prisma.UserWhereInput {
  return {
    status: "ACTIVE",
    emailVerifiedAt: { not: null },
    onboardingCompleted: true,
    initiatedBlocks: { none: { blockedId: viewerId } },
    receivedBlocks: { none: { blockerId: viewerId } },
    // An unreviewed report is a personal safety signal, not a global ban. A
    // single reporter must never be able to remove another member for everyone.
    receivedReports: unsafeReportFilter(viewerId),
  };
}

/** Additional conditions for person discovery and unsolicited contact. */
export function discoverableUserWhere(viewerId: string): Prisma.UserWhereInput {
  return {
    ...publicActorWhere(viewerId),
    discoverable: true,
    discoveryMode: "VISIBLE",
  };
}
