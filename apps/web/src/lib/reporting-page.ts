import { reportRange } from "@/lib/report-range";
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
  return { read, range: reportRange(read.range), locked: read.locked, upgrade: read.sample ? { slug, admin: read.admin } : null };
}
