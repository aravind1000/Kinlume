import { describe, expect, it } from "vitest";
import {
  legacyModesFromSetting,
  legacyWriteFromPreferences,
  parseNotificationPreferenceRevision,
  resolveNotificationPreferenceTimezone,
} from "@/server/services/notification-preference-service";
import { notificationPreferencePatchSchema } from "@/lib/validation/account";

const enabledLegacy = {
  emailEnabled: true,
  newMatches: true,
  connectionRequests: true,
  messages: true,
  opportunityMatches: true,
  circleActivity: true,
  eventReminders: true,
  aiRecommendations: true,
  quietHoursStart: null,
  quietHoursEnd: null,
};

describe("notification preference compatibility", () => {
  it("maps every legacy switch into the complete category registry", () => {
    const modes = legacyModesFromSetting({
      ...enabledLegacy,
      newMatches: false,
      connectionRequests: false,
      messages: false,
      opportunityMatches: false,
      circleActivity: false,
      eventReminders: false,
      aiRecommendations: true,
    });

    expect(modes).toEqual({
      CONNECTIONS: "OFF",
      MESSAGES: "OFF",
      OPPORTUNITIES: "OFF",
      CIRCLES: "OFF",
      EVENTS: "OFF",
      CONSTELLATIONS: "IMMEDIATE",
      RECOMMENDATIONS: "OFF",
      SECURITY: "IMMEDIATE",
      LEGAL: "IMMEDIATE",
    });
  });

  it("dual-writes non-OFF modes as enabled and conservatively widens minute quiet hours", () => {
    expect(legacyWriteFromPreferences({
      globallyUnsubscribed: false,
      modes: {
        CONNECTIONS: "DAILY",
        MESSAGES: "WEEKLY",
        OPPORTUNITIES: "OFF",
        CIRCLES: "IMMEDIATE",
        EVENTS: "OFF",
        CONSTELLATIONS: "DAILY",
        RECOMMENDATIONS: "WEEKLY",
        SECURITY: "IMMEDIATE",
        LEGAL: "IMMEDIATE",
      },
      quietHoursStartMinute: 22 * 60 + 30,
      quietHoursEndMinute: 6 * 60 + 15,
    })).toEqual(expect.objectContaining({
      emailEnabled: true,
      connectionRequests: true,
      messages: true,
      opportunityMatches: false,
      circleActivity: true,
      eventReminders: false,
      newMatches: true,
      aiRecommendations: true,
      quietHoursStart: 22,
      quietHoursEnd: 7,
    }));
  });

  it("parses only positive signed-64-bit decimal revisions", () => {
    expect(parseNotificationPreferenceRevision("1")).toBe(1n);
    expect(parseNotificationPreferenceRevision("9223372036854775807")).toBe(9_223_372_036_854_775_807n);
    for (const value of ["0", "-1", "+1", "01", " 1", "9223372036854775808"]) {
      expect(() => parseNotificationPreferenceRevision(value)).toThrow(/revision/i);
    }
  });

  it("reports profile timezone provenance and safely falls back to UTC", () => {
    expect(resolveNotificationPreferenceTimezone("Asia/Kolkata")).toEqual({ timezone: "Asia/Kolkata", timezoneSource: "PROFILE" });
    expect(resolveNotificationPreferenceTimezone("Mars/Olympus")).toEqual({ timezone: "UTC", timezoneSource: "UTC_FALLBACK" });
    expect(resolveNotificationPreferenceTimezone(null)).toEqual({ timezone: "UTC", timezoneSource: "UTC_FALLBACK" });
  });
});

describe("notification preference patch validation", () => {
  const valid = {
    revision: "1",
    globalEmailUnsubscribed: false,
    quietHoursStartMinute: null,
    quietHoursEndMinute: null,
    categories: [{ category: "MESSAGES", mode: "DAILY" }],
  };

  it("accepts strict revisioned updates and rejects duplicate categories", () => {
    expect(notificationPreferencePatchSchema.parse(valid)).toEqual(valid);
    expect(notificationPreferencePatchSchema.safeParse({
      ...valid,
      categories: [valid.categories[0], valid.categories[0]],
    }).success).toBe(false);
  });

  it("rejects essential delays, incomplete quiet hours, empty mutations, and unknown fields", () => {
    expect(notificationPreferencePatchSchema.safeParse({
      ...valid,
      categories: [{ category: "SECURITY", mode: "OFF" }],
    }).success).toBe(false);
    expect(notificationPreferencePatchSchema.safeParse({
      ...valid,
      quietHoursStartMinute: 60,
      quietHoursEndMinute: null,
    }).success).toBe(false);
    expect(notificationPreferencePatchSchema.safeParse({ revision: "1" }).success).toBe(false);
    expect(notificationPreferencePatchSchema.safeParse({ ...valid, pushEnabled: true }).success).toBe(false);
  });
});
