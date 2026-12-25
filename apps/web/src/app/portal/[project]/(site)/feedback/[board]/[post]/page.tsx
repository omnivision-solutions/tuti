import { MESSAGES } from "@tuti/shared/messages";
import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";

import { BackLink } from "@/components/back-link";
import { CommentForm } from "@/components/comment-form";
import { CommentList } from "@/components/comments";
import { CommentSortMenu } from "@/components/comment-actions";
import { commentSort } from "@/lib/comment-threads";
import { StatusLabel, StatusPill } from "@/components/post-status-badge";
import { PortalAvatar } from "@/components/portal-avatar";
import { CopyLinkButton, ShareButton } from "@/components/share-button";
import { SignInLink } from "@/components/sign-in-link";
import { buttonVariants } from "@/components/ui/button";
import { CalendarIcon, CircleDotIcon, ClockIcon, LayoutListIcon, MessageCircleIcon } from "lucide-react";
import { SubscribeButton } from "@/components/subscribe-button";
import { VoterFaces } from "@/components/voter-faces";
import { ItemList, ItemRow } from "@/components/item-list";
import { PortalPageHeader } from "@/components/portal-page-header";
import { VoteButton } from "@/components/vote-button";
import { SampleBadge } from "@/components/sample-badge";
import { etaOnPortal, formatDate, formatMonth, timeAgo } from "@/lib/format";
import { boardPath, postNumberFromParam, postPath } from "@/lib/post-urls";
import { isEmptyDoc } from "@tuti/content";
import { RichText } from "@tuti/content/react";
import { displayDoc } from "@/lib/display-doc";
import { pageTranslator, portalLinks, teamLanguage } from "@/lib/portal-request";
import { shellPageMetadata } from "@/lib/portal-shell-metadata";
import { VisibilityBadge } from "@/components/visibility-badge";
import { unlessForbidden } from "@/server/trpc/server";
import { summary } from "@/lib/article-links";

/**
 * A post's page as the reader sees it (feedback.portalPost), once per request (its metadata and the page): none for a
 * post they may not see, nor where they may not read the portal.
 */
const postPage = cache((project: string, number: number) => unlessForbidden((caller) => caller.feedback.portalPost({ project, number })));

/** Only a post this reader may see, at its current address; sample content (server/sample-content.ts) is kept from search engines. */
export async function generateMetadata(props: PageProps<"/portal/[project]/feedback/[board]/[post]">): Promise<Metadata> {
  const { project, post: param } = await props.params;
  const number = postNumberFromParam(param);
  const post = number !== null ? (await postPage(project, number))?.post : null;
  if (!post) {
    return {};
  }
  return shellPageMetadata({
    title: post.title,
    description: summary(post.body),
    path: postPath(post),
    article: { publishedTime: post.createdAt, modifiedTime: post.updatedAt },
    noindex: post.sample,
    // Its Markdown (md/route.ts) has what a signed-out visitor sees: none for a post only its author sees.
    markdown: post.visibility === "PUBLIC" && !post.board.off,
  });
}

export default async function PortalPostPage(props: PageProps<"/portal/[project]/feedback/[board]/[post]">) {
  const at = await portalLinks();
  const { project: projectSlug, board: boardParam, post: param } = await props.params;
  const number = postNumberFromParam(param);
  if (number === null) {
    notFound();
  }
  // Everything the page shows, as the reader sees it (feedback.portalPost): a post they may not see, or one merged into a
  // post they may not see, is as good as missing.
  const read = await postPage(projectSlug, number);
  // Merged into another post: that's where its votes and comments are now.
  if (read?.merged) {
    permanentRedirect(at(read.merged));
  }
  if (!read?.post || !read.standing) {
    notFound();
  }
  const { post, comments, events, voters, similar, shippedIn, you, voter, standing, teamBoard, address, media, guests, guest } = read;
  // Signed out where the project takes guests: votes and comments as one, asked their name and email the first time.
  const asGuest = guests ? (guest ? "known" : "ask") : undefined;
  const { t, language } = await pageTranslator("feedback");
  // Retitled or moved to another board since the link was made: send to the current URL.
  if (`/feedback/${boardParam}/${param}` !== postPath(post)) {
    permanentRedirect(at(postPath(post)));
  }
  // The month the team expects it, as their ETA says it, while it's still to come.
  const eta = post.eta && etaOnPortal(post.eta, post.status) ? post.eta : null;

  // A public post on a Team only board, read by someone not on the team: the board stays unnamed.
  const onTeamBoard = !!teamBoard;
  const subscribe = standing.subscribable && (!voter || standing.hears) && (
    <SubscribeButton project={projectSlug} number={post.number} status={post.status} subscribed={standing.subscribed} following={standing.following} signedIn={voter} />
  );
  const sort = commentSort((await props.searchParams).sort);
  // Images only once signed in or as a guest: uploads are someone's.
  const uploads = read.uploads ? { projectSlug, mediaUrls: {} } : undefined;
  const voterFaces = post.voteCount > 0 && (
    // The faces, then how many more (the vote button has the count).
    <VoterFaces
      // Faces only (VoterFaces is a client component): no names or ids in the page's data, as a vote isn't signed.
      voters={voters.map((face, i) => ({ id: String(i), ...face }))}
      count={post.voteCount}
      // Short beside the faces; the whole sentence for screen readers (the faces are hidden from them).
      label={
        <>
          <span aria-hidden>
            {post.voteCount > voters.length ? t("moreVoters", { count: post.voteCount - voters.length }) : t("wantThis", { count: post.voteCount })}
          </span>
          <span className="sr-only">
            {t("peopleWantThis", { count: post.voteCount })}
          </span>
        </>
      }
    />
  );

  // The post's, its comments' and similar posts' words: people's, never translated, so in the default language under another's
  // address (teamLanguage); not the portal's own text around them.
  const lang = await teamLanguage();
  // Its board's name in the page's language where it's translated, with its `lang` (docs/plan.md L14).
  const { board } = post;
  return (
    <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start lg:gap-x-16">
      <article className="flex min-w-0 flex-col gap-3.5 lg:col-start-1">
        <PortalPageHeader
          title={<span lang={lang}>{post.title}</span>}
          back={
            // A public post on a Team only board: back to the portal's feedback (its home, when it has no board of its own),
            // not to a board only the team may open.
            onTeamBoard ? (
              teamBoard?.firstBoard ? (
                <BackLink href={at("/feedback")}>
                  {MESSAGES[language].header.feedback}
                </BackLink>
              ) : (
                <BackLink href={at("/")}>
                  {t("home")}
                </BackLink>
              )
            ) : (
              <BackLink href={at(boardPath(post.board))}>
                <span lang={board.lang}>{board.name}</span>
              </BackLink>
            )
          }
        />
        {/* Who asked, then where it stands. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          <PortalAvatar person={post.author} className="size-6 text-xs" />
          <span className="text-foreground">{post.author.name}</span>
          <span aria-hidden>·</span>
          <time dateTime={post.createdAt.toISOString()}>
            {timeAgo(post.createdAt, undefined, language)}
          </time>
        </div>
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 text-sm">
          <StatusPill status={post.status} />
          {eta && (
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <CalendarIcon aria-hidden className="size-4" />
              {t("expectedIn", { month: formatMonth(eta, language) })}
            </span>
          )}
          {post.sample && <SampleBadge />}
          <VisibilityBadge visibility={post.visibility} />
        </div>
        {!isEmptyDoc(displayDoc(post)) && (
          <RichText
            lang={lang}
            doc={displayDoc(post)}
            mediaUrls={media?.post ?? null}
            // The reading style, as a help article's (docs/design.md, Type scale).
            className="rich-text article-text mt-2.5 gap-4 break-words text-reading"
          />
        )}
      </article>

      {/* Beside the post on wide screens, a plain column (no card): Upvote (the page's one primary until voted), Subscribe,
          the voters, its details, its link and the way to a new idea. On phones and tablets the actions in one row under the
          post, the voters under them (the details and the way to a new idea aren't). */}
      <aside
        aria-label={t("aboutIdea")}
        className="flex flex-wrap items-center gap-x-2 gap-y-4 text-sm lg:sticky lg:top-[calc(var(--portal-header-height,4rem)+1.5rem)] lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-[2.375rem] lg:flex-col lg:flex-nowrap lg:items-stretch lg:gap-5 max-lg:[&>:first-child]:grow lg:[&>a]:w-full lg:[&>button]:w-full"
      >
        <VoteButton shape="upvote" project={projectSlug} number={post.number} count={post.voteCount} voted={standing.voted} disabled={!voter && !guests} signedOut={!you} guest={asGuest} />
        {subscribe}
        {voterFaces && (
          <div className="flex flex-col gap-2 max-lg:order-last max-lg:basis-full">
            {/* Beside the rail's other parts: named. */}
            <span aria-hidden className="text-[0.8125rem] text-muted-foreground max-lg:hidden">
              {t("voters")}
            </span>
            {voterFaces}
          </div>
        )}
        <dl className="flex flex-col border-t pt-2 max-lg:hidden [&>div]:flex [&>div]:items-center [&>div]:justify-between [&>div]:gap-4 [&>div]:py-2 [&_dt]:flex [&_dt]:items-center [&_dt]:gap-2 [&_dt]:text-muted-foreground [&_dt_svg]:size-4 [&_dd]:font-medium">
          {/* A Team only board isn't named to readers (as the way back above doesn't). */}
          {!onTeamBoard && (
            <div>
              <dt>
                <LayoutListIcon aria-hidden />
                {t("board")}
              </dt>
              <dd lang={board.lang} className="min-w-0 truncate">
                {board.name}
              </dd>
            </div>
          )}
          <div>
            <dt>
              <CircleDotIcon aria-hidden />
              {t("statusLabel")}
            </dt>
            <dd>
              <StatusLabel status={post.status} className="text-sm [&>svg]:hidden" />
            </dd>
          </div>
          {eta && (
            <div>
              <dt>
                <CalendarIcon aria-hidden />
                {t("expected")}
              </dt>
              <dd>{formatMonth(eta, language)}</dd>
            </div>
          )}
          <div>
            <dt>
              <ClockIcon aria-hidden />
              {t("posted")}
            </dt>
            <dd>{formatDate(post.createdAt, language)}</dd>
          </div>
        </dl>
        {shippedIn && (
          <p className="text-muted-foreground max-lg:order-last max-lg:basis-full">
            {t.rich("shippedIn", {
              title: shippedIn.title,
              // The entry's title is the team's words.
              entry: (chunks) => (
                <Link href={at(`/changelog/${shippedIn.slug}`)} lang={lang} className="font-medium text-foreground hover:underline">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        )}
        <div className="flex items-center gap-2">
          <CopyLinkButton url={address} />
          <ShareButton url={address} title={post.title} />
        </div>
        {!onTeamBoard && (
          <p className="text-muted-foreground max-lg:hidden">
            {t.rich("anotherIdea", {
              link: (chunks) => (
                <Link href={`${at(boardPath(post.board))}?new`} className="font-medium text-foreground underline decoration-primary/55 decoration-[1.5px] underline-offset-[3px] hover:decoration-primary">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        )}
      </aside>

      <div className="flex min-w-0 flex-col gap-10 lg:col-start-1">
        <section className="flex flex-col pt-6" aria-label={t("commentsLabel")}>
          <div className="flex items-center justify-between gap-3 pb-1.5">
            <h2 className="font-sans text-lg font-semibold">
              {t("comments", { count: comments.length })}
            </h2>
            {comments.length > 1 && <CommentSortMenu sort={sort} />}
          </div>
          {/* The box under the count, before the thread; signed out, one bar to sign in instead (commenting and voting both
              need it): a fill, not a card. */}
          {you ? (
            <div className="flex gap-3 border-b py-5">
              <PortalAvatar person={you} className="size-8 text-[0.8125rem]" />
              <div className="min-w-0 flex-1">
                <CommentForm postId={post.id} post={{ project: projectSlug, number: post.number }} signedIn uploads={uploads} />
              </div>
            </div>
          ) : asGuest ? (
            <div className="border-b py-5">
              <CommentForm postId={post.id} post={{ project: projectSlug, number: post.number }} signedIn uploads={uploads} guest={asGuest} />
            </div>
          ) : (
            <div className="my-4 flex flex-col gap-4 rounded-xl bg-muted p-5 sm:flex-row sm:items-center sm:gap-4 sm:py-4">
              <span aria-hidden className="hidden size-10 shrink-0 place-items-center rounded-lg bg-card text-muted-foreground sm:grid">
                <MessageCircleIcon className="size-[1.125rem]" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <h2 className="font-sans text-base font-semibold">{t("joinConversation")}</h2>
                <p className="text-[0.9375rem] text-muted-foreground">{t("signInToComment")}</p>
              </div>
              {/* A secondary: Upvote is the page's primary. On the fill, the card's white. */}
              <SignInLink className={buttonVariants({ variant: "outline", size: "lg", className: "font-semibold portal:bg-card portal:hover:bg-card/70" })}>
                {MESSAGES[language].header.signIn}
              </SignInLink>
            </div>
          )}
          <div className="pt-3">
            <CommentList
              lang={lang}
              portal
              sort={sort}
              ability={{ can: voter ? "act" : you ? "none" : "signIn", postId: post.id, project: projectSlug, number: post.number, portal: true, uploads }}
              comments={comments}
              events={events}
              language={language}
              mediaUrls={media?.comments ?? null}
            />
          </div>
        </section>

        {/* Rows on the paper, as every list on the portal. */}
        {similar.length > 0 && (
          <section aria-labelledby="similar-ideas" className="flex flex-col gap-2">
            <h2 id="similar-ideas" className="font-sans text-lg font-semibold">
              {t("similarIdeas")}
            </h2>
            <ItemList>
              {similar.map((like) => (
                <ItemRow
                  key={like.number}
                  title={
                    <Link lang={lang} href={at(postPath({ ...like, board: { slug: like.boardSlug } }))} className="hover:underline">
                      {like.title}
                    </Link>
                  }
                  badges={
                    <>
                      <VisibilityBadge visibility={like.visibility} />
                      <StatusLabel status={like.status} />
                    </>
                  }
                  meta={t("votes", { count: like.voteCount })}
                />
              ))}
            </ItemList>
          </section>
        )}
      </div>
    </div>
  );
}
