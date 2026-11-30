import { prisma } from "@tuti/db";
import { planIncludes } from "@tuti/shared";
import { z } from "zod";

import { isAdminRole } from "@/lib/roles";

import { homeOverview } from "../home";
import { hasSampleContent } from "../sample-content";
import { codeChangeList } from "./code-changes";
import { actingUserId, defineOperation } from "./define";
import { latestImport } from "./imports";

/**
 * A project's Home (the app's page): its numbers, Get set up, what needs the team and trending feedback (homeOverview),
 * Autopilot's paused merges, its sample content, and an import's progress for owners and admins. The team's; internal.
 */
export const getHome = defineOperation({
  name: "home.page",
  title: "Read Home",
  summary: "A project's Home: its numbers, Get set up, what needs the team, trending feedback, Autopilot's paused merges and an import's progress.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({
    /** Owners and admins: Get set up, sample content and imports. */
    admin: z.boolean(),
    overview: z.unknown(),
    /** Merged pull requests Autopilot paused (for want of credits, or a plan without it), and how many in all. */
    paused: z.array(z.unknown()),
    pausedCount: z.number().int(),
    /** Whether the plan includes Autopilot: else paused ones wait for it (codeChanges.resume refuses until then). */
    included: z.boolean(),
    /** Whether it has sample content. */
    sample: z.boolean(),
    /** Owners and admins: the latest import, while it runs and for a few days after; null otherwise. */
    imported: z.unknown(),
  }),
  run: async ({ actor, projectId }) => {
    const [project, member] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, plan: true } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
    ]);
    const admin = !!member && isAdminRole(member.role);
    const [overview, paused, pausedCount, sample, imported] = await Promise.all([
      homeOverview(projectId, project.slug),
      codeChangeList(projectId, { paused: true }),
      prisma.codeChange.count({ where: { projectId, state: "PAUSED" } }),
      hasSampleContent(projectId),
      admin ? latestImport(projectId) : null,
    ]);
    return { admin, overview, paused, pausedCount, included: planIncludes(project.plan, "codeChanges"), sample, imported };
  },
});
