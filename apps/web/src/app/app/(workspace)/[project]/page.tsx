import { answersEnabled, codeChangesEnabled } from "@tuti/shared";
import { CopyIcon, GitPullRequestIcon, HourglassIcon, InboxIcon, LightbulbIcon, SearchXIcon } from "lucide-react";
import Link from "next/link";
import { type ReactNode } from "react";
import { redirect } from "next/navigation";

import { ResumeAllButton, ScheduledButtons } from "@/components/code-changes";
import { GoesOut } from "@/components/goes-out";
import { HeldPostActions } from "@/components/held-post-actions";
import { EmptyState } from "@/components/empty-state";
import { FilterPills } from "@/components/filter-pills";
import { ItemList, ItemRow } from "@/components/item-list";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { ImportDetails, InvitationsToSend, RefreshWhile } from "@/components/setup-import";
import { AddSampleContent, RemoveSampleContent } from "@/components/sample-content";
import { SetupSpotlight } from "@/components/setup-spotlight";
import { count, countTrend, duration, percent, ReportBody, searchesSince, shareTrend, Stat, Stats, timeTrend } from "@/components/reports";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { formatDate, timeAgo } from "@/lib/format";
import { homeInvitationsToSend, importBrief, importSummary, importTitle, onHome } from "@/lib/import-parts";
import { withRange } from "@/lib/report-range";
import { HOME_KINDS, type HomeKind, type HomeNumbers, type HomeTile } from "@/server/operations/home";
import { serverCaller } from "@/server/trpc/server";

/** The Feedback list's filters, from when it was the project's first page: a link with them still finds it (its `show`, one that isn't Home's). */
const FEEDBACK_FILTERS = ["status", "board", "sort"];

/** Each kind's icon in "Waiting on you", its sidebar's where it has one. */
const KIND_ICONS = { replies: InboxIcon, review: GitPullRequestIcon, held: HourglassIcon, triage: LightbulbIcon, duplicates: CopyIcon, docs: SearchXIcon };

/** A project's Home, where the app opens it: Get set up, its last 30 days' numbers, what needs the team, trending feedback, and Autopilot's paused merges. */
export default async function HomePage(props: PageProps<"/app/[project]">) {
  const { project: slug } = await props.params;
  const searchParams = await props.searchParams;
  const show = HOME_KINDS.find((kind) => kind === searchParams.show);
  if (FEEDBACK_FILTERS.some((name) => searchParams[name] !== undefined) || (searchParams.show !== undefined && !show)) {
    const query = new URLSearchParams(Object.entries(searchParams).flatMap(([name, value]) => (typeof value === "string" ? [[name, value]] : [])));
    redirect(`/app/${slug}/feedback?${query}`);
  }
  const { admin, overview, numbers, paused, pausedCount, included, sample, imported } = await (await serverCaller()).home.page({ project: slug, show });
  // A filter with nothing left in it (its last one done): All.
  if (show && !overview.kinds.some((kind) => kind.key === show)) {
    redirect(`/app/${slug}`);
  }
  const importShown = imported && onHome(imported);
  const topThisWeek = Math.max(...overview.trending.map((post) => post.thisWeek));

  return (
    <PaneLayout>
      <Pane aria-label="Home">
        <PaneHeader title="Home" />
        <PaneBody className="p-4 @min-[48rem]/app:px-6 @min-[48rem]/app:py-7">
          <div className="mx-auto flex max-w-4xl flex-col gap-8">
      {/* Get set up first, while steps are left: what a new team does next comes before its numbers. */}
      {overview.setup && admin && <SetupSpotlight projectSlug={slug} projectName={overview.name} steps={overview.setup} quiet={!overview.started} can={{ answers: answersEnabled(), autopilot: included && codeChangesEnabled() }} />}
      {/* The last 30 days against the 30 before, each tile opening its list or Reporting page; on a plan without Reporting, made-up numbers
          behind its card. Not while the project has nothing of its own to count. */}
      {numbers && overview.started && (
        <HomeSection title="Last 30 days">
          <ReportBody fit upgrade={numbers.sample ? { slug, admin, hint: numbers.hint } : null}>
            <Stats>
              {numbers.tiles.map((tile) => (
                <HomeStat key={tile} tile={tile} numbers={numbers} slug={slug} />
              ))}
            </Stats>
          </ReportBody>
        </HomeSection>
      )}
      {sample && admin && (
        <HomeSection
          tinted
          title="Sample content"
          description="Here to try things with, labelled Sample in your lists and on the portal's boards, help center and changelog. Home's numbers leave it out."
          action={<RemoveSampleContent projectSlug={slug} />}
        />
      )}
      {importShown && (
        <HomeSection
          tinted
          title={importTitle(imported)}
          description={importBrief(imported)}
          action={
            // Stacked on a phone, so two buttons leave the title room.
            <div className="flex flex-col items-end gap-2 sm:flex-row">
              <ImportDetails projectSlug={slug} run={imported} invitations={homeInvitationsToSend(imported, admin)} />
              {imported.state === "failed" && (
                <Link href={`/app/${slug}/setup`} className={buttonVariants({ variant: "outline", size: "sm" })}>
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
        </HomeSection>
      )}
      {/* Trending feedback in a narrower column beside "Waiting on you" where both fit, under it with less room. */}
      <div className={overview.trending.length > 0 ? "grid grid-cols-1 items-start gap-8 @min-[60rem]/app:grid-cols-[minmax(0,1fr)_18rem]" : "contents"}>
      <HomeSection
        title="Waiting on you"
        // Sample content until the project has content of its own: here once the section lists something, in its empty state until then.
        action={admin && !sample && !overview.started && overview.attention.length > 0 && <AddSampleContent projectSlug={slug} />}
      >
          {overview.kinds.length > 0 && (
            <FilterPills
              label="Waiting on you"
              current={kindHref(slug, overview.show)}
              items={[
                { title: "All", href: kindHref(slug, null), count: overview.kinds.reduce((sum, kind) => sum + kind.total, 0) },
                ...overview.kinds.map((kind) => ({ title: kind.title, href: kindHref(slug, kind.key), count: kind.total })),
              ]}
            />
          )}
          {overview.attention.length > 0 ? (
            <div className="flex flex-col gap-2">
              <ItemList>
                {overview.attention.map((item) => {
                  const Icon = KIND_ICONS[item.kind];
                  return (
                    <ItemRow
                      key={item.key}
                      leading={
                        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">
                          <Icon />
                        </span>
                      }
                      title={
                        <Link href={item.href} className="hover:underline">
                          {item.title}
                        </Link>
                      }
                      meta={
                        <>
                          {overview.kinds.find((kind) => kind.key === item.kind)!.title}
                          {" · "}
                          {item.about && `${item.about} · `}
                          {item.detail ?? <span title={formatDate(item.at)}>{timeAgo(item.at)}</span>}
                          {item.scheduled && (
                            <>
                              {" · "}
                              <GoesOut at={item.scheduled.dueAt} prefix={item.scheduled.ids.length === 1 ? "1 update goes out" : `${item.scheduled.ids.length} updates go out, the first`} />
                            </>
                          )}
                        </>
                      }
                      // Stop, Publish now and Review: under the title on phones, which keeps the width.
                      wideActions={item.scheduled !== undefined}
                      actions={
                        <>
                          {/* Its buttons the row's own, so on phones Stop, Publish now and Review share its width. */}
                          {item.scheduled && (
                            <ScheduledButtons projectSlug={slug} actionIds={item.scheduled.ids} emails={item.scheduled.emails} posts={item.scheduled.posts} warning={item.scheduled.warning} className="contents" />
                          )}
                          {/* Held: published or deleted right here; its title opens it. */}
                          {item.held ? (
                            <HeldPostActions projectSlug={slug} number={item.held.number} title={item.held.title} commentId={item.held.commentId} />
                          ) : (
                            <Link href={item.href} className={buttonVariants({ variant: "outline", size: "sm" })}>
                              {item.action}
                            </Link>
                          )}
                        </>
                      }
                    />
                  );
                })}
              </ItemList>
              {/* One kind: the rest in its own list. All has no one list for them. */}
              {overview.kinds
                .filter((kind) => kind.key === overview.show && kind.href)
                .map((kind) => (
                  <Link key={kind.key} href={kind.href} aria-label={`${kind.link ?? "See all"}: ${kind.title}`} className="self-end text-sm text-muted-foreground hover:text-foreground hover:underline">
                    {kind.link ?? "See all"}
                  </Link>
                ))}
            </div>
          ) : overview.started ? (
            <EmptyState title="You're all caught up" description="Conversations to answer, Tuti AI's updates, new posts, posts and comments to approve, possible duplicates and failed searches show up here." />
          ) : (
            <EmptyState
              title="Nothing here yet"
              description="New posts from your portal and widget show up here."
              action={
                admin && (
                  // Sample content is the main way in, until there is some: the primary, on the right.
                  <div className="flex flex-wrap justify-center gap-2">
                    <Link href={`/app/${slug}/setup`} className={buttonVariants({ variant: sample ? "default" : "outline" })}>
                      Set up your project
                    </Link>
                    {!sample && <AddSampleContent projectSlug={slug} />}
                  </div>
                )
              }
            />
          )}
      </HomeSection>
      {overview.trending.length > 0 && (
        <HomeSection title="Trending feedback" description="The most votes in the last 7 days.">
            <ItemList>
              {overview.trending.map((post) => (
                <ItemRow
                  key={post.id}
                  title={
                    <Link href={`/app/${slug}/p/${post.number}`} className="hover:underline">
                      {post.title}
                    </Link>
                  }
                  meta={
                    // Its votes this week as a bar, against the top post's.
                    <span className="mt-1.5 flex items-center gap-2">
                      <span aria-hidden className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                        <span className="block h-full rounded-full bg-muted-foreground/40" style={{ width: `${(post.thisWeek / topThisWeek) * 100}%` }} />
                      </span>
                      <span className="tabular-nums">
                        +{post.thisWeek}
                        <span className="sr-only">{post.thisWeek === 1 ? " vote this week" : " votes this week"}</span>
                      </span>
                    </span>
                  }
                />
              ))}
            </ItemList>
        </HomeSection>
      )}
      </div>
      {paused.length > 0 && (
        <HomeSection
          title="Paused"
          description={
            included
              ? "Merged pull requests not analysed yet: the project ran out of credits. Resume them once it has more."
              : "Merged pull requests not analysed yet: this project's plan doesn't include Code changes. They wait for it."
          }
          action={included && <ResumeAllButton projectSlug={slug} />}
        >
            <ItemList>
              {paused.slice(0, 10).map((change) => (
                <ItemRow
                  key={change.id}
                  title={
                    <Link href={`/app/${slug}/code-changes/activity/${change.id}`} className="hover:underline">
                      {change.title}
                    </Link>
                  }
                  badges={<Badge variant="secondary">Paused</Badge>}
                  meta={
                    <>
                      {change.repo}#{change.number} · @{change.author} ·{" "}
                      <span title={formatDate(new Date(change.mergedAt))}>merged {timeAgo(new Date(change.mergedAt))}</span>
                    </>
                  }
                />
              ))}
            </ItemList>
            {pausedCount > 10 && (
              <p className="mt-2 text-sm text-muted-foreground">
                And {pausedCount - 10} more in Code changes{included && "; Resume all resumes them too"}.
              </p>
            )}
        </HomeSection>
      )}
          </div>
        </PaneBody>
      </Pane>
    </PaneLayout>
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

/** Home filtered to one kind of what waits (null: all of them). */
const kindHref = (slug: string, kind: HomeKind | null) => (kind ? `/app/${slug}?show=${kind}` : `/app/${slug}`);

/**
 * One of Home's parts, on the pane (no card in a card): its title, a line on it and its action at the right, then
 * what it lists. `tinted`: a notice (sample content, an import), on a muted fill.
 */
function HomeSection({
  title,
  description,
  action,
  tinted = false,
  children,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  tinted?: boolean;
  children?: ReactNode;
}) {
  return (
    <section aria-label={title} className={tinted ? "flex flex-col gap-3 rounded-xl bg-muted/60 p-4" : "flex flex-col gap-3"}>
      {/* Its action under its title when there isn't room for both (a phone). */}
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div className="flex min-w-0 grow basis-64 flex-col gap-0.5">
          {/* Takes focus when Get set up, above it, goes with its last Skip. */}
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
