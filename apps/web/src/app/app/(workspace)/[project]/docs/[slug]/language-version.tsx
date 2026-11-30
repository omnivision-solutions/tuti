import { docHeadings, type Doc } from "@tuti/content";
import { ExternalLinkIcon, LanguagesIcon } from "lucide-react";
import Link from "next/link";
import type { ComponentProps } from "react";

import { EDITOR_ACTIONS, EDITOR_LAYOUT, EDITOR_OPEN, EDITOR_PAGE, EDITOR_STATE } from "@/components/article-editor-layout";
import { VersionChangesItem } from "@/components/article-language-row";
import { ArticleStateBadge } from "@/components/docs-article-rows";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

import { ArticleDiff } from "@/components/article-diff";
import { ArticleVersionEditor } from "@/components/article-version-editor";
import { ChangelogSaving } from "@/components/changelog";
import { ArticleVersionSave, type EntryLanguage } from "@/components/changelog-languages";
import { DocsMore, DocsPageHeader } from "@/components/docs-page-header";
import { sectionName, versionFormKey, versionTextKey } from "@/lib/changelog-versions";
import { serverCaller } from "@/server/trpc/server";

/** The version as its editor shows it (docs.articleVersion's `version`). */
type VersionView = ComponentProps<typeof ArticleVersionEditor>["view"];

/**
 * An article's version in another language (docs/plan.md L11), as `?language=` opens it from the language picker: written in a form
 * of its own (ArticleVersionEditor, its saves through tRPC). Null when the article has no such version (not published, a
 * sample, or not a language of the project's): the editor shows instead.
 */
export async function ArticleLanguageVersion({ slug, articleSlug, language }: { slug: string; articleSlug: string; language: string }) {
  const { view } = await (await serverCaller()).docs.articleVersion({ project: slug, slug: articleSlug, language });
  if (!view) {
    return null;
  }
  const version = view.version as VersionView;
  const languages = view.languages as EntryLanguage[];
  const behind = view.behind as { sections: string[]; gone: unknown[]; ask: Parameters<typeof ArticleVersionSave>[0]["behind"] };
  const changes = view.changes as { key: string; added: boolean; before: Doc | null; after: Doc | null }[];
  const { defaultName } = view;
  const none = { type: "doc" as const, content: [] };
  const shown = (content: Doc) => ({ title: "", body: "", content, collection: null });
  const changesShown =
    changes.length > 0 ? (
      <div className="flex flex-col gap-5">
        {changes.map((change) => (
          <section key={change.key} className="flex flex-col gap-2">
            {/* Its heading is in its text, unless it's the introduction (none) or English took it out (no text). */}
            {(change.key.startsWith("\u001f") || change.after === null) && <h3 className="group-label">{sectionName(change.key)}</h3>}
            {change.after === null ? (
              <p className="text-sm text-muted-foreground">Taken out of {defaultName}.</p>
            ) : (
              <>
                {change.added ? (
                  <p className="text-sm text-muted-foreground">New in {defaultName}.</p>
                ) : (
                  change.before === null && <p className="text-sm text-muted-foreground">Its earlier {defaultName} isn&apos;t kept any more. As it is now:</p>
                )}
                <ArticleDiff before={shown(change.before ?? none)} after={shown(change.after)} same="Nothing changed in its text." mediaUrls={view.mediaUrls} />
              </>
            )}
          </section>
        ))}
      </div>
    ) : null;
  const state = !version.published ? "draft" : version.draft ? "changes" : "published";
  return (
    <ChangelogSaving>
      {/* The default language's frame (page.tsx): only the words change from one language to the next. */}
      <div className={EDITOR_LAYOUT}>
        <section className={EDITOR_PAGE}>
          <DocsPageHeader
            back={view.back}
            title={version.title}
            titleInForm
            actions={
              <>
                <div className={EDITOR_STATE}>
                  <ArticleStateBadge state={state} />
                  {view.url && (
                    <Link href={view.url} target="_blank" rel="noreferrer" aria-label="Open on help center" className={EDITOR_OPEN}>
                      <ExternalLinkIcon className="size-3.5" />
                      Open
                    </Link>
                  )}
                </div>
                <div className={EDITOR_ACTIONS}>
                  <ArticleVersionSave behind={behind.ask} gone={behind.gone as never} defaultName={defaultName} />
                  <DocsMore>
                    {view.url && (
                      <DropdownMenuItem render={<Link href={view.url} target="_blank" rel="noreferrer" />}>
                        <ExternalLinkIcon />
                        View on help center
                      </DropdownMenuItem>
                    )}
                    {changesShown && <VersionChangesItem defaultName={defaultName}>{changesShown}</VersionChangesItem>}
                    {/* Always there, as on the default language's page, whatever else applies. */}
                    <DropdownMenuItem render={<Link href={languages[0]!.href} />}>
                      <LanguagesIcon />
                      Edit in {defaultName}
                    </DropdownMenuItem>
                  </DocsMore>
                </div>
              </>
            }
          />
          {/* One per language, carrying what's typed; its form mounted afresh for each read with new text. Its toolbar,
              language row and text column are the default language's. */}
          <ArticleVersionEditor
            key={versionFormKey(version)}
            formKey={versionTextKey(version)}
            projectSlug={slug}
            articleSlug={articleSlug}
            language={version.code}
            sections={behind.sections}
            readVersion={version.version}
            ai={view.ai}
            defaultName={defaultName}
            view={version}
            mediaUrls={view.mediaUrls}
            languages={languages}
            manageLanguages={view.canManageLanguages}
            wide={docHeadings(version.content).length >= 2}
            behind={{ count: behind.sections.length, removes: behind.gone.length > 0 }}
          />
        </section>
      </div>
    </ChangelogSaving>
  );
}
