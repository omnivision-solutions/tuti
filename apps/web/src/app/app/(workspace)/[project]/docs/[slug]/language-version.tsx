import type { Doc } from "@tuti/content";
import type { ComponentProps } from "react";

import { ArticleDiff } from "@/components/article-diff";
import { ArticleVersionEditor } from "@/components/article-version-editor";
import { ChangelogSaving } from "@/components/changelog";
import { ArticleVersionSave, ChangelogLanguagePill, type EntryLanguage } from "@/components/changelog-languages";
import { DocsPageHeader } from "@/components/docs-page-header";
import { sectionName, versionFormKey, versionTextKey } from "@/lib/changelog-versions";
import { serverCaller } from "@/server/trpc/server";

/** The version as its editor shows it (docs.articleVersion's `version`). */
type VersionView = ComponentProps<typeof ArticleVersionEditor>["view"];

/**
 * An article's version in another language (docs/plan.md L11), as `?language=` opens it from the pill: written in a form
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
  return (
    <ChangelogSaving>
      <section className="docs-editor-page @container/editor flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-card ring-1 ring-border [--docs-pad:0px]">
        <DocsPageHeader
          back={view.back}
          title={version.title}
          titleInForm
          filters={<ChangelogLanguagePill languages={languages} current={version.code} />}
          actions={
            <div className="flex shrink-0 items-center gap-1.5">
              <ArticleVersionSave behind={behind.ask} gone={behind.gone as never} defaultName={defaultName} />
            </div>
          }
        />
        <div className="min-h-0 flex-1 overflow-auto p-6 [scrollbar-width:thin] max-sm:p-4">
          {/* One per language, carrying what's typed; its form mounted afresh for each read with new text. */}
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
            behind={{ count: behind.sections.length, changes: changesShown, removes: behind.gone.length > 0 }}
          />
        </div>
      </section>
    </ChangelogSaving>
  );
}
