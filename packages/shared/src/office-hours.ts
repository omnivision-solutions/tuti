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

/** The wall clock in `timeZone` at `at`: its weekday, minutes since midnight and the UTC offset in milliseconds. */
function wallClock(timeZone: string, at: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", weekday: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const y = Number(parts.year);
  const m = Number(parts.month);
  const d = Number(parts.day);
  const local = Date.UTC(y, m - 1, d, Number(parts.hour), Number(parts.minute), Number(parts.second));
  return {
    weekday: WEEKDAYS.indexOf(parts.weekday!.toLowerCase().slice(0, 3) as Weekday),
    minute: Number(parts.hour) * 60 + Number(parts.minute),
    date: { y, m, d },
    offset: local - Math.floor(at.getTime() / 1000) * 1000,
  };
}

/**
 * The instant the wall clock in `timeZone` reads `minute` on that date: the first, in the hour that comes twice; a time
 * the clocks skip, moved on by the gap (02:30 reads 03:30).
 */
function instantOf(timeZone: string, date: { y: number; m: number; d: number }, minute: number): Date {
  const local = Date.UTC(date.y, date.m - 1, date.d, 0, minute);
  // The local time less the offsets half a day either side: no zone changes twice in a day, so one is right, both in the
  // hour that comes twice, neither in a skipped one.
  const candidates = [local - 12 * 3_600_000, local + 12 * 3_600_000].map((at) => local - wallClock(timeZone, new Date(at)).offset);
  const right = candidates.filter((at) => {
    const wall = wallClock(timeZone, new Date(at));
    return wall.minute === minute && wall.date.d === date.d;
  });
  return new Date(right.length > 0 ? Math.min(...right) : Math.max(...candidates));
}

/** Whether the team is in at `now`. */
export function isOpen(hours: OfficeHours | null, now: Date): boolean {
  if (!hours) {
    return true;
  }
  const { weekday, minute } = wallClock(hours.timeZone, now);
  return (hours.days[WEEKDAYS[weekday]!] ?? []).some((r) => minutes(r.start) <= minute && minute < minutes(r.end));
}

/** When the team is next in: `now` while open, else the next range's start (null without hours: always open, so `now`). */
export function nextOpen(hours: OfficeHours | null, now: Date): Date {
  if (!hours || isOpen(hours, now)) {
    return now;
  }
  const { date } = wallClock(hours.timeZone, now);
  // Today and the next seven days, by the calendar (noon, so no zone's change moves the date).
  for (let ahead = 0; ahead <= 7; ahead++) {
    const noon = new Date(Date.UTC(date.y, date.m - 1, date.d + ahead, 12));
    const day = { y: noon.getUTCFullYear(), m: noon.getUTCMonth() + 1, d: noon.getUTCDate() };
    const starts = (hours.days[WEEKDAYS[noon.getUTCDay()]!] ?? []).map((r) => minutes(r.start)).toSorted((a, b) => a - b);
    for (const start of starts) {
      const at = instantOf(hours.timeZone, day, start);
      if (at > now) {
        return at;
      }
    }
  }
  // Unreachable: the schema asks for at least one open day.
  return now;
}
