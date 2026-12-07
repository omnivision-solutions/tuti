import { type OfficeHours, officeHoursSchema, type Weekday } from "@tuti/shared/office-hours";

/**
 * Settings → Inbox › General's office hours as the form holds them: every weekday, Monday first, on or off with its
 * ranges (an off day keeps them, for when it's turned back on). A time field can't say 24:00, so an end of 00:00 is
 * midnight at the day's end, and saves as 24:00.
 */

export const FORM_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const satisfies readonly Weekday[];

export type Range = { start: string; end: string };
export type DayRow = { on: boolean; ranges: Range[] };
export type Rows = Record<Weekday, DayRow>;

const NINE_TO_FIVE: Range = { start: "09:00", end: "17:00" };

/** The rows for saved hours; for none, Monday to Friday 9:00–17:00, as turning them on starts. */
export function toRows(hours: OfficeHours | null): Rows {
  return Object.fromEntries(
    FORM_DAYS.map((day) => {
      const ranges = hours ? (hours.days[day] ?? []) : null;
      return [
        day,
        ranges && ranges.length > 0
          ? { on: true, ranges: ranges.map((r) => ({ start: r.start, end: r.end === "24:00" ? "00:00" : r.end })) }
          : { on: !hours && day !== "sat" && day !== "sun", ranges: [NINE_TO_FIVE] },
      ];
    }),
  ) as Rows;
}

/** The hours to save from the rows: only the days that are on, an end of 00:00 as 24:00. */
export function toHours(timeZone: string, rows: Rows): OfficeHours {
  return {
    timeZone,
    days: Object.fromEntries(
      FORM_DAYS.filter((day) => rows[day].on).map((day) => [day, rows[day].ranges.map((r) => ({ start: r.start, end: r.end === "00:00" ? "24:00" : r.end }))]),
    ),
  };
}

/** What's wrong with the hours, short, by where it goes: a range (`mon.0`), a day (`mon`), or all of them (`days`). */
export function hoursErrors(hours: OfficeHours): Record<string, string> {
  const parsed = officeHoursSchema.safeParse(hours);
  const errors: Record<string, string> = {};
  for (const issue of parsed.error?.issues ?? []) {
    const [, day, range] = issue.path;
    if (issue.path[0] === "timeZone") {
      errors.timeZone ??= "Pick a time zone";
    } else if (typeof range === "number") {
      errors[`${String(day)}.${range}`] ??= issue.code === "custom" ? "Ends before it starts" : "Enter a time";
    } else if (day !== undefined) {
      errors[String(day)] ??= "Hours overlap";
    } else {
      errors.days ??= "Open at least one day";
    }
  }
  return errors;
}

const minutes = (time: string, end = false) => (end && time === "00:00" ? 1440 : Number(time.slice(0, 2)) * 60 + Number(time.slice(3)));
const clock = (total: number) => (total === 1440 ? "00:00" : `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`);

/** The next range for a day: from its last one until midnight, else the first gap between them; null with none left. */
export function nextRange(ranges: Range[]): Range | null {
  const gaps: [number, number][] = [];
  let free = 0;
  for (const range of ranges.toSorted((a, b) => minutes(a.start) - minutes(b.start))) {
    if (minutes(range.start) > free) {
      gaps.push([free, minutes(range.start)]);
    }
    free = Math.max(free, minutes(range.end, true));
  }
  const gap = free < 1440 ? [free, 1440] : gaps[0];
  return gap ? { start: clock(gap[0]), end: clock(gap[1]) } : null;
}
