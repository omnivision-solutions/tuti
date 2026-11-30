import type { ReportRange } from "@/lib/report-range";
import type { SerializedRange } from "@/server/operations/reports-page";
import { serverCaller } from "@/server/trpc/server";

/**
 * A Reporting page's read (reports.page): its report over `?range=` where the plan has it (the default otherwise), with the
 * range shown, the ranges the plan doesn't have (`locked`) and, for a plan without Reporting (made-up numbers, blurred
 * behind a card saying so: ReportBody's `upgrade`), the card's button for owners and admins.
 */
export async function reportingPage(
  slug: string,
  report: "docs" | "ai" | "gaps" | "inbox",
  given: unknown,
  ai: { show?: "escalated" | "unanswered"; page?: number; perPage?: number } = {},
) {
  const read = await (await serverCaller()).reports.page({ project: slug, report, range: typeof given === "string" ? given : undefined, ...ai });
  // The range the report was worked out over: worked out again here, it could be the next day's (around midnight UTC).
  return { read, range: shownRange(read.range), locked: read.locked, upgrade: read.sample ? { slug, admin: read.admin } : null };
}

/** A range as reports.page sent it, its dates Dates again. */
const shownRange = (range: SerializedRange): ReportRange => ({
  ...range,
  since: new Date(range.since),
  until: new Date(range.until),
  previous: { ...range.previous, since: new Date(range.previous.since) },
});
