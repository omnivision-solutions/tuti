import type { Metadata } from "next";
import { docHeadings, type Doc } from "@tuti/content";
import { aiProvider } from "@tuti/shared";
import { ExternalLinkIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArticleSettings } from "@/components/article-settings";
import {
  ArticleActions,
  ArticleChanges,
  ArticleEditor,
  ArticleForm,
  ArticleSaveButton,
} from "@/components/docs";
import { ArticleDiff } from "@/components/article-diff";
import { ArticleStateBadge } from "@/components/docs-article-rows";
import { ArticleHistory } from "@/components/article-history";
import { ArticleVerify } from "@/components/article-verify";
import { ArticleTools } from "@/components/article-tools";
import { InfoTip } from "@/components/settings-card";
import { DocsMore, DocsPageHeader } from "@/components/docs-page-header";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { type Listing, LISTING_LABELS } from "@/lib/article-listing";
import { formatDay, timeAgo } from "@/lib/format";
import { pageTitle } from "@/lib/page-title";
import type { EntryLanguage } from "@/components/changelog-languages";
import { EDITOR_ACTIONS, EDITOR_OPEN, EDITOR_PAGE, EDITOR_SCROLL, EDITOR_STATE, EDITOR_TOOLBAR } from "@/components/article-editor-layout";
import { ArticleLanguageRow, DefaultLanguageLine } from "@/components/article-language-row";
import type { LineScreenshots } from "@/server/operations/screenshots";
import { serverCaller } from "@/server/trpc/server";

import { ArticleLanguageVersion } from "./language-version";

/** The tab: the article's title. */
export async function generateMetadata(props: PageProps<"/app/[project]/help-center/[slug]">): Promise<Metadata> {
  const { project: slug, slug: articleSlug } = await props.params;
  // As its heading: the title being edited, before it's published. Gone, or not the caller's: "Help center". Found only at this
  // exact slug, as the page finds it (articles.get also takes an old slug or the article's id, where the page is a 404).
  const article = await (await serverCaller()).articles.get({ project: slug, slug: articleSlug }).catch(() => null);
  const title = article?.slug === articleSlug ? (article.changes ?? article).title : undefined;
  return { title: title ? pageTitle(title) : "Help center" };
}

export default async function ArticlePage(
  props: PageProps<"/app/[project]/help-center/[slug]">,
) {
  const [{ project: slug, slug: articleSlug }, search] = await Promise.all([
    props.params,
    props.searchParams,
  ]);
  // `?language=` opens its version in another language, if it has one.
  if (typeof search.language === "string") {
    const version = await ArticleLanguageVersion({ slug, articleSlug, language: search.language });
    if (version) {
      return version;
    }
  }
  // `?history` opens its History panel (`&revision=…`: a version picked in it); `?verify` its Verify panel.
  const showsHistory = search.history !== undefined;
  const showsVerify = search.verify !== undefined;
  // Opened from Autopilot's review (Edit before publishing): kept through its panels' links, for the way back.
  const fromReview = search.from === "autopilot";
  const keep = fromReview ? "&from=autopilot" : "";
  // History's picked version (`?revision=`): the read signs the media its diff shows.
  const { article } = await (await serverCaller()).docs.article({
    project: slug,
    slug: articleSlug,
    verify: showsVerify,
    history: showsHistory,
    ...(typeof search.revision === "string" && search.revision.length <= 100 && { revision: search.revision }),
  });
  if (!article) {
    notFound();
  }
  const { edited, newest, autopilotEdits, url, readers } = article;
  const listing = article.listing as Listing;
  const publishedAt = article.publishedAt === null ? null : new Date(article.publishedAt);
  const published = publishedAt && `${formatDay(publishedAt)} ${publishedAt.getUTCFullYear()}`;
  const content = edited.content as Doc;
  const languages = article.languages as EntryLanguage[] | null;
  // The history and Verify panels' article, as they take it.
  const panelArticle = { id: article.id, slug: article.slug, title: article.title, publishedAt };

  return (
    // Save in the top bar submits the form below, and says when it's saving; Settings beside it saves the rest.
    <ArticleEditor collections={article.collections}>
      <ArticleTools
        settings={
          <ArticleSettings
            inline
            saved={{ projectSlug: slug, ...(article.settings as Omit<Parameters<typeof ArticleSettings>[0]["saved"] & object, "projectSlug">) }}
          />
        }
        history={
          showsHistory ? (
            <ArticleHistory
              projectSlug={slug}
              article={panelArticle}
              revisions={(article.revisions ?? []) as Parameters<typeof ArticleHistory>[0]["revisions"]}
              current={edited as Parameters<typeof ArticleHistory>[0]["current"]}
              limit={typeof search.versions === "string" ? Math.min(1000, Math.max(10, Number(search.versions) || 10)) : 10}
              keep={keep}
              mediaUrls={article.mediaUrls}
              selectedId={
                typeof search.revision === "string"
                  ? search.revision
                  : undefined
              }
            />
          ) : null
        }
        verify={
          showsVerify ? (
            <ArticleVerify
              projectSlug={slug}
              article={panelArticle}
              runs={(article.verifications ?? []) as Parameters<typeof ArticleVerify>[0]["runs"]}
              summaries={(article.fixSummaries ?? {}) as Parameters<typeof ArticleVerify>[0]["summaries"]}
              stale={article.verifyStale ?? false}
              unavailable={article.verifyUnavailable ?? null}
            />
          ) : null
        }
        verifyInfo={
          showsVerify && !article.verifyUnavailable ? (
            <InfoTip label="How Verify works">
              It checks each statement against your default branch&apos;s latest commit. The files it reads go to {aiProvider()}: files
              holding secrets stay out, and secret-looking strings are masked. What&apos;s out of date gets a fix for you to review.
            </InfoTip>
          ) : null
        }
      >
        <section className={EDITOR_PAGE}>
          <DocsPageHeader
            back={{
              href: fromReview
                ? `/app/${slug}/code-changes/articles/${article.id}`
                : edited.collection
                  ? `/app/${slug}/help-center/collections/${edited.collection.slug}`
                  : `/app/${slug}/help-center`,
              label: fromReview ? "Review" : (edited.collection?.name ?? "Help center"),
            }}
            title={edited.title}
            titleInForm
            actions={
              <>
              <div className={EDITOR_STATE}>
                {article.changes ? (
                  <span id="article-state-tools" className="relative" />
                ) : published ? (
                  // The date on hover or a press (as InfoTip), and read with the pill.
                  <Popover>
                    <PopoverTrigger openOnHover className="flex rounded-4xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <ArticleStateBadge state="published" />
                      <span className="sr-only"> {published}</span>
                    </PopoverTrigger>
                    <PopoverContent align="center" className="px-3 py-1.5 text-xs">Published {published}</PopoverContent>
                  </Popover>
                ) : (
                  <ArticleStateBadge state="draft" />
                )}
                {/* Beside the Unpublished changes pill, the date stays in words. */}
                {!published ? (
                  <span>Edited {timeAgo(new Date(newest?.savedAt ?? article.updatedAt))}</span>
                ) : (article.changes || listing !== "everywhere") && (
                  <span>
                    {[article.changes && `Published ${published}`, listing !== "everywhere" && LISTING_LABELS[listing]].filter(Boolean).join(" · ")}
                  </span>
                )}
                {article.publishedAt &&
                  listing !== "hidden" &&
                  listing !== "ai_only" && (
                    <Link
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Open on help center"
                      className={EDITOR_OPEN}
                    >
                      <ExternalLinkIcon className="size-3.5" />
                      Open
                    </Link>
                  )}
              </div>
              <div className={EDITOR_ACTIONS}>
                <ArticleSaveButton outline={article.publishedAt === null} />
                {article.publishedAt === null && (
                  <ArticleActions
                    projectSlug={slug}
                    slug={article.slug}
                    title={article.title}
                    published={false}
                    part="publish"
                    readers={readers}
                    autopilotEdits={autopilotEdits}
                  />
                )}
                {article.changes && (
                  <ArticleChanges
                    projectSlug={slug}
                    slug={article.slug}
                    savedAt={article.changes.savedAt}
                    saved={timeAgo(new Date(article.changes.savedAt))}
                    compact
                    diff={
                      <ArticleDiff
                        before={article.changes.published as Parameters<typeof ArticleDiff>[0]["before"]}
                        after={edited as Parameters<typeof ArticleDiff>[0]["after"]}
                        same="Nothing: they're the same as the published version."
                        mediaUrls={article.mediaUrls}
                      />
                    }
                  />
                )}
                <DocsMore>
                  {article.publishedAt && listing !== "hidden" && listing !== "ai_only" && (
                    <DropdownMenuItem render={<Link href={url} target="_blank" rel="noreferrer" />}>
                      <ExternalLinkIcon />
                      View on help center
                    </DropdownMenuItem>
                  )}
                  {article.publishedAt !== null && (
                    <ArticleActions
                      projectSlug={slug}
                      slug={article.slug}
                      title={article.title}
                      published
                      part="publish"
                      readers={readers}
                      autopilotEdits={autopilotEdits}
                    />
                  )}
                  <ArticleActions
                    projectSlug={slug}
                    slug={article.slug}
                    title={article.title}
                    published={article.publishedAt !== null}
                    part="delete"
                  />
                </DocsMore>
              </div>
              </>
            }
          />
          <div id="article-toolbar" className={EDITOR_TOOLBAR} />
          {/* The article's languages, where it has more than one: the same row in each of them (language-version.tsx). */}
          {languages && (
            <ArticleLanguageRow languages={languages} current={languages[0]!.code} manage={article.canManageLanguages}>
              <DefaultLanguageLine languages={languages} />
            </ArticleLanguageRow>
          )}
          <div className={EDITOR_SCROLL}>
            {/* A newer saved version starts the form afresh unless it has unsaved edits, which are never replaced (ArticleForm). */}
            <ArticleForm
              key={`${slug}/${article.slug}`}
              projectSlug={slug}
              article={{
                slug: article.slug,
                title: edited.title,
                content,
                published: article.publishedAt !== null,
                revision: newest?.id ?? null,
              }}
              mediaUrls={article.mediaUrls}
              // As the portal measures it (portal-docs' `outlined`).
              findings={article.findings as Parameters<typeof ArticleForm>[0]["findings"]}
              sections={docHeadings(content).length >= 2}
              screenshots={article.screenshots as LineScreenshots}
              canTakeScreenshots={article.canTakeScreenshots}
              askAi={article.askAi}
              // Edit with AI on the text's images (AI images): the project's logo to work from, the editor's own image first.
              imageEditing={article.imageEditing as Parameters<typeof ArticleForm>[0]["imageEditing"]}
            />
          </div>
        </section>
      </ArticleTools>
    </ArticleEditor>
  );
}
