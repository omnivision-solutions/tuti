import type { Metadata } from "next";
import { createHash } from "node:crypto";

import { cn } from "cn";
import { ExternalLinkIcon } from "lucide-react";
import { notFound } from "next/navigation";

import { ChangelogEntryActions, ChangelogForm, ChangelogSaving, ChangelogTestEmail } from "@/components/changelog";
import { ChangelogLanguageList, ChangelogLanguagePill, ChangelogEntryVersionEditor, ChangelogVersionSave } from "@/components/changelog-languages";
import { versionFormKey, versionTextKey } from "@/lib/changelog-versions";
import { ChangelogComment } from "@/components/changelog-comment";
import { CommentList } from "@/components/comments";
import { PageActions } from "@/components/page-actions";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Pane, PaneBody, PaneHeader, PaneLayout } from "@/components/pane";
import { SampleBadge } from "@/components/sample-badge";
import { COMMENTS_HEADING } from "@/lib/comment-threads";
import { formatDate } from "@/lib/format";
import { pageTitle } from "@/lib/page-title";
import { LeftoverScreenshots } from "@/components/screenshot-lines";
import { serverCaller } from "@/server/trpc/server";

/** The entry's number from the address, or none (a 404). */
const numberOf = (param: string) => {
  const number = Number(param);
  return Number.isInteger(number) && number > 0 ? number : null;
};

/** The tab: the entry's title. */
export async function generateMetadata(props: PageProps<"/app/[project]/changelog/[number]">): Promise<Metadata> {
  const { project: slug, number: param } = await props.params;
  const number = numberOf(param);
  const entry = number && (await (await serverCaller()).changelog.get({ project: slug, number }));
  return { title: entry && entry.title ? `${pageTitle(entry.title)} · Changelog` : "Changelog" };
}

export default async function ChangelogEntryPage(props: PageProps<"/app/[project]/changelog/[number]">) {
  const { project: slug, number: param } = await props.params;
  const number = numberOf(param);
  if (!number) {
    notFound();
  }
  const { language } = await props.searchParams;
  const caller = await serverCaller();
  // The team's (others get a 404). A read: screenshots a run left out are placed by the editor's screenshot lines as it opens.
  const {
    entry,
    listed,
    posts,
    completing,
    emails,
    paused,
    left,
    sent,
    emailedFrom,
    subscribers,
    unwritten,
    cover,
    wideCoverUrl,
    importedOn,
    comments,
    teamUserIds,
    commentMedia,
    imageGenerator,
    pullRequests,
    readerUrl,
    languages,
    version,
    versionMedia,
    privatePortal,
    told,
    emailPaused,
    emailMissing,
    groupsUpgrade,
    groups,
    media,
    screenshots,
    canTakeScreenshots,
    markers,
    canDraftWithAi,
    canAskAi,
    covers,
    me,
    commentUploads,
  } = await caller.changelog.editor({
    project: slug,
    number,
    // One the read takes (a language's code); anything else opens the default language, as an unknown one does.
    language: typeof language === "string" && language.length <= 20 ? language : undefined,
  });
  const commentDocs = new Map(comments.map((comment) => [comment.id, comment.doc]));

  return (
    // Save in the pane's header submits the form below, and says when it's saving. On phones the title shows once, the
    // form's (the heading stays for screen readers), and Save and Publish stay at the bottom of the screen.
    <ChangelogSaving emailByDefault={!importedOn}>
      <PaneLayout>
        <Pane aria-label="Changelog entry">
          <PaneHeader
            back={{ href: `/app/${slug}/changelog`, label: "All entries" }}
            titleInForm
            title={entry.title}
            filters={languages && <ChangelogLanguagePill languages={languages} current={version?.code ?? languages[0]!.code} />}
            actions={
              version ? (
                <PageActions pinned>
                  <ChangelogVersionSave />
                </PageActions>
              ) : (
              <PageActions
                pinned
                more={
                  <>
                  {/* Where readers see it, as a post's page has it: once it's published. */}
                  {readerUrl && (
                    <a href={readerUrl} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: "ghost" }), "h-auto justify-start gap-1.5 rounded-md px-1.5 py-1 font-normal")}>
                      <ExternalLinkIcon />
                      View on portal
                    </a>
                  )}
                  {/* Sample entries are never emailed (changelog.publish): nothing to test. */}
                  {!entry.sample && <ChangelogTestEmail projectSlug={slug} number={entry.number} />}
                  <ChangelogEntryActions
                    projectSlug={slug}
                    number={entry.number}
                    title={entry.title}
                    published={entry.publishedAt !== null}
                    postCount={completing}
                    emails={emails}
                    sample={entry.sample}
                    canDraftWithAi={canDraftWithAi}
                    aiPaused={paused}
                    part="delete"
                  />
                  </>
                }
              >
                <ChangelogEntryActions
                  projectSlug={slug}
                  number={entry.number}
                  title={entry.title}
                  published={entry.publishedAt !== null}
                  postCount={completing}
                  // Nobody's emailed until the project can (emailMissing): Publish doesn't count them.
                  subscribers={emailMissing ? 0 : (subscribers ?? 0)}
                  emailedSubscribers={entry.emailedSubscribers}
                  subscribersLeft={left}
                  emails={emails}
                  sample={entry.sample}
                  importedOn={importedOn}
                  canDraftWithAi={canDraftWithAi}
                  aiPaused={paused}
                  unwritten={unwritten ?? undefined}
                  // What an AI draft left to fill in: Publish waits for them (changelog.publish refuses it too).
                  markers={markers}
                  // Offered while it has no cover: Publish can add one.
                  covers={entry.hasCover ? null : covers}
                  generator={imageGenerator}
                  emailOnly={entry.emailOnly}
                  part="publish"
                />
              </PageActions>
              )
            }
          />
          <PaneBody className="lg:[container-type:size] flex flex-col gap-4 p-4 @min-[48rem]/app:px-8 @min-[48rem]/app:py-6">
            {/*
              New saved text (an AI draft, a save, a merged pull request added to the running draft) starts the form
              afresh; publishing or unpublishing keeps unsaved edits, and so does a new saved cover (one composed in
              the Publish dialog or by "Make a cover": the form's cover follows it, FeaturedImage).
            */}
            {version && (screenshots as { leftover?: boolean; savedAt: string }).leftover && (
              // Placed as the default language's screenshot lines would (they aren't shown here).
              <LeftoverScreenshots poll={`/app/${slug}/changelog/${entry.number}/screenshots`} savedAt={(screenshots as { savedAt: string }).savedAt} />
            )}
            {version ? (
              // One per language, carrying what's typed; its form mounted afresh for each read with new text.
              <ChangelogEntryVersionEditor
                key={versionFormKey(version)}
                formKey={versionTextKey(version)}
                projectSlug={slug}
                number={entry.number}
                language={version.code}
                defaultName={languages![0]!.name}
                view={version}
                mediaUrls={versionMedia}
                languages={languages!}
              />
            ) : (
            <ChangelogForm
              key={createHash("sha256").update(JSON.stringify([entry.title, entry.content])).digest("base64url")}
              projectSlug={slug}
              // What its saved text still has to fill in, said under its status (Publish waits for them).
              fillIns={markers.length}
              completing={completing}
              completionEmails={emails}
              entry={{
                number: entry.number,
                title: entry.title,
                content: entry.doc,
                tags: entry.tags,
                groups: entry.groups,
                emailOnly: entry.emailOnly,
                privatePortal,
                posts: listed,
                published: entry.publishedAt !== null,
                cover,
                wideCoverUrl,
                told,
                announced: entry.announced,
                emailedSubscribers: entry.emailedSubscribers,
                subscribersLeft: left,
                subscribersSent: sent,
                emailedFrom,
                sample: entry.sample,
                importedOn,
                emailPaused,
                emailMissing,
                publishDate: (entry.publishedAt ?? entry.publishDate)?.toISOString().slice(0, 10) ?? null,
              }}
              subscribers={subscribers}
              groupsUpgrade={groupsUpgrade}
              groups={groups}
              posts={posts}
              standing={
                <>
                  {entry.sample && <SampleBadge />}{" "}
                  {/* One pill, a draft's filled in the primary colour: the running draft takes merged pull requests until it's published. */}
                  <Badge variant="secondary" className={cn("h-6 px-2.5", !entry.publishedAt && "bg-primary text-primary-foreground")}>
                    {entry.publishedAt ? `Published ${formatDate(entry.publishedAt)}` : entry.collecting ? "Draft · collecting PRs" : "Draft"}
                  </Badge>
                </>
              }
              mediaUrls={media}
              covers={covers}
              canAskAi={canAskAi}
              aiPaused={paused}
              imageGenerator={imageGenerator}
              pullRequests={pullRequests}
              screenshots={screenshots}
              canTakeScreenshots={canTakeScreenshots}
              languages={languages && <ChangelogLanguageList languages={languages} current={languages[0]!.code} />}
            />
            )}
            {/* Always there, so focus has its heading to go to once the last is deleted; unseen on a draft without any
                (it can't have new ones). */}
            {/* Under the default language's text, in its centred column (ChangelogForm's max-w-[51.25rem], clear of its
                18rem sidebar and the 1.5rem between); under a version's, at its left. */}
            <div className={cn(!version && "lg:pr-[19.5rem]")}>
            <section className={cn("flex flex-col gap-4 border-t pt-6", version ? "max-w-3xl" : "mx-auto w-full max-w-[51.25rem]", !entry.publishedAt && comments.length === 0 && "sr-only")} aria-label="Comments">
              <h2 id={COMMENTS_HEADING} tabIndex={-1} className="text-sm font-semibold outline-none">
                {comments.length === 0 ? (
                  <span className="font-normal text-muted-foreground">
                    {entry.publishedAt ? "No comments yet" : "No comments"}
                  </span>
                ) : (
                  `${comments.length} ${comments.length === 1 ? "comment" : "comments"}`
                )}
              </h2>
              {comments.length > 0 && (
                <CommentList
                  comments={comments}
                  teamUserIds={new Set(teamUserIds)}
                  mediaUrls={commentMedia}
                  // The team deletes any (moderation); its own it edits too.
                  editable={(comment, text) => (
                    <ChangelogComment
                      projectSlug={slug}
                      entry={{ number: entry.number }}
                      commentId={comment.id}
                      author={comment.author.name}
                      doc={commentDocs.get(comment.id)!}
                      mine={comment.author.id === me}
                      canEdit={comment.author.id === me && entry.publishedAt !== null}
                      canDelete
                      uploads={commentUploads ?? undefined}
                    >
                      {text}
                    </ChangelogComment>
                  )}
                />
              )}
            </section>
            </div>
          </PaneBody>
        </Pane>
      </PaneLayout>
    </ChangelogSaving>
  );
}
