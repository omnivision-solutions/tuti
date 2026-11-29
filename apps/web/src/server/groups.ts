"use server";

import { updateProject } from "./operations/more";
import { asAdmin, call } from "./operations/run";

/** Users' Columns: the properties the table shows, in order (see project.update's userColumns). */
export async function setUserColumns(projectSlug: string, columns: string[]): Promise<{ error?: string }> {
  return asAdmin(projectSlug, "Only project owners and admins can change Users' columns", (context) =>
    call(updateProject, context, { userColumns: Array.isArray(columns) ? columns.map(String) : [] }),
  );
}

