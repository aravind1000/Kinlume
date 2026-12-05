import { describe, expect, it } from "vitest";
import { buildEventCalendar, eventCalendarFilename } from "@/components/nexus/event-calendar";

const event = { id: "event/one", title: "Design, build; repeat", description: "First line\nSecond line", startsAt: "2030-09-20T15:30:00+05:30", endsAt: "2030-09-20T17:00:00+05:30", location: "Room A, Bengaluru" };

describe("event calendar export", () => {
  it("exports real UTC times and a stable event identity with escaped text", () => {
    const content = buildEventCalendar(event, "https://community.example.test", new Date("2030-09-01T00:00:00Z"));
    expect(content).toContain("UID:event%2Fone@community.example.test\r\n");
    expect(content).toContain("DTSTART:20300920T100000Z\r\n");
    expect(content).toContain("DTEND:20300920T113000Z\r\n");
    expect(content).toContain("SUMMARY:Design\\, build\\; repeat\r\n");
    expect(content).toContain("DESCRIPTION:First line\\nSecond line");
    expect(content).toContain("URL:https://community.example.test/events/event%2Fone\r\n");
  });

  it("keeps Unicode intact, folds by bytes and prevents content-line injection", () => {
    const title = `${"🧠".repeat(50)}\r\nATTENDEE:someone@example.test`;
    const content = buildEventCalendar({ ...event, title }, "https://community.example.test");
    for (const line of content.trimEnd().split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(content.replace(/\r\n /g, "")).toContain(`SUMMARY:${"🧠".repeat(50)}\\nATTENDEE:someone@example.test`);
    expect(content).not.toContain("\r\nATTENDEE:");
  });

  it("omits unknown end times and attendee-only meeting links", () => {
    const privateEvent = { ...event, endsAt: null, meetingUrl: "https://meet.example.test/private-token" };
    const content = buildEventCalendar(privateEvent, "https://community.example.test");
    expect(content).not.toContain("DTEND:");
    expect(content).not.toContain("private-token");
    expect(eventCalendarFilename("../Plan: our next move? 🧠")).toBe("plan-our-next-move.ics");
    expect(eventCalendarFilename("🧠")).toBe("kinlume-event.ics");
  });
});
