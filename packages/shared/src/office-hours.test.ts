import { describe, expect, test } from "vitest";

import { isOpen, nextOpen, type OfficeHours, officeHoursSchema } from "./office-hours";

const nineToFive = [{ start: "09:00", end: "17:00" }];
const weekdays: OfficeHours = { timeZone: "Europe/Berlin", days: { mon: nineToFive, tue: nineToFive, wed: nineToFive, thu: nineToFive, fri: nineToFive } };

describe("isOpen and nextOpen", () => {
  test("always open without hours", () => {
    const now = new Date("2026-12-05T03:00:00Z");
    expect([isOpen(null, now), nextOpen(null, now)]).toEqual([true, now]);
  });

  test("in the team's zone: open at 9:00 Berlin, closed a minute before, back at 9:00 the same day", () => {
    // Thursday 2026-12-03, Berlin is UTC+1.
    expect(isOpen(weekdays, new Date("2026-12-03T08:00:00Z"))).toBe(true);
    expect(isOpen(weekdays, new Date("2026-12-03T07:59:00Z"))).toBe(false);
    expect(nextOpen(weekdays, new Date("2026-12-03T07:59:00Z"))).toEqual(new Date("2026-12-03T08:00:00Z"));
    // Closing time is closed.
    expect(isOpen(weekdays, new Date("2026-12-03T16:00:00Z"))).toBe(false);
  });

  test("the weekend off: Friday evening is back Monday at 9:00", () => {
    expect(nextOpen(weekdays, new Date("2026-12-04T18:00:00Z"))).toEqual(new Date("2026-12-07T08:00:00Z"));
  });

  test("a day off in the week, and two ranges in a day", () => {
    const hours: OfficeHours = { timeZone: "UTC", days: { mon: [{ start: "13:00", end: "17:00" }, { start: "08:00", end: "12:00" }], wed: nineToFive } };
    // Monday 2026-12-07 at lunch: back at 13:00; after work, Wednesday (Tuesday is off).
    expect(nextOpen(hours, new Date("2026-12-07T12:30:00Z"))).toEqual(new Date("2026-12-07T13:00:00Z"));
    expect(nextOpen(hours, new Date("2026-12-07T18:00:00Z"))).toEqual(new Date("2026-12-09T09:00:00Z"));
    // A week on when the only day is today, past its hours.
    expect(nextOpen({ timeZone: "UTC", days: { mon: nineToFive } }, new Date("2026-12-07T18:00:00Z"))).toEqual(new Date("2026-12-14T09:00:00Z"));
  });

  test("an overnight shift as two ranges reads as one", () => {
    const hours: OfficeHours = { timeZone: "America/New_York", days: { fri: [{ start: "22:00", end: "24:00" }], sat: [{ start: "00:00", end: "06:00" }] } };
    // Friday 23:30 and Saturday 05:59 New York (UTC-5) are open; 06:00 isn't, and it's back next Friday at 22:00.
    expect(isOpen(hours, new Date("2026-12-05T04:30:00Z"))).toBe(true);
    expect(isOpen(hours, new Date("2026-12-05T10:59:00Z"))).toBe(true);
    expect(isOpen(hours, new Date("2026-12-05T11:00:00Z"))).toBe(false);
    expect(nextOpen(hours, new Date("2026-12-05T11:00:00Z"))).toEqual(new Date("2026-12-12T03:00:00Z"));
  });

  test("across daylight saving: 9:00 stays 9:00 on the wall clock when the offset changes", () => {
    // Berlin goes to UTC+2 on Sunday 2026-03-29 and back to UTC+1 on Sunday 2026-10-25.
    expect(nextOpen(weekdays, new Date("2026-03-27T18:00:00Z"))).toEqual(new Date("2026-03-30T07:00:00Z"));
    expect(nextOpen(weekdays, new Date("2026-10-23T18:00:00Z"))).toEqual(new Date("2026-10-26T08:00:00Z"));
    expect(isOpen(weekdays, new Date("2026-03-30T07:00:00Z"))).toBe(true);
    expect(isOpen(weekdays, new Date("2026-03-30T06:59:00Z"))).toBe(false);
  });

  test("on the days the clocks change: an opening after the change, one before it, and one in the hour that comes twice", () => {
    // New York at 05:00 on 2026-03-08, already UTC-4.
    expect(nextOpen({ timeZone: "America/New_York", days: { sun: [{ start: "05:00", end: "12:00" }] } }, new Date("2026-03-08T08:00:00Z"))).toEqual(new Date("2026-03-08T09:00:00Z"));
    // Berlin goes back from 03:00 to 02:00 on 2026-10-25: 01:30 is still UTC+2 (the 24th at 23:30 UTC); 02:30 comes
    // twice, and opens at the first.
    expect(nextOpen({ timeZone: "Europe/Berlin", days: { sun: [{ start: "01:30", end: "12:00" }] } }, new Date("2026-10-24T20:00:00Z"))).toEqual(new Date("2026-10-24T23:30:00Z"));
    const twice: OfficeHours = { timeZone: "Europe/Berlin", days: { sun: [{ start: "02:30", end: "12:00" }] } };
    expect(nextOpen(twice, new Date("2026-10-25T00:20:00Z"))).toEqual(new Date("2026-10-25T00:30:00Z"));
    expect(isOpen(twice, new Date("2026-10-25T00:30:00Z"))).toBe(true);
  });

  test("an opening the clocks skip is at the time it moves to", () => {
    // New York's clocks go from 02:00 to 03:00 on Sunday 2026-03-08: 02:30 reads 03:30 (UTC-4).
    const hours: OfficeHours = { timeZone: "America/New_York", days: { sun: [{ start: "02:30", end: "12:00" }] } };
    expect(nextOpen(hours, new Date("2026-03-08T05:00:00Z"))).toEqual(new Date("2026-03-08T07:30:00Z"));
  });
});

describe("officeHoursSchema", () => {
  const valid = (value: unknown) => officeHoursSchema.safeParse(value).success;

  test("takes a real zone and HH:MM ranges, start before end, no overlaps, at least one day", () => {
    expect(valid(weekdays)).toBe(true);
    expect(valid({ timeZone: "UTC", days: { sat: [{ start: "22:00", end: "24:00" }] } })).toBe(true);
    expect(valid({ ...weekdays, timeZone: "Mars/Olympus" })).toBe(false);
    expect(valid({ ...weekdays, timeZone: "+05:00" })).toBe(false);
    expect(valid({ timeZone: "UTC", days: { mon: [{ start: "9:00", end: "17:00" }] } })).toBe(false);
    expect(valid({ timeZone: "UTC", days: { mon: [{ start: "17:00", end: "09:00" }] } })).toBe(false);
    expect(valid({ timeZone: "UTC", days: { mon: [{ start: "09:00", end: "12:00" }, { start: "11:00", end: "13:00" }] } })).toBe(false);
    expect(valid({ timeZone: "UTC", days: { mon: [{ start: "09:00", end: "12:00" }, { start: "12:00", end: "13:00" }] } })).toBe(true);
    expect(valid({ timeZone: "UTC", days: { mon: [] } })).toBe(false);
    expect(valid({ timeZone: "UTC", days: { monday: nineToFive } })).toBe(false);
  });
});
