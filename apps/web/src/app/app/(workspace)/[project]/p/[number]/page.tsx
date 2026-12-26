import type { Metadata } from "next";
import { mediaStorage } from "@tuti/shared/storage";
import { CalendarIcon, CircleDotIcon, EyeIcon, LayoutListIcon, TagIcon, UserRoundIcon } from "lucide-react";
import Link from "@/components/link";
import { cache } from "react";
import { notFound } from "next/navigation";

import { CommentForm } from "@/components/comment-form";
import { CommentList } from "@/components/comments";
import { CommentSortMenu } from "@/components/comment-actions";
import { commentSort } from "@/lib/comment-threads";
import { DuplicateSuggestions } from "@/components/duplicate-suggestions";
import { MovePostSelect } from "@/components/move-post-select";
import { PhoneFold, PostEtaSelect, PostOwnerSelect, PostVisibilitySelect } from "@/components/post-planning";
import { VisibilityBadge } from "@/components/visibility-badge";
import { feedbackMenu } from "@/components/feedback-menu";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { PostActions } from "@/components/post-actions";
import { PostLinks } from "@/components/post-links";
import { Property, PropertyRow, PostCompanies, PostConversations, QUIET_TRIGGER, PostShipped, PostsLike, PostVoters } from "@/components/post-sidebar";
import { PostSteps } from "@/components/post-steps";
import { PostTags } from "@/components/post-tags";
import { PostStatusSelect } from "@/components/post-status-select";
import { PostStatusBadge } from "@/components/post-status-badge";
import { InOrderProvider } from "@/components/trpc";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { SampleBadge } from "@/components/sample-badge";
import { formatMonth, timeAgo } from "@/lib/format";
import { storedPropertyFormats } from "@/lib/property-formats";
import { type Doc, isEmptyDoc } from "@tuti/content";
import type { MediaUrls } from "@tuti/content/media";
import { RichText } from "@tuti/content/react";
import { serverCaller } from "@/server/trpc/server";
import { pageTitle } from "@/lib/page-title";

/** The tab: the post's title. */
export async function generateMetadata(props: PageProps<"/app/[project]/p/[number]">): Promise<Metadata> {
  const { project: slug, number: param } = await props.params;
  const number = Number(param);
  if (!Number.isInteger(number) || number < 1 || number > 2_147_483_647) {
    return { title: "Feedback" };
  }
  // The page's own read (team only: others get a 404, as the page does), shared with the page for this request.
  const { post } = await teamPost(slug, number);
  return { title: pageTitle(post.title) };
}

/** posts.team once per request, for the tab title and the page. */
const teamPost = cache(async (project: string, number: number) => (await serverCaller()).posts.team({ project, number }));

/** The team's view of a post: reply as the team, change status, move board, merge duplicates. */
export default async function TeamPostPage(props: PageProps<"/app/[project]/p/[number]">) {
  const { project: slug, number: param } = await props.params;
  const number = Number(param);
  if (!Number.isInteger(number) || number < 1 || number > 2_147_483_647) {
    notFound();
  }
  // The team's (others get a 404), with Feedback's menu beside it only where it leaves the post's pane room for its two
  // columns (48rem of it, with its padding).
  const [page, menu] = await Promise.all([
    teamPost(slug, number),
    feedbackMenu({ project: { slug }, className: "@max-[76rem]/app:hidden!" }),
  ]);
  const { post, boards, team, voters, shipped, like, neighbours, emails, toEmail, candidates, suggestions, askingProperty } = page;
  const formats = storedPropertyFormats(page.propertyFormats);
  const total = page.total ?? undefined;
  const doc = post.doc as Doc;
  const sort = commentSort((await props.searchParams).sort);
  const uploads = mediaStorage() ? { projectSlug: slug, mediaUrls: {} } : undefined;

  return (
    // One queue for the page's saves (useInOrder): its status, board, visibility, owner, ETA, links and merges land in the
    // order made.
    <InOrderProvider>
    <PaneLayout>
      {menu}
      <Pane aria-label="Post">
        <PaneHeader
          back={{ href: `/app/${slug}/feedback?status=all`, label: "All posts" }}
          title={post.title}
          // The newer and older post, then the portal and Merge in words (under "More actions" in a narrow pane).
          actions={
            <>
              <PostSteps projectSlug={slug} {...neighbours} />
              <PostActions
                portal={page.portal}
                merge={
                  post.duplicateOf
                    ? undefined
                    : {
                        projectSlug: slug,
                        post: { id: post.id, number: post.number, title: post.title, visibility: post.seen, authorId: post.authorId },
                        candidates,
                      }
                }
              />
            </>
          }
        />
        <PaneBody className="@container/post p-4 @min-[48rem]/app:px-8 @min-[48rem]/app:py-7">
      {/* The post (its title, then it) beside its properties, both from the top. In a narrow pane one column: the
          title, the properties, the post, the rest of the sidebar (each placed by its order, the columns' boxes dropped),
          never wider than the pane: a line that doesn't wrap (the properties' summary) is cut, not widening it. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 @min-[48rem]/post:grid-cols-[minmax(0,48rem)_18rem] @min-[48rem]/post:grid-rows-[auto_1fr] @min-[48rem]/post:items-start @min-[48rem]/post:justify-center @min-[48rem]/post:gap-10">
        <div data-slot="post-header" className="flex min-w-0 flex-col gap-4 @min-[48rem]/post:col-start-1 @min-[48rem]/post:row-start-1">
          <div className="flex min-w-0 flex-col gap-1.5">
            {/* The title large, over the post: the pane header's heading says it to screen readers. */}
            <p aria-hidden className="font-heading text-2xl font-semibold tracking-[-0.02em] text-balance break-words @min-[48rem]/app:text-[1.75rem]">
              {post.title}
            </p>
            <p className="text-sm text-muted-foreground">
              {/* Its status is in its properties, beside it. */}
              {post.sample && <SampleBadge />} <VisibilityBadge visibility={post.seen} /> #{post.number} · {post.author.name} · {timeAgo(post.createdAt)}
              {/* A merged post's votes moved with it. */}
              {!post.duplicateOf && (
                <>
                  {" · "}
                  <span className="font-medium text-foreground tabular-nums">
                    ▲ {post.voteCount} {post.voteCount === 1 ? "vote" : "votes"}
                  </span>
                </>
              )}
            </p>
          </div>

          {post.duplicateOf ? (
            <Alert>
              <AlertTitle>
                Merged into{" "}
                <Link href={`/app/${slug}/p/${post.duplicateOf.number}`} className="underline underline-offset-4">
                  #{post.duplicateOf.number} {post.duplicateOf.title}
                </Link>
              </AlertTitle>
              <AlertDescription>Its votes and comments moved there, and its link points there.</AlertDescription>
            </Alert>
          ) : null}
        </div>
        {/* In the page's order on phones (the header, the properties, the post), so the keyboard and screen readers
            meet them in the order they're seen; beside the post from laptop width up, from the top. */}
        {/* Its properties, beside it (after it, narrower than a laptop): held in view as the page scrolls, scrolling on their own when taller than the screen. */}
        {!post.duplicateOf && (
          // Beside the post, held in view as it scrolls. On phones its parts go apart: the properties above the post
          // (what triage changes, in reach), the rest (voters, what shipped it, …) after its comments.
          <aside
            aria-label="Properties"
            className="text-sm @min-[48rem]/post:sticky @min-[48rem]/post:top-0 @min-[48rem]/post:col-start-2 @min-[48rem]/post:row-span-2 @min-[48rem]/post:row-start-1 @min-[48rem]/post:flex @min-[48rem]/post:flex-col @min-[48rem]/post:gap-6 @min-[48rem]/post:max-h-[calc(100dvh-9rem-var(--app-top))] @min-[48rem]/post:overflow-y-auto @min-[48rem]/post:border-l @min-[48rem]/post:pl-6"
          >
            {/* A card on phones, folded to a line (status, owner, ETA); beside the post, open rows (they name themselves). */}
            <div className="flex flex-col rounded-xl bg-card px-4 py-3 shadow-xs ring-1 ring-border @min-[48rem]/post:rounded-none @min-[48rem]/post:bg-transparent @min-[48rem]/post:p-0 @min-[48rem]/post:shadow-none @min-[48rem]/post:ring-0">
              <PhoneFold
                summary={
                  <>
                    <span className="sr-only">Properties: </span>
                    <PostStatusBadge status={post.status} />
                    <span className="min-w-0 truncate text-muted-foreground">
                      {post.ownerId ? team.find((m) => m.userId === post.ownerId)?.name : "No owner"}
                      {post.eta && ` · ${formatMonth(post.eta)}`}
                    </span>
                  </>
                }
              >
              <PropertyRow icon={CircleDotIcon} label="Status">
                <PostStatusSelect
                  projectSlug={slug}
                  number={post.number}
                  title={post.title}
                  status={post.status}
                  emails={emails}
                  className={QUIET_TRIGGER}
                />
              </PropertyRow>
              <PropertyRow icon={LayoutListIcon} label="Board">
                <MovePostSelect projectSlug={slug} number={post.number} boardSlug={post.board.slug} boards={boards} className={cn(QUIET_TRIGGER, "max-w-none")} />
              </PropertyRow>
              <PropertyRow icon={EyeIcon} label="Visibility">
                <PostVisibilitySelect projectSlug={slug} number={post.number} visibility={post.visibility} boardOff={post.board.off} className={QUIET_TRIGGER} quietHint />
              </PropertyRow>
              <PropertyRow icon={UserRoundIcon} label="Owner">
                <PostOwnerSelect projectSlug={slug} number={post.number} ownerId={post.ownerId} team={team.map((m) => ({ id: m.userId, name: m.name, email: m.email }))} className={QUIET_TRIGGER} />
              </PropertyRow>
              <PropertyRow icon={CalendarIcon} label="ETA">
                <PostEtaSelect projectSlug={slug} number={post.number} eta={post.eta?.toISOString().slice(0, 7) ?? null} status={post.status} className={QUIET_TRIGGER} />
              </PropertyRow>
              <PropertyRow icon={TagIcon} label="Tags">
                <PostTags projectSlug={slug} number={post.number} tags={post.tags} all={page.tags} />
              </PropertyRow>
              </PhoneFold>
            </div>
            <div className="flex flex-col gap-6 empty:hidden @max-[48rem]/post:hidden @min-[48rem]/post:border-t @min-[48rem]/post:pt-5">
            <PostVoters voters={voters} voteCount={post.voteCount} property={askingProperty} formats={formats} total={total} />
            <PostCompanies projectSlug={slug} companies={page.companies} property={askingProperty} formats={formats} />
            <PostConversations
              projectSlug={slug}
              count={post.conversationCount}
              conversations={post.conversations}
            />
            {post.duplicates.length > 0 && (
              <Property label="Merged into it">
                <ul aria-label="Merged posts" className="flex flex-col gap-1">
                  {post.duplicates.map((duplicate) => (
                    <li key={duplicate.number}>
                      <Link href={`/app/${slug}/p/${duplicate.number}`} className="break-words hover:underline">
                        #{duplicate.number} {duplicate.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              </Property>
            )}
            {/* The pull request that shipped it is in its links already (a chip over the comments) when it's linked. */}
            <PostShipped projectSlug={slug} {...shipped} change={shipped.change && !post.links.some((link) => link.codeChangeId === shipped.change!.id) ? shipped.change : null} />
            <PostsLike projectSlug={slug} posts={like} />
            </div>
          </aside>
        )}
          <div className="flex min-w-0 flex-col gap-6 @min-[48rem]/post:col-start-1 @min-[48rem]/post:row-start-2">
          {!isEmptyDoc(doc) && <RichText doc={doc} mediaUrls={page.media.post as MediaUrls | null} className="rich-text compact-text max-w-[65ch] break-words" />}

          {!post.duplicateOf && post.links.length > 0 && <PostLinks projectSlug={slug} number={post.number} links={post.links} />}

          {suggestions.length > 0 && (
            <DuplicateSuggestions
              projectSlug={slug}
              postId={post.id}
              suggestions={suggestions}
            />
          )}

          {/* A merged post's comments and notes moved with it; its status history stays. */}
          {(!post.duplicateOf || post.events.length > 0) && (
            <section className="flex flex-col gap-4" aria-label={post.duplicateOf ? "Status history" : "Comments"}>
              {/* Nothing over the reply box while there's nothing to count. */}
              {!post.duplicateOf && post.comments.length + post.notes.length > 0 && (
                <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">
                  {post.comments.length > 0 && `${post.comments.length} ${post.comments.length === 1 ? "comment" : "comments"}`}
                  {post.notes.length > 0 && (
                    <span className="font-normal text-muted-foreground">
                      {post.comments.length > 0 && " · "}
                      {post.notes.length} internal {post.notes.length === 1 ? "note" : "notes"}
                    </span>
                  )}
                </h2>
                {post.comments.length + post.notes.length > 1 && <CommentSortMenu sort={sort} />}
                </div>
              )}
              {/* Nothing yet (no comments, notes or status changes): the reply box alone, not the list's "No comments yet." */}
              {post.comments.length + post.notes.length + post.events.length > 0 && <CommentList
                sort={sort}
                ability={post.duplicateOf ? undefined : { can: "act", postId: post.id, project: slug, number: post.number, uploads }}
                pins={post.duplicateOf ? undefined : { project: slug, number: post.number }}
                comments={[...post.comments, ...post.notes.map((note) => ({ ...note, internal: true }))].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())}
                teamUserIds={new Set(team.map((m) => m.userId))}
                events={post.events}
                mediaUrls={page.media.comments as MediaUrls | null}
              />}
              {!post.duplicateOf && <CommentForm
                  postId={post.id}
                  post={{ project: slug, number: post.number }}
                  placeholder="Reply as the team…"
                  notes
                  voters={toEmail}
                  uploads={uploads}
                />}
            </section>
          )}
          </div>
          {/* On phones the rest of the sidebar (voters, what shipped it, …) after the post, here in the page's order
              too (beside it, from laptop width up, it's the aside's). */}
          {!post.duplicateOf && (
            <div className="flex flex-col gap-6 text-sm empty:hidden @min-[48rem]/post:hidden">
              <PostVoters voters={voters} voteCount={post.voteCount} property={askingProperty} formats={formats} total={total} />
              <PostCompanies projectSlug={slug} companies={page.companies} property={askingProperty} formats={formats} />
              <PostConversations
                projectSlug={slug}
                count={post.conversationCount}
                conversations={post.conversations}
              />
              {post.duplicates.length > 0 && (
                <Property label="Merged into it">
                  <ul aria-label="Merged posts" className="flex flex-col gap-1">
                    {post.duplicates.map((duplicate) => (
                      <li key={duplicate.number}>
                        <Link href={`/app/${slug}/p/${duplicate.number}`} className="break-words hover:underline">
                          #{duplicate.number} {duplicate.title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </Property>
              )}
              {/* The pull request that shipped it is in its links already (a chip over the comments) when it's linked. */}
              <PostShipped projectSlug={slug} {...shipped} change={shipped.change && !post.links.some((link) => link.codeChangeId === shipped.change!.id) ? shipped.change : null} />
              <PostsLike projectSlug={slug} posts={like} />
            </div>
          )}
      </div>
        </PaneBody>
      </Pane>
    </PaneLayout>
    </InOrderProvider>
  );
}
