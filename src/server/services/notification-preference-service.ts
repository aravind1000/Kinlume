import {
  Prisma,
  type NotificationCategory,
  type NotificationDeliveryMode,
  type NotificationSetting,
  type PrismaClient,
} from "@prisma/client";
import { badRequest, conflict, notFound } from "@/lib/http/errors";
import { prisma } from "@/lib/db/prisma";
import {
  NOTIFICATION_CATEGORIES,
  isEssentialNotificationCategory,
} from "./notification-category-registry";
import { readNotificationUnsubscribeToken } from "./notification-unsubscribe-token";

const CURRENT_MIGRATION_VERSION = 1;
const MAX_REVISION = 9_223_372_036_854_775_807n;

type Database = Pick<PrismaClient, "$transaction">;
type Transaction = Prisma.TransactionClient;
type LegacySetting = Pick<
  NotificationSetting,
  | "emailEnabled"
  | "newMatches"
  | "connectionRequests"
  | "messages"
  | "opportunityMatches"
  | "circleActivity"
  | "eventReminders"
  | "aiRecommendations"
  | "quietHoursStart"
  | "quietHoursEnd"
>;

export type NotificationModes = Record<NotificationCategory, NotificationDeliveryMode>;

export type NotificationPreferenceDto = Readonly<{
  revision: string;
  globalEmailUnsubscribed: boolean;
  globalEmailUnsubscribedAt: string | null;
  timezone: string;
  timezoneSource: "PROFILE" | "UTC_FALLBACK";
  quietHoursStartMinute: number | null;
  quietHoursEndMinute: number | null;
  categories: ReadonlyArray<Readonly<{
    category: NotificationCategory;
    mode: NotificationDeliveryMode;
    locked: boolean;
  }>>;
}>;

export type NotificationPreferencePatch = Readonly<{
  revision: string;
  globalEmailUnsubscribed?: boolean;
  quietHoursStartMinute?: number | null;
  quietHoursEndMinute?: number | null;
  categories?: ReadonlyArray<Readonly<{
    category: NotificationCategory;
    mode: NotificationDeliveryMode;
  }>>;
}>;

type LockedUser = Readonly<{
  now: Date;
  status: string;
  timezone: string | null;
}>;

function emptyModes(mode: NotificationDeliveryMode): NotificationModes {
  return Object.fromEntries(NOTIFICATION_CATEGORIES.map((category) => [category, mode])) as NotificationModes;
}

export function legacyModesFromSetting(setting: LegacySetting): NotificationModes {
  return {
    CONNECTIONS: setting.connectionRequests ? "IMMEDIATE" : "OFF",
    MESSAGES: setting.messages ? "IMMEDIATE" : "OFF",
    OPPORTUNITIES: setting.opportunityMatches ? "IMMEDIATE" : "OFF",
    CIRCLES: setting.circleActivity ? "IMMEDIATE" : "OFF",
    EVENTS: setting.eventReminders ? "IMMEDIATE" : "OFF",
    CONSTELLATIONS: "IMMEDIATE",
    // Legacy exposed two overlapping recommendation switches. Preserve an
    // opt-out from either one instead of silently broadening email delivery.
    RECOMMENDATIONS: setting.newMatches && setting.aiRecommendations ? "IMMEDIATE" : "OFF",
    SECURITY: "IMMEDIATE",
    LEGAL: "IMMEDIATE",
  };
}

export function legacyWriteFromPreferences(input: Readonly<{
  globallyUnsubscribed: boolean;
  modes: NotificationModes;
  quietHoursStartMinute: number | null;
  quietHoursEndMinute: number | null;
}>): Pick<NotificationSetting,
  | "emailEnabled"
  | "newMatches"
  | "connectionRequests"
  | "messages"
  | "opportunityMatches"
  | "circleActivity"
  | "eventReminders"
  | "aiRecommendations"
  | "quietHoursStart"
  | "quietHoursEnd"
> {
  const recommendationsEnabled = input.modes.RECOMMENDATIONS !== "OFF";
  const quietHoursStart = input.quietHoursStartMinute === null
    ? null
    : Math.floor(input.quietHoursStartMinute / 60);
  // Widen the legacy whole-hour interval so an old worker cannot deliver
  // inside the member's newer minute-precise quiet interval.
  const quietHoursEnd = input.quietHoursEndMinute === null
    ? null
    : Math.ceil(input.quietHoursEndMinute / 60);
  return {
    emailEnabled: !input.globallyUnsubscribed,
    newMatches: recommendationsEnabled,
    connectionRequests: input.modes.CONNECTIONS !== "OFF",
    messages: input.modes.MESSAGES !== "OFF",
    opportunityMatches: input.modes.OPPORTUNITIES !== "OFF",
    circleActivity: input.modes.CIRCLES !== "OFF",
    eventReminders: input.modes.EVENTS !== "OFF",
    aiRecommendations: recommendationsEnabled,
    quietHoursStart,
    quietHoursEnd,
  };
}

export function parseNotificationPreferenceRevision(value: string): bigint {
  if (!/^[1-9]\d{0,18}$/.test(value)) throw badRequest("Notification preference revision is invalid");
  const revision = BigInt(value);
  if (revision > MAX_REVISION) throw badRequest("Notification preference revision is invalid");
  return revision;
}

export function resolveNotificationPreferenceTimezone(timezone: string | null | undefined): {
  timezone: string;
  timezoneSource: "PROFILE" | "UTC_FALLBACK";
} {
  if (timezone) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: timezone }).format(new Date(0));
      return { timezone, timezoneSource: "PROFILE" };
    } catch {
      // Invalid or stale profile timezone identifiers deliberately use UTC.
    }
  }
  return { timezone: "UTC", timezoneSource: "UTC_FALLBACK" };
}

function legacyQuietHours(setting: LegacySetting): { start: number | null; end: number | null } {
  const { quietHoursStart: start, quietHoursEnd: end } = setting;
  if (
    start === null
    || end === null
    || !Number.isInteger(start)
    || !Number.isInteger(end)
    || start < 0
    || start > 23
    || end < 0
    || end > 24
    || start === end
  ) return { start: null, end: null };
  return { start: start * 60, end: end === 24 ? 1_439 : end * 60 };
}

async function lockUser(tx: Transaction, userId: string): Promise<LockedUser> {
  const rows = await tx.$queryRaw<Array<LockedUser>>(Prisma.sql`
    SELECT
      clock_timestamp() AS "now",
      "user"."status"::text AS "status",
      "profile"."timezone" AS "timezone"
    FROM "User" AS "user"
    LEFT JOIN "Profile" AS "profile" ON "profile"."userId" = "user"."id"
    WHERE "user"."id" = ${userId}
    FOR UPDATE OF "user"
  `);
  const row = rows[0];
  if (!row) throw notFound("Account");
  return row;
}

async function lockPreferenceState(tx: Transaction, userId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ revision: bigint }>>(Prisma.sql`
    SELECT "revision"
    FROM "NotificationPreferenceState"
    WHERE "userId" = ${userId}
    FOR UPDATE
  `);
  if (rows.length !== 1) throw new Error("Notification preference state lock was lost");
}

function modesFromRows(rows: ReadonlyArray<{ category: NotificationCategory; mode: NotificationDeliveryMode }>): NotificationModes {
  const modes = emptyModes("IMMEDIATE");
  for (const row of rows) modes[row.category] = row.mode;
  modes.SECURITY = "IMMEDIATE";
  modes.LEGAL = "IMMEDIATE";
  return modes;
}

export async function ensureNotificationPreferences(
  tx: Transaction,
  userId: string,
): Promise<LockedUser> {
  const user = await lockUser(tx, userId);
  const legacy = await tx.notificationSetting.upsert({
    where: { userId },
    create: { userId },
    update: {},
  });
  await tx.$queryRaw(Prisma.sql`
    SELECT "id" FROM "NotificationSetting" WHERE "userId" = ${userId} FOR UPDATE
  `);

  const existing = await tx.notificationPreferenceState.findUnique({
    where: { userId },
    include: { preferences: true },
  });
  if (existing && existing.migrationVersion > CURRENT_MIGRATION_VERSION) {
    throw new Error("Notification preference migration version is not supported");
  }
  if (!existing) {
    const modes = legacyModesFromSetting(legacy);
    const quiet = legacyQuietHours(legacy);
    await tx.notificationPreferenceState.create({
      data: {
        userId,
        revision: 1n,
        globalEmailUnsubscribedAt: legacy.emailEnabled ? null : user.now,
        migrationVersion: CURRENT_MIGRATION_VERSION,
        migratedAt: user.now,
        quietHoursStartMinute: quiet.start,
        quietHoursEndMinute: quiet.end,
        updatedAt: user.now,
        preferences: {
          create: NOTIFICATION_CATEGORIES.map((category) => ({
            category,
            mode: modes[category],
            updatedAt: user.now,
          })),
        },
      },
    });
  } else if (existing.migrationVersion < CURRENT_MIGRATION_VERSION) {
    const legacyModes = legacyModesFromSetting(legacy);
    const existingCategories = new Set(existing.preferences.map(({ category }) => category));
    const missing = NOTIFICATION_CATEGORIES.filter((category) => !existingCategories.has(category));
    if (missing.length > 0) {
      await tx.notificationPreference.createMany({
        data: missing.map((category) => ({
          userId,
          category,
          mode: legacyModes[category],
          updatedAt: user.now,
        })),
        skipDuplicates: true,
      });
    }
    const quiet = legacyQuietHours(legacy);
    await tx.notificationPreferenceState.update({
      where: { userId },
      data: {
        migrationVersion: CURRENT_MIGRATION_VERSION,
        migratedAt: user.now,
        updatedAt: user.now,
        ...(!legacy.emailEnabled && existing.globalEmailUnsubscribedAt === null
          ? { globalEmailUnsubscribedAt: user.now }
          : {}),
        ...(existing.quietHoursStartMinute === null && existing.quietHoursEndMinute === null
          ? { quietHoursStartMinute: quiet.start, quietHoursEndMinute: quiet.end }
          : {}),
      },
    });
  }
  await lockPreferenceState(tx, userId);
  return user;
}

async function stateDto(tx: Transaction, userId: string, user: LockedUser): Promise<NotificationPreferenceDto> {
  const state = await tx.notificationPreferenceState.findUniqueOrThrow({
    where: { userId },
    include: { preferences: { orderBy: { category: "asc" } } },
  });
  const rows = new Map(state.preferences.map((row) => [row.category, row.mode]));
  const zone = resolveNotificationPreferenceTimezone(user.timezone);
  return {
    revision: state.revision.toString(10),
    globalEmailUnsubscribed: state.globalEmailUnsubscribedAt !== null,
    globalEmailUnsubscribedAt: state.globalEmailUnsubscribedAt?.toISOString() ?? null,
    ...zone,
    quietHoursStartMinute: state.quietHoursStartMinute,
    quietHoursEndMinute: state.quietHoursEndMinute,
    categories: NOTIFICATION_CATEGORIES.map((category) => ({
      category,
      mode: rows.get(category) ?? "IMMEDIATE",
      locked: isEssentialNotificationCategory(category),
    })),
  };
}

export async function getNotificationPreferences(
  userId: string,
  database: Database = prisma,
): Promise<NotificationPreferenceDto> {
  return database.$transaction(async (tx) => {
    const user = await ensureNotificationPreferences(tx, userId);
    return stateDto(tx, userId, user);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

async function dualWriteLegacy(
  tx: Transaction,
  userId: string,
  state: {
    globalEmailUnsubscribedAt: Date | null;
    quietHoursStartMinute: number | null;
    quietHoursEndMinute: number | null;
  },
): Promise<void> {
  const preferences = await tx.notificationPreference.findMany({ where: { userId } });
  const values = legacyWriteFromPreferences({
    globallyUnsubscribed: state.globalEmailUnsubscribedAt !== null,
    modes: modesFromRows(preferences),
    quietHoursStartMinute: state.quietHoursStartMinute,
    quietHoursEndMinute: state.quietHoursEndMinute,
  });
  await tx.notificationSetting.update({ where: { userId }, data: values });
}

export async function updateNotificationPreferences(
  userId: string,
  input: NotificationPreferencePatch,
  database: Database = prisma,
): Promise<NotificationPreferenceDto> {
  const expectedRevision = parseNotificationPreferenceRevision(input.revision);
  if (expectedRevision >= MAX_REVISION) throw conflict("Notification preferences must be reloaded");
  return database.$transaction(async (tx) => {
    const user = await ensureNotificationPreferences(tx, userId);
    const current = await tx.notificationPreferenceState.findUniqueOrThrow({ where: { userId } });
    if (current.revision !== expectedRevision) throw conflict("Notification preferences changed. Reload and try again.");

    for (const preference of input.categories ?? []) {
      if (isEssentialNotificationCategory(preference.category) && preference.mode !== "IMMEDIATE") {
        throw badRequest("Essential email is always immediate");
      }
      await tx.notificationPreference.upsert({
        where: { userId_category: { userId, category: preference.category } },
        create: { userId, category: preference.category, mode: preference.mode, updatedAt: user.now },
        update: { mode: preference.mode, updatedAt: user.now },
      });
    }

    const globalEmailUnsubscribedAt = input.globalEmailUnsubscribed === undefined
      ? current.globalEmailUnsubscribedAt
      : input.globalEmailUnsubscribed
        ? (current.globalEmailUnsubscribedAt ?? user.now)
        : null;
    const updated = await tx.notificationPreferenceState.update({
      where: { userId },
      data: {
        revision: { increment: 1n },
        globalEmailUnsubscribedAt,
        updatedAt: user.now,
        ...(Object.hasOwn(input, "quietHoursStartMinute")
          ? {
              quietHoursStartMinute: input.quietHoursStartMinute ?? null,
              quietHoursEndMinute: input.quietHoursEndMinute ?? null,
            }
          : {}),
      },
    });
    await dualWriteLegacy(tx, userId, updated);
    return stateDto(tx, userId, user);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
}

function invalidUnsubscribe() {
  return badRequest("Unsubscribe link is invalid or expired");
}

export async function unsubscribeNotificationEmail(
  opaqueToken: string,
  database: Database = prisma,
): Promise<Readonly<{ accepted: true }>> {
  const untrusted = await readNotificationUnsubscribeToken(opaqueToken);
  try {
    return await database.$transaction(async (tx) => {
      const user = await ensureNotificationPreferences(tx, untrusted.userId);
      if (user.status === "DELETED") throw invalidUnsubscribe();
      const token = await readNotificationUnsubscribeToken(opaqueToken, user.now);
      const current = await tx.notificationPreferenceState.findUniqueOrThrow({ where: { userId: token.userId } });
      if (current.revision !== token.revision || current.revision >= MAX_REVISION) throw invalidUnsubscribe();

      if (token.scope.kind === "CATEGORY") {
        if (isEssentialNotificationCategory(token.scope.category)) throw invalidUnsubscribe();
        await tx.notificationPreference.update({
          where: { userId_category: { userId: token.userId, category: token.scope.category } },
          data: { mode: "OFF", updatedAt: user.now },
        });
      }
      const updated = await tx.notificationPreferenceState.update({
        where: { userId: token.userId },
        data: {
          revision: { increment: 1n },
          updatedAt: user.now,
          ...(token.scope.kind === "GLOBAL"
            ? { globalEmailUnsubscribedAt: current.globalEmailUnsubscribedAt ?? user.now }
            : {}),
        },
      });
      await dualWriteLegacy(tx, token.userId, updated);
      return { accepted: true } as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 });
  } catch (error) {
    if (
      typeof error === "object"
      && error !== null
      && "status" in error
      && [400, 404, 409].includes(Number((error as { status: unknown }).status))
    ) throw invalidUnsubscribe();
    throw error;
  }
}
