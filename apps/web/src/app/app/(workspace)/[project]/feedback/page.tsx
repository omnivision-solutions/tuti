import type { Metadata } from "next";
import type { PostStatus } from "@tuti/db";
import { ExternalLinkIcon, MessageSquareIcon, PlusIcon } from "lucide-react";
import Link from "next/link";

import { HidesTabBar } from "@/components/app-sidebar";
import { CopyButton } from "@/components/copy-button";
import { EmptyState } from "@/components/empty-state";
import { FeedbackKeys, ListScrollReset } from "@/components/feedback-keys";
import { FeedbackPane } from "@/components/feedback-pane";
import { HeldPostActions } from "@/components/held-post-actions";
import { InOrderProvider } from "@/components/trpc";
import { PaneSearch } from "@/components/pane-search";
import { FeedbackBulk, FeedbackSelection, FiltersFold, PickedRow, SelectPost, VoteBox } from "@/components/feedback-selection";
import { ListFilters } from "@/components/list-filters";
import { feedbackMenu } from "@/components/feedback-menu";
import { FilterPills } from "@/components/filter-pills";
import { TagChips } from "@/components/tag-chips";
import { TagFilter } from "@/components/tag-filter";
import { ItemGroup } from "@/components/item-list";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { PostStatusMenu } from "@/components/post-status-select";
import { STATUS_LABELS, StatusIcon } from "@/components/post-status-badge";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { SampleBadge } from "@/components/sample-badge";
import { initial, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { sortFilter } from "@/lib/post-filter-options";
import { nextPageHref, parsePostFilters, STATUS_PARAMS, TEAM_SORTS } from "@/lib/post-filters";
import { serverCaller } from "@/server/trpc/server";
import { VisibilityBadge } from "@/components/visibility-badge";

export const metadata: Metadata = { title: "Feedback" };

/** Feedback's tabs by status, opening on the posts nobody has triaged; then All and the possible duplicates. */
/** The statuses in the order the tabs (and All's groups) take them. */
const STATUS_ORDER = ["OPEN", "UNDER_REVIEW", "PLANNED", "IN_PROGRESS", "COMPLETED", "CLOSED"] as const;

const TABS = [
  ["open", "Needs triage"],
  ["under-review", "Under review"],
  ["planned", "Planned"],
  ["in-progress", "In progress"],
  ["completed", "Completed"],
] as const;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
/** A board's or group's key from the address, unless it's longer than any can be. */
const within = (key: string | undefined) => (key && key.length <= 200 ? key : undefined);

export default async function FeedbackPage(props: PageProps<"/app/[project]/feedback">) {
  const { project: slug } = await props.params;
  const searchParams = await props.searchParams;
  const show = first(searchParams.show);
  const duplicatesOnly = show === "duplicates";
  const heldOnly = show === "held";
  // No status: Needs triage; one without a tab (Closed, say): All. The duplicates and Awaiting approval tabs: every status.
  const status = first(searchParams.status) ?? "open";
  const tab = duplicatesOnly ? "duplicates" : heldOnly ? "held" : TABS.some(([key]) => key === status) ? status : "all";
  const filters = parsePostFilters({ ...searchParams, status: duplicatesOnly || heldOnly ? "all" : tab }, TEAM_SORTS);
  const q = first(searchParams.q)?.trim().slice(0, 255) || undefined;
  const caller = await serverCaller();
  // The project's tags; the address's (`?tags=<id>,<id>`) that are among them, as many as the list takes: posts with any.
  // The list waits for them alone (so an id the project no longer has can't narrow it behind a Tags pill that shows none
  // picked); the portal's address is read meanwhile, in the one Promise.all, so either failing is the page's error.
  const asked = new Set(first(searchParams.tags)?.split(","));
  const readList = async () => {
    const { tags: projectTags } = await caller.tags.list({ project: slug });
    const tags = projectTags
      .filter((tag) => asked.has(tag.id))
      .map((tag) => tag.id)
      .slice(0, 50);
    // The team's (others get a 404): the posts, the tabs' counts, the filters' boards and groups.
    const list = await caller.feedback.list({
      project: slug,
      status: filters.status,
      duplicates: duplicatesOnly || undefined,
      held: heldOnly || undefined,
      // The address may say anything: a board or group too long for any is none (all of them).
      board: within(filters.board),
      group: within(first(searchParams.group)),
      q,
      tags: tags.length > 0 ? tags : undefined,
      sort: filters.sort,
      page: filters.page,
    });
    return { projectTags, tags, list };
  };
  const [{ projectTags, tags, list }, { portalUrl: portal }] = await Promise.all([readList(), caller.project.get({ project: slug })]);
  const { posts, more } = list;
  const board = list.board ?? undefined;
  // Who's asking: the posts a reader group voted for.
  const group = list.groups.find((g) => g.key === list.group);
  const counts = { ...list.counts, of: (status: PostStatus) => list.counts.statuses[status] };

  // All, when it mixes statuses: the posts grouped by status in the tabs' order, each group most voted first (as listed);
  // only once it's all loaded, so each group's count is all of them and Load more doesn't add rows to groups above it.
  const statuses = [...new Set(posts.map((post) => post.status))];
  const groups =
    tab === "all" && statuses.length > 1 && !more
      ? STATUS_ORDER.filter((status) => statuses.includes(status)).map((status) => ({ status, posts: posts.filter((post) => post.status === status) }))
      : [{ status: null, posts }];
  const listed = groups.flatMap((group) => group.posts);
  // The status pill on each row wherever no tab or group heading names the status: Possible duplicates, and All while
  // it isn't grouped (one status, or more to load).
  const mixedUngrouped = (tab === "all" || tab === "duplicates" || tab === "held") && groups[0]?.status == null;

  // The post open in the pane (`?post=<number>`), and the list's links with another one open, or none.
  const opened = Number(first(searchParams.post));
  const open = Number.isInteger(opened) && opened > 0 ? opened : null;
  const withPost = (number: number | null) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      const one = first(value);
      if (key !== "post" && one !== undefined) {
        params.set(key, one);
      }
    }
    if (number !== null) {
      params.set("post", String(number));
    }
    return params.size > 0 ? `/app/${slug}/feedback?${params}` : `/app/${slug}/feedback`;
  };
  // The list, whatever's open in the pane or however much is loaded: picked rows are for it, and go with it.
  const listKey = new URLSearchParams(Object.entries(searchParams).flatMap(([key, value]) => (key === "post" || key === "page" || first(value) === undefined ? [] : [[key, first(value)!]])));
  listKey.sort();

  // A tab keeps the board, the tags, the search and the sort.
  const href = (to: string) => {
    const params = new URLSearchParams({
      ...(board && { board }),
      ...(group && { group: group.key }),
      ...(tags.length > 0 && { tags: tags.join(",") }),
      ...(q && { q }),
      ...(filters.sort !== "top" && { sort: filters.sort }),
      ...(to === "duplicates" || to === "held" ? { show: to } : to !== "open" && { status: to }),
    });
    return params.size > 0 ? `/app/${slug}/feedback?${params}` : `/app/${slug}/feedback`;
  };
  // This tab and its filters, the search taken off.
  const kept = new URLSearchParams(href(tab).split("?")[1] ?? "");
  kept.delete("q");
  const withoutSearch = kept.size > 0 ? `/app/${slug}/feedback?${kept}` : `/app/${slug}/feedback`;
  const tabs = [
    // Only when some are held (or it's the one open): first, as nobody else sees them till they're approved.
    ...(counts.held > 0 || tab === "held" ? [{ key: "held", title: "Awaiting approval", count: counts.held }] : []),
    ...TABS.map(([key, title]) => ({ key, title, count: counts.of(STATUS_PARAMS[key]!) })),
    { key: "all", title: "All", count: counts.all },
    // Only when there are some (or it's the one open).
    ...(counts.duplicates > 0 || tab === "duplicates" ? [{ key: "duplicates", title: "Possible duplicates", count: counts.duplicates }] : []),
  ];

  // A post open beside the list: the menu only where there's room for three panes.
  // Its counts the list's own when they're across every board.
  const menu = await feedbackMenu({
    project: { slug },
    view: tab,
    board,
    counts: !board && !q && !group && tags.length === 0 ? counts : undefined,
    className: cn(open !== null && "@max-[80rem]/app:hidden!"),
  });
  // The view's name: the board's, filtered to one, else the tab's.
  const title = (board && list.boards.find((b) => b.slug === board)?.name) ?? (tab === "all" ? "All posts" : tabs.find((t) => t.key === tab)!.title);

  return (
    // One queue for the page's status changes (useInOrder): a post's row menu and the pane's Status land in the order made.
    <InOrderProvider>
    <PaneLayout>
      {menu}
      <FeedbackKeys order={listed.map((post) => post.number)} open={open} base={withPost(null)} />
      {/* A post open beside the list has the phone's screen to itself: no tab bar. */}
      {open !== null && <HidesTabBar />}
      {/* Rows picked for Set status, Move to board and Merge, the bar over the header's row once some are. */}
      <FeedbackSelection listKey={listKey.toString()} listed={listed.map((post) => ({ id: post.id, number: post.number, title: post.title, voteCount: post.voteCount, emails: post.emails, sample: post.sample, visibility: post.visibility, authorId: post.authorId }))}>
        {/* The list and, beside it, the post a row opened. Under the shell's 48rem (where the window scrolls, not the
            panes: FeedbackKeys keeps the list's place) one or the other; from there up both, so the list's pane is never
            hidden while it holds its own scroll. */}
        <Pane aria-label="Feedback" className={cn(open !== null && "@max-[48rem]/app:hidden")}>
          <FeedbackBulk projectSlug={slug} boards={list.boards}>
            <PaneHeader
              title={title}
              // The statuses as pills, keeping the board, the search and the sort, in a row of their own under the title (six
              // or seven don't fit beside the search and Filters); scrolling sideways when short of room.
              filtersBelow
              // The project's tags (when it has some) at the row's end, the pills scrolling beside it.
              filters={
                <div className="flex min-w-0 items-center gap-1.5">
                  <FilterPills label="Statuses" current={href(tab)} items={tabs.map((t) => ({ href: href(t.key), title: t.title, count: t.count }))} />
                  {projectTags.length > 0 && <TagFilter tags={projectTags} picked={tags} />}
                </div>
              }
              actions={
                <>
                  <PaneSearch action={`/app/${slug}/feedback`} q={q} label="Search feedback">
                    {board && <input type="hidden" name="board" value={board} />}
                    {group && <input type="hidden" name="group" value={group.key} />}
                    {tags.length > 0 && <input type="hidden" name="tags" value={tags.join(",")} />}
                    {filters.sort !== "top" && <input type="hidden" name="sort" value={filters.sort} />}
                    {duplicatesOnly || heldOnly ? <input type="hidden" name="show" value={tab} /> : tab !== "open" && <input type="hidden" name="status" value={tab} />}
                  </PaneSearch>
                  {/* Searching doesn't load a new page, so a screen reader hears what it found here (polite, there from the start). */}
                  <p role="status" className="sr-only">
                    {q ? `Search for “${q}” found ${listed.length === 0 ? "no posts" : listed.length === 1 && !more ? "1 post" : `${listed.length}${more ? " posts, and more to load" : " posts"}`}` : ""}
                  </p>
                  <FiltersFold set={[board, group, filters.sort !== "top" && filters.sort].filter(Boolean).length}>
                    <ListFilters
                      filters={[
                        {
                          name: "board",
                          label: "Board",
                          value: board ?? "all",
                          options: [{ value: "all", label: "All boards" }, ...list.boards.map((b) => ({ value: b.slug, label: b.name }))],
                        },
                        ...(list.groups.length > 0
                          ? [
                              {
                                name: "group",
                                label: "Voters",
                                // "*" can't be a group's key (a group named "All" has "all").
                                value: group?.key ?? "*",
                                options: [{ value: "*", label: "All voters" }, ...list.groups.map((g) => ({ value: g.key, label: `Voted by ${g.name}` }))],
                              },
                            ]
                          : []),
                        sortFilter(filters.sort, TEAM_SORTS),
                      ]}
                    />
                  </FiltersFold>
                  {/* Posts are written on the portal, where users write theirs (as ⌘K's New post); a + on phones. Not
                      primary beside an open post's own. */}
                  <a
                    href={`${portal}/feedback`}
                    target="_blank"
                    rel="noreferrer"
                    title="New post"
                    className={buttonVariants({ variant: open === null ? "default" : "outline", size: "sm", className: "@max-[48rem]/app:size-8 @max-[48rem]/app:px-0" })}
                  >
                    <PlusIcon />
                    <span className="@max-[48rem]/app:sr-only">New post</span>
                    <span className="sr-only"> (on your portal)</span>
                  </a>
                </>
              }
            />
          </FeedbackBulk>
          <PaneBody className="flex flex-col gap-4 p-2 @min-[48rem]/app:p-3">
            {/* Another view of the list starts at its top; a post opened or closed beside it keeps its place. */}
            <ListScrollReset list={listKey.toString()} />
            {posts.length === 0 ? (
              counts.all === 0 && !q && !board && !group && tags.length === 0 ? (
                <EmptyState
                  title="No feedback yet"
                  description="Share your portal with users, or connect your app with single sign-on in Settings."
                  action={
                    <div className="flex flex-wrap justify-center gap-2">
                      <CopyButton value={portal} label="portal link" wide />
                      {/* Posts are written on the portal, where users write theirs. */}
                      <a href={`${portal}/feedback`} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "outline" })}>
                        <ExternalLinkIcon />
                        New post
                        <span className="sr-only"> (on your portal)</span>
                      </a>
                    </div>
                  }
                />
              ) : (
                <EmptyState
                  title={q ? "No posts match your search" : board || group || tags.length > 0 ? "No posts match" : tab === "open" ? "Nothing to triage" : tab === "duplicates" ? "No possible duplicates" : tab === "held" ? "Nothing awaiting approval" : "No posts here"}
                  description={
                    // A search: its title and Clear search say it.
                    q
                      ? undefined
                      : board || group || tags.length > 0
                        ? "Try another board or tab."
                        : tab === "duplicates"
                        ? "Posts that may repeat an older one show here."
                        : tab === "held"
                        ? "Posts held for approval show here."
                        : "Posts show here when they have this status."
                  }
                  // The search taken off, the rest of the view kept.
                  action={
                    q && (
                      <Link href={withoutSearch} className={buttonVariants({ variant: "outline" })}>
                        Clear search
                      </Link>
                    )
                  }
                />
              )
            ) : (
              // All, mixing statuses: grouped under each status (with its count), as the tabs order them; one status (a
              // tab, or All holding one): a single list.
              <div className="flex flex-col gap-1">
                {groups.map((group) => {
                  const rows = (
                    <ul aria-label="Posts" className="flex flex-col divide-y [&>:has(+[data-selected])]:border-transparent">
                      {group.posts.map((post) => (
                        <PickedRow
                          key={post.id}
                          postId={post.id}
                          selected={post.number === open}
                          select={<SelectPost post={{ id: post.id, number: post.number, title: post.title, voteCount: post.voteCount, emails: post.emails, sample: post.sample, visibility: post.visibility, authorId: post.authorId }} />}
                          votes={<VoteBox count={post.voteCount} />}
                          // One board listed: not said on each row.
                          board={board ? undefined : post.board}
                          title={
                            <Link href={withPost(post.number)} scroll={false} aria-current={post.number === open ? "true" : undefined} className="hover:underline">
                              {post.title}
                            </Link>
                          }
                          badges={
                            <>
                              {post.sample && <SampleBadge />}
                              <VisibilityBadge visibility={post.visibility} />
                              {post.possibleDuplicate && <Badge variant="highlight">Possible duplicate</Badge>}
                              {/* Its own tab says so. */}
                              {post.held && tab !== "held" && <Badge variant="highlight">Awaiting approval</Badge>}
                            </>
                          }
                          // A line of it is shown: no more than that goes into the page.
                          excerpt={post.excerpt ?? undefined}
                          meta={
                            <>
                              <span className="inline-flex min-w-0 items-center gap-1.5">
                                <Avatar aria-hidden className="size-5">
                                  {post.author.image && <AvatarImage src={post.author.image} alt="" />}
                                  <AvatarFallback className="text-[0.6875rem]">{initial(post.author.name)}</AvatarFallback>
                                </Avatar>
                                <span className="truncate text-foreground/80">{post.author.name}</span>
                              </span>
                              {/* The board: here from tablet width up, a line of its own on phones (PickedRow). */}
                              {!board && (
                                <>
                                  <span aria-hidden className="max-sm:hidden">·</span>
                                  <span className="truncate max-sm:hidden">{post.board}</span>
                                </>
                              )}
                              <span aria-hidden>·</span>
                              <time dateTime={post.createdAt} className="whitespace-nowrap">
                                {timeAgo(new Date(post.createdAt))}
                              </time>
                              {post.commentCount > 0 && (
                                <>
                                  <span aria-hidden>·</span>
                                  <span className="inline-flex items-center gap-1 tabular-nums">
                                    <MessageSquareIcon aria-hidden className="size-3.5" />
                                    {post.commentCount}
                                    <span className="sr-only">{post.commentCount === 1 ? " comment" : " comments"}</span>
                                  </span>
                                </>
                              )}
                              {/* Its tags, neutral chips (no dot before them: one left at a line's end when they wrap). */}
                              {post.tags.length > 0 && (
                                <TagChips tags={post.tags} />
                              )}
                              {post.asking && (
                                <>
                                  <span aria-hidden>·</span>
                                  <span>{post.asking}</span>
                                </>
                              )}
                            </>
                          }
                          owner={
                            post.owner && (
                              <Avatar className="size-6" title={`Owner: ${post.owner.name}`}>
                                {post.owner.image && <AvatarImage src={post.owner.image} alt="" />}
                                <AvatarFallback className="text-xs">{initial(post.owner.name)}</AvatarFallback>
                                <span className="sr-only">Owner: {post.owner.name}</span>
                              </Avatar>
                            )
                          }
                          // The group or the tab says the status: its menu a quiet button (the pill where they're mixed
                          // and ungrouped: Possible duplicates, and All while more of it is to load).
                          status={
                            // Held: published or deleted first, its status after.
                            post.held ? (
                              <HeldPostActions projectSlug={slug} number={post.number} title={post.title} />
                            ) : (
                            <PostStatusMenu
                              projectSlug={slug}
                              number={post.number}
                              status={post.status}
                              completing={{ title: post.title, emails: post.emails }}
                              badge={mixedUngrouped}
                            />
                            )
                          }
                          held={post.held}
                        />
                      ))}
                    </ul>
                  );
                  // Each status a group that folds, its count beside it.
                  return group.status ? (
                    <section key={group.status} aria-label={group.status === "OPEN" ? "Needs triage" : STATUS_LABELS[group.status]}>
                      <ItemGroup icon={<StatusIcon status={group.status} />} title={group.status === "OPEN" ? "Needs triage" : STATUS_LABELS[group.status]} count={group.posts.length}>
                        {rows}
                      </ItemGroup>
                    </section>
                  ) : (
                    <div key="all">{rows}</div>
                  );
                })}
              </div>
            )}
            {more && (
              <Link
                href={nextPageHref(searchParams, filters)}
                scroll={false}
                className={buttonVariants({ variant: "outline", className: "self-center" })}
              >
                Load more
              </Link>
            )}
          </PaneBody>
        </Pane>
      </FeedbackSelection>
      {/* Keyed by the post: each one starts at the top of the pane (scrolling on its own), wherever the last was. */}
      {open !== null && (
        <Pane className="@min-[48rem]/app:w-[22rem] @min-[48rem]/app:flex-none @min-[60rem]/app:w-[26rem] @min-[76rem]/app:w-[30rem]">
          <PaneBody key={open} className="p-4 @min-[48rem]/app:p-5">
            <FeedbackPane projectSlug={slug} number={open} close={withPost(null)} />
          </PaneBody>
        </Pane>
      )}
    </PaneLayout>
    </InOrderProvider>
  );
}
