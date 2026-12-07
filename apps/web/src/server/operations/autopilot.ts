import { prisma } from "@tuti/db";
import { planIncludes } from "@tuti/shared";
import { z } from "zod";

import { autopilotRecord } from "./code-changes";
import { codeChangesTuning } from "./code-changes-tuning";
import { actingUserId, defineOperation } from "./define";

/**
 * Settings → Code changes (docs/plan.md, Autopilot): whether it reads merged pull requests, what it does by itself, what
 * always waits for the team and who hears of it. Owners change them; admins see them. Internal: the page's own reads and
 * saves, not the API's.
 */

/** Internal: Settings → Code changes' page beyond its AI model: its settings, the team past its owners, the GitHub connection and how it's doing. */
export const getAutopilotSettings = defineOperation({
  name: "settings.autopilot",
  title: "Get Autopilot's settings",
  summary: "Settings → Code changes: whether the caller is an owner (who change it), its switches, limits and email recipients, the plan, the GitHub connection and its record.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({
    owner: z.boolean(),
    analyse: z.boolean(),
    autoLinks: z.boolean(),
    switches: z.object({ drafts: z.boolean(), articleEdits: z.boolean(), progress: z.boolean(), complete: z.boolean() }),
    limits: z.object({ minSure: z.number(), maxReach: z.number(), maxViews: z.number(), holdHours: z.number() }),
    tellAdmins: z.boolean(),
    members: z.array(z.object({ userId: z.string(), name: z.string(), role: z.enum(["ADMIN", "MEMBER"]), told: z.boolean() })),
    github: z.boolean(),
    codeChangesPlan: z.boolean(),
    tunable: z.boolean(),
    tuningKept: z.boolean(),
    record: z.object({ kept: z.number(), of: z.number(), wentOut: z.boolean() }),
  }),
  run: async ({ actor, projectId }) => {
    const [me, team, project, github, record] = await Promise.all([
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
      prisma.teamMember.findMany({
        where: { projectId, role: { not: "OWNER" } },
        orderBy: { createdAt: "asc" },
        select: { userId: true, role: true, autopilotTold: true, user: { select: { name: true } } },
      }),
      prisma.project.findUniqueOrThrow({
        where: { id: projectId },
        select: {
          analyseCodeChanges: true,
          autoApplyLinks: true,
          plan: true,
          autopilotDrafts: true,
          autopilotArticleEdits: true,
          autopilotProgress: true,
          autopilotComplete: true,
          autopilotMinSure: true,
          autopilotMaxReach: true,
          autopilotMaxViews: true,
          autopilotHoldHours: true,
          autopilotTellAdmins: true,
        },
      }),
      prisma.githubInstallation.findUnique({ where: { projectId }, select: { projectId: true } }),
      autopilotRecord(projectId),
    ]);
    const tunable = planIncludes(project.plan, "aiTuning");
    return {
      owner: me?.role === "OWNER",
      analyse: project.analyseCodeChanges,
      autoLinks: project.autoApplyLinks,
      switches: { drafts: project.autopilotDrafts, articleEdits: project.autopilotArticleEdits, progress: project.autopilotProgress, complete: project.autopilotComplete },
      limits: { minSure: project.autopilotMinSure, maxReach: project.autopilotMaxReach, maxViews: project.autopilotMaxViews, holdHours: project.autopilotHoldHours },
      tellAdmins: project.autopilotTellAdmins,
      members: team.map((member) => ({ userId: member.userId, name: member.user.name, role: member.role as "ADMIN" | "MEMBER", told: member.autopilotTold })),
      github: github !== null,
      codeChangesPlan: planIncludes(project.plan, "codeChanges"),
      tunable,
      // Values saved on a plan that had tuning, kept and not used on this one: the page links to them.
      tuningKept: !tunable && Object.values((await codeChangesTuning(projectId)).values).some((value) => value.saved !== null),
      record,
    };
  },
});

const LIMITS = "How sure is 50 to 100%, people and views at least 1, and the hold 0 to 336 hours (two weeks)";
const whole = (min: number, max: number) => z.number({ error: LIMITS }).int({ error: LIMITS }).min(min, { error: LIMITS }).max(max, { error: LIMITS });

/**
 * Internal: Settings → Code changes' saves (owners): whether it reads merged pull requests (`analyse`) and links posts by
 * itself (`autoLinks`), what else goes out by itself (`switches`), what always waits for someone and the hold (`limits`),
 * and who's told (`tellAdmins`, and `told`: the team members picked, by user id). Left out stays as it is.
 */
export const updateAutopilotSettings = defineOperation({
  name: "autopilot.update",
  title: "Update Autopilot's settings",
  summary: "Change Autopilot's settings (owners): reading merged pull requests, what it does by itself, what waits for the team and who's told.",
  method: "PATCH",
  internal: true,
  scope: "write",
  access: "owner",
  input: z.object({
    analyse: z.boolean().optional(),
    autoLinks: z.boolean().optional(),
    switches: z.object({ drafts: z.boolean(), articleEdits: z.boolean(), progress: z.boolean(), complete: z.boolean() }).partial().optional(),
    limits: z.object({ minSure: whole(50, 100), maxReach: whole(1, 100_000), maxViews: whole(1, 10_000_000), holdHours: whole(0, 24 * 14) }).optional(),
    tellAdmins: z.boolean().optional(),
    told: z.array(z.string().max(100)).max(1000).optional(),
  }),
  output: z.object({}),
  run: async ({ projectId }, { analyse, autoLinks, switches, limits, tellAdmins, told }) => {
    await prisma.$transaction([
      prisma.project.update({
        where: { id: projectId },
        data: {
          analyseCodeChanges: analyse,
          autoApplyLinks: autoLinks,
          autopilotDrafts: switches?.drafts,
          autopilotArticleEdits: switches?.articleEdits,
          autopilotProgress: switches?.progress,
          autopilotComplete: switches?.complete,
          autopilotMinSure: limits?.minSure,
          autopilotMaxReach: limits?.maxReach,
          autopilotMaxViews: limits?.maxViews,
          autopilotHoldHours: limits?.holdHours,
          autopilotTellAdmins: tellAdmins,
        },
      }),
      ...(told === undefined
        ? []
        : [
            prisma.teamMember.updateMany({ where: { projectId }, data: { autopilotTold: false } }),
            prisma.teamMember.updateMany({ where: { projectId, userId: { in: told } }, data: { autopilotTold: true } }),
          ]),
    ]);
    return {};
  },
});
