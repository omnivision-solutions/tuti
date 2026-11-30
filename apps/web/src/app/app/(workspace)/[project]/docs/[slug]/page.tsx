import type { Metadata } from "next";
import { cn } from "cn";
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
import { DocsMore, DocsPageHeader } from "@/components/docs-page-header";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { type Listing, LISTING_LABELS } from "@/lib/article-listing";
import { formatDay, timeAgo } from "@/lib/format";
import { pageTitle } from "@/lib/page-title";
import { ChangelogLanguagePill, type EntryLanguage } from "@/components/changelog-languages";
import type { LineScreenshots } from "@/server/operations/screenshots";
import { serverCaller } from "@/server/trpc/server";

import { ArticleLanguageVersion } from "./language-version";

/** The tab: the article's title. */
export async function generateMetadata(props: PageProps<"/app/[project]/docs/[slug]">): Promise<Metadata> {
  const { project: slug, slug: articleSlug } = await props.params;
  // As its heading: the title being edited, before it's published. Gone, or not the caller's: "Docs". Found only at this
  // exact slug, as the page finds it (articles.get also takes an old slug or the article's id, where the page is a 404).
  const article = await (await serverCaller()).articles.get({ project: slug, slug: articleSlug }).catch(() => null);
  const title = article?.slug === articleSlug ? (article.changes ?? article).title : undefined;
  return { title: title ? pageTitle(title) : "Docs" };
}

export default async function ArticlePage(
  props: PageProps<"/app/[project]/docs/[slug]">,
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
              provider={aiProvider()}
            />
          ) : null
        }
        historyNote={article.historyNote}
      >
        <section className={cn(
          "docs-editor-page [&_.article-text_p]:relative [&_.article-text_blockquote]:relative [&_.article-text_blockquote]:rounded-[10px]",
          "[&_.article-text_blockquote]:border-0 [&_.article-text_blockquote]:bg-soft [&_.article-text_blockquote]:py-3",
          "[&_.article-text_blockquote]:pr-4 [&_.article-text_blockquote]:pl-10 [&_.article-text_blockquote]:text-soft-foreground",
          "[&_.article-text_blockquote]:text-[14px] [&_.article-text_blockquote]:before:absolute [&_.article-text_blockquote]:before:left-3",
          "[&_.article-text_blockquote]:before:top-3.5 [&_.article-text_blockquote]:before:text-primary",
          "[&_.article-text_blockquote]:before:content-['i'] [&_.article-text_blockquote]:before:flex [&_.article-text_blockquote]:before:size-3.5 [&_.article-text_blockquote]:before:items-center [&_.article-text_blockquote]:before:justify-center [&_.article-text_blockquote]:before:rounded-full [&_.article-text_blockquote]:before:border [&_.article-text_blockquote]:before:border-current [&_.article-text_blockquote]:before:font-mono [&_.article-text_blockquote]:before:text-xs [&_.article-text_blockquote]:before:leading-none @container/editor flex flex-col flex-1 min-w-0 overflow-hidden [--docs-pad:0px]",
          "@max-[61rem]/app:[&_.docs-article-form]:px-7 @max-[61rem]/app:[&_.docs-article-form]:max-w-[min(43rem,_calc(100%_-_56px))]",
          "max-sm:[&_.docs-article-form]:p-[20px_23px_48px] max-sm:[&_.docs-article-form]:max-w-[calc(100%_-_46px)]",
          "[&_.article-text]:text-[15.5px] [&_.article-text]:leading-[1.7]",
          "[&_.article-text]:gap-3.5 [&_.article-text_h2]:text-[21px] [&_.article-text_h2]:mt-3 [&_.article-text_h2]:leading-[1.3]",
          "[&_.article-text_h3]:text-[19px] [&_.article-text_h3]:mt-3 [&_.article-text_li_+_li]:mt-1 max-sm:[&_.article-text]:text-[15px]",
          "max-sm:[&_.article-text]:leading-[1.7] max-sm:[&_.article-text_h2]:text-[21px] max-sm:[&_.article-text_h2]:mt-3 min-w-0 min-h-0",
          "rounded-2xl bg-card ring-1 ring-border",
        )}>
          <DocsPageHeader
            back={{
              href: fromReview
                ? `/app/${slug}/autopilot/articles/${article.id}`
                : edited.collection
                  ? `/app/${slug}/docs/collections/${edited.collection.slug}`
                  : `/app/${slug}/docs`,
              label: fromReview ? "Review" : (edited.collection?.name ?? "Docs"),
            }}
            title={edited.title}
            titleInForm
            filters={languages && <ChangelogLanguagePill languages={languages} current={languages[0]!.code} />}
            actions={
              <>
              <div className={cn(
                "docs-editor-state mr-2 flex min-w-0 items-center gap-3 text-xs whitespace-nowrap text-muted-foreground [&_[data-slot='badge']]:text-xs",
                // The row never wraps: as the editor's pane narrows (the window, the tree's width, the tools beside it), the date
                // and Open go (Open is in More actions), then the badge (Publish says it's a draft); changes keep their
                // controls, so Save, Publish and More actions stay in the pane.
                "@max-[52rem]/editor:[&>:not([data-slot=badge],#article-state-tools)]:hidden @max-[30rem]/editor:[&>:not(#article-state-tools)]:hidden",
              )}>
                {article.changes ? (
                  <span id="article-state-tools" className="relative" />
                ) : (
                  <ArticleStateBadge
                    state={!article.publishedAt ? "draft" : "published"}
                  />
                )}
                <span>
                  {article.publishedAt
                    ? `Published ${formatDay(publishedAt!)} ${publishedAt!.getUTCFullYear()}`
                    : `Edited ${timeAgo(new Date(newest?.savedAt ?? article.updatedAt))}`}
                  {article.publishedAt &&
                    listing !== "everywhere" &&
                    ` · ${LISTING_LABELS[listing]}`}
                </span>
                {article.publishedAt &&
                  listing !== "hidden" &&
                  listing !== "ai_only" && (
                    <Link
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Open on help center"
                      className="docs-live-link inline-flex gap-1.5 items-center text-muted-foreground text-[13px] whitespace-nowrap [&:hover]:text-primary"
                    >
                      <ExternalLinkIcon className="size-3.5" />
                      Open
                    </Link>
                  )}
              </div>
              <div className={cn(
                "docs-editor-actions flex items-center gap-1.5 shrink-0",
                "[&_.docs-article-save]:text-muted-foreground [&_.docs-article-save]:bg-transparent",
                "[&_.docs-article-save]:shadow-none [&_.docs-article-save]:ring-0 [&_.docs-article-save]:border-[transparent] [&_.docs-article-save]:p-[0_3px]",
                "[&_.docs-article-save]:text-[13px]",
              )}>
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
          <div id="article-toolbar" className={cn(
            "docs-format-row flex items-center gap-2.5 shrink-0 min-h-12 p-[5px_18px] border-b border-border bg-card z-15",
            "[&_>_[aria-label='Formatting']]:flex-nowrap [&_>_[aria-label='Formatting']]:min-w-0 [&_>_[aria-label='Formatting']]:overflow-x-auto",
            "[&_>_[aria-label='Formatting']]:[scrollbar-width:none] [&_[data-slot='button']]:min-w-7.25 [&_[data-slot='button']]:h-7.5",
            "[&_[data-slot='button']]:text-muted-foreground [&_svg]:w-4 [&_svg]:h-4 @max-[77rem]/app:px-3 @max-[77rem]/app:gap-1 @max-[77rem]/app:[&_[aria-label='Quote']]:hidden",
            "@max-[77rem]/app:[&_button[aria-label='Code']]:hidden @max-[77rem]/app:[&_button[aria-label='Table']]:hidden max-sm:px-2.5 max-sm:gap-0.75 max-sm:min-h-11",
            "max-sm:[&_>_[aria-label='Formatting']]:gap-0 max-sm:[&_[data-slot='button']]:min-w-6.25 max-sm:[&_[data-slot='button']]:h-7",
            "max-sm:[&_[data-slot='button']]:p-0 max-sm:[&_svg]:w-3.75 max-sm:[&_svg]:h-3.75 max-sm:[&_.docs-toolbar-separator]:mx-0.5",
            "max-sm:[&_[aria-label='Quote']]:hidden max-sm:[&_button[aria-label='Code']]:hidden max-sm:[&_button[aria-label='Table']]:hidden",
            "[&_[data-slot='button']:has(svg:only-child)]:w-7.25 [&_[data-slot='button']:has(svg:only-child)]:px-0",
            "max-sm:[&_[data-slot='button']:has(svg:only-child)]:w-6.25",
          )} />
          <div className="docs-editor-scroll overflow-auto min-h-0 flex-1 [scrollbar-width:thin] [scroll-padding-top:24px]">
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
