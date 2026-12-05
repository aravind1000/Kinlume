import { describe, expect, it } from "vitest";
import { currentNotificationCopy } from "@/domain/notification-branding";
import { projectAnonymousNotification } from "@/server/services/anonymous-introduction-policy";

const legacyTemplates = [
  {
    type: "AI_RECOMMENDATION",
    title: "Anonymous NEXION introduction",
    body: "A private introduction is ready for your review.",
    expected: { title: "Anonymous Kinlume introduction", body: "A private introduction is ready for your review." },
  },
  {
    type: "CONNECTION_ACCEPTED",
    title: "Connection accepted",
    body: "Your NEXION introduction is ready.",
    expected: { title: "Connection accepted", body: "Your Kinlume introduction is ready." },
  },
  {
    type: "MESSAGE",
    title: "Your NEXION introduction",
    body: "I met you on NEXION. Let's discuss the original NEXUS idea.",
    expected: { title: "Your Kinlume introduction", body: "I met you on NEXION. Let's discuss the original NEXUS idea." },
  },
] as const;

describe("historical platform notification display", () => {
  it.each(legacyTemplates)("projects the exact $type template without mutating its stored record", ({ expected, ...template }) => {
    const record = Object.freeze({
      id: "notification", ...template, actionUrl: "/messages?conversation=conversation",
      readAt: null, createdAt: new Date("2026-09-29T00:00:00Z"),
    });
    const before = JSON.stringify(record);
    expect(currentNotificationCopy(record)).toEqual(expected);
    expect(projectAnonymousNotification(record)).toEqual({ ...record, ...expected });
    expect(JSON.stringify(record)).toBe(before);
  });

  it.each(legacyTemplates)("does not apply the $type template to an unrelated notification type", ({ expected: _expected, ...template }) => {
    void _expected;
    expect(currentNotificationCopy({ ...template, type: "CIRCLE_ACTIVITY" })).toEqual({ title: template.title, body: template.body });
  });

  it.each(legacyTemplates)("does not replace substrings in a member-authored $type title", ({ expected: _expected, ...template }) => {
    void _expected;
    const title = `Discussion about ${template.title}`;
    expect(currentNotificationCopy({ ...template, title })).toEqual({ title, body: template.body });
  });

  it("preserves edited context and arbitrary user-authored message previews", () => {
    const edited = [
      { type: "AI_RECOMMENDATION", title: "Anonymous NEXION introduction", body: "I used NEXION before the rebrand." },
      { type: "CONNECTION_ACCEPTED", title: "Connection accepted", body: "Your NEXION introduction is ready. I added this note." },
      { type: "MESSAGE", title: "New message", body: "Your NEXION introduction is ready." },
      { type: "MESSAGE", title: "NEXION meetup", body: "Meet the NEXION founding team." },
    ];
    for (const notification of edited) {
      expect(currentNotificationCopy(notification)).toEqual({ title: notification.title, body: notification.body });
    }
  });
});
