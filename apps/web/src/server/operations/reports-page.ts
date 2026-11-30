import { prisma } from "@tuti/db";
import { planIncludes, reportingRangeNeeded } from "@tuti/shared";
import { z } from "zod";

import { RANGE_KEYS, type RangeKey, type ReportRange, reportRange } from "@/lib/report-range";
import { isAdminRole } from "@/lib/roles";

import { sampleAiReport, sampleDocsReport, sampleGaps, sampleInboxReport } from "../reporting";
import { actingUserId, defineOperation } from "./define";
import { docsGaps } from "./docs-insights";
import { AI_CONVERSATION_FILTERS, aiReport, defaultRange, docsReport, inboxReport, lockedRanges } from "./reports";

/**
 * A Reporting page (the app's): its report over `range` where the plan has it (the default otherwise), the ranges it doesn't
 * (`locked`), and whether the report is made-up numbers (`sample`: a plan without Reporting, blurred behind a card saying so), so a
 * project without Reporting is never sent its own. reports.get is the API's.
 */
/** A ReportRange as it travels: its dates as ISO strings (shownRange turns them back). */
export type SerializedRange = Omit<ReportRange, "since" | "until" | "previous"> & { since: string; until: string; previous: { since: string; days: string[] } };

/** What a Reporting page reads: the range shown and how it may change, and the one report it asked for. */
export type ReportsPage = {
  /** The range the report is over, as worked out for it (its dates as ISO strings): the page shows this one, never its own. */
  range: SerializedRange;
  locked: { ranges: RangeKey[]; hint: string };
  sample: boolean;
  admin: boolean;
  plan: string | null;
  docs?: Awaited<ReturnType<typeof docsReport>>;
  ai?: Awaited<ReturnType<typeof aiReport>>;
  gaps?: Awaited<ReturnType<typeof docsGaps>>;
  inbox?: Awaited<ReturnType<typeof inboxReport>>;
};

export const getReportsPage = defineOperation({
  name: "reports.page",
  title: "Read a Reporting page",
  summary: "A Reporting page's report (the docs', the AI's, its unanswered questions or the inbox's) over a range, as the app shows it.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({
    report: z.enum(["docs", "ai", "gaps", "inbox"]),
    /** As the address has it: one the plan doesn't have (locked, unknown, an old bookmark) is its default. */
    range: z.string().optional(),
    /** The AI conversations page's filter and page. */
    show: z.enum(AI_CONVERSATION_FILTERS).optional(),
    page: z.number().int().min(1).max(100_000).optional(),
    perPage: z.number().int().min(1).max(100).optional(),
  }),
  output: z.object({
    range: z.object({
      key: z.enum(RANGE_KEYS),
      label: z.string(),
      since: z.string(),
      until: z.string(),
      days: z.array(z.string()),
      previous: z.object({ since: z.string(), days: z.array(z.string()) }),
      today: z.string(),
    }),
    locked: z.object({ ranges: z.array(z.enum(RANGE_KEYS)), hint: z.string() }),
    sample: z.boolean(),
    /** Owners and admins: the upgrade card's button, and the past-history notice's. */
    admin: z.boolean(),
    plan: z.string().nullable(),
    docs: z.unknown().optional(),
    ai: z.unknown().optional(),
    gaps: z.array(z.unknown()).optional(),
    inbox: z.unknown().optional(),
  }),
  run: async ({ actor, projectId }, { report, range: given, show, page, perPage }): Promise<ReportsPage> => {
    const [{ plan }, member] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { plan: true } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
    ]);
    const ranges = lockedRanges(plan);
    const key = (RANGE_KEYS as readonly unknown[]).includes(given) && !ranges.includes(given as RangeKey) ? (given as RangeKey) : defaultRange(plan);
    const range = reportRange(key);
    const sample = !planIncludes(plan, "reporting");
    const shown = {
      range: { ...range, since: range.since.toISOString(), until: range.until.toISOString(), previous: { ...range.previous, since: range.previous.since.toISOString() } },
      locked: { ranges, hint: reportingRangeNeeded(plan) },
      sample,
      admin: !!member && isAdminRole(member.role),
      plan,
    };
    switch (report) {
      case "docs":
        return { ...shown, docs: sample ? sampleDocsReport(range) : await docsReport(projectId, range) };
      case "ai":
        return { ...shown, ai: sample ? sampleAiReport(range) : await aiReport(projectId, range, show, { page, perPage }) };
      case "gaps":
        return { ...shown, gaps: sample ? sampleGaps(range) : await docsGaps(projectId, range.since, range.until) };
      case "inbox":
        return { ...shown, inbox: sample ? sampleInboxReport(range) : await inboxReport(projectId, range) };
    }
  },
});
