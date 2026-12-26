import { cn } from "cn";
import Link, { ItemLink } from "@/components/link";
import { ArrowRightIcon, BotIcon, CheckIcon, CircleCheckIcon, ClockIcon, HourglassIcon, InboxIcon, SearchIcon, ShieldAlertIcon, SparklesIcon, UserIcon, UserXIcon } from "lucide-react";
import { cookies } from "next/headers";
import { cache, type ReactNode } from "react";

import { ConversationMore } from "@/components/inbox/more-actions";
import { InboxBulk, InboxSelection, PickConversation } from "@/components/inbox/inbox-selection";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ConversationDetails } from "@/components/inbox/conversation-details";
import { ListKeys } from "@/components/inbox/list-keys";
import { LoadMore } from "@/components/inbox/load-more";
import { MessagesOffNotice } from "@/components/inbox/messages-off";
import { PastHistoryNotice } from "@/components/inbox/past-history-notice";
import { Pane, PaneBody, PaneHeader, PaneLayout, SectionGroup, SectionLink, SectionPane } from "@/components/pane";
import { PaneResize } from "@/components/pane-resize";
import { PaneSearch } from "@/components/pane-search";
import { ItemList, ItemRow } from "@/components/item-list";
import { SampleBadge } from "@/components/sample-badge";
import { StatStrip } from "@/components/stat-tile";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { initial, longDuration, replyTime, shortDuration, shortReplyTime, timeAgo } from "@/lib/format";
import { INBOX_VIEWS, type InboxView, MAX_SEARCH_LENGTH } from "@/server/operations/conversations";
import { INBOX_REFRESH_COOKIE } from "@/lib/inbox-details";
import { serverCaller } from "@/server/trpc/server";

/** The inbox's views (INBOX_VIEWS: what needs an answer first, then the rest; conversations.views lists the same), and what each says with nothing in it. */
export type View = InboxView;

const EMPTY: Record<View, string> = {
  open: "No replies waiting",
  mine: "Nothing's assigned to you",
  unassigned: "Every open conversation has someone on it",
  waiting: "No conversations wait on a user",
  ai: "Nothing's with the AI",
  automated: "Nothing looks automated",
  snoozed: "Nothing's snoozed",
  closed: "No closed conversations yet",
  spam: "No spam",
};

const VIEW_ICONS: Record<View, ReactNode> = {
  open: <InboxIcon />,
  mine: <UserIcon />,
  unassigned: <UserXIcon />,
  waiting: <HourglassIcon />,
  ai: <SparklesIcon />,
  automated: <BotIcon />,
  snoozed: <ClockIcon />,
  closed: <CircleCheckIcon />,
  spam: <ShieldAlertIcon />,
};

/** The view a `?view=` asks for; Needs reply for none, or one it doesn't know. */
export function inboxView(param: string | string[] | undefined): View {
  // Own keys only: `in` would also take inherited names like "constructor".
  return typeof param === "string" && Object.hasOwn(INBOX_VIEWS, param) ? (param as View) : "open";
}

/** How many pages a `?page=` (or `?messages=`) asks for: 1 for none, or one that isn't a count. */
export function inboxPages(param: string | string[] | undefined) {
  const pages = Number(param);
  return Number.isSafeInteger(pages) && pages > 1 ? pages : 1;
}

/** The search a `?q=` asks for: its text, as long as a search takes; "" for none. */
export function inboxQuery(param: string | string[] | undefined) {
  return typeof param === "string" ? param.trim().slice(0, MAX_SEARCH_LENGTH) : "";
}

/**
 * The inbox's address in a view, with a conversation open in it (`/inbox/<number>`) or none, its list `pages` long
 * (`?page=`: rows loaded with "Load more" stay as another conversation opens), and the open one's `messages` pages of
 * messages (`?messages=`). With `q` (`?q=`), its list is the search's results instead; the view is where clearing it goes back to.
 */
export function inboxHref(slug: string, view: View, number: number | null = null, pages = 1, messages = 1, q = "") {
  const params = new URLSearchParams({
    ...(view !== "open" && { view }),
    ...(q && { q }),
    ...(pages > 1 && { page: String(pages) }),
    ...(messages > 1 && { messages: String(messages) }),
  });
  return `/app/${slug}/inbox${number === null ? "" : `/${number}`}${params.size > 0 ? `?${params}` : ""}`;
}

/** `text` (a snippet: its spaces single) with the search's text marked wherever it has it, whatever the case. */
function Found({ text, q }: { text: string; q: string }) {
  return text.split(new RegExp(`(${q.replace(/\s+/g, " ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi")).map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-sm bg-highlight px-0.5 text-highlight-foreground">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

/**
 * What InboxPanes reads, once per request for the same list: a page that reads more first starts these beside it. The
 * team's only (inbox.list's access): anyone else gets a 404.
 */
export const inboxReads = cache(
  (slug: string, view: View, q: string, pages: number, overview: boolean) =>
    [
      serverCaller().then((trpc) => trpc.inbox.list({ project: slug, view, q, pages, overview })),
      // Who the selection bar's Assign offers.
      serverCaller().then((trpc) => trpc.conversations.assignees({ project: slug })),
    ] as const,
);

/**
 * The Inbox, in panes: its views (a section pane, with their counts), the list, and the conversation open beside it
 * (`children`, the `open` one's), each scrolling on its own (the page itself doesn't); narrower, one at a time.
 * With none open, the pane beside the list has the Inbox's numbers (`children` only with one open). The list is `pages`
 * pages long (`?page=`), with "Load more" under it while the view has more; it keeps the open one's `messages` pages.
 * With `q` (the field under the list's title), the list is what a search for it finds instead, as conversations.list
 * does: in every view but Spam, each row with the message that has the text.
 */
export async function InboxPanes({
  slug,
  view,
  open,
  pages = 1,
  messages = 1,
  q = "",
  children,
}: {
  slug: string;
  view: View;
  open: number | null;
  pages?: number;
  messages?: number;
  q?: string;
  children?: ReactNode;
}) {
  const [{ counts, total, hidden, conversations, admin, messages: chat, plan, stats }, { assignees }] = await Promise.all(inboxReads(slug, view, q, pages, open === null));
  const views = Object.keys(INBOX_VIEWS) as View[];
  // What its rows say apart from a view's: Needs reply and Closed on those that are, the message found.
  const shown = q ? "search" : view;
  // Not one conversation in any view, spam included: the views split them all between them.
  const none = counts.every((n) => n === 0);
  const whereFrom = "New conversations show up here as they come in.";
  return (
    <PaneLayout>
      <SectionPane title="Inbox">
        <SectionGroup>
          {views.map((v, i) => (
            <SectionLink key={v} href={inboxHref(slug, v)} icon={VIEW_ICONS[v]} count={counts[i]} active={!q && v === view} currentIs={open === null ? "page" : "true"}>
              {INBOX_VIEWS[v]}
            </SectionLink>
          ))}
        </SectionGroup>
      </SectionPane>
      {/* The list and the conversation beside it from 52.5rem of their own (22rem of list, 480px of conversation), each
          scrolling on its own; narrower, one at a time. The conversation's details beside it too from 38rem more. */}
      <div data-fills-window className="@container/inbox flex min-h-0 min-w-0 flex-1">
        <div
          data-open={open !== null}
          className="inbox-workspace group/inbox grid min-h-0 min-w-0 flex-1 grid-cols-[clamp(22rem,var(--inbox-list-width,22rem),var(--inbox-list-max))_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-x-2 [--inbox-details-beside:0] [--inbox-list-max:clamp(22rem,calc(100%_-_480px_-_0.5rem_-_var(--inbox-details-space,0px)),520px)] @max-[52.5rem]/inbox:flex @max-[52.5rem]/inbox:flex-col @min-[calc(480px_+_38rem)]/inbox:[--inbox-details-beside:1] @min-[calc(480px_+_38rem)]/inbox:has-[.inbox-thread[data-details=shown]>.inbox-details]:[--inbox-details-space:calc(18.75rem_+_0.5rem)]"
        >
          {/* The list's pane: its view and count, a note above the list when there's one, the list scrolling under it. */}
          <Pane className={cn("inbox-list-body col-start-1 row-start-1 @max-[52.5rem]/inbox:flex-1", open !== null && "@max-[52.5rem]/inbox:hidden")}>
            <InboxSelection
              place={`${slug}:${q ? `search:${q}` : view}`}
              listed={conversations.map((c) => ({ number: c.number, label: `${c.name}: ${c.subject}`, closed: c.status === "closed", priority: c.priority, snoozed: c.snoozedUntil !== null, unblocks: c.unblocks }))}
            >
            <InboxBulk projectSlug={slug} open={open} spam={!q && view === "spam"} team={assignees.map((a) => ({ ...a, userId: a.email }))}>
            <PaneHeader
              // The page's heading while no conversation is open; beside one, the conversation's is.
              level={open === null ? 1 : 2}
              title={
                <>
                  {q ? "Results" : INBOX_VIEWS[view]} <span className="font-sans text-base font-normal text-muted-foreground tabular-nums">{total}</span>
                </>
              }
              // A row of its own under the title: the list is too narrow for a field to type a name or an address in beside it.
              filtersBelow
              filters={
                // With a conversation open, it stays open beside the results; cleared, back to the view.
                <PaneSearch action={`/app/${slug}/inbox${open === null ? "" : `/${open}`}`} q={q} label="Search conversations" placeholder="Search conversations" className="w-full" maxLength={MAX_SEARCH_LENGTH}>
                  {view !== "open" && <input type="hidden" name="view" value={view} />}
                </PaneSearch>
              }
              actions={
                <>
                  {/* Searching doesn't load a new page, so a screen reader hears what it found here (polite, there from the start). */}
                  <p role="status" className="sr-only">
                    {q ? `Search for “${q}” found ${total === 0 ? "no conversations" : total === 1 ? "1 conversation" : `${total} conversations`}` : ""}
                  </p>
                  <ConversationMore label="Inbox options">
                    {/* Their own new conversations' emails and push are set on Account, with their other projects'. */}
                    <DropdownMenuItem render={<Link href={`/app/account#new-conversations-${slug}`} />}>Notification settings</DropdownMenuItem>
                  </ConversationMore>
                </>
              }
            />
            </InboxBulk>
            {/* Off, the widget offers no way to write in: said above the list (outside it: the list is only its conversations), whatever is in it. */}
            {!chat && (
              <div className="px-4.5 pt-4 pb-1">
                <MessagesOffNotice projectSlug={slug} admin={admin} />
              </div>
            )}
            {hidden > 0 && (
              <div className="px-3 pt-3">
                <PastHistoryNotice
                  what={q ? "Matching conversations" : view === "spam" ? "Spam conversations" : "Closed conversations"}
                  plan={plan}
                  projectSlug={slug}
                  admin={admin}
                />
              </div>
            )}
            <ListKeys
              place={`${slug}:${q ? `search:${q}` : view}`}
              view={q ? null : view}
              more={total > conversations.length}
              open={open}
              none={inboxHref(slug, view, null, pages, 1, q)}
              refreshed={Number((await cookies()).get(INBOX_REFRESH_COOKIE)?.value) || 0}
              aria-label="Conversations"
              // Relative: what's placed absolutely in it (a label for screen readers) stays in it, not past the page's end.
              className="inbox-list-scroll relative min-h-0 flex-1 overflow-y-auto px-2 pt-3 pb-4.5"
            >
              {conversations.length === 0 && q ? (
                <div className="inbox-list-empty mt-18 mx-5 flex flex-col items-center gap-2 text-center max-md:mt-37.5 [&>svg]:size-6.25 [&>svg]:text-muted-foreground [&>p]:text-sm [&>p]:leading-normal [&>p]:font-[550] [&>span]:text-xs [&>span]:leading-normal [&>span]:text-muted-foreground">
                  <SearchIcon aria-hidden />
                  <p>No conversations match your search</p>
                  <span>Try other words, a name or an email address. Spam isn’t searched.</span>
                  <Link href={inboxHref(slug, view, open, 1, messages)} scroll={false} className={buttonVariants({ variant: "outline", size: "sm", className: "mt-2" })}>
                    Clear search
                  </Link>
                </div>
              ) : conversations.length === 0 ? (
                // With room for both panes, an empty Inbox says new conversations show up here, beside the list, with its numbers.
                <div className="inbox-list-empty mt-18 mx-5 flex flex-col items-center gap-2 text-center max-md:mt-37.5 [&>svg]:size-6.25 [&>svg]:text-primary [&>p]:text-sm [&>p]:leading-normal [&>p]:font-[550] [&>span]:text-xs [&>span]:leading-normal [&>span]:text-muted-foreground">
                  <CheckIcon aria-hidden />
                  <p>{EMPTY[view]}</p>
                  {/* Not in With AI or Spam, where new conversations don't land. */}
                  {view !== "ai" && view !== "spam" && <span className={cn(none && view !== "open" && "@min-[52.5rem]/inbox:hidden")}>{view === "open" ? "You’re up to date." : whereFrom}</span>}
                </div>
              ) : (
                <div data-one-open className="inbox-rows [&>ul]:m-0">
                  <ItemList>
                    {conversations.map((c) => {
                      // Their company, as the team's app says (Users' company property), when it says one.
                      const { name, company, unread } = c;
                      // In a search, the message that has the text instead (the newest), around where it has it.
                      const match = c.match;
                      const line = match ? `${match.note ? "Note: " : ""}${match.snippet}` : c.line;
                      // Spam waits on nobody, however it came in; nor does one the AI has wait on the team (With AI, a search).
                      // Not said in Needs reply, where every row does.
                      const needsReply = shown !== "spam" && c.handledBy === "team" && c.status === "open" && c.waitingSince !== null;
                      // One age per row: how long they've waited for the team, or since the latest message.
                      const since = needsReply && c.waitingSince ? c.waitingSince : c.lastMessageAt;
                      const age = needsReply ? `Waiting ${longDuration(since)}` : `Latest message ${longDuration(since)} ago`;
                      // A line of badges (or when it's back) over the subject.
                      const tagged = (needsReply && shown !== "open") || c.priority || shown === "snoozed" || (shown === "search" && (c.handledBy === "ai" || c.status === "closed"));
                      return (
                        <ItemRow
                          key={c.number}
                          selected={c.number === open}
                          // Relative: the name's link covers the whole row, so a click anywhere in it opens the conversation.
                          // Isolated: what's raised over the cover stays in the row, under the page's sticky header.
                          // A dense list: rows a little tighter than other lists', so twice as many fit. Tinted while picked
                          // (PickConversation), more where it's the one open or under the pointer. Skipped while out of sight, as
                          // tall as its lines make it: its name and subject, the latest message and its badges where it has them (a
                          // sample isn't skipped: its badge may go under the name).
                          className={cn("group/row has-[[data-pick]:checked]:bg-primary/13 has-[[data-pick]:checked]:hover:bg-primary/18 has-[[data-pick]:checked]:opened:bg-primary/18 inbox-row relative isolate items-start my-0.75 mx-0 rounded-xl border-0 px-2.5 py-3.75 first:mt-0.75 first:pt-3.75 last:mb-0.75 last:pb-3.75 bg-transparent opened:bg-secondary [&>div:first-child]:items-start [&>div:first-child]:gap-2.5 [&>div:last-child]:self-stretch", unread ? "inbox-unread" : "inbox-read", !c.sample && "skip-out-of-sight [contain-intrinsic-height:calc(2.625rem+var(--row-line,0rem)+var(--row-tags,0rem))]", line && "[--row-line:1.25rem]", tagged && "[--row-tags:1rem]")}
                          leading={
                            <PickConversation number={c.number} label={`${name}: ${c.subject}`}>
                              <Avatar className="size-7.5 text-xs">
                                {c.image && <AvatarImage src={c.image} alt="" />}
                                <AvatarFallback>{initial(name)}</AvatarFallback>
                              </Avatar>
                            </PickConversation>
                          }
                          title={
                            // Named for screen readers by whom, what and which: one person's conversations told apart.
                            // Who on one line, cut short (in full on hover, and in the conversation).
                            <ItemLink
                              href={inboxHref(slug, view, c.number, pages, 1, q)}
                              scroll={false}
                              data-row-link={c.number}
                              aria-current={c.number === open ? "page" : undefined}
                              aria-label={`${unread ? "Unread, " : ""}${name}${company ? `, ${company}` : ""}: ${c.subject} (#${c.number})${c.priority ? ", priority" : ""}${c.assignee ? `, assigned to ${c.assignee.name}` : ""}`}
                              className={cn("block truncate text-[0.875rem] after:absolute after:inset-0 hover:underline", unread ? "font-[650] text-foreground" : "font-normal text-foreground/70")}
                            >
                              {/* In full on hover (over the link's cover, still inside the link); not read out again after the link's name. */}
                              <span aria-hidden className="relative z-10" title={`${name}${company ? ` · ${company}` : ""}`}>
                                {name}
                                {company && <span className="inbox-row-company font-normal text-muted-foreground ml-0.75 text-xs"> {company}</span>}
                              </span>
                            </ItemLink>
                          }
                          badges={c.sample && <SampleBadge />}
                          meta={
                            // One line, cut short (in full in the conversation): what it's about, then the latest message.
                            // Snoozed, when it's back first.
                            <span className="block truncate">
                              {/* Waiting for the team, where the view doesn't already say so: small, so it stays one line. */}
                              {needsReply && shown !== "open" && (
                                <Badge variant="highlight" className="mr-1.5 h-4 px-1.5 align-top text-xs leading-none">
                                  Needs reply
                                </Badge>
                              )}
                              {/* Marked priority (by hand, or by a workflow): in every view, beside what else the row says. Not read
                                  out again: the row's link says it. */}
                              {c.priority && (
                                <Badge aria-hidden variant="outline" className="mr-1.5 h-4 px-1.5 align-top text-xs leading-none">
                                  Priority
                                </Badge>
                              )}
                              {/* A search finds the AI's among the team's: said, as no view's title does there. */}
                              {shown === "search" && c.handledBy === "ai" && c.status !== "closed" && (
                                <Badge variant="secondary" className="mr-1.5 h-4 px-1.5 align-top text-xs leading-none">
                                  With AI
                                </Badge>
                              )}
                              {/* A search finds closed ones among those still going. */}
                              {shown === "search" && c.status === "closed" && (
                                <Badge variant="secondary" className="mr-1.5 h-4 px-1.5 align-top text-xs leading-none">
                                  Closed
                                </Badge>
                              )}
                              {shown === "snoozed" && c.snoozedUntil && `Back ${timeAgo(c.snoozedUntil)} · `}
                              <span className={cn("inbox-row-subject block overflow-hidden text-ellipsis text-sm leading-5.5", unread ? "font-[650] text-foreground" : "font-normal text-foreground/70")}>{c.subject}</span>
                              {line && (
                                <span className={cn(c.assignee && "pr-6", "inbox-row-preview block overflow-hidden text-ellipsis text-xs leading-5 text-muted-foreground")}>
                                  <span className="sr-only"> · </span>
                                  {match ? (
                                    <>
                                      {match.note && "Note: "}
                                      <Found text={match.snippet} q={q} />
                                    </>
                                  ) : (
                                    line
                                  )}
                                </span>
                              )}
                            </span>
                          }
                          actions={
                            // Who has it, as their face (their name on hover, and in the row's link to the ear), and the age,
                            // short to the eye, in words to the ear (and on hover). A link of the row's own over its link, so
                            // the hover reaches them and a click opens it too; not a stop of its own for the keyboard.
                            <>
                              <ItemLink
                                href={inboxHref(slug, view, c.number, pages, 1, q)}
                                scroll={false}
                                tabIndex={-1}
                                aria-hidden
                                className="relative flex h-full items-start gap-1.5"
                              >
                                {c.assignee && (
                                  <Avatar title={c.assignee.name} data-assignee className="absolute right-0 bottom-px size-4.5">
                                    {c.assignee.image && <AvatarImage src={c.assignee.image} alt="" />}
                                    <AvatarFallback className="text-[0.625rem]">{initial(c.assignee.name)}</AvatarFallback>
                                  </Avatar>
                                )}
                                <time dateTime={since.toISOString()} title={age} className="text-xs leading-5 font-normal whitespace-nowrap text-muted-foreground tabular-nums">
                                  {shortDuration(since)}
                                </time>
                              </ItemLink>
                              <span className="sr-only">{age}</span>
                            </>
                          }
                        />
                      );
                    })}
                  </ItemList>
                </div>
              )}
              <LoadMore
                href={inboxHref(slug, view, open, pages + 1, messages, q)}
                pages={pages}
                last={conversations.at(-1)?.number ?? 0}
                more={total > conversations.length}
              />
            </ListKeys>
            </InboxSelection>
            {/* J and K's keys, where there's a conversation beside the list for them to open. */}
            <div className="inbox-list-footer leading-normal mt-auto flex items-center justify-end px-4.5 py-4 text-xs text-muted-foreground @max-[52.5rem]/inbox:hidden [&_kbd]:rounded-sm [&_kbd]:border [&_kbd]:border-border [&_kbd]:px-1 [&_kbd]:text-xs [&_kbd]:leading-4">
              <span title="Next and previous conversation">
                <kbd>J</kbd> <kbd>K</kbd>
                <span className="sr-only">: next and previous conversation</span>
              </span>
            </div>
          </Pane>

          <PaneResize pane="inbox" className="col-start-1 row-start-1 translate-x-[9px] justify-self-end" />

          {stats ? (
            // Until a conversation opens (with room for both panes; otherwise the list is alone), how the Inbox is doing.
            <ConversationPane open={false}>
              <Pane className="inbox-overview">
                <PaneHeader level={2} title="Overview" />
                <PaneBody className="flex flex-col p-5">
                  <StatStrip
                    className="inbox-overview-stats"
                    items={[
                      {
                        label: "Needs reply",
                        // The Needs reply view's count: it opens it.
                        value: stats.waiting,
                        href: inboxHref(slug, "open"),
                        attention: stats.waiting > 0,
                        detail: stats.oldest ? `Longest ${longDuration(stats.oldest)}` : "Nobody's waiting",
                      },
                      {
                        label: "First reply",
                        value: stats.replyMs === null ? "—" : shortReplyTime(stats.replyMs),
                        spoken: stats.replyMs === null ? undefined : replyTime(stats.replyMs),
                        detail: stats.replyMs === null ? "Not enough yet" : "Last 30 days",
                      },
                      { label: "New this week", value: stats.newThisWeek },
                    ]}
                  />
                  {none && (
                  <div className="inbox-all-clear m-auto max-w-104 py-15 text-center [&>h2]:mb-3.5 [&>h2]:font-heading [&>h2]:text-[2rem] [&>h2]:font-[650] [&>h2]:tracking-[-0.03em] [&>p]:mb-6 [&>p]:text-sm [&>p]:leading-[1.65] [&>p]:text-muted-foreground">
                      <div className="inbox-empty-mark relative mx-auto mb-5.5 grid size-17 place-items-center rounded-4xl bg-soft text-primary [&>svg]:size-7.5 [&>span]:absolute [&>span]:-right-1.25 [&>span]:-bottom-1 [&>span]:grid [&>span]:size-5.75 [&>span]:place-items-center [&>span]:rounded-full [&>span]:bg-primary [&>span]:text-primary-foreground [&>span]:ring-4 [&>span]:ring-card [&>span>svg]:size-3.5">
                        <InboxIcon aria-hidden />
                        <span>
                          <CheckIcon aria-hidden />
                        </span>
                      </div>
                      <h2>You’re all caught up</h2>
                      <p>
                        Nothing needs a reply. New conversations <br />
                        from your widget, email and API will appear here.
                      </p>
                      <Link href={inboxHref(slug, "waiting")} className={buttonVariants({ variant: "outline", size: "sm" })}>
                        See waiting conversations <ArrowRightIcon aria-hidden />
                      </Link>
                    </div>
                  )}
                </PaneBody>
              </Pane>
            </ConversationPane>
          ) : (
            children
          )}
        </div>
      </div>
    </PaneLayout>
  );
}

/**
 * Where the conversation goes, beside the list: its page's panes, or, with none open, the Inbox's numbers. `detailsHidden`:
 * the pane beside its messages hidden, as the page read it from this browser's cookie (ConversationDetails).
 */
export function ConversationPane({ open, detailsHidden = false, children }: { open: boolean; detailsHidden?: boolean; children: ReactNode }) {
  return (
    <section aria-label="Conversation" data-inbox-conversation className={cn("inbox-conversation-pane col-start-2 row-start-1 flex min-h-0 min-w-0 @max-[52.5rem]/inbox:flex-1", !open && "@max-[52.5rem]/inbox:hidden")}>
      <ConversationDetails hidden={detailsHidden}>{children}</ConversationDetails>
    </section>
  );
}
