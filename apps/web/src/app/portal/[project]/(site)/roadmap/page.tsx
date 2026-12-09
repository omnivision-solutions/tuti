import type { PostStatus } from "@tuti/db";
import { MESSAGES } from "@tuti/shared/messages";
import { ArrowRightIcon, CalendarIcon, CheckIcon, LayoutListIcon, MessageSquareIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { PortalAvatar } from "@/components/portal-avatar";
import { etaOnPortal, formatMonth } from "@/lib/format";

import { STATUS_ICONS, STATUS_TEXT } from "@/components/post-status-badge";
import { SignInLink } from "@/components/sign-in-link";
import { FilterPills } from "@/components/filter-pills";
import { NewPostMenu } from "@/components/new-post-menu";
import { PortalPageHeader } from "@/components/portal-page-header";
import { RoadmapColumnLink, RoadmapStickyHeight } from "@/components/roadmap-sticky";
import { VoteButton, VoteCount } from "@/components/vote-button";
import { boardPath, changelogPath, postPath } from "@/lib/post-urls";
import { ROADMAP } from "@/server/operations/read";
import { pageTranslator, portalLinks, teamLanguage } from "@/lib/portal-request";
import { shellPageMetadata } from "@/lib/portal-shell-metadata";
import { serverCaller } from "@/server/trpc/server";
import { VisibilityBadge } from "@/components/visibility-badge";
import { cn } from "@/lib/utils";

/** One address for search engines, whichever board it shows (`?board=`). */
export async function generateMetadata(): Promise<Metadata> {
  const { t, language } = await pageTranslator("roadmap");
  return shellPageMetadata({ title: MESSAGES[language].header.roadmap, description: t("description"), path: "/roadmap" });
}

/** What's planned, being built and done, from the posts' statuses; a board at a time (`?board=`), voted on from the cards. */
export default async function RoadmapPage(props: PageProps<"/portal/[project]/roadmap">) {
  const at = await portalLinks();
  // Posts' titles and text: people's words, in the default language under another's address (teamLanguage).
  const lang = await teamLanguage();
  const { project: slug } = await props.params;
  const searchParams = await props.searchParams;
  // The portal's words in the page's language: the roadmap's own, and the feedback ones its cards share.
  const [{ t, language }, { t: f }] = await Promise.all([pageTranslator("roadmap"), pageTranslator("feedback")]);
  // What each column means, under its name.
  const meaning = (status: PostStatus) => t(`meaning.${status as "PLANNED" | "IN_PROGRESS" | "COMPLETED"}`);
  // The posts they may see, on the boards they may (post-visibility.ts), as the reader sees them (roadmap.portal).
  const asked = typeof searchParams.board === "string" ? searchParams.board.slice(0, 200) : undefined;
  const read = await (await serverCaller()).roadmap.portal({ project: slug, board: asked });
  const project = { boards: read.boards };
  const boardsBySlug = new Map(project.boards.map((b) => [b.slug, b]));
  const { voter, columns, guests } = read;
  // Signed out where the project takes guests: votes as one, asked their name and email the first time.
  const asGuest = guests ? (read.guest ? "known" : "ask") : undefined;
  const counts = new Map(Object.entries(read.counts.boards));
  const voted = new Set(read.voted);
  const entries = new Map(Object.entries(read.shipped));
  const { board } = read;
  // On phones one column at a time (`?column=`, Planned first), picked from tabs over it; wider, all three.
  const column = ROADMAP.find((c) => c.key === searchParams.column)?.key ?? "planned";
  const columnHref = (key: string) => {
    const params = new URLSearchParams({ ...(board && { board: board.slug }), ...(key !== "planned" && { column: key }) });
    return params.size > 0 ? `${at("/roadmap")}?${params}` : at("/roadmap");
  };
  // New post: on the board shown, or a pick of every board (one board: its own).
  const postBoards = (board ? [board] : project.boards).map((b) => ({ name: b.name, lang: b.lang, postButton: b.postButton, href: `${at(boardPath(b))}?new` }));
  // A board's chip keeps the column open on phones (`?column=`).
  const boardHref = (slug?: string) => {
    const params = new URLSearchParams({ ...(slug && { board: slug }), ...(column !== "planned" && { column }) });
    return params.size > 0 ? `${at("/roadmap")}?${params}` : at("/roadmap");
  };
  const now = new Date();

  return (
    <div className="flex flex-col gap-6 sm:gap-8">
      <PortalPageHeader
        title={MESSAGES[language].header.roadmap}
        description={
          <>
            {t("description")}
            {/* Said on the cards' vote buttons too. */}
            {!voter && !guests && (
              <>
                {" "}
                {t.rich("signInToVote", { link: (chunks) => <SignInLink className="font-medium text-primary underline underline-offset-[3px]">{chunks}</SignInLink> })}
              </>
            )}
          </>
        }
        pills={
          // The boards, one at a time or all, with their ideas' counts.
          project.boards.length > 1 && (
            <FilterPills
              label={f("board")}
              current={boardHref(board?.slug)}
              items={[
                { title: f("allBoards"), href: boardHref(), count: read.counts.all.toLocaleString(language) },
                ...project.boards.map((b) => ({ title: <span lang={b.lang}>{b.name}</span>, href: boardHref(b.slug), count: (counts.get(b.slug) ?? 0).toLocaleString(language) })),
              ]}
            />
          )
        }
        actions={<NewPostMenu boards={postBoards} newPost={f("newPost")} />}
        phoneActions={<NewPostMenu boards={postBoards} newPost={f("newPost")} round />}
      />
      {/* Below tablet width, a column at a time, picked from a segmented control that sticks under the header, on the
          paper, so it's always clear which column the cards are in. */}
      <div data-roadmap-switcher data-roadmap-sticky className="sticky top-[var(--portal-header-height,0px)] z-10 -my-2 bg-background py-2 md:hidden">
        <nav aria-label={t("columns")} className="flex rounded-xl bg-muted p-1">
          {ROADMAP.map(({ status, key }, i) => {
            const active = key === column;
            return (
              <RoadmapColumnLink
                key={key}
                href={columnHref(key)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-semibold whitespace-nowrap",
                  active ? "bg-card text-foreground shadow-card ring-1 ring-card-edge" : "text-muted-foreground",
                )}
              >
                <span className="truncate">{f(`status.${status}`)}</span>{" "}
                <span className="text-xs font-semibold text-muted-foreground tabular-nums">{columns[i]!.length.toLocaleString(language)}</span>
              </RoadmapColumnLink>
            );
          })}
        </nav>
      </div>
      {/* Three columns, each headed by its status's icon; a card per idea. */}
      <RoadmapStickyHeight />
      <div data-roadmap-columns className="grid gap-x-6 gap-y-10 md:grid-cols-3">
        {ROADMAP.map(({ status, key }, i) => {
          const posts = columns[i]!;
          const Icon = STATUS_ICONS[status];
          return (
            <section
              key={status}
              aria-label={f(`status.${status}`)}
              aria-describedby={`roadmap-${status}-meaning`}
              className={cn("flex min-w-0 flex-col gap-3", key !== column && "max-md:hidden")}
            >
              {/* Wider, each heading sticks under the header while its column's cards pass under it (the columns are
                  one row, as tall as the tallest, so all three stay up till the board ends), on the paper. */}
              <div data-roadmap-sticky className="flex flex-col gap-1 md:sticky md:top-[var(--portal-header-height,0px)] md:z-10 md:-mx-2 md:-mt-3 md:-mb-2 md:bg-background md:px-2 md:pt-3 md:pb-3">
                {/* Below tablet width the control over the column names it. */}
                <h2 className="flex items-center gap-2.5 font-heading text-[1.1875rem] font-[650] tracking-[-0.01em] max-md:sr-only">
                  <Icon aria-hidden data-status-icon className={cn("size-5 shrink-0", STATUS_TEXT[status])} />
                  {f(`status.${status}`)}
                  <span className="font-sans text-base font-medium text-muted-foreground tabular-nums">{posts.length.toLocaleString(language)}</span>
                </h2>
                <p id={`roadmap-${status}-meaning`} className="text-[0.9375rem] text-muted-foreground max-md:hidden">
                  {meaning(status)}
                </p>
              </div>
              {posts.length === 0 ? (
                <p className="rounded-xl bg-muted px-3 py-8 text-center text-sm text-muted-foreground">{t("nothingHere")}</p>
              ) : (
                <ul className="flex flex-col gap-2.5">
                  {posts.map((post) => {
                    const entry = entries.get(String(post.number));
                    const eta = post.eta && etaOnPortal(post.eta, post.status, now) ? post.eta : null;
                    return (
                      <li key={post.number} className="flex flex-col rounded-xl bg-card p-4 shadow-card ring-1 ring-card-edge sm:px-5">
                        <p className="flex flex-wrap items-center gap-1.5 text-[0.8125rem] font-medium text-muted-foreground">
                          {/* A board they can't open (Team only) goes unnamed, as on the post's page. */}
                          {boardsBySlug.has(post.board.slug) && (
                            <>
                              <LayoutListIcon aria-hidden className="size-3.5" />
                              <span lang={boardsBySlug.get(post.board.slug)!.lang}>{boardsBySlug.get(post.board.slug)!.name}</span>{" "}
                            </>
                          )}
                          <VisibilityBadge visibility={post.visibility} />
                        </p>
                        <Link lang={lang} href={at(postPath(post))} className="mt-1.5 text-base leading-snug font-[650] tracking-[-0.01em] break-words hover:underline">
                          {post.title}
                        </Link>
                        {post.body && <p lang={lang} className="mt-1 line-clamp-2 text-[0.9375rem] leading-relaxed text-muted-foreground">{post.body}</p>}
                        {eta && (
                          <p className="mt-2 flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
                            <CalendarIcon aria-hidden className="size-3.5" />
                            {f("expectedIn", { month: formatMonth(eta, language) })}
                          </p>
                        )}
                        <div className="mt-3 flex items-center gap-2.5 text-sm text-muted-foreground">
                          <PortalAvatar person={post.author} className="size-6 text-xs" />
                          <span className="min-w-0 flex-1 truncate font-medium text-foreground/80">{post.author.name}</span>
                          {post.commentCount > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <MessageSquareIcon aria-hidden className="size-3.5" />
                              <span aria-hidden>{post.commentCount.toLocaleString(language)}</span>
                              <span className="sr-only">{f("comments", { count: post.commentCount })}</span>
                            </span>
                          )}
                          {status === "COMPLETED" ? (
                            <VoteCount count={post.voteCount} shape="chip" />
                          ) : (
                            <VoteButton shape="chip" project={slug} number={post.number} count={post.voteCount} voted={voted.has(post.number)} disabled={!voter && !guests} signedOut={!read.signedIn} guest={asGuest} />
                          )}
                        </div>
                        {entry && (
                          <Link
                            href={at(changelogPath(entry))}
                            aria-label={t("inChangelogLabel", { title: entry.title })}
                            className="mt-3 inline-flex items-center gap-1.5 self-start text-sm font-semibold text-primary hover:underline"
                          >
                            <CheckIcon aria-hidden className="size-3.5" />
                            {t("inChangelog")}
                            <ArrowRightIcon aria-hidden className="size-3.5" />
                          </Link>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
