import type { ModerationSubjectType, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { notFound } from "@/lib/http/errors";

type RestrictionDatabase = Pick<PrismaClient, "contentRestriction">;
type UserRestrictionDatabase = Pick<PrismaClient, "contentRestriction" | "profile">;

export type ActiveRestrictionSet = Readonly<{
  has(subjectType: ModerationSubjectType, subjectId: string): boolean;
  ids(subjectType: ModerationSubjectType): ReadonlySet<string>;
}>;

export const identityModerationSubjects = ["USER", "PROFILE", "STORAGE_OBJECT"] as const;

/** Apply removals before field privacy is projected into a small identity card. */
export function projectModeratedIdentity<T extends {
  id: string;
  profile: { id?: string; avatarStorageObjectId?: string | null; avatarUrl: string | null } | null;
}>(user: T, restrictions: ActiveRestrictionSet): T {
  if (restrictions.has("USER", user.id) || (user.profile?.id && restrictions.has("PROFILE", user.profile.id))) {
    return { ...user, profile: null };
  }
  if (user.profile?.avatarStorageObjectId && restrictions.has("STORAGE_OBJECT", user.profile.avatarStorageObjectId)) {
    return { ...user, profile: { ...user.profile, avatarUrl: null } };
  }
  return user;
}

export const conversationModerationSubjects = ["CONVERSATION", "CIRCLE", "EVENT", "CONSTELLATION"] as const;

type ModeratedConversation = { id: string; circleId?: string | null; eventId?: string | null; constellationId?: string | null };

export function isConversationModerated(conversation: ModeratedConversation, restrictions: ActiveRestrictionSet): boolean {
  return restrictions.has("CONVERSATION", conversation.id)
    || Boolean(conversation.circleId && restrictions.has("CIRCLE", conversation.circleId))
    || Boolean(conversation.eventId && restrictions.has("EVENT", conversation.eventId))
    || Boolean(conversation.constellationId && restrictions.has("CONSTELLATION", conversation.constellationId));
}

export async function assertConversationModerationVisible(conversation: ModeratedConversation, database: RestrictionDatabase = prisma): Promise<void> {
  await assertModeratedSubjectVisible("CONVERSATION", conversation.id, database);
  if (conversation.circleId) await assertModeratedSubjectVisible("CIRCLE", conversation.circleId, database);
  if (conversation.eventId) await assertModeratedSubjectVisible("EVENT", conversation.eventId, database);
  if (conversation.constellationId) await assertModeratedSubjectVisible("CONSTELLATION", conversation.constellationId, database);
}

function key(subjectType: ModerationSubjectType, subjectId: string): string {
  return `${subjectType}\0${subjectId}`;
}

export async function activeRestrictionSet(
  subjectTypes: readonly ModerationSubjectType[],
  database: RestrictionDatabase = prisma,
): Promise<ActiveRestrictionSet> {
  const uniqueTypes = [...new Set(subjectTypes)];
  if (uniqueTypes.length === 0) {
    return { has: () => false, ids: () => new Set() };
  }
  const rows = await database.contentRestriction.findMany({
    where: { active: true, subjectType: { in: uniqueTypes } },
    select: { subjectType: true, subjectId: true },
  });
  const keys = new Set(rows.map((row) => key(row.subjectType, row.subjectId)));
  const idsByType = new Map<ModerationSubjectType, Set<string>>();
  for (const row of rows) {
    const ids = idsByType.get(row.subjectType) ?? new Set<string>();
    ids.add(row.subjectId);
    idsByType.set(row.subjectType, ids);
  }
  return {
    has: (subjectType, subjectId) => keys.has(key(subjectType, subjectId)),
    ids: (subjectType) => idsByType.get(subjectType) ?? new Set(),
  };
}

export function filterModeratedSubjects<T extends { id: string }>(
  records: readonly T[],
  subjectType: ModerationSubjectType,
  restrictions: ActiveRestrictionSet,
): T[] {
  return records.filter(({ id }) => !restrictions.has(subjectType, id));
}

export async function assertModeratedSubjectVisible(
  subjectType: ModerationSubjectType,
  subjectId: string,
  database: RestrictionDatabase = prisma,
): Promise<void> {
  const restricted = await database.contentRestriction.findFirst({
    where: { subjectType, subjectId, active: true },
    select: { id: true },
  });
  if (restricted) throw notFound("Content");
}

/** Resolves account, profile, and identity-graph restrictions to user IDs. */
export async function moderationExcludedUserIds(
  database: UserRestrictionDatabase = prisma,
): Promise<ReadonlySet<string>> {
  const restrictions = await activeRestrictionSet(["USER", "PROFILE", "PROFILE_GRAPH"], database);
  const excluded = new Set<string>([
    ...restrictions.ids("USER"),
    // PROFILE_GRAPH writers are keyed by user ID so the graph can be removed
    // independently from the public identity card.
    ...restrictions.ids("PROFILE_GRAPH"),
  ]);
  const profileIds = [...restrictions.ids("PROFILE")];
  if (profileIds.length) {
    const profiles = await database.profile.findMany({ where: { id: { in: profileIds } }, select: { userId: true } });
    for (const profile of profiles) excluded.add(profile.userId);
  }
  return excluded;
}

const sourceSubjects = {
  USER: "USER",
  CONNECTION_REQUEST: "CONNECTION_REQUEST",
  CONVERSATION: "CONVERSATION",
  MESSAGE: "MESSAGE",
  ANONYMOUS_INTRODUCTION: "ANONYMOUS_INTRODUCTION",
  OPPORTUNITY: "OPPORTUNITY",
  OPPORTUNITY_APPLICATION: "OPPORTUNITY_APPLICATION",
  CIRCLE: "CIRCLE",
  CIRCLE_POST: "CIRCLE_POST",
  CIRCLE_COMMENT: "CIRCLE_COMMENT",
  EVENT: "EVENT",
  CONSTELLATION: "CONSTELLATION",
  CONSTELLATION_MESSAGE: "CONSTELLATION_MESSAGE",
} as const satisfies Partial<Record<string, ModerationSubjectType>>;

export const moderationEngagementSourcePairs = Object.freeze(
  Object.entries(sourceSubjects).map(([sourceType, subjectType]) => ({ sourceType, subjectType })),
);

export function moderationSubjectForSource(sourceType: string): ModerationSubjectType | null {
  return sourceSubjects[sourceType as keyof typeof sourceSubjects] ?? null;
}
