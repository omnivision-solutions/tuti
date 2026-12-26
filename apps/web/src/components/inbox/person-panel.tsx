import type { PostStatus } from "@tuti/db";
import Link from "@/components/link";
import { LightbulbIcon, MessagesSquareIcon } from "lucide-react";
import { DetailSection, SCROLL_LIST } from "@/components/inbox/detail-section";
import type { ReactNode } from "react";

import { inboxHref, type View } from "@/components/inbox/inbox-panes";
import { PostStatusBadge, StatusLabel } from "@/components/post-status-badge";
import { VoteTally } from "@/components/vote-button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { ConversationStatusText } from "./conversation-status";
import { CONVERSATION_STATUS_LABELS, CONVERSATION_STATUS_STYLES, type ConversationStatusName } from "@/lib/conversation-statuses";
import { initial } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { PersonPanelData } from "@/server/operations/conversation-person";
import { ViewerDate } from "@/components/inbox/viewer-date";
import { CopyValue } from "@/components/copy-button";

/** A row of the customer card beside a conversation: its name, then its value. */
const ROW = "grid grid-cols-[6rem_minmax(0,1fr)] items-baseline gap-2";

/** A part of what they did. `card`: on their own page (a pane), a part of its own with a heading. */
export function Section({ title, count, card = false, big = false, children }: { title: string; count?: number; card?: boolean; big?: boolean; children: ReactNode }) {
  if (card) {
    return (
      <section aria-label={title} className="flex flex-col gap-3">
        <h2 className="flex items-center gap-2 text-[1rem] font-semibold">
          {title}
          {count !== undefined && <span className="rounded-full bg-muted px-2 text-xs font-medium text-muted-foreground tabular-nums">{count}</span>}
        </h2>
        {children}
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-1.5" aria-label={title}>
      <h2 className={big ? "mb-1 text-[1rem] font-semibold" : "text-xs font-medium text-muted-foreground"}>
        {title}
        {count !== undefined && count > 0 && <span className="tabular-nums"> · {count}</span>}
      </h2>
      {children}
    </section>
  );
}

/** Links to what they did; `rows`: on their own page, rows with lines between them. */
export function Links({ items, empty, rows = false }: { items: { href: string; title: string; meta: ReactNode }[]; empty: string; rows?: boolean }) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <ul className={rows ? "-my-2 flex flex-col divide-y" : "flex flex-col gap-1"}>
      {items.map((item) => (
        <li key={item.href} className={cn("flex min-w-0 items-baseline justify-between gap-2 text-sm", rows && "items-center py-2.5")}>
          <Link href={item.href} className="min-w-0 break-words hover:underline">
            {item.title}
          </Link>
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">{item.meta}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Who the conversation is with, beside it: someone Tuti knows (their app's id, properties, groups,
 * posts and votes) or just an email address, and their other conversations.
 */
export function PersonPanel({
  slug,
  details,
  besides,
  inbox,
  page = false,
}: {
  slug: string;
  /** Who they are and what they did (personPanel: beside a conversation, inbox.conversation's `panel`). */
  details: PersonPanelData;
  /** The conversation it's beside, left out of theirs. */
  besides?: number;
  /**
   * Beside a conversation in the Inbox: the view its list shows, and who's looking. Their conversations in that view
   * open beside it there; the others in the Inbox's first view (one without them would have no row for it).
   */
  inbox?: { view: View; pages: number; q: string };
  /** On their own page (Users): their avatar and name as its heading, the profile beside the activity, all of it. */
  page?: boolean;
}) {
  const { account: user, id, name, email: shownEmail, verified, blocked, bounced, maybe: lookalike, properties: allProperties, groups, posts, postCount, votes, voteCount } = details;
  const others = details.conversations;
  const otherCount = details.conversationCount;
  const postLink = (p: { number: number; title: string; status: PostStatus }) => ({
    href: `/app/${slug}/p/${p.number}`,
    title: p.title,
    meta: <PostStatusBadge status={p.status} />,
  });

  const groupBadges = (shown: typeof groups) =>
    shown.length > 0 && (
      <div className="mt-1 flex flex-wrap gap-1">
        {shown.map((group) => (
          <Badge key={group.key} variant="secondary" className="h-auto max-w-full shrink whitespace-normal break-words">
            {group.name}
          </Badge>
        ))}
      </div>
    );
  const properties = (entries: PersonPanelData["properties"], title?: string) => {
    if (entries.length === 0) {
      return null;
    }
    const list = (
      <dl aria-label={title ? undefined : "Properties"} className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm">
        {entries.map((property) => (
          <div key={property.key} className="contents">
            <dt className="break-all text-muted-foreground">{property.label}</dt>
            <dd className="min-w-0 break-words">{property.text}</dd>
          </div>
        ))}
      </dl>
    );
    return title ? (
      <Section title={title} big={page}>
        {list}
      </Section>
    ) : (
      list
    );
  };

  // On their own page (always one of the project's users), whose header has their face, name, address and id.
  const blockedNote = blocked && (
    <p className="text-xs text-muted-foreground">
      {bounced ? "Their address doesn't take email, so replies aren't emailed to it any more." : "Marked your email as spam, so replies aren't emailed to them any more."}
    </p>
  );
  const profile = (
    <>
      <section className="flex flex-col gap-1 empty:hidden" aria-label="Who">
        {blockedNote}
        {groupBadges(groups)}
      </section>
      {properties(allProperties, "Properties")}
    </>
  );
  const activity = (
    <>
      {user && (
        <>
          {!(page && postCount === 0) && (
            <Section title="Posts" count={postCount} card={page}>
              <Links items={posts.map(postLink)} empty="No posts." rows={page} />
            </Section>
          )}
          {/* On their own page, a part they have nothing in is left out (the others say it). */}
          {!(page && voteCount === 0) && (
            <Section title="Votes" count={voteCount} card={page}>
              <Links items={votes.map(postLink)} empty="No votes on others' posts." rows={page} />
            </Section>
          )}
        </>
      )}

      <Section title={besides === undefined ? "Conversations" : "Other conversations"} count={otherCount} card={page}>
        <Links
          rows={page}
          items={others.map((c) => ({
            href: c.inView && inbox ? inboxHref(slug, inbox.view, c.number, inbox.pages, 1, inbox.q) : `/app/${slug}/inbox/${c.number}`,
            title: c.subject,
            meta: (
              <>
                #{c.number}
                <ConversationStatusText status={c.status} />
              </>
            ),
          }))}
          empty="None."
        />
      </Section>
    </>
  );

  // Their own page: what they did in numbers, then who they are beside it in full.
  // Their page's card beside what they did, when it has something (their properties, groups, a note); else what they
  // did takes the width.
  // Beside a conversation, the companies line stands for their `company` property when it names one of them (by the
  // name trimmed and lowercase); one naming another company stays a property.
  const companyKeys = new Set(details.companies.map((company) => company.name.trim().toLowerCase()));
  const cardProperties = (lookalike ? lookalike.properties : allProperties).filter((property) => !(property.key === "company" && companyKeys.has(property.text.trim().toLowerCase())));
  // Writing without an account: named as who they may be, else by their address. The pill says when the writer isn't
  // known to be them: not signed in as that user, or an address nobody verified.
  const heading = lookalike?.name ?? name ?? shownEmail ?? "Unknown";
  const pill = lookalike ? "Not signed in" : !verified && shownEmail ? "Not verified" : null;
  const cardId = user ? id : (lookalike?.id ?? null);
  const cardGroups = lookalike ? lookalike.groups : groups;
  const hasProfile = !!blocked || groups.length > 0 || allProperties.length > 0;
  return page ? (
    <div className="flex flex-col gap-6">
      <div className={cn("grid gap-6 lg:items-start", hasProfile && "lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]")}>
        {hasProfile && (
          // On a muted fill, not a card: their page is a pane (no card in a card).
          <div className="flex flex-col gap-5 rounded-xl bg-muted/60 p-4">{profile}</div>
        )}
        <div className="flex flex-col gap-8">{activity}</div>
      </div>
    </div>
  ) : (
    // Beside a conversation: who they are in a card; their conversations and feedback are sections (PersonSections).
    // Writing without an account, the user with their address: their name, id, groups and properties, and a pill saying
    // the writer isn't signed in as them.
    <aside aria-label="About them" className="inbox-customer flex flex-col gap-3 rounded-xl border bg-muted/30 p-3">
      <div className="flex min-w-0 items-start gap-3">
        <Avatar className={cn("size-9 flex-none", !user && "border border-dashed border-highlight-foreground/40")} aria-hidden>
          <AvatarFallback className={cn(!user && "bg-transparent text-muted-foreground")}>{initial(heading)}</AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <p className={cn("min-w-0 text-[0.9375rem] leading-5 font-semibold", heading === shownEmail ? "break-all" : "break-words")}>{heading}</p>
            {pill && (
              // As every state pill: a tint, a dot, sentence case (the highlight: it needs a look).
              <Badge variant="outline" className="h-auto flex-none gap-1 border-transparent bg-highlight px-1.75 text-[0.6875rem] leading-4.5 whitespace-nowrap text-highlight-foreground">
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-status-under-review" />
                {pill}
              </Badge>
            )}
          </div>
          {shownEmail && shownEmail !== heading && (
            <CopyValue value={shownEmail} label="email address" className="max-w-full text-left text-xs break-all text-muted-foreground hover:text-foreground" />
          )}
          {blockedNote}
        </div>
      </div>
      {(cardId || details.companies.length > 0 || cardGroups.length > 0 || cardProperties.length > 0) && (
        // Each a row, its name then its value: who they are (id, company, groups), then their properties.
        <div className="flex flex-col gap-2.5 border-t pt-3 text-[0.8125rem]">
          {cardId && (
            <div className={ROW}>
              <span className="text-xs text-muted-foreground">ID</span>
              <CopyValue value={cardId} label="id" className="max-w-40 justify-self-start rounded-md bg-muted px-1.5 text-left break-all font-mono text-[0.6875rem] leading-5 text-muted-foreground hover:text-foreground" />
            </div>
          )}
          {details.companies.length > 0 && (
            <div className={ROW}>
              <span className="text-xs text-muted-foreground">Company</span>
              {/* The companies they're at, each opening its page in Users. */}
              <span role="group" aria-label="Company" className="min-w-0 break-words">
                {details.companies.map((company, i) => (
                  <span key={company.name}>
                    {i > 0 && ", "}
                    <Link href={`/app/${slug}/users/companies/${encodeURIComponent(company.name)}`} className="hover:underline">
                      {company.name}
                    </Link>
                  </span>
                ))}
              </span>
            </div>
          )}
          {cardGroups.length > 0 && (
            <div className={ROW}>
              <span className="text-xs text-muted-foreground">Groups</span>
              <span className="flex min-w-0 flex-wrap gap-1">
                {cardGroups.map((group) => (
                  <Badge key={group.key} variant="secondary" className="h-auto max-w-full shrink whitespace-normal break-words">
                    {group.name}
                  </Badge>
                ))}
              </span>
            </div>
          )}
          {cardProperties.length > 0 && (
            <dl aria-label={lookalike ? `${lookalike.name}'s properties` : "Properties"} className="contents">
              {cardProperties.map((property) => (
                <div key={property.key} className={ROW}>
                  <dt className="text-xs wrap-anywhere text-muted-foreground">{property.label}</dt>
                  <dd className="min-w-0 font-mono break-words">{property.text}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
    </aside>
  );
}

/**
 * Beside a conversation, the person's other conversations and their feedback (the posts they wrote, then those they voted
 * on), as sections of the details: up to 20 of each (personPanel), in lists that scroll.
 */
export function PersonSections({ slug, details, inbox }: { slug: string; details: PersonPanelData; inbox?: { view: View; pages: number; q: string } }) {
  const feedback = [...details.posts, ...details.votes];
  return (
    <>
      <DetailSection title="Other conversations" count={details.conversationCount} icon={MessagesSquareIcon}>
        <section aria-label="Other conversations" className="inbox-other-conversations">
          {details.conversations.length === 0 ? (
            <p className="py-1.5 text-sm text-muted-foreground">None.</p>
          ) : (
            <ol className={cn("-mx-1.5 flex min-w-0 flex-col", SCROLL_LIST)}>
              {details.conversations.map((c) => (
                <li key={c.number} className="min-w-0">
                  <Link
                    href={c.inView && inbox ? inboxHref(slug, inbox.view, c.number, inbox.pages, 1, inbox.q) : `/app/${slug}/inbox/${c.number}`}
                    title={c.subject}
                    className="flex min-w-0 flex-col gap-0.5 rounded-md px-1.5 py-1.5 transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    <span className="truncate text-[0.8125rem] font-medium">{c.subject}</span>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span aria-hidden className={cn("size-1.5 flex-none rounded-full", CONVERSATION_STATUS_STYLES[c.status].dot)} />
                      {CONVERSATION_STATUS_LABELS[c.status.toLowerCase() as ConversationStatusName]} · <ViewerDate at={c.lastMessageAt.toISOString()} />
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </section>
      </DetailSection>
      {details.account && (
        <DetailSection title="Feedback" count={details.postCount + details.voteCount} icon={LightbulbIcon} open={feedback.length > 0}>
          <section aria-label="Feedback" className="inbox-feedback">
            {feedback.length === 0 ? (
              <p className="py-1.5 text-sm text-muted-foreground">No posts or votes.</p>
            ) : (
              <ul className={cn("flex min-w-0 flex-col divide-y", SCROLL_LIST)}>
                {feedback.map((post) => (
                  <li key={post.number} className="min-w-0">
                    {/* As the portal's board and the widget's rows: the status (left out for Open) over the title, the votes on the right. */}
                    <Link href={`/app/${slug}/p/${post.number}`} className="group/post flex min-w-0 items-center gap-2.5 rounded-md py-2.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                        {post.status !== "OPEN" && <StatusLabel status={post.status} className="[&>svg]:size-3" />}
                        <span className="max-w-full text-sm leading-[1.35] font-semibold wrap-anywhere group-hover/post:underline">{post.title}</span>
                      </span>
                      {/* They wrote it or voted for it: voted. */}
                      <VoteTally count={post.voteCount} voted shape="compact" className="h-[2.625rem] w-[2.375rem] text-[0.8125rem] [&_svg]:size-3.5" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </DetailSection>
      )}
    </>
  );
}
