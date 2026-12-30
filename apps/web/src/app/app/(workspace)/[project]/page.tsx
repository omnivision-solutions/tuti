import { answersEnabled, codeChangesEnabled, planNeeded } from "@tuti/shared";
import { cn } from "cn";
import {
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  ClockIcon,
  CopyIcon,
  GitPullRequestIcon,
  HourglassIcon,
  LightbulbIcon,
  ListChecksIcon,
  LockIcon,
  type LucideIcon,
  MessageCircleIcon,
  ReplyIcon,
  SearchXIcon,
} from "lucide-react";
import Link from "@/components/link";
import { type ReactNode } from "react";
import { redirect } from "next/navigation";

import { ResumeAllButton, ScheduledButtons } from "@/components/code-changes";
import { EmptyState } from "@/components/empty-state";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { ImportDetails, InvitationsToSend, RefreshWhile } from "@/components/setup-import";
import { AddSampleContent, RemoveSampleContent } from "@/components/sample-content";
import { SetupSpotlight, StepLink } from "@/components/setup-spotlight";
import { count, countTrend, duration, percent, searchesSince, shareTrend, Stat, Stats, timeTrend } from "@/components/reports";
import { TargetBadge } from "@/components/target-badge";
import { buttonVariants } from "@/components/ui/button";
import { formatDate, goesOutIn, waitedFor } from "@/lib/format";
import { homeInvitationsToSend, importBrief, importSummary, importTitle, onHome } from "@/lib/import-parts";
import { projectShell } from "@/lib/product-sections";
import { withRange } from "@/lib/report-range";
import type { HomeOverview, LaneRow } from "@/server/home";
import { HOME_KINDS, type HomeKind, type HomeNumbers, type HomeTile } from "@/server/operations/home";
import { serverCaller } from "@/server/trpc/server";

/** The Feedback list's filters, from when it was the project's first page: a link with them still finds it (its `show`, one that isn't Home's). */
const FEEDBACK_FILTERS = ["status", "board", "sort"];

/** Each Next and Later row's icon, its sidebar's where it has one. */
const KIND_ICONS: Record<HomeKind, LucideIcon> = { replies: MessageCircleIcon, review: GitPullRequestIcon, held: HourglassIcon, triage: LightbulbIcon, duplicates: CopyIcon, docs: SearchXIcon };

/**
 * A project's Home, where the app opens it (docs/plan.md, "Home: urgency rail (V5C)"): what waits on the team as lanes on a
 * rail, the most urgent first, each only while it has something: customers waiting for a reply, Tuti AI's updates about to
 * go out by themselves, merges blocked, decisions (Next), housekeeping (Later) and, early on, setup. Under them, quieter,
 * trending feedback and the last 30 days' numbers.
 */
export default async function HomePage(props: PageProps<"/app/[project]">) {
  const { project: slug } = await props.params;
  const searchParams = await props.searchParams;
  if (FEEDBACK_FILTERS.some((name) => searchParams[name] !== undefined) || (searchParams.show !== undefined && !HOME_KINDS.some((kind) => kind === searchParams.show))) {
    const query = new URLSearchParams(Object.entries(searchParams).flatMap(([name, value]) => (typeof value === "string" ? [[name, value]] : [])));
    redirect(`/app/${slug}/feedback?${query}`);
  }
  // Home's filters by kind are gone: an old link to one is Home.
  if (searchParams.show !== undefined) {
    redirect(`/app/${slug}`);
  }
  const [{ admin, overview: data, numbers, pausedCount, included, sample, imported }, shell] = await Promise.all([(await serverCaller()).home.page({ project: slug }), projectShell(slug)]);
  const overview = data as HomeOverview;
  const base = `/app/${slug}`;
  const importShown = imported && onHome(imported);

  // Setup, for owners and admins while a step is left: a lane at the end while fewer than half are done or skipped, else
  // a ring in the header; either opens Get set up (?steps) in the lane, and closes it again. Neither goes while it's
  // open, so the link that opened it keeps the focus that Get set up then takes.
  const steps = admin ? overview.setup : null;
  const settled = steps?.filter((step) => step.done || step.skipped).length ?? 0;
  const next = steps && (steps.find((step) => !step.done && !step.skipped && !step.inProgress) ?? steps.find((step) => !step.done && !step.skipped)!);
  const stepsOpen = searchParams.steps !== undefined && !!steps;
  const ring = steps && next && settled >= steps.length / 2 ? { steps, next } : null;
  const setupLane = steps && next && (!ring || stepsOpen) ? { steps, next } : null;
  const toggleSteps = stepsOpen ? base : `${base}?steps`;
  const can = { answers: answersEnabled(), autopilot: included && codeChangesEnabled() };

  const lanes: { key: string; label: string; icon: LucideIcon; tone?: "lime" | "danger"; body: (first: boolean) => ReactNode }[] = [];
  const { replies, automated, incident, scheduled } = overview;
  if (replies) {
    lanes.push({
      key: "replies",
      label: "Reply",
      icon: MessageCircleIcon,
      tone: "lime",
      body: (first) => (
        <>
          <LaneHead
            first={first}
            title={
              <>
                <mark className="rounded-lg bg-beak px-[0.23em] text-beak-foreground">{replies.total.toLocaleString("en")}</mark> {replies.total === 1 ? "customer" : "customers"} waiting
              </>
            }
            sub={replies.unassigned > 0 && `${replies.unassigned.toLocaleString("en")} unassigned`}
            action={
              <Link href={replies.href} className={buttonVariants({ variant: first ? "default" : "outline", size: first ? "default" : "sm" })}>
                Open inbox
                <ArrowRightIcon aria-hidden data-icon="inline-end" />
              </Link>
            }
          />
          <LaneRows>
            {replies.long && (
              <WaitRow time={waitedFor(replies.long.at)} late title={`${replies.long.count.toLocaleString("en")} ${replies.long.count === 1 ? "conversation still needs" : "conversations still need"} a reply`}>
                <Link href={replies.long.href} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  Open oldest
                  <ArrowRightIcon aria-hidden data-icon="inline-end" />
                </Link>
              </WaitRow>
            )}
            {replies.rows.map((row) => (
              <WaitRow key={row.number} time={waitedFor(row.at)} title={row.title} titleId={`reply-${row.number}`} at={row.at}>
                <Link href={row.href} className={buttonVariants({ variant: "outline", size: "sm" })} aria-describedby={`reply-${row.number}`}>
                  Reply
                  <ReplyIcon aria-hidden data-icon="inline-end" />
                </Link>
              </WaitRow>
            ))}
          </LaneRows>
          {automated && <AutomatedRow automated={automated} />}
        </>
      ),
    });
  }
  if (incident) {
    const [lead, ...others] = incident.posts;
    lanes.push({
      key: "incident",
      label: "Triage",
      icon: LightbulbIcon,
      body: (first) => (
        <>
          <LaneHead
            first={first}
            title={incident.title}
            sub={incident.sub}
            action={
              <Link href={incident.href} className={buttonVariants({ variant: first ? "default" : "outline", size: first ? "default" : "sm" })}>
                Triage post
                <ArrowRightIcon aria-hidden data-icon="inline-end" />
              </Link>
            }
          />
          {/* The new post, then the posts that may duplicate it, on a muted fill. */}
          <div className="mt-5 rounded-xl bg-muted/60 px-5 py-4">
            <div className="flex items-start gap-3">
              <Link href={lead!.href} className="min-w-0 flex-1 font-semibold wrap-anywhere hover:underline">
                {lead!.title}
              </Link>
              {lead!.votes > 0 && (
                <span className="flex shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-xs font-semibold tabular-nums text-muted-foreground">
                  <ArrowUpIcon aria-hidden className="size-3.5" />
                  {lead!.votes.toLocaleString("en")}
                  <span className="sr-only">{lead!.votes === 1 ? " vote" : " votes"}</span>
                </span>
              )}
            </div>
            {others.length > 0 && (
              <ul className="mt-3 ml-2 grid gap-x-7 gap-y-2.5 border-l pl-5 text-sm text-muted-foreground @min-[48rem]/app:ml-6 @min-[48rem]/app:grid-cols-2">
                {others.map((post) => (
                  <li key={post.number} className="flex min-w-0 items-start gap-2.5">
                    <span aria-hidden className="mt-2 size-1.25 shrink-0 rounded-full bg-muted-foreground/60" />
                    <Link href={post.href} className="min-w-0 wrap-anywhere hover:text-foreground hover:underline">
                      {post.title}
                    </Link>
                  </li>
                ))}
                {incident.more > 0 && <li>+{incident.more.toLocaleString("en")} more</li>}
              </ul>
            )}
          </div>
        </>
      ),
    });
  }
  if (scheduled) {
    const review = scheduled.total === 1 ? "Review" : scheduled.total === 2 ? "Review both" : "Review all";
    lanes.push({
      key: "scheduled",
      label: goesOutIn(new Date(scheduled.dueAt)),
      icon: ClockIcon,
      body: (first) => (
        <>
          <LaneHead
            first={first}
            title={`Tuti AI will publish ${scheduled.total === 1 ? "1 update" : `${scheduled.total.toLocaleString("en")} updates`}`}
            action={
              <Link href={scheduled.href} className={first ? buttonVariants() : cn(buttonVariants({ variant: "ghost", size: "sm" }), "-mr-2.5 text-muted-foreground")}>
                {review}
                <ArrowRightIcon aria-hidden data-icon="inline-end" />
              </Link>
            }
          />
          <LaneRows>
            {scheduled.updates.map((update) => {
              const Icon = update.section === "feedback" ? LightbulbIcon : BookOpenIcon;
              return (
                <li key={update.key} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5">
                  <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-1 basis-28 flex-wrap items-center gap-x-2 gap-y-1">
                    <Link href={update.href} className="font-medium wrap-anywhere hover:underline">
                      {update.title}
                    </Link>
                    <TargetBadge badge={update.badge} />
                  </span>
                  <ScheduledButtons projectSlug={slug} actionIds={update.ids} emails={update.emails} posts={update.posts} warning={update.warning} quietStop className="ml-auto" />
                </li>
              );
            })}
          </LaneRows>
        </>
      ),
    });
  }
  if (pausedCount > 0) {
    const out = !!shell?.paused;
    lanes.push({
      key: "blocked",
      label: "Blocked",
      icon: CircleAlertIcon,
      tone: "danger",
      body: (first) => {
        // Out of credits: Billing adds them; with credits again, Resume all here; a plan without it: the plans.
        const action = !included ? (admin ? { href: `${base}/settings/billing`, label: "See plans" } : null) : out ? (admin ? { href: `${base}/settings/billing`, label: "Add credits" } : null) : null;
        return (
          <LaneHead
            first={first}
            title={`${pausedCount.toLocaleString("en")} merged ${pausedCount === 1 ? "pull request needs" : "pull requests need"} analysis`}
            sub={
              !included ? (
                planNeeded("codeChanges")
              ) : out ? (
                <>
                  <span className="text-destructive-foreground">Out of AI credits</span>
                  {!admin && " · An owner or admin can add credits."}
                </>
              ) : (
                "Paused while the project was out of credits."
              )
            }
            action={
              included && !out ? (
                <ResumeAllButton projectSlug={slug} primary={first} />
              ) : (
                action && (
                <Link href={action.href} className={buttonVariants({ variant: first ? "default" : "outline", size: first ? "default" : "sm" })}>
                  {action.label}
                </Link>
                )
              )
            }
          />
        );
      },
    });
  }
  for (const [key, label, icon, rows] of [
    ["next", "Next", LightbulbIcon, overview.next],
    ["later", "Later", CopyIcon, overview.later],
  ] as const) {
    // Mail from services, when no person waits: in Later, never the page's main button.
    const quiet = key === "later" && !replies ? automated : null;
    if (rows.length > 0 || quiet) {
      lanes.push({
        key,
        label,
        icon,
        body: (first) => {
          // First on the page: its first row as the lane's heading, with the main button.
          const [lead, ...rest] = first && rows.length > 0 ? rows : [null, ...rows];
          return (
            <>
              {lead && (
                <LaneHead
                  first
                  title={lead.label}
                  sub={lead.titles.join(" · ")}
                  action={
                    <Link href={lead.href} className={buttonVariants()}>
                      {lead.action}
                      <ArrowRightIcon aria-hidden data-icon="inline-end" />
                    </Link>
                  }
                />
              )}
              {rest.length > 0 && (
                <LaneRows top={!!lead}>
                  {rest.map((row) => (
                    <KindRow key={row!.key} row={row!} />
                  ))}
                </LaneRows>
              )}
              {quiet && <AutomatedRow automated={quiet} top={rows.length > 0} />}
            </>
          );
        },
      });
    }
  }
  const waiting = lanes.length > 0;
  if (setupLane) {
    const { steps, next } = setupLane;
    lanes.push({
      key: "setup",
      label: "Setup",
      icon: ListChecksIcon,
      body: (first) => (
        <div className="flex flex-col gap-5">
          {/* With the ring in the header, it's the way in and out: here only Get set up. */}
          {!ring && (
            <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
              <div className="flex min-w-0 flex-1 basis-60 flex-col">
                <h2 id="setup-lane-next" className={cn("font-heading font-semibold tracking-tight wrap-anywhere", first ? "text-[1.75rem] leading-tight @min-[48rem]/app:text-[1.875rem]" : "text-[1.0625rem] @min-[48rem]/app:text-[1.1875rem]")}>
                  {next.title}
                </h2>
                {/* A skipped step counts as done (docs/plan.md, Onboarding and Home), as the header's ring counts it. */}
                <p className="mt-0.5 text-sm text-muted-foreground">
                  {settled} of {steps.length} steps done
                </p>
                <div aria-hidden className="mt-2.5 flex w-full max-w-65 gap-1">
                  {steps.map((step) => (
                    <span key={step.key} className={cn("h-1.5 flex-1 rounded-full", step.done || step.skipped ? "bg-primary/70" : "bg-muted")} />
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Link href={toggleSteps} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "text-muted-foreground")}>
                  {stepsOpen ? "Hide steps" : "View steps"}
                  <ChevronDownIcon aria-hidden data-icon="inline-end" className={cn(stepsOpen && "rotate-180")} />
                </Link>
                {/* Get set up has it while open. */}
                {!stepsOpen && <StepLink step={next} quiet={!overview.started || !first} describedBy="setup-lane-next" />}
              </div>
            </div>
          )}
          {stepsOpen && <SetupSpotlight projectSlug={slug} projectName={overview.name} steps={steps} quiet={!overview.started || !first} can={can} focusOnOpen />}
        </div>
      ),
    });
  }

  return (
    <PaneLayout>
      <Pane aria-label="Home">
        <PaneHeader
          title="Home"
          actions={
            ring ? (
              <>
                <Link
                  href={toggleSteps}
                  aria-label={`Setup ${settled}/${ring.steps.length}: ${stepsOpen ? "hide" : "view"} steps`}
                  className="flex items-center gap-2 rounded-full px-2 py-1 text-sm text-muted-foreground hover:text-foreground"
                >
                  <SmallRing value={settled} max={ring.steps.length} />
                  Setup {settled}/{ring.steps.length}
                </Link>
                <span className="max-sm:hidden">
                  <span id="setup-ring-next" className="sr-only">
                    {ring.next.title}
                  </span>
                  <StepLink step={ring.next} quiet describedBy="setup-ring-next" size="sm" />
                </span>
              </>
            ) : (
              !replies &&
              waiting &&
              !shell?.productsOff.includes("INBOX") && (
                <p className="flex items-center gap-1.5 pr-1 text-sm text-muted-foreground">
                  <CheckIcon aria-hidden className="size-4" />
                  No replies waiting
                </p>
              )
            )
          }
        />
        <PaneBody className="p-4 @min-[48rem]/app:px-6 @min-[48rem]/app:py-9">
          <div className="mx-auto flex max-w-[58.75rem] flex-col gap-8">
            {sample && admin && (
              <Notice title="Sample content" description="Here to try things with, labelled Sample in your lists and on the portal's boards, help center and changelog. Home's numbers leave it out." action={<RemoveSampleContent projectSlug={slug} />} />
            )}
            {importShown && (
              <Notice
                title={importTitle(imported)}
                description={importBrief(imported)}
                action={
                  // Stacked on a phone, so two buttons leave the title room.
                  <div className="flex flex-col items-end gap-2 sm:flex-row">
                    <ImportDetails projectSlug={slug} run={imported} invitations={homeInvitationsToSend(imported, admin)} />
                    {imported.state === "failed" && (
                      <Link href={`${base}/setup`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                        Start again
                      </Link>
                    )}
                  </div>
                }
              >
                <RefreshWhile on={imported.state === "running"} />
                {/* Heard when it starts and ends, not with each page's count while it runs. */}
                <p role="status" className="sr-only">
                  {imported.state === "running" ? importTitle(imported) : `${importTitle(imported)}. ${importSummary(imported)}`}
                </p>
                {homeInvitationsToSend(imported, admin) > 0 && <InvitationsToSend projectSlug={slug} count={homeInvitationsToSend(imported, admin)} />}
              </Notice>
            )}
            {lanes.length > 0 && (
              <div className="flex flex-col">
                {lanes.map((lane, i) => (
                  <Lane key={lane.key} label={lane.label} icon={lane.icon} tone={lane.tone} first={i === 0} last={i === lanes.length - 1}>
                    {lane.body(i === 0)}
                  </Lane>
                ))}
              </div>
            )}
            {!waiting && (
              // In the lanes' content column, as what's under it.
              <div className="@min-[48rem]/app:ml-45">
                {overview.started ? (
                  <EmptyState title="You're all caught up" description="Customers waiting, Tuti AI's updates and new feedback show up here." />
                ) : (
                  <EmptyState
                    title="Nothing here yet"
                    description="New posts from your portal and widget show up here."
                    action={
                      admin && (
                        // Sample content is the main way in, until there is some: the primary, on the right.
                        <div className="flex flex-wrap justify-center gap-2">
                          <Link href={`${base}/setup`} className={buttonVariants({ variant: sample ? "default" : "outline" })}>
                            Set up your project
                          </Link>
                          {!sample && <AddSampleContent projectSlug={slug} />}
                        </div>
                      )
                    }
                  />
                )}
              </div>
            )}
            {/* Quieter, under the lanes, in their content's column. */}
            {(overview.trending.length > 0 || (numbers && overview.started)) && (
              <div className="flex flex-col gap-8 @min-[48rem]/app:ml-45">
                {overview.trending.length > 0 && (
                  <section aria-labelledby="home-trending" className="flex flex-col">
                    <div className="flex items-baseline justify-between gap-3 pb-2">
                      <h2 id="home-trending" className="font-heading text-lg font-semibold tracking-tight">
                        Trending feedback
                      </h2>
                      <p className="text-sm text-muted-foreground">Last 7 days</p>
                    </div>
                    <ul className="flex flex-col divide-y">
                      {overview.trending.map((post) => (
                        <li key={post.id} className="flex min-h-11 items-center gap-3 py-2">
                          <Link href={`${base}/p/${post.number}`} className="min-w-0 flex-1 font-medium wrap-anywhere hover:underline">
                            {post.title}
                          </Link>
                          <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-xs font-semibold tabular-nums text-muted-foreground">
                            +{post.thisWeek} {post.thisWeek === 1 ? "vote" : "votes"}
                            <span className="sr-only"> this week</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {/* The last 30 days against the 30 before, each tile opening its list or Reporting page; on a plan without Reporting, one locked line. Not while the project has nothing of its own to count. */}
                {numbers &&
                  overview.started &&
                  (numbers.sample ? (
                    <section aria-label="Last 30 days" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-4 text-sm">
                      <h2 className="flex items-center gap-1.5 font-semibold">
                        <LockIcon aria-hidden className="size-4 text-muted-foreground" />
                        Last 30 days
                      </h2>
                      <p className="min-w-0 flex-1 text-muted-foreground">{numbers.hint ?? planNeeded("reporting")}</p>
                      {admin ? (
                        <Link href={`${base}/settings/billing`} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-mr-2.5")}>
                          See plans
                          <ArrowRightIcon aria-hidden data-icon="inline-end" />
                        </Link>
                      ) : (
                        <p className="text-muted-foreground">An owner or admin can upgrade.</p>
                      )}
                    </section>
                  ) : (
                    <section aria-labelledby="home-numbers" className="flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-3">
                        <h2 id="home-numbers" className="font-heading text-lg font-semibold tracking-tight">
                          Last 30 days
                        </h2>
                        <Link href={withRange(`${base}/reporting`, "30d")} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-mr-2.5 text-muted-foreground")}>
                          Reports
                          <ArrowUpRightIcon aria-hidden data-icon="inline-end" />
                        </Link>
                      </div>
                      <Stats>
                        {numbers.tiles.map((tile) => (
                          <HomeStat key={tile} tile={tile} numbers={numbers} slug={slug} />
                        ))}
                      </Stats>
                    </section>
                  ))}
              </div>
            )}
          </div>
        </PaneBody>
      </Pane>
    </PaneLayout>
  );
}

/**
 * One lane on the rail: its label and round icon on the left, on a line down to the next lane's (from 48rem; on a phone
 * the label and icon over what it holds), and what it holds on the right. A region named by its label.
 */
function Lane({ label, icon: Icon, tone, first, last, children }: { label: string; icon: LucideIcon; tone?: "lime" | "danger"; first: boolean; last: boolean; children: ReactNode }) {
  const id = `lane-${label.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <section aria-labelledby={id} className={cn("grid grid-cols-1 @min-[48rem]/app:grid-cols-[9.375rem_minmax(0,1fr)] @min-[48rem]/app:gap-x-7.5", !first && "@max-[48rem]/app:mt-6 @max-[48rem]/app:border-t @max-[48rem]/app:pt-6")}>
      <div
        className={cn(
          "relative flex flex-row-reverse items-center justify-end gap-2.5 pb-3 text-sm font-semibold text-muted-foreground @min-[48rem]/app:flex-row @min-[48rem]/app:items-start @min-[48rem]/app:justify-end @min-[48rem]/app:gap-3.5 @min-[48rem]/app:pb-0 @min-[48rem]/app:text-[0.9375rem]",
          !first && "@min-[48rem]/app:pt-5",
          // The rail: from under this lane's icon to the next one's.
          !last && "@min-[48rem]/app:after:absolute @min-[48rem]/app:after:right-4 @min-[48rem]/app:after:-bottom-6 @min-[48rem]/app:after:w-px @min-[48rem]/app:after:bg-border",
          !last && (first ? "@min-[48rem]/app:after:top-8" : "@min-[48rem]/app:after:top-13"),
        )}
      >
        <span id={id} className="@min-[48rem]/app:pt-1.5">
          {label}
        </span>
        <span
          aria-hidden
          className={cn(
            "z-1 grid size-7 shrink-0 place-items-center rounded-full ring-card @min-[48rem]/app:size-8.5 @min-[48rem]/app:ring-6 [&_svg]:size-3.5 @min-[48rem]/app:[&_svg]:size-4.5",
            tone === "lime" ? "bg-beak text-beak-foreground" : tone === "danger" ? "bg-destructive/10 text-destructive-foreground" : "bg-muted text-foreground",
          )}
        >
          <Icon />
        </span>
      </div>
      <div className={cn("min-w-0", !first && "@min-[48rem]/app:border-t @min-[48rem]/app:pt-5", !last && "@min-[48rem]/app:pb-6")}>{children}</div>
    </section>
  );
}

/** A lane's heading, a line under it and its button: the first lane's large, with the page's main button. */
function LaneHead({ first, title, sub, action }: { first: boolean; title: ReactNode; sub?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
      <div className={cn("flex min-w-0 flex-col gap-0.5", first ? "basis-full @min-[48rem]/app:flex-1 @min-[48rem]/app:basis-0" : "flex-1 basis-40")}>
        {/* Takes focus when Get set up's last step is skipped and it goes. */}
        <h2 tabIndex={-1} className={cn("font-heading font-semibold tracking-tight wrap-anywhere outline-none", first ? "text-[1.75rem] leading-tight @min-[48rem]/app:text-[1.875rem]" : "text-[1.0625rem] @min-[48rem]/app:text-[1.1875rem]")}>{title}</h2>
        {sub && <p className="text-sm text-muted-foreground">{sub}</p>}
      </div>
      {action && <div className={cn("flex shrink-0", first && "max-sm:w-full max-sm:[&>*]:w-full")}>{action}</div>}
    </div>
  );
}

/** A lane's rows, between hairlines. `top`: under a heading, with room above. */
function LaneRows({ top = true, children }: { top?: boolean; children: ReactNode }) {
  return <ul className={cn("flex flex-col divide-y", top && "mt-3 border-t")}>{children}</ul>;
}

/** A conversation (or those waiting longest, as one) in the Reply lane: how long, what, and its button. */
function WaitRow({ time, late = false, title, titleId, at, children }: { time: string; late?: boolean; title: string; titleId?: string; at?: Date; children: ReactNode }) {
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
      <span title={at && formatDate(at)} className={cn("basis-full text-sm font-semibold @min-[48rem]/app:w-17 @min-[48rem]/app:basis-auto @min-[48rem]/app:shrink-0", late && "text-destructive-foreground")}>
        {time}
      </span>
      <span id={titleId} className="min-w-0 flex-1 font-medium wrap-anywhere">
        {title}
      </span>
      <span className="ml-auto shrink-0">{children}</span>
    </li>
  );
}

/** Mail from services (the Inbox's Likely automated) as one quiet row on a muted fill: how many, who from, and the view. */
function AutomatedRow({ automated, top = true }: { automated: NonNullable<HomeOverview["automated"]>; top?: boolean }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-muted/60 px-4 py-3", top && "mt-3")}>
      <div className="min-w-0 flex-1 basis-48">
        <p id="row-automated" className="font-semibold">
          Likely automated · {automated.count.toLocaleString("en")}
        </p>
        {automated.senders && <p className="text-sm wrap-anywhere text-muted-foreground">{automated.senders}</p>}
      </div>
      <Link href={automated.href} aria-describedby="row-automated" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "shrink-0")}>
        Check emails
        <ArrowRightIcon aria-hidden data-icon="inline-end" />
      </Link>
    </div>
  );
}

/** One kind in the Next and Later lanes: how many, the first few's titles, and its list. */
function KindRow({ row }: { row: LaneRow }) {
  const Icon = KIND_ICONS[row.key];
  return (
    <li className="flex min-h-11 items-center gap-3 py-2">
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p id={`row-${row.key}`} className="font-medium">
          {row.label}
        </p>
        {row.titles.length > 0 && <p className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground">{row.titles.join(" · ")}</p>}
      </div>
      <Link href={row.href} aria-describedby={`row-${row.key}`} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-mr-2.5 shrink-0")}>
        {row.action}
        <ArrowRightIcon aria-hidden data-icon="inline-end" />
      </Link>
    </li>
  );
}

/** How many setup steps are done or skipped, as a small ring. */
function SmallRing({ value, max }: { value: number; max: number }) {
  const r = 8;
  const c = 2 * Math.PI * r;
  return (
    <svg aria-hidden viewBox="0 0 22 22" className="size-5.5 shrink-0">
      <circle cx="11" cy="11" r={r} fill="none" strokeWidth="3" className="stroke-muted" />
      <circle cx="11" cy="11" r={r} fill="none" strokeWidth="3" strokeDasharray={`${(c * value) / max} ${c}`} transform="rotate(-90 11 11)" className="stroke-foreground/70" />
    </svg>
  );
}

/** A notice over the lanes (sample content, an import), on a muted fill: its title, a line on it and its action. */
function Notice({ title, description, action, children }: { title: string; description?: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3 rounded-xl bg-muted/60 p-4">
      {/* Its action under its title when there isn't room for both (a phone). */}
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div className="flex min-w-0 grow basis-64 flex-col gap-0.5">
          <h2 tabIndex={-1} className="font-heading text-base font-semibold outline-none">
            {title}
          </h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** One of Home's numbers, as Reporting's tile for it, opening its Reporting page over the same 30 days (new posts and votes: Feedback). */
function HomeStat({ tile, numbers: { range, inbox, ai, docs, feedback }, slug }: { tile: HomeTile; numbers: HomeNumbers; slug: string }) {
  const reporting = (page: string) => withRange(`/app/${slug}/reporting/${page}`, "30d");
  switch (tile) {
    case "conversations":
      return <Stat label="Conversations" value={count(inbox!.totals.conversations)} href={reporting("inbox")} trend={countTrend(range, inbox!.daily.created, inbox!.before?.conversations ?? null)} />;
    case "answered": {
      const { totals, before, daily } = ai!;
      return (
        <Stat
          label="Answered by AI"
          value={percent(totals.answered, totals.conversations)}
          href={reporting("ai-conversations")}
          trend={shareTrend(range, daily.answered, daily.handled.map((handled, i) => handled + daily.escalated[i]!), before && { part: before.answered, whole: before.conversations }, "up")}
        />
      );
    }
    case "firstReply":
      return (
        <Stat
          label="First reply"
          value={inbox!.totals.medianFirstReply === null ? "–" : duration(inbox!.totals.medianFirstReply)}
          href={reporting("inbox")}
          trend={timeTrend(range, inbox!.totals.medianFirstReply, inbox!.before?.medianFirstReply ?? null, "down")}
        />
      );
    case "searches":
      return (
        <Stat
          label="Searches that found nothing"
          value={count(docs!.totals.failedSearches)}
          info={searchesSince(docs!.searchesSince)}
          href={reporting("searches")}
          trend={countTrend(range, docs!.daily.failed, docs!.before.failedSearches, "down")}
        />
      );
    case "views":
      return <Stat label="Article views" value={count(docs!.totals.views)} href={reporting("articles")} trend={countTrend(range, docs!.daily.views, docs!.before.views, "up")} />;
    case "posts":
      return <Stat label="New posts" value={count(feedback!.daily.posts.reduce((a, b) => a + b, 0))} href={`/app/${slug}/feedback?status=all&sort=new`} trend={countTrend(range, feedback!.daily.posts, feedback!.before.posts, "up")} />;
    case "votes":
      return <Stat label="Votes" value={count(feedback!.daily.votes.reduce((a, b) => a + b, 0))} href={`/app/${slug}/feedback?status=all`} trend={countTrend(range, feedback!.daily.votes, feedback!.before.votes, "up")} />;
  }
}
