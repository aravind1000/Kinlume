type CalendarEvent = {
  id: string; title: string; description: string; startsAt: string;
  endsAt?: string | null; location?: string | null; cancelledAt?: string | null;
};

function calendarText(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/;/g, "\\;").replace(/,/g, "\\,");
}

function calendarDate(value: string) {
  return new Date(value).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

// RFC 5545: fold at 75 UTF-8 octets without splitting a code point.
function foldLine(value: string) {
  const encoder = new TextEncoder();
  let line = ""; let bytes = 0; const lines: string[] = [];
  for (const character of value) {
    const size = encoder.encode(character).length;
    if (bytes + size > 75) { lines.push(line); line = " "; bytes = 1; }
    line += character; bytes += size;
  }
  lines.push(line);
  return lines.join("\r\n");
}

/** Calendar copies include the event page, never its attendee-only meeting URL. */
export function buildEventCalendar(event: CalendarEvent, origin: string, generatedAt = new Date()) {
  const url = new URL(`/events/${encodeURIComponent(event.id)}`, origin);
  if (!["https:", "http:"].includes(url.protocol)) throw new Error("A valid event origin is required.");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Kinlume//Events//EN", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    `UID:${encodeURIComponent(event.id)}@${url.host}`, `DTSTAMP:${calendarDate(generatedAt.toISOString())}`,
    `DTSTART:${calendarDate(event.startsAt)}`,
    ...(event.endsAt ? [`DTEND:${calendarDate(event.endsAt)}`] : []),
    `SUMMARY:${calendarText(event.title)}`, `DESCRIPTION:${calendarText(`${event.description}\n\nEvent details: ${url.href}`)}`,
    ...(event.location ? [`LOCATION:${calendarText(event.location)}`] : []),
    `URL:${url.href}`, `STATUS:${event.cancelledAt ? "CANCELLED" : "CONFIRMED"}`, "END:VEVENT", "END:VCALENDAR",
  ];
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}

export function eventCalendarFilename(title: string) {
  return `${title.normalize("NFKD").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 72).toLowerCase() || "kinlume-event"}.ics`;
}
