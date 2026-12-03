import { z } from "zod";

/**
 * Office hours (docs/plan.md, "Office hours and away status"): a time zone and, per weekday, the times the team is in.
 * A project without them (null) is always open. A range never crosses midnight: an overnight shift is two, one ending
 * at 24:00 and the next day's starting at 00:00, which read as one.
 */

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, "Give a time as HH:MM, like 09:00");

const range = z
  .object({ start: time.describe("When it opens, HH:MM"), end: time.describe("When it closes, HH:MM (24:00 for midnight)") })
  .refine((r) => minutes(r.start) < minutes(r.end), "Start before the end (an overnight shift is two ranges: until 24:00, then from 00:00)");

const day = z
  .array(range)
  .max(10)
  .refine((ranges) => {
    const sorted = ranges.toSorted((a, b) => minutes(a.start) - minutes(b.start));
    return sorted.every((r, i) => i === 0 || minutes(sorted[i - 1]!.end) <= minutes(r.start));
  }, "A day's ranges can't overlap");

/** A real IANA zone (one Intl knows, written as a name, not an offset). */
export function isTimeZone(zone: string): boolean {
  if (!/^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)*$/.test(zone)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const officeHoursSchema = z
  .object({
    timeZone: z.string().max(64).refine(isTimeZone, "Give a time zone, like Europe/Berlin").describe("The team's IANA time zone, like Europe/Berlin"),
    days: z
      .object(Object.fromEntries(WEEKDAYS.map((d) => [d, day.optional()])) as Record<Weekday, z.ZodOptional<typeof day>>)
      .strict()
      .describe("Per weekday (sun to sat), its open ranges; a day left out or empty is a day off"),
  })
  .refine((hours) => Object.values(hours.days).some((ranges) => ranges && ranges.length > 0), "Open on at least one day (null for always open)");

export type OfficeHours = z.infer<typeof officeHoursSchema>;

/** Stored hours as the schema has them, or null (always open) for anything else. */
export function storedOfficeHours(value: unknown): OfficeHours | null {
  const parsed = officeHoursSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const HOUR_MS = 3_600_000;
const formats = new Map<string, Intl.DateTimeFormat>();

/** The wall clock in `timeZone` at `at`: its date and its weekday, and its UTC offset in milliseconds. */
function wallClock(timeZone: string, at: number) {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    formats.set(timeZone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, Number(p.value)]));
  const local = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour, parts.minute, parts.second);
  return { date: { y: parts.year!, m: parts.month!, d: parts.day! }, offset: local - Math.floor(at / 1000) * 1000 };
}

/**
 * The instant the wall clock in `timeZone` reads `local` (a wall-clock time written as if it were UTC): in the hour that
 * comes twice, the first (`first`) or the last; a time the clocks skip, the instant they skip it at (02:30, when 02:00
 * jumps to 03:00, is that jump), for a start and an end alike.
 */
function instantOf(timeZone: string, local: number, first: boolean): number {
  // The offsets a day and more either side, so any change near it falls between them, whatever the zone's offset
  // (Pacific/Kiritimati is UTC+14); no zone changes twice in two days.
  const [before, after] = [local - 26 * HOUR_MS, local + 26 * HOUR_MS].map((at) => wallClock(timeZone, at).offset) as [number, number];
  const right = [local - before, local - after].filter((at) => at + wallClock(timeZone, at).offset === local);
  if (right.length > 0) {
    return first ? Math.min(...right) : Math.max(...right);
  }
  // Skipped: the jump lies between the two readings (the earlier still on the old offset), found to the minute.
  let [old, jumped] = [local - after, local - before];
  while (jumped - old > 60_000) {
    const mid = old + Math.floor((jumped - old) / 120_000) * 60_000;
    if (wallClock(timeZone, mid).offset === before) {
      old = mid;
    } else {
      jumped = mid;
    }
  }
  return jumped;
}

/**
 * The open ranges, as instants, of the local days from the day before `now`'s to two weeks after it (so a weekly range
 * a clock change empties once still has its next week). One policy for isOpen and nextOpen: a range is open from its
 * start's first instant to its end's last; one the clocks skip whole (02:30 to 03:00 as 02:00 jumps to 03:00) is empty, and left out.
 */
function openRanges(hours: OfficeHours, now: Date): [number, number][] {
  const { date } = wallClock(hours.timeZone, now.getTime());
  const ranges: [number, number][] = [];
  for (let ahead = -1; ahead <= 14; ahead++) {
    const day = Date.UTC(date.y, date.m - 1, date.d + ahead);
    for (const range of hours.days[WEEKDAYS[new Date(day).getUTCDay()]!] ?? []) {
      const start = instantOf(hours.timeZone, day + minutes(range.start) * 60_000, true);
      const end = instantOf(hours.timeZone, day + minutes(range.end) * 60_000, false);
      if (start < end) {
        ranges.push([start, end]);
      }
    }
  }
  return ranges;
}

/** Whether the team is in at `now`. */
export function isOpen(hours: OfficeHours | null, now: Date): boolean {
  return !hours || openRanges(hours, now).some(([start, end]) => start <= now.getTime() && now.getTime() < end);
}

/** When the team is next in: `now` while open (and without hours: always open), else the next range's start. */
export function nextOpen(hours: OfficeHours | null, now: Date): Date {
  if (!hours) {
    return now;
  }
  const t = now.getTime();
  const ranges = openRanges(hours, now);
  if (ranges.some(([start, end]) => start <= t && t < end)) {
    return now;
  }
  const starts = ranges.map(([start]) => start).filter((start) => start > t);
  // Never empty: the schema asks for at least one open day, and the ranges reach two weeks on.
  return starts.length > 0 ? new Date(Math.min(...starts)) : now;
}
