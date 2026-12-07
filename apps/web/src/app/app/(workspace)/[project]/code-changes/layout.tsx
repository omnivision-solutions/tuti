import { codeChangesEnabled } from "@tuti/shared";
import { cn } from "cn";
import { ClockIcon } from "lucide-react";
import Link from "next/link";

import { AutopilotOptions, AutopilotPanes, ChangeLink } from "@/components/autopilot-list";
import { CollectionIcon } from "@/components/collection-icon";
import { AnalyseCodeChangeButton } from "@/components/code-changes";
import { GoesOut } from "@/components/goes-out";
import { SampleBadge } from "@/components/sample-badge";
import { TargetBadge, TONES } from "@/components/target-badge";
import { Badge } from "@/components/ui/badge";
import { changeRow, updateChips } from "@/lib/autopilot-words";
import { formatDate, longDuration, shortDuration } from "@/lib/format";
import { lucideIcon } from "@/lib/lucide-icons";
import type { AutopilotTarget, CodeChangeView } from "@/server/operations/code-changes";
import { serverCaller } from "@/server/trpc/server";

/** Autopilot's sections, in their order. */
const SECTIONS = { feedback: "Feedback", help_center: "Help center" } as const;

/**
 * Autopilot: what it updates in a column, under To review (updates waiting for the team or going out by themselves)
 * and Reviewed, each in two sections, Feedback (posts on every board) then Help center (articles, and new articles'
 * drafts); and Activity, every merged pull request (those with nothing to do folded away at the end). The open one's
 * page is beside it. Approving or dismissing refreshes the route, so a post or article moves to Reviewed by itself.
 * Posts and articles are a tree: Feedback → board → post, Help center → collection → article.
 */
export default async function AutopilotLayout({ children, params }: LayoutProps<"/app/[project]/code-changes">) {
  const { project: slug } = await params;
  const caller = await serverCaller();
  // Their own emails choice, in the list's options: where this server has Autopilot (whatever the project's plan: it's one choice for all their projects).
  const [{ toReview: targets, reviewed: decided, changes, waiting, included }, me] = await Promise.all([
    caller.autopilot.list({ project: slug }),
    codeChangesEnabled() ? caller.account.get({}) : null,
  ]);
  // A post or article, in its board or collection: its title (the whole row opens it; cut to a line, in full on hover)
  // and its badge, and when its updates go out by themselves.
  const targetRow = (target: AutopilotTarget) => ({
    id: target.path,
    title: target.title,
    sample: target.sample,
    section: SECTIONS[target.section],
    group: target.group && {
      id: target.group.id,
      name: target.group.name,
      // One Lucide no longer has: the folder, as one without.
      icon: lucideIcon(target.group.icon) ? <CollectionIcon name={target.group.icon} /> : undefined,
    },
    row: (
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-baseline gap-2">
          <ChangeLink href={`/app/${slug}/code-changes/${target.path}`} title={target.title} className="truncate text-sm after:absolute after:inset-0">
            {target.title}
          </ChangeLink>
          {target.sample && <SampleBadge />}
          <TargetBadge badge={target.outcome?.outcome ?? target.badge} className="ml-auto" />
        </div>
        {target.stopped && <span className="truncate text-xs text-muted-foreground">{target.stopped}</span>}
        {/* Reviewed: who decided it, and when. */}
        {target.outcome && (
          <span className="truncate text-xs text-muted-foreground">
            {target.outcome.line}
            {target.outcome.at && (
              <>
                {" · "}
                {/* Short to the eye, in words to the ear (as the Inbox's rows). */}
                <time dateTime={target.outcome.at} title={formatDate(new Date(target.outcome.at))}>
                  <span aria-hidden>{shortDuration(new Date(target.outcome.at))}</span>
                  <span className="sr-only">{longDuration(new Date(target.outcome.at))} ago</span>
                </time>
              </>
            )}
          </span>
        )}
        {target.nextDueAt && (
          <span className="truncate text-xs text-muted-foreground">
            <GoesOut at={target.nextDueAt} prefix={target.waiting > 0 ? "Some go out" : "Goes out"} />
          </span>
        )}
      </div>
    ),
  });
  const row = (change: CodeChangeView) => {
    const { badge, reason, action } = changeRow(change);
    const href = `/app/${slug}/code-changes/activity/${change.id}`;
    const mine = waiting[change.id];
    return {
      id: `activity/${change.id}`,
      title: change.title,
      row: (
        // Two lines: the title (the whole row opens it; cut to a line, in full on hover) and when it merged; its
        // updates' chips (each cut short when they don't fit), or its state.
        <li key={change.id} className="relative -mx-2 flex items-center gap-3 rounded-md px-2 py-2.5 has-[a[aria-current=page]]:bg-muted">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex items-baseline gap-2">
              <ChangeLink href={href} title={change.title} className="truncate text-sm font-medium after:absolute after:inset-0">
                {change.title}
              </ChangeLink>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground" title={`Merged ${formatDate(new Date(change.mergedAt))}`}>
                {shortDuration(new Date(change.mergedAt))}
              </span>
            </div>
            <div className="flex min-w-0 items-center gap-1 overflow-hidden text-xs text-muted-foreground">
              {/* Over the row's link (it covers the row), so their hover shows; opening the change too (by mouse: the
                  title's link is the keyboard's). */}
              {badge && (
                <Link href={href} tabIndex={-1} className="relative z-10 shrink-0">
                  <Badge variant={badge.variant} title={reason ?? undefined}>
                    {badge.label}
                    {/* Why it's paused, beside chips (without them, it's the line's text); its page says so too. */}
                    {mine && reason && <span className="sr-only">: {reason}</span>}
                  </Badge>
                </Link>
              )}
              {mine &&
                updateChips(mine.updates).map((chip) => (
                  <Link
                    key={chip.kind}
                    href={href}
                    tabIndex={-1}
                    title={chip.label}
                    className={cn("relative z-10 min-w-0 truncate rounded-full px-2 py-0.5 text-xs font-medium hover:underline", TONES[chip.tone])}
                  >
                    {chip.label}
                  </Link>
                ))}
              {/* Beside chips: a clock when updates go out by themselves, "auto-updating" (the badge's hover says why it's paused). Without:
                  why it's paused, or when one goes out, or who merged it. */}
              {mine ? (
                change.nextDueAt && (
                  <Link href={href} tabIndex={-1} className="relative z-10 shrink-0">
                    <ClockIcon
                      role="img"
                      aria-label={`${change.scheduled.length} auto-updating`}
                      className="size-3.5"
                    >
                      <title>{`${change.scheduled.length} auto-updating`}</title>
                    </ClockIcon>
                  </Link>
                )
              ) : (
                // Why it's paused or has nothing to do, in full (three lines at most) beside its button; the rest cut to the line.
                <span className={cn("min-w-0", reason ? "line-clamp-3" : "truncate")}>
                  {reason ??
                    (change.nextDueAt ? (
                      <GoesOut at={change.nextDueAt} prefix={change.scheduled.length === 1 ? "1 update goes out" : `${change.scheduled.length} updates go out, the first`} />
                    ) : (
                      `@${change.author}`
                    ))}
                </span>
              )}
            </div>
          </div>
          {included && action && (
            <span className="relative z-10 shrink-0">
              <AnalyseCodeChangeButton projectSlug={slug} codeChangeId={change.id} label={action} />
            </span>
          )}
        </li>
      ),
    };
  };
  // Activity: every pull request (those with nothing to do folded away).
  return (
    <AutopilotPanes
      projectSlug={slug}
      toReview={[...targets.feedback, ...targets.helpCenter].map(targetRow)}
      reviewed={[...decided.feedback, ...decided.helpCenter].map(targetRow)}
      activity={changes.filter((change) => change.state !== "nothing_to_do" || change.waiting > 0).map(row)}
      nothingToDo={changes.filter((change) => change.state === "nothing_to_do" && change.waiting === 0).map(row)}
      unread={changes.filter((change) => change.state === "analysing" || change.state === "failed" || change.state === "paused").length}
      options={me && <AutopilotOptions choice={me.autopilotEmails} timeZone={me.autopilotTimeZone} />}
    >
      {children}
    </AutopilotPanes>
  );
}
