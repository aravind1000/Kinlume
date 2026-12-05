import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { badRequest, unauthenticated } from "@/lib/http/errors";
import { SAFETY_REPORT_REASONS } from "./pair-lifecycle";

export const PRESENCE_TTL_MS = 60_000;
export const PRESENCE_SNAPSHOT_LIMIT = 50;

const safeIdentifier = /^[A-Za-z0-9_-]{1,191}$/;

type PresenceTransaction = Pick<Prisma.TransactionClient, "$queryRaw" | "presenceState" | "user" | "contentRestriction">;
type PresenceDatabase = Readonly<{
  $transaction: <T>(operation: (tx: PresenceTransaction) => Promise<T>) => Promise<T>;
}>;

function runtimeDatabase(database?: PresenceDatabase): PresenceDatabase {
  return database ?? (prisma as unknown as PresenceDatabase);
}

function assertIdentifier(value: string, label: string): void {
  if (!safeIdentifier.test(value)) throw badRequest(`Invalid ${label}`);
}

async function databaseNow(tx: Pick<PresenceTransaction, "$queryRaw">): Promise<Date> {
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS "now"
  `;
  if (!clock?.now || !Number.isFinite(clock.now.getTime())) throw new Error("Database clock is unavailable");
  return clock.now;
}

export async function heartbeatPresence(userId: string, database?: PresenceDatabase): Promise<{
  online: true;
  expiresInSeconds: 60;
}> {
  assertIdentifier(userId, "presence owner");
  return runtimeDatabase(database).$transaction(async (tx) => {
    const now = await databaseNow(tx);
    const currentUser = await tx.user.findFirst({
      where: {
        id: userId,
        status: "ACTIVE",
        emailVerifiedAt: { not: null },
        adultEligibilityConfirmedAt: { not: null },
        onboardingCompleted: true,
      },
      select: { id: true },
    });
    if (!currentUser) throw unauthenticated();
    const expiresAt = new Date(now.getTime() + PRESENCE_TTL_MS);
    await tx.presenceState.upsert({
      where: { userId },
      create: { userId, heartbeatAt: now, expiresAt, updatedAt: now },
      update: { heartbeatAt: now, expiresAt, updatedAt: now },
    });
    return { online: true, expiresInSeconds: 60 };
  });
}

export async function getPresenceSnapshot(
  viewerId: string,
  userIds: readonly string[],
  database?: PresenceDatabase,
): Promise<{ onlineUserIds: string[] }> {
  assertIdentifier(viewerId, "presence viewer");
  if (!Array.isArray(userIds) || userIds.length > PRESENCE_SNAPSHOT_LIMIT) {
    throw badRequest(`Presence snapshots accept at most ${PRESENCE_SNAPSHOT_LIMIT} members`);
  }
  const unique = new Set<string>();
  for (const userId of userIds) {
    assertIdentifier(userId, "presence target");
    if (unique.has(userId)) throw badRequest("Presence target identifiers must be unique");
    unique.add(userId);
  }
  if (unique.size === 0) return { onlineUserIds: [] };

  return runtimeDatabase(database).$transaction(async (tx) => {
    const now = await databaseNow(tx);
    const viewer = await tx.user.findFirst({
      where: {
        id: viewerId,
        status: "ACTIVE",
        emailVerifiedAt: { not: null },
        adultEligibilityConfirmedAt: { not: null },
        onboardingCompleted: true,
      },
      select: { id: true, profile: { select: { id: true } } },
    });
    if (!viewer) return { onlineUserIds: [] };
    const records = await tx.user.findMany({
      where: {
        id: { in: [...unique] },
        status: "ACTIVE",
        emailVerifiedAt: { not: null },
        adultEligibilityConfirmedAt: { not: null },
        onboardingCompleted: true,
        presenceState: { is: { expiresAt: { gt: now } } },
        preference: { isNot: null },
        profile: { isNot: null },
        initiatedBlocks: { none: { blockedId: viewerId } },
        receivedBlocks: { none: { blockerId: viewerId } },
        submittedReports: {
          none: {
            reportedUserId: viewerId,
            status: { in: ["OPEN", "REVIEWING"] },
            reason: { in: [...SAFETY_REPORT_REASONS] },
          },
        },
        receivedReports: {
          none: {
            reporterId: viewerId,
            status: { in: ["OPEN", "REVIEWING"] },
            reason: { in: [...SAFETY_REPORT_REASONS] },
          },
        },
      },
      select: {
        id: true,
        profile: { select: { id: true } },
        discoverable: true,
        discoveryMode: true,
        preference: { select: { presenceVisibility: true, defaultProfileVisibility: true } },
        connectionsAsA: {
          where: { userBId: viewerId, status: "ACTIVE" },
          select: { id: true },
          take: 1,
        },
        connectionsAsB: {
          where: { userAId: viewerId, status: "ACTIVE" },
          select: { id: true },
          take: 1,
        },
      },
    });

    // Presence is a current identity projection: a previous heartbeat must not
    // disclose a removed member. Scope this check to the bounded snapshot,
    // rather than loading every moderation restriction on each heartbeat.
    const people = [viewer, ...records];
    const profileIds = people.flatMap((person) => person.profile ? [person.profile.id] : []);
    const restrictions = await tx.contentRestriction.findMany({
      where: {
        active: true,
        OR: [
          { subjectType: "USER", subjectId: { in: people.map(({ id }) => id) } },
          { subjectType: "PROFILE", subjectId: { in: profileIds } },
        ],
      },
      select: { subjectType: true, subjectId: true },
    });
    const restrictedUsers = new Set(restrictions.filter((row) => row.subjectType === "USER").map((row) => row.subjectId));
    const restrictedProfiles = new Set(restrictions.filter((row) => row.subjectType === "PROFILE").map((row) => row.subjectId));
    const identityRemoved = (person: { id: string; profile: { id: string } | null }) => restrictedUsers.has(person.id)
      || Boolean(person.profile && restrictedProfiles.has(person.profile.id));
    if (identityRemoved(viewer)) return { onlineUserIds: [] };

    const onlineUserIds = records.filter((record) => {
      if (identityRemoved(record)) return false;
      if (record.id === viewerId) return true;
      if (record.preference?.presenceVisibility === "CONNECTIONS") {
        return record.connectionsAsA.length > 0 || record.connectionsAsB.length > 0;
      }
      return record.preference?.presenceVisibility === "EVERYONE"
        && record.discoverable
        && record.discoveryMode === "VISIBLE"
        && record.preference.defaultProfileVisibility === "PUBLIC";
    }).map(({ id }) => id).sort();

    return { onlineUserIds };
  });
}
