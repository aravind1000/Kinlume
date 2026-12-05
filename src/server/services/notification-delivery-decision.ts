import type { NotificationCategory, NotificationDeliveryMode } from "@prisma/client";
import { isEssentialNotificationCategory } from "./notification-category-registry";

export type NotificationDeliveryDecision =
  | Readonly<{ kind: "SEND_NOW"; timezone: string; timezoneSource: "PROFILE" | "UTC_FALLBACK" }>
  | Readonly<{ kind: "DEFER_UNTIL"; at: Date; timezone: string; timezoneSource: "PROFILE" | "UTC_FALLBACK" }>
  | Readonly<{ kind: "DIGEST_BUCKET"; cadence: "DAILY" | "WEEKLY"; at: Date; timezone: string; timezoneSource: "PROFILE" | "UTC_FALLBACK" }>
  | Readonly<{ kind: "SUPPRESS"; reason: "ACCOUNT_INACTIVE" | "SOURCE_UNAUTHORIZED" | "BLOCKED_OR_MUTED" | "GLOBAL_UNSUBSCRIBE" | "CATEGORY_OFF"; timezone: string; timezoneSource: "PROFILE" | "UTC_FALLBACK" }>;

type DecisionInput = Readonly<{
  category: NotificationCategory;
  mode: NotificationDeliveryMode;
  globallyUnsubscribed: boolean;
  accountActive: boolean;
  sourceAuthorized: boolean;
  blockedOrMuted: boolean;
  timezone?: string | null;
  quietHoursStartMinute: number | null;
  quietHoursEndMinute: number | null;
  now: Date;
}>;

type LocalParts = Readonly<{
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}>;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timezone);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  // Force time-zone validation before caching it.
  created.format(new Date(0));
  formatterCache.set(timezone, created);
  return created;
}

function resolveTimezone(requested: string | null | undefined): { timezone: string; timezoneSource: "PROFILE" | "UTC_FALLBACK" } {
  if (requested) {
    try {
      formatter(requested);
      return { timezone: requested, timezoneSource: "PROFILE" };
    } catch { /* Invalid profile timezones deliberately fall back to UTC. */ }
  }
  return { timezone: "UTC", timezoneSource: "UTC_FALLBACK" };
}

function localParts(instant: Date, timezone: string): LocalParts {
  const values = new Map(formatter(timezone).formatToParts(instant).map(({ type, value }) => [type, value]));
  const result = {
    year: Number(values.get("year")),
    month: Number(values.get("month")),
    day: Number(values.get("day")),
    hour: Number(values.get("hour")),
    minute: Number(values.get("minute")),
    second: Number(values.get("second")),
  };
  if (Object.values(result).some((value) => !Number.isSafeInteger(value))) throw new Error("Timezone projection failed");
  return result;
}

function quietConfiguration(input: DecisionInput): { start: number; end: number } | null {
  const start = input.quietHoursStartMinute;
  const end = input.quietHoursEndMinute;
  if (start === null && end === null) return null;
  if (
    start === null
    || end === null
    || !Number.isSafeInteger(start)
    || !Number.isSafeInteger(end)
    || start < 0
    || end < 0
    || start > 1_439
    || end > 1_439
    || start === end
  ) throw new RangeError("Quiet hours are invalid");
  return { start, end };
}

function isQuiet(instant: Date, timezone: string, quiet: { start: number; end: number } | null): boolean {
  if (!quiet) return false;
  const parts = localParts(instant, timezone);
  const minute = parts.hour * 60 + parts.minute;
  return quiet.start < quiet.end
    ? minute >= quiet.start && minute < quiet.end
    : minute >= quiet.start || minute < quiet.end;
}

function ceilToNextMinute(instant: Date): Date {
  const value = instant.getTime();
  return new Date(Math.floor(value / 60_000) * 60_000 + 60_000);
}

function firstOutsideQuietHours(instant: Date, timezone: string, quiet: { start: number; end: number } | null): Date {
  if (!isQuiet(instant, timezone, quiet)) return instant;
  let candidate = ceilToNextMinute(instant);
  // A valid non-equal quiet interval must end within one local day. Allow a
  // second UTC day for DST and historical offset transitions.
  for (let index = 0; index < 2 * 24 * 60; index += 1) {
    if (!isQuiet(candidate, timezone, quiet)) return candidate;
    candidate = new Date(candidate.getTime() + 60_000);
  }
  throw new Error("Quiet-hours boundary could not be resolved");
}

function sameWallMinute(parts: LocalParts, target: Omit<LocalParts, "second">): boolean {
  return parts.year === target.year
    && parts.month === target.month
    && parts.day === target.day
    && parts.hour === target.hour
    && parts.minute === target.minute;
}

function wallClockInstant(target: Omit<LocalParts, "second">, timezone: string): Date {
  const wall = Date.UTC(target.year, target.month - 1, target.day, target.hour, target.minute);
  let guess = wall;
  for (let index = 0; index < 4; index += 1) {
    const projected = localParts(new Date(guess), timezone);
    const projectedWall = Date.UTC(projected.year, projected.month - 1, projected.day, projected.hour, projected.minute);
    const difference = wall - projectedWall;
    if (difference === 0) break;
    guess += difference;
  }

  // Select the first real occurrence when a wall time repeats. If the exact
  // wall minute does not exist, select the first real minute later that day.
  const start = Math.floor((guess - 4 * 60 * 60_000) / 60_000) * 60_000;
  let firstLater: Date | null = null;
  for (let offset = 0; offset <= 10 * 60; offset += 1) {
    const candidate = new Date(start + offset * 60_000);
    const projected = localParts(candidate, timezone);
    if (sameWallMinute(projected, target)) return candidate;
    if (
      !firstLater
      && projected.year === target.year
      && projected.month === target.month
      && projected.day === target.day
      && projected.hour * 60 + projected.minute > target.hour * 60 + target.minute
    ) firstLater = candidate;
  }
  if (firstLater) return firstLater;
  throw new Error("Digest wall-clock time could not be resolved");
}

function addCalendarDays(parts: LocalParts, days: number): { year: number; month: number; day: number } {
  const calendar = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return { year: calendar.getUTCFullYear(), month: calendar.getUTCMonth() + 1, day: calendar.getUTCDate() };
}

function digestTime(now: Date, timezone: string, cadence: "DAILY" | "WEEKLY"): Date {
  const local = localParts(now, timezone);
  const currentMinute = local.hour * 60 + local.minute;
  const targetMinute = 8 * 60;
  const targetAlreadyPassed = currentMinute > targetMinute
    || (currentMinute === targetMinute && (local.second > 0 || now.getMilliseconds() > 0));
  let days = 0;
  if (cadence === "DAILY") {
    days = targetAlreadyPassed ? 1 : 0;
  } else {
    const weekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
    const untilMonday = (8 - weekday) % 7;
    days = untilMonday === 0 && targetAlreadyPassed ? 7 : untilMonday;
  }
  const date = addCalendarDays(local, days);
  return wallClockInstant({ ...date, hour: 8, minute: 0 }, timezone);
}

export function decideNotificationDelivery(input: DecisionInput): NotificationDeliveryDecision {
  if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())) throw new RangeError("Notification decision time is invalid");
  const zone = resolveTimezone(input.timezone);
  const base = { timezone: zone.timezone, timezoneSource: zone.timezoneSource } as const;
  if (!input.accountActive) return { kind: "SUPPRESS", reason: "ACCOUNT_INACTIVE", ...base };
  if (!input.sourceAuthorized) return { kind: "SUPPRESS", reason: "SOURCE_UNAUTHORIZED", ...base };
  if (input.blockedOrMuted) return { kind: "SUPPRESS", reason: "BLOCKED_OR_MUTED", ...base };
  if (isEssentialNotificationCategory(input.category)) return { kind: "SEND_NOW", ...base };
  if (input.globallyUnsubscribed) return { kind: "SUPPRESS", reason: "GLOBAL_UNSUBSCRIBE", ...base };
  if (input.mode === "OFF") return { kind: "SUPPRESS", reason: "CATEGORY_OFF", ...base };

  const quiet = quietConfiguration(input);
  if (input.mode === "IMMEDIATE") {
    const at = firstOutsideQuietHours(input.now, zone.timezone, quiet);
    return at.getTime() === input.now.getTime() ? { kind: "SEND_NOW", ...base } : { kind: "DEFER_UNTIL", at, ...base };
  }
  const at = firstOutsideQuietHours(digestTime(input.now, zone.timezone, input.mode), zone.timezone, quiet);
  return { kind: "DIGEST_BUCKET", cadence: input.mode, at, ...base };
}
