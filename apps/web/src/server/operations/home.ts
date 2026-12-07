import { prisma, type Product } from "@tuti/db";
import { answersEnabled, planIncludes, type PlanKey, reportingRangeNeeded } from "@tuti/shared";
import { z } from "zod";

import { reportRange } from "@/lib/report-range";
import { isAdminRole } from "@/lib/roles";

import { homeOverview, homeUses } from "../home";
import { sampleAiReport, sampleDocsReport, sampleFeedbackReport, sampleInboxReport } from "../reporting";
import { hasSampleContent } from "../sample-content";
import { codeChangeList } from "./code-changes";
import { actingUserId, defineOperation } from "./define";
import { latestImport } from "./imports";
import { aiReport, docsReport, feedbackReport, inboxReport, lockedRanges } from "./reports";

/**
 * Home's numbers, in this order: the first four the team uses (`uses`; nothing picked, everything) and hasn't switched off, and the server can do, each
 * with the report it's read from (docs/plan.md, "Onboarding and Home").
 */
const TILES = [
  { key: "conversations", uses: ["support"], report: "inbox" },
  { key: "answered", uses: ["docs", "support"], report: "ai", ai: true },
  { key: "firstReply", uses: ["support"], report: "inbox" },
  { key: "searches", uses: ["docs"], report: "docs" },
  { key: "views", uses: ["docs"], report: "docs" },
  { key: "posts", uses: ["feedback"], report: "feedback" },
  { key: "votes", uses: ["feedback"], report: "feedback" },
] as const;
export type HomeTile = (typeof TILES)[number]["key"];

/**
 * The last 30 days against the 30 before, over the reports its tiles need: Reporting's (made-up numbers on a plan without
 * Reporting or with under 30 days of it, `sample`, as its pages show them) and Feedback's. Null with no tile that applies.
 */
async function homeNumbers(projectId: string, plan: PlanKey, picked: string[], off: Product[]) {
  const tiles = TILES.filter((tile) => homeUses(picked, off, tile.uses) && (!("ai" in tile) || answersEnabled()))
    .slice(0, 4)
    .map((tile) => tile.key);
  if (tiles.length === 0) return null;
  const needs = new Set(TILES.filter((tile) => (tiles as string[]).includes(tile.key)).map((tile) => tile.report));
  const range = reportRange("30d");
  // As a plan without Reporting where its Reporting has fewer days: Home shows none of a range the plan can't pick.
  const short = planIncludes(plan, "reporting") && lockedRanges(plan).includes("30d");
  const sample = !planIncludes(plan, "reporting") || short;
  const [inbox, ai, docs, feedback] = await Promise.all([
    needs.has("inbox") ? (sample ? sampleInboxReport(range) : inboxReport(projectId, range)) : null,
    needs.has("ai") ? (sample ? sampleAiReport(range) : aiReport(projectId, range, undefined, { perPage: 1 })) : null,
    needs.has("docs") ? (sample ? sampleDocsReport(range) : docsReport(projectId, range)) : null,
    needs.has("feedback") ? (sample ? sampleFeedbackReport(range) : feedbackReport(projectId, range)) : null,
  ]);
  // The card's line: the plan with longer ranges where this one has Reporting, else Reporting's own (planNeeded).
  return { tiles, range, sample, hint: short ? reportingRangeNeeded(plan) : null, inbox, ai, docs, feedback };
}

/** "Waiting on you"'s kinds, its filters' `?show=`. */
export const HOME_KINDS = ["replies", "review", "held", "triage", "duplicates", "docs"] as const;
export type HomeKind = (typeof HOME_KINDS)[number];

export type HomeNumbers = NonNullable<Awaited<ReturnType<typeof homeNumbers>>>;

/**
 * A project's Home (the app's page): its numbers over the last 30 days, Get set up, what needs the team and trending feedback (homeOverview),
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
  input: z.object({
    /** "Waiting on you" filtered to one kind; all of them without. */
    show: z.enum(HOME_KINDS).optional(),
  }),
  output: z.object({
    /** Owners and admins: Get set up, sample content and imports. */
    admin: z.boolean(),
    overview: z.unknown(),
    /** The last 30 days against the 30 before (homeNumbers); null with no tile that applies. */
    numbers: z.unknown(),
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
  run: async ({ actor, projectId }, input) => {
    const [project, member] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, plan: true, uses: true, productsOff: true } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
    ]);
    const admin = !!member && isAdminRole(member.role);
    const [overview, numbers, paused, pausedCount, sample, imported] = await Promise.all([
      homeOverview(projectId, project.slug, input.show),
      homeNumbers(projectId, project.plan, project.uses, project.productsOff),
      codeChangeList(projectId, { paused: true }),
      prisma.codeChange.count({ where: { projectId, state: "PAUSED" } }),
      hasSampleContent(projectId),
      admin ? latestImport(projectId) : null,
    ]);
    return { admin, overview, numbers, paused, pausedCount, included: planIncludes(project.plan, "codeChanges"), sample, imported };
  },
});
