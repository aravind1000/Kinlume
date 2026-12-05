const DAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
const DAY_PATTERN = "(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)";

function dayIndex(value: string): number {
  return DAY_NAMES.findIndex((day) => day.startsWith(value.slice(0, 3)));
}

function scheduleDays(value: string): Set<number> {
  const days = new Set<number>();
  if (/\b(?:weekdays?|daily|every\s*day)\b/u.test(value)) [0, 1, 2, 3, 4].forEach((day) => days.add(day));
  if (/\b(?:weekends?|daily|every\s*day)\b/u.test(value)) [5, 6].forEach((day) => days.add(day));
  for (const range of value.matchAll(new RegExp(`\\b(${DAY_PATTERN})\\s*(?:[-–—]|to|through)\\s*(${DAY_PATTERN})\\b`, "gu"))) {
    const start = dayIndex(range[1]!); const end = dayIndex(range[2]!);
    for (let count = 0; count < 7; count += 1) {
      const day = (start + count) % 7; days.add(day); if (day === end) break;
    }
  }
  for (const match of value.matchAll(new RegExp(`\\b(${DAY_PATTERN})s?\\b`, "gu"))) days.add(dayIndex(match[1]!));
  return days;
}

function coverage<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): number {
  return [...left].filter((value) => right.has(value)).length / Math.min(left.size, right.size);
}

function timezone(value?: string | null): string | null {
  if (!value || value.length > 80) return null;
  try { return new Intl.DateTimeFormat("en", { timeZone: value.trim() }).resolvedOptions().timeZone; }
  catch { return null; }
}

function clockRange(value: string): { present: boolean; interval: [number, number] | null } {
  const present = /\b\d{1,2}(?::\d{2}|\s*(?:am|pm))\b/u.test(value)
    || /\b\d{1,2}\s*(?:[-–—]|to)\s*\d{1,2}\b/u.test(value);
  if (!present) return { present: false, interval: null };
  const ranges = [...value.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:[-–—]|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/gu)];
  // Multiple clauses need a structured schedule. Do not combine Monday's hours
  // with Tuesday's hours or infer AM/PM from an ambiguous shorthand.
  if (ranges.length !== 1 || value.includes(";")) return { present: true, interval: null };
  const range = ranges[0]!;
  if (!(range[3] && range[6]) && !(range[2] && range[5] && !range[3] && !range[6])) return { present: true, interval: null };
  function minute(hour: string, minutes: string | undefined, meridiem: string | undefined): number | null {
    const h = Number(hour); const m = Number(minutes ?? 0);
    if (m > 59 || (meridiem ? h < 1 || h > 12 : h > 23)) return null;
    return (meridiem ? h % 12 + (meridiem === "pm" ? 12 : 0) : h) * 60 + m;
  }
  const start = minute(range[1]!, range[2], range[3]); const end = minute(range[4]!, range[5], range[6]);
  // Overnight windows require day rollover. Without structured dates, abstain.
  return { present: true, interval: start !== null && end !== null && end > start ? [start, end] : null };
}

export interface ScheduleContext { leftTimezone?: string | null; rightTimezone?: string | null }

/** null means no safely comparable schedule evidence, not a proven conflict. */
export function scheduleCompatibility(left: string, right: string, context: ScheduleContext = {}): { score: number | null; structured: boolean } {
  const a = left.normalize("NFKC").toLowerCase().slice(0, 2_000);
  const b = right.normalize("NFKC").toLowerCase().slice(0, 2_000);
  const leftDays = scheduleDays(a); const rightDays = scheduleDays(b);
  const periods = ["morning", "afternoon", "evening", "night"];
  const leftPeriods = new Set(periods.filter((period) => new RegExp(`\\b${period}s?\\b`, "u").test(a)));
  const rightPeriods = new Set(periods.filter((period) => new RegExp(`\\b${period}s?\\b`, "u").test(b)));
  const leftClock = clockRange(a); const rightClock = clockRange(b);
  const leftZone = timezone(context.leftTimezone); const rightZone = timezone(context.rightTimezone);
  // "Monday morning" in two different zones is not evidence of simultaneous
  // availability. Cross-zone conversion needs dates/DST and is not guessed.
  const unknown = { score: null, structured: true };
  if ((leftPeriods.size || rightPeriods.size || leftClock.present || rightClock.present) && leftZone && rightZone && leftZone !== rightZone) return unknown;
  if ((leftClock.present || rightClock.present) && (!leftZone || !rightZone || !leftClock.interval || !rightClock.interval)) return unknown;
  if ((leftPeriods.size > 1 && leftDays.size > 1) || (rightPeriods.size > 1 && rightDays.size > 1)) return unknown;
  const factors: number[] = [];
  if (leftDays.size && rightDays.size) factors.push(coverage(leftDays, rightDays));
  if (leftPeriods.size && rightPeriods.size) factors.push(coverage(leftPeriods, rightPeriods));
  if (leftClock.interval && rightClock.interval) {
    const [aStart, aEnd] = leftClock.interval; const [bStart, bEnd] = rightClock.interval;
    factors.push(Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart)) / Math.min(aEnd - aStart, bEnd - bStart));
  }
  return factors.length ? { score: factors.reduce((result, factor) => result * factor, 1), structured: true } : { score: null, structured: false };
}
