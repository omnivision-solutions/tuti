import { docHeadings } from "@tuti/content";
import { MESSAGES } from "@tuti/shared/messages";
import { mediaStorage } from "@tuti/shared/storage";
import { LanguagesIcon, MessageCircleIcon } from "lucide-react";
import { createTranslator } from "next-intl";
import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";

import { BackLink } from "@/components/back-link";
import { ChangelogComment } from "@/components/changelog-comment";
import { ChangelogEntryView } from "@/components/changelog-entry";
import { OnThisPage } from "@/components/on-this-page";
import { CommentForm } from "@/components/comment-form";
import { CommentList } from "@/components/comments";
import { PortalAvatar } from "@/components/portal-avatar";
import { SignInLink } from "@/components/sign-in-link";
import { buttonVariants } from "@/components/ui/button";
import { displayDoc } from "@/lib/display-doc";
import { changelogEntryParam } from "@/lib/post-urls";
import { ChangelogMenu, changelogByEmail } from "@/components/changelog-pages";
import { serverCaller, unlessForbidden } from "@/server/trpc/server";
import { pageTranslator, portalLanguage, portalLinkBase, portalLinks, teamLanguage } from "@/lib/portal-request";
import { articleJsonLd } from "@/lib/portal-page-metadata";
import { shellPageMetadata } from "@/lib/portal-shell-metadata";
import { summary } from "@/lib/article-links";
import { COMMENTS_HEADING } from "@/lib/comment-threads";

/**
 * A published entry's page (changelog.portalEntry), once per request (its metadata and the page): the entry, its comments
 * and its search listing, if it's for whoever's reading; null otherwise (the page's 404, no metadata). At /changelog/<slug>;
 * /changelog/<number> only for an entry whose address that was (entryAt), which redirects to its slug's (the page).
 */
const entryPage = cache(async (project: string, slug: string) =>
  changelogEntryParam(slug) ? unlessForbidden((caller) => caller.changelog.portalEntry({ project, slug })) : null,
);

/**
 * An entry's search listing and link card; sample content (server/sample-content.ts) and an entry for some groups only are
 * kept from search engines.
 */
export async function generateMetadata(props: PageProps<"/portal/[project]/changelog/[number]">): Promise<Metadata> {
  const { project, number } = await props.params;
  const read = await entryPage(project, number);
  if (!read) {
    return {};
  }
  const entry = read.listing;
  return shellPageMetadata({
    title: entry.title,
    description: summary(entry.body),
    path: `/changelog/${read.entry.slug}`,
    addresses: entry.addresses,
    article: { publishedTime: entry.publishedAt },
    noindex: entry.sample || entry.forGroups,
    // Its Markdown copy is for everyone only (it's kept in shared caches).
    markdown: !entry.forGroups,
    // Its featured image, once processed, is its link card.
    image: entry.shareImage,
  });
}

export default async function ChangelogEntryPage(props: PageProps<"/portal/[project]/changelog/[number]">) {
  const { project: slug, number: param } = await props.params;
  // In the page's language where it's translated there, else the default language's (docs/plan.md L17).
  const read = await entryPage(slug, param);
  if (!read) {
    notFound();
  }
  // Its old address (its number): to its slug's for good.
  if (param !== read.entry.slug) {
    permanentRedirect((await portalLinks())(`/changelog/${read.entry.slug}`));
  }
  const { project, entry, comments, commenter, listing: listed, you, media } = read;
  // The reader's own comments: they edit and delete them.
  const mine = new Set(comments.filter((comment) => comment.mine).map((comment) => comment.id));
  const commentMedia = media.comments;
  // Images only once signed in: uploads are someone's. Those already in a comment show in its editor.
  const uploads = commenter && mediaStorage() ? { projectSlug: slug, mediaUrls: commentMedia ?? {} } : undefined;
  // For search engines; sample content and an entry for some groups only aren't for them, as in generateMetadata.
  const { prefix } = await portalLanguage();
  const shell = await (await serverCaller()).portal.shell({});
  const jsonLd =
    !listed.sample &&
    !listed.forGroups &&
    articleJsonLd({ address: shell.address, name: shell.name, public: project.portalAccess === "PUBLIC" }, {
      type: "BlogPosting",
      title: listed.title,
      description: summary(listed.body),
      // Its address in the page's language where it's translated there (its canonical), else the default language's.
      path: `${listed.translated ? prefix : ""}/changelog/${entry.slug}`,
      // Its publishing date alone: emails going out change updatedAt too.
      published: listed.publishedAt,
    });
  // The entry's and its comments' words: the team's and people's, in the default language under another's address
  // (teamLanguage); not the portal's own text around them.
  const lang = await teamLanguage();
  // The portal's own words in the page's language.
  const [{ t, language }, { t: f }] = await Promise.all([pageTranslator("changelog"), pageTranslator("feedback")]);
  // Not in the page's language yet: shown in the default language's, with a line in the page's saying so (docs/plan.md, "A
  // page not yet translated", as an article's).
  const notTranslated = entry.untranslated ? createTranslator({ locale: language, messages: MESSAGES[language], namespace: "docs" })("notTranslated") : null;
  const byEmail = await changelogByEmail({ slug });
  // Its sections, as an article's: with two or more, "On this page" beside it. A heading left empty isn't one (it has an
  // id all the same, so the others' match the text's).
  const headings = docHeadings(entry.doc).filter((heading) => heading.text.trim());
  return (
    <div className="relative flex flex-col gap-6">
      {jsonLd}
      <ChangelogMenu slug={slug} current={entry.slug} />
      {notTranslated && (
        <p lang={language} className="flex items-start gap-2 rounded-lg bg-secondary px-3 py-2 text-sm text-muted-foreground">
          <LanguagesIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {notTranslated}
        </p>
      )}
      <ChangelogEntryView
        entry={entry}
        back={<BackLink href={(await portalLinks())("/changelog")}>{MESSAGES[language].header.changelog}</BackLink>}
        mediaUrls={media.entry}
        heading="h1"
        react={{ projectSlug: slug, signedIn: !!you }}
        base={await portalLinkBase()}
        lang={lang}
        language={language}
      />
      <section className="flex flex-col gap-3 border-t pt-8" aria-label={f("commentsLabel")}>
        <h2 id={COMMENTS_HEADING} tabIndex={-1} className="font-sans text-lg font-semibold outline-none">
          {f("comments", { count: comments.length })}
        </h2>
        {/* The box before the thread; signed out, a bar to sign in instead. */}
        {commenter && you ? (
          <div className="flex gap-3 border-b pb-5">
            <PortalAvatar person={you} className="size-8 text-[0.8125rem]" />
            <div className="min-w-0 flex-1">
              <CommentForm postId={`entry:${slug}:${entry.slug}`} entry={{ project: slug, slug: entry.slug }} signedIn uploads={uploads} />
            </div>
          </div>
        ) : (
          !you && (
            <div className="flex flex-col gap-4 rounded-xl bg-muted p-5 sm:flex-row sm:items-center sm:py-4">
              <span aria-hidden className="hidden size-10 shrink-0 place-items-center rounded-lg bg-card text-muted-foreground sm:grid">
                <MessageCircleIcon className="size-[1.125rem]" />
              </span>
              <p className="min-w-0 flex-1 text-[0.9375rem] text-muted-foreground">{t("signInToComment")}</p>
              <SignInLink className={buttonVariants({ variant: "outline", size: "lg", className: "font-semibold portal:bg-card portal:hover:bg-card/70" })}>
                {MESSAGES[language].header.signIn}
              </SignInLink>
            </div>
          )
        )}
        <div className="pt-3">
          <CommentList
            lang={lang}
            language={language}
            portal
            comments={comments}
            mediaUrls={commentMedia}
            // Its author edits or deletes their own (the team deletes any from the app, where it's the team).
            editable={(comment, text) => (
              <ChangelogComment
                projectSlug={slug}
                entry={{ slug: entry.slug }}
                commentId={comment.id}
                author={comment.author.name}
                doc={displayDoc(comment)}
                canEdit={!!commenter && mine.has(comment.id)}
                canDelete={!!commenter && mine.has(comment.id)}
                uploads={uploads}
              >
                {text}
              </ChangelogComment>
            )}
          />
        </div>
      </section>
      {/* After reading: the way to hear about the next one, where there is one. */}
      {byEmail && <div className="mt-4 border-t pt-8">{byEmail}</div>}
      {/* Where the window has room past the text's column: its sections in the margin, staying in view under the header
          as the page scrolls. After the page here, as an article's: the keyboard reads the entry first. */}
      {headings.length >= 2 && (
        <aside className="absolute top-0 left-full ml-14 hidden h-full w-52 min-[1360px]:block">
          <div className="sticky top-[calc(var(--portal-header-height,0px)+2rem)] max-h-[calc(100dvh-var(--portal-header-height,0px)-4rem)] overflow-y-auto">
            <OnThisPage headings={headings} lang={entry.lang ?? lang} />
          </div>
        </aside>
      )}
    </div>
  );
}
