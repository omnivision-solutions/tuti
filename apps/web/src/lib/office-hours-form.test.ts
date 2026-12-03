import { describe, expect, it } from "vitest";

import { hoursErrors, nextRange, toHours, toRows } from "./office-hours-form";

describe("office hours' form", () => {
  it("shows midnight at a day's end as 00:00 and saves it as 24:00, leaving days off out", () => {
    const hours = { timeZone: "Europe/Berlin", days: { mon: [{ start: "09:00", end: "12:00" }, { start: "22:00", end: "24:00" }], tue: [{ start: "00:00", end: "06:00" }] } };
    const rows = toRows(hours);
    expect(rows.mon.ranges).toEqual([{ start: "09:00", end: "12:00" }, { start: "22:00", end: "00:00" }]);
    expect(rows.wed.on).toBe(false);
    expect(toHours("Europe/Berlin", { ...rows, sat: { on: false, ranges: [{ start: "10:00", end: "11:00" }] } })).toEqual(hours);
  });

  it("starts with none on Monday to Friday, 9:00 to 17:00", () => {
    expect(toHours("UTC", toRows(null)).days).toEqual(Object.fromEntries(["mon", "tue", "wed", "thu", "fri"].map((day) => [day, [{ start: "09:00", end: "17:00" }]])));
  });

  it("puts each error where it goes: the range, the day, or all of them", () => {
    expect(hoursErrors({ timeZone: "UTC", days: { mon: [{ start: "17:00", end: "09:00" }], tue: [{ start: "09:00", end: "13:00" }, { start: "12:00", end: "17:00" }], wed: [{ start: "", end: "10:00" }] } })).toEqual({
      "mon.0": "Ends before it starts",
      tue: "Hours overlap",
      "wed.0": "Enter a time",
    });
    expect(hoursErrors({ timeZone: "UTC", days: {} })).toEqual({ days: "Open at least one day" });
    expect(hoursErrors({ timeZone: "UTC", days: { mon: [{ start: "09:00", end: "17:00" }] } })).toEqual({});
  });

  it("adds a range after the last one until midnight, else in the first gap, else none", () => {
    expect(nextRange([{ start: "09:00", end: "12:00" }])).toEqual({ start: "12:00", end: "00:00" });
    expect(nextRange([{ start: "22:00", end: "00:00" }, { start: "00:00", end: "02:00" }])).toEqual({ start: "02:00", end: "22:00" });
    expect(nextRange([{ start: "00:00", end: "12:00" }, { start: "12:00", end: "00:00" }])).toBeNull();
  });
});
