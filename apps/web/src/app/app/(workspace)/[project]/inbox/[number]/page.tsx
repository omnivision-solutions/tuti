import type { Metadata } from "next";
import { UNUSED_UPLOAD_HOURS } from "@tuti/jobs";
import { cn } from "cn";
import { ListIcon, SparklesIcon } from "lucide-react";
import { cookies } from "next/headers";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { cache } from "react";

import { ConversationPane, inboxPages, InboxPanes, inboxHref, inboxQuery, inboxReads, inboxView, type View } from "@/components/inbox/inbox-panes";
import { MarkRead } from "@/components/inbox/mark-read";
import { EarlierMessages } from "@/components/inbox/load-more";
import { DetailsToggle, DetailsPanel } from "@/components/inbox/conversation-details";
import { ViewerDate } from "@/components/inbox/viewer-date";
import { ConversationPosts, LinkPostButton } from "@/components/inbox/conversation-posts";
import {
  AssignMenu,
  ConversationStatusMenu,
  CloseButton,
  HandBackButton,
  MarkStatusButton,
  PriorityButton,
  SnoozeMenu,
  SpamButton,
  SpamNotice,
  SummarizeButton,
  TakeOver,
} from "@/components/inbox/conversation-controls";
import { MessageItem, runsOn } from "@/components/inbox/message-item";
import { TranslationRetries } from "@/components/inbox/message-translation";
import { DetailSection, DetailSections } from "@/components/inbox/detail-section";
import { ConversationActivity } from "@/components/inbox/conversation-activity";
import { ConversationMore } from "@/components/inbox/more-actions";
import { PersonPanel, PersonSections } from "@/components/inbox/person-panel";
import { RefreshAt } from "@/components/inbox/refresh-at";
import { ReplyForm } from "@/components/inbox/reply-form";
import { SendingMessages, SendingReplies, SendingScroll } from "@/components/inbox/sending-messages";
import { Pane, PaneBody, PaneHeader } from "@/components/pane";
import { SampleBadge } from "@/components/sample-badge";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { CONVERSATION_STATUS_LABELS, CONVERSATION_STATUS_STYLES, type ConversationStatusName } from "@/lib/conversation-statuses";
import { timeAgo } from "@/lib/format";
import { DETAILS_HIDDEN_COOKIE } from "@/lib/inbox-details";
import { pageTitle } from "@/lib/page-title";
import { retriedByTryAgain } from "@/lib/translation-retries";
import { serverCaller } from "@/server/trpc/server";

const ORIGINS = { WIDGET: "the widget", EMAIL: "email", ESCALATION: "a Tuti AI answer", API: "the API" } as const;

/** The way back to the inbox, hidden where its list is beside the conversation (it would only close the conversation's pane). */
const INBOX_BACK = "@min-[52.5rem]/inbox:hidden";
/** The title there, with nothing before it: a pane title again (20px, heading font), as PaneHeader styles one without a way back. */
const INBOX_TITLE = "@min-[52.5rem]/inbox:font-heading @min-[52.5rem]/inbox:text-xl @min-[52.5rem]/inbox:tracking-[-0.015em]";

/**
 * The conversation as inbox.conversation reads it, once per request for the tab's title and the page. The team's only:
 * anyone else, or a number that isn't one, gets a 404.
 */
const read = cache(async (slug: string, param: string, messages: number, view: View = "open", q = "") => {
  const number = Number(param);
  if (!Number.isInteger(number) || number < 1) {
    notFound();
  }
  return (await serverCaller()).inbox.conversation({ project: slug, number, messages, view, q });
});

/** The tab: the conversation's subject (one past the plan's history: the Inbox's). */
export async function generateMetadata(props: PageProps<"/app/[project]/inbox/[number]">): Promise<Metadata> {
  const [{ project: slug, number }, searchParams] = await Promise.all([props.params, props.searchParams]);
  const { conversation } = await read(slug, number, inboxPages(searchParams.messages), inboxView(searchParams.view), inboxQuery(searchParams.q));
  return { title: conversation ? pageTitle(conversation.subject) : "Inbox" };
}

/**
 * One conversation: its latest messages, the reply box, status, assignee and spam; beside the inbox's list, in its view
 * (`?view=`), as long as it's been loaded (`?page=`).
 */
export default async function ConversationPage(props: PageProps<"/app/[project]/inbox/[number]">) {
  const { project: slug, number: param } = await props.params;
  const searchParams = await props.searchParams;
  const view = inboxView(searchParams.view);
  const pages = inboxPages(searchParams.page);
  const q = inboxQuery(searchParams.q);
  const messagePages = inboxPages(searchParams.messages);
  // The list beside it, started now: InboxPanes waits for it, and says what went wrong. Not found below, nothing does: no unhandled rejection.
  inboxReads(slug, view, q, pages, false).forEach((reading) => reading.catch(() => {}));
  const { me, admin, past, conversation } = await read(slug, param, messagePages, view, q);
  if (!conversation) {
    return (
      <InboxPanes slug={slug} view={view} open={Number(param)} pages={pages} q={q}>
        <PastHistory slug={slug} view={view} pages={pages} q={q} number={Number(param)} days={past!.days} admin={admin} upgrade={past!.upgrade} />
      </InboxPanes>
    );
  }
  const { person, personName, withAi, answered, posts, wait } = { ...conversation, wait: conversation.reply.wait };
  const number = conversation.number;
  // The column beside the messages, hidden or not as this browser left it (DetailsToggle).
  const detailsHidden = (await cookies()).get(DETAILS_HIDDEN_COOKIE)?.value === "1";

  return (
    <InboxPanes slug={slug} view={view} open={conversation.number} pages={pages} messages={messagePages} q={q}>
      <MarkRead slug={slug} number={number} seen={conversation.messages.at(-1)?.createdAt.toISOString() ?? null} unread={conversation.unread} />
      <ConversationPane open detailsHidden={detailsHidden}>
        <Pane className="inbox-conversation col-start-1 row-start-1">
          <PaneHeader
            back={{ href: inboxHref(slug, view, null, pages, 1, q), label: "Inbox", className: INBOX_BACK }}
            title={<span title={conversation.subject} className={INBOX_TITLE}>{conversation.subject}</span>}
            actions={
              <>
                <CloseButton projectSlug={slug} number={conversation.number} closed={conversation.status === "CLOSED"} />
                <ConversationMore>
                  <LinkPostButton projectSlug={slug} number={conversation.number} linked={posts.map((post) => post.number)} />
                  {conversation.status === "OPEN" && answered && <MarkStatusButton projectSlug={slug} number={conversation.number} status="waiting" />}
                  {conversation.status === "WAITING" && <MarkStatusButton projectSlug={slug} number={conversation.number} status="open" />}
                  <PriorityButton projectSlug={slug} number={conversation.number} priority={conversation.priority} />
                  {conversation.canHandBack && <HandBackButton projectSlug={slug} number={conversation.number} />}
                  {conversation.ai && <SummarizeButton projectSlug={slug} number={conversation.number} paused={conversation.aiPaused} />}
                  <SpamButton projectSlug={slug} number={conversation.number} spam={conversation.spam} {...conversation.marking} />
                </ConversationMore>
                <DetailsToggle hidden={detailsHidden} />
              </>
            }
          />
          {/* On phones the header has the way back, the subject under it (to the eye: the header's heading is for screen readers). */}
          <p aria-hidden className="inbox-conversation-subject shrink-0 px-5 wrap-anywhere pt-2.5 font-semibold @min-[48rem]/app:hidden">
            {conversation.subject}
          </p>
          <p className="inbox-conversation-meta flex shrink-0 flex-wrap items-center gap-1.5 border-b px-5 py-2 text-xs leading-5 text-muted-foreground wrap-anywhere">
            <>
              {conversation.sample && <SampleBadge />}
              {conversation.online && (
                <>
                  {/* Shown until it runs out; coming online refreshes the page through its live stream. */}
                  <RefreshAt at={conversation.online.toISOString()} />
                  <span className="inline-flex items-center gap-1 font-medium text-foreground">
                    <span aria-hidden className="size-2 rounded-full bg-primary" />
                    Online
                  </span>{" "}
                  ·{" "}
                </>
              )}
              {/* Who has it, while the AI does: the view's own icon and words, neutral (it isn't waiting on the team). */}
              {withAi && (
                <span className="inbox-conversation-owner inline-flex items-center gap-1.25 rounded-full bg-secondary px-1.75 text-secondary-foreground [&>svg]:size-3 [&>svg]:flex-none">
                  <SparklesIcon aria-hidden />
                  With AI
                </span>
              )}
              {/* Needs reply is the team's to hear: never on one the AI has, as in the list. */}
              {!(withAi && conversation.status === "OPEN") && (
                <span className={cn("inbox-conversation-state inline-flex items-center gap-1.25 rounded-full px-1.75 [&>span]:size-1.25 [&>span]:rounded-full", CONVERSATION_STATUS_STYLES[conversation.status].pill)}>
                  <span aria-hidden className={CONVERSATION_STATUS_STYLES[conversation.status].dot} />
                  {conversation.status === "OPEN" ? "Needs reply" : CONVERSATION_STATUS_LABELS[conversation.status.toLowerCase() as ConversationStatusName]}
                </span>
              )}
              {/* Marked priority, as its row in the list says it. */}
              {conversation.priority && (
                <Badge variant="outline" className="inbox-conversation-priority h-4 px-1.5 text-xs leading-none">
                  Priority
                </Badge>
              )}{" "}
              <span>
                #{conversation.number} · {personName}{person.email && !person.verified && " (not verified)"}
              </span>
              <span className={cn("inbox-origin", conversation.origin !== "ESCALATION" && "max-md:hidden")}>
                {conversation.origin === "ESCALATION" ? " · started from a Tuti AI answer" : ` · via ${ORIGINS[conversation.origin].replace(/^the /, "")}`}
              </span>
            </>
          </p>
          {conversation.spam && (
            <SpamNotice
              projectSlug={slug}
              number={conversation.number}
              // Why the filter filed it; else a teammate marked it (one from before the two were told apart says neither).
              // Still held for the AI check (W4): in no view yet, but a link can reach it.
              why={conversation.spamWhy}
              unblocks={conversation.marking.unblocks}
              removesRule={conversation.marking.removesRule}
            />
          )}
          <div id="conversation" className="inbox-conversation-body relative min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
            <SendingReplies
              // The latest few: enough to tell those just sent.
              mine={conversation.messages.filter((message) => message.author === "TEAM" && message.authorId === me).slice(-5).map(({ id, body }) => ({ id, body }))}
            >
            <div className="inbox-messages-and-composer flex min-h-full flex-col gap-2.5 px-6 pt-3 @max-[52.5rem]/inbox:px-3 @min-[77rem]/app:group-data-[details=hidden]/thread:px-9">
              <EarlierMessages
                href={inboxHref(slug, view, conversation.number, pages, messagePages + 1, q)}
                first={conversation.messages[0]?.id ?? ""}
                more={conversation.messageCount > conversation.messages.length}
              />
              {/* Try again re-queues each of these: each says "Translating…". */}
              <TranslationRetries failed={retriedByTryAgain(conversation.messages)}>
              <ol className="inbox-messages flex flex-col gap-1 pb-2" aria-label="Messages">
                {conversation.messages.map((message, index) => (
                  <MessageItem
                    key={message.id}
                    message={message}
                    previous={conversation.messages[index - 1]?.createdAt}
                    runs={runsOn(message, conversation.messages[index + 1])}
                    last={index === conversation.messages.length - 1}
                    wait={wait}
                    // Try again runs only where it can: translation on, and AI on the server.
                    canRetry={conversation.canRetryTranslation}
                    projectSlug={slug}
                    number={conversation.number}
                  />
                ))}
                <SendingMessages me={{ id: me, name: conversation.team.find((member) => member.userId === me)?.name ?? "" }} last={conversation.messages.at(-1)} wait={wait} projectSlug={slug} number={conversation.number} />
              </ol>
              </TranslationRetries>

              {/* Opens at the newest message, and follows new ones. */}
              <SendingScroll count={conversation.messageCount} />
              {/* Stays at the bottom of the screen as the messages scroll under it (-mb-6 and pb-6: over the pane's own padding).
                    Tuti's chat launcher isn't in the Inbox (AppWidget), so nothing sits over its buttons. */}
              <div className="inbox-composer-wrap sticky bottom-0 mt-auto -mx-1.5 bg-card pt-1.25 pb-2.5 @max-[57rem]/app:-mx-0.5 @min-[77rem]/app:group-data-[details=hidden]/thread:-mx-2">
                <TakeOver projectSlug={slug} number={conversation.number} ai={withAi}>
                  {/* Not while the AI has it: a reply would take it over mid-draft, and the note's tab comes back with the box. */}
                  {!withAi && (
                    <ReplyForm
                      recipient={personName}
                      // Not for widget conversations: they're emailed only if unseen there for a minute, too fiddly to say here.
                      emailed={conversation.reply.emailed}
                      projectSlug={slug}
                      number={conversation.number}
                      userId={me}
                      // An hour short of when the hourly cleanup may delete a file never sent.
                      filesLastFor={(UNUSED_UPLOAD_HOURS - 1) * 60 * 60 * 1000}
                      draftWithAi={conversation.reply.draftWithAi}
                      // "Insert article": once there's an article they can be sent (what its search finds).
                      articles={conversation.reply.articles}
                      seen={conversation.messages.at(-1)?.createdAt.toISOString()}
                      emailWaits={wait ? { why: wait.why, warning: wait.warning, link: wait.link } : undefined}
                      translated={conversation.reply.translated ?? undefined}
                    />
                  )}
                </TakeOver>
              </div>
            </div>
            </SendingReplies>
          </div>
        </Pane>
        <DetailsPanel key={conversation.number}>
          <div className="inbox-details-body flex flex-col gap-2">
            <h3 className="px-0.5 text-xs text-muted-foreground">Triage</h3>
            {/* Each row its name, then its picker at the end. */}
            <div className="inbox-triage flex flex-col divide-y rounded-xl border bg-muted/30 text-xs leading-normal group-[.inbox-details-sheet]/details:text-[0.875rem] [&>div]:flex [&>div]:min-h-10 [&>div]:items-center [&>div]:gap-2 [&>div]:pr-1.5 [&>div]:pl-3 [&>div>span:first-child]:flex-none [&>div>span:first-child]:text-muted-foreground [&>div>:last-child]:min-w-0 [&>div>:last-child]:flex-1 [&>div>:last-child]:justify-end [&>div>:last-child]:text-right [&_.inbox-triage-value>svg:last-child]:ml-0">
              <div>
                <span>Status</span>
                <ConversationStatusMenu projectSlug={slug} number={conversation.number} status={conversation.status} answered={answered} withAi={withAi} />
              </div>
              <div>
                <span>Assignee</span>
                <AssignMenu projectSlug={slug} number={conversation.number} assigneeId={conversation.assigneeId} me={me} team={conversation.team} />
              </div>
              <div>
                <span>{conversation.snoozedUntil ? "Waiting until" : "Snooze"}</span>
                {conversation.canSnooze ? (
                  <SnoozeMenu projectSlug={slug} number={conversation.number} snoozedUntil={conversation.snoozedUntil?.toISOString() ?? null} />
                ) : (
                  <span className="px-1">Not snoozed</span>
                )}
              </div>
            </div>
            <h3 className="mt-2 px-0.5 text-xs text-muted-foreground">Customer</h3>
            <PersonPanel slug={slug} details={conversation.panel} besides={conversation.number} inbox={{ view, pages, q }} />
            <div className="mt-1">
              <DetailSections>
                <PersonSections slug={slug} details={conversation.panel} inbox={{ view, pages, q }} />
                <ConversationActivity
                  projectSlug={slug}
                  number={conversation.number}
                  count={conversation.activityCount}
                  first={conversation.activity}
                  started={{ at: conversation.createdAt.toISOString(), from: ORIGINS[conversation.origin] }}
                  waiting={conversation.status === "OPEN" && !withAi && !conversation.spam && !conversation.snoozedUntil && conversation.waitingSince ? conversation.waitingSince.toISOString() : null}
                />
                <DetailSection title="Attributes & links" count={3 + posts.length} icon={ListIcon} open={posts.length > 0 || conversation.related.length > 0}>
                  <dl aria-label="Attributes" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 py-2 text-[0.8125rem] [&>dt]:text-muted-foreground [&>dd]:text-right">
                    <dt>Channel</dt>
                    <dd>{ORIGINS[conversation.origin]}</dd>
                    <dt>Started</dt>
                    <dd><ViewerDate at={conversation.createdAt.toISOString()} year /></dd>
                    <dt>Email verified</dt>
                    <dd>{person.verified ? "Yes" : "No"}</dd>
                  </dl>
                  <ConversationPosts projectSlug={slug} number={conversation.number} personName={personName} posts={posts} related={conversation.related} />
                </DetailSection>
              </DetailSections>
            </div>
          </div>
          <p className="inbox-detail-foot mt-4 border-t pt-3 text-xs leading-normal text-muted-foreground">
            Started from {ORIGINS[conversation.origin]} · {timeAgo(conversation.createdAt)}
          </p>
        </DetailsPanel>
      </ConversationPane>
    </InboxPanes>
  );
}

/**
 * A conversation with nothing done in it for longer than the plan's history (`days`): what happened to it, and how to see it
 * again. `upgrade`: it's in some plan's history (inSomePlansHistory), so an upgrade shows it; past every plan's, nothing does.
 */
function PastHistory({
  slug,
  view,
  pages,
  q,
  number,
  days,
  admin,
  upgrade,
}: {
  slug: string;
  view: ReturnType<typeof inboxView>;
  pages: number;
  q: string;
  number: number;
  days: number;
  admin: boolean;
  upgrade: boolean;
}) {
  return (
    <ConversationPane open>
      {/* The whole thread's grid: there are no details beside it. */}
      <Pane className="col-span-full">
        <PaneHeader back={{ href: inboxHref(slug, view, null, pages, 1, q), label: "Inbox", className: INBOX_BACK }} title={<span className={INBOX_TITLE}>{`Conversation #${number}`}</span>} />
        <PaneBody className="p-6">
          <EmptyState
            title="Past your plan's history"
            description={`Nothing has happened in it for more than ${days} days, longer than your plan keeps inbox history. ${
              !upgrade ? "" : admin ? "Upgrade to see it again." : "An owner or admin can upgrade to see it again."
            }`.trim()}
            action={
              admin &&
              upgrade && (
                <Link href={`/app/${slug}/settings/billing`} className={buttonVariants()}>
                  See plans
                </Link>
              )
            }
          />
        </PaneBody>
      </Pane>
    </ConversationPane>
  );
}
