import { Prisma, prisma } from "@tuti/db";
import { type OfficeHours, officeHoursSchema, storedOfficeHours } from "@tuti/shared";
import { z } from "zod";

import { defineOperation } from "./define";

/** Office hours (docs/plan.md, "Office hours and away status"): when the team is in; the widget says when it's back. */

const hours = officeHoursSchema
  .nullable()
  .describe("The team's office hours: a time zone and, per weekday, its open ranges (HH:MM to HH:MM, never across midnight); null for always open")
  .meta({ examples: [{ timeZone: "Europe/Berlin", days: { mon: [{ start: "09:00", end: "17:00" }], fri: [{ start: "09:00", end: "13:00" }] } }] });

const output = z.object({ hours }).describe("The office hours as they are now");

const officeHoursOf = async (projectId: string): Promise<{ hours: OfficeHours | null }> => ({
  hours: storedOfficeHours((await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { officeHours: true } })).officeHours),
});

export const getOfficeHours = defineOperation({
  name: "officeHours.get",
  title: "Get the office hours",
  summary: "Get the team's office hours; null for always open (the default)",
  method: "GET",
  path: "/office-hours",
  scope: "read",
  access: "admin",
  input: z.object({}),
  output,
  run: ({ projectId }) => officeHoursOf(projectId),
});

export const updateOfficeHours = defineOperation({
  name: "officeHours.update",
  title: "Set the office hours",
  summary: "Set the team's office hours, or null for always open. Outside them the widget says when the team is back, and the AI tells someone it hands over that the team replies then",
  method: "PATCH",
  path: "/office-hours",
  scope: "write",
  access: "admin",
  input: z.object({ hours }),
  output,
  example: { hours: { timeZone: "Europe/Berlin", days: { mon: [{ start: "09:00", end: "17:00" }] } } },
  run: async ({ projectId }, input) => {
    await prisma.project.update({ where: { id: projectId }, data: { officeHours: input.hours ?? Prisma.DbNull } });
    return officeHoursOf(projectId);
  },
});
