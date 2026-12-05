import { describe, expect, it } from "vitest";
import { decideNotificationDelivery } from "@/server/services/notification-delivery-decision";

const base = {
  category: "MESSAGES" as const,
  mode: "IMMEDIATE" as const,
  globallyUnsubscribed: false,
  accountActive: true,
  sourceAuthorized: true,
  blockedOrMuted: false,
  timezone: "UTC",
  quietHoursStartMinute: null,
  quietHoursEndMinute: null,
  now: new Date("2026-09-30T12:00:00.000Z"),
};

describe("notification delivery decisions", () => {
  it("fails closed before preferences when account or source authorization is gone", () => {
    expect(decideNotificationDelivery({ ...base, accountActive: false })).toEqual({ kind: "SUPPRESS", reason: "ACCOUNT_INACTIVE", timezone: "UTC", timezoneSource: "PROFILE" });
    expect(decideNotificationDelivery({ ...base, sourceAuthorized: false })).toEqual({ kind: "SUPPRESS", reason: "SOURCE_UNAUTHORIZED", timezone: "UTC", timezoneSource: "PROFILE" });
    expect(decideNotificationDelivery({ ...base, blockedOrMuted: true })).toEqual({ kind: "SUPPRESS", reason: "BLOCKED_OR_MUTED", timezone: "UTC", timezoneSource: "PROFILE" });
  });

  it("keeps security and legal immediate despite unsubscribe, OFF, and quiet hours", () => {
    expect(decideNotificationDelivery({
      ...base,
      category: "SECURITY",
      mode: "OFF",
      globallyUnsubscribed: true,
      quietHoursStartMinute: 0,
      quietHoursEndMinute: 1_439,
    })).toEqual({ kind: "SEND_NOW", timezone: "UTC", timezoneSource: "PROFILE" });
  });

  it("suppresses nonessential categories that are globally unsubscribed or off", () => {
    expect(decideNotificationDelivery({ ...base, globallyUnsubscribed: true })).toMatchObject({ kind: "SUPPRESS", reason: "GLOBAL_UNSUBSCRIBE" });
    expect(decideNotificationDelivery({ ...base, mode: "OFF" })).toMatchObject({ kind: "SUPPRESS", reason: "CATEGORY_OFF" });
  });

  it("defers an immediate email to the exact end of cross-midnight quiet hours", () => {
    const decision = decideNotificationDelivery({
      ...base,
      now: new Date("2026-09-30T23:15:00.000Z"),
      quietHoursStartMinute: 22 * 60,
      quietHoursEndMinute: 6 * 60,
    });
    expect(decision).toEqual({
      kind: "DEFER_UNTIL",
      at: new Date("2026-10-01T06:00:00.000Z"),
      timezone: "UTC",
      timezoneSource: "PROFILE",
    });
    expect(decideNotificationDelivery({
      ...base,
      now: new Date("2026-10-01T06:00:00.000Z"),
      quietHoursStartMinute: 22 * 60,
      quietHoursEndMinute: 6 * 60,
    })).toMatchObject({ kind: "SEND_NOW" });
  });

  it("schedules daily and weekly buckets at 08:00 profile-local time", () => {
    expect(decideNotificationDelivery({
      ...base,
      mode: "DAILY",
      timezone: "Asia/Kolkata",
      now: new Date("2026-09-30T01:00:00.000Z"),
    })).toEqual({
      kind: "DIGEST_BUCKET",
      cadence: "DAILY",
      at: new Date("2026-09-30T02:30:00.000Z"),
      timezone: "Asia/Kolkata",
      timezoneSource: "PROFILE",
    });

    // 2026-09-30 is Wednesday, so the next Monday 08:00 UTC is October 5.
    expect(decideNotificationDelivery({ ...base, mode: "WEEKLY" })).toEqual({
      kind: "DIGEST_BUCKET",
      cadence: "WEEKLY",
      at: new Date("2026-10-05T08:00:00.000Z"),
      timezone: "UTC",
      timezoneSource: "PROFILE",
    });
  });

  it("falls back to UTC for an invalid profile timezone without throwing", () => {
    expect(decideNotificationDelivery({ ...base, timezone: "Mars/Olympus", mode: "DAILY" })).toEqual({
      kind: "DIGEST_BUCKET",
      cadence: "DAILY",
      at: new Date("2026-10-01T08:00:00.000Z"),
      timezone: "UTC",
      timezoneSource: "UTC_FALLBACK",
    });
  });
});
