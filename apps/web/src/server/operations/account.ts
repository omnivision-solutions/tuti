import { z } from "zod";

import { listMyProjects } from "../membership";
import { defineOperation } from "./define";

/**
 * The account's own (`access: "account"`): acting in no project, for someone signed in to the app.
 */

export const listAccountProjects = defineOperation({
  name: "account.projects",
  title: "List your projects",
  summary: "The projects the signed-in person is on, with their role and open conversations in each (an app's project switcher).",
  method: "GET",
  internal: true,
  scope: "read",
  access: "account",
  input: z.object({}),
  output: z.object({
    projects: z.array(z.object({ slug: z.string(), name: z.string(), role: z.enum(["OWNER", "ADMIN", "MEMBER"]), openConversations: z.number().int() })),
  }),
  run: async ({ actor }) => {
    const projects = await listMyProjects(actor.kind === "user" ? actor.userId : "");
    return { projects: projects.map(({ slug, name, role, openConversations }) => ({ slug, name, role, openConversations })) };
  },
});
