"use client";

import type { Language } from "@tuti/shared";

import { useRefreshingSave } from "@/components/refreshing-save";
import { collectionInput, tabInput } from "@/lib/docs-forms";
import type { DocsLanding } from "@/server/operations/docs";

/** What a label's translation saves: the team's own name (and description), or kept up to date by AI. */
export type LabelTranslationInput = { keepUpToDate: boolean; name: string; description?: string };

/**
 * The docs' structure, as the team changes it (the collections.*, tabs.* and articles.reorder operations, and the
 * labels' *.updateTranslation): each save through tRPC in the page's order, the page refreshed once it's saved and before
 * it answers (useRefreshingSave). Nothing, or why it was refused.
 */
export function useDocsSaves(projectSlug: string) {
  const { client, save } = useRefreshingSave();
  const project = projectSlug;
  return {
    /** Adds a collection (`slug` null) or changes one: the fields its form has (collectionInput). */
    saveCollection: (slug: string | null, formData: FormData) => {
      const sent = collectionInput(slug, formData);
      return save(() => (sent.kind === "create" ? client.collections.create.mutate({ project, ...sent.input }) : client.collections.update.mutate({ project, ...sent.input })));
    },
    /** A drop or a move button: collection `slug` into `parent` (null: the top level; undefined: where it is), at the top level in `tab`, at `position`. */
    moveCollection: (slug: string, parent: string | null | undefined, position?: number, tab?: string) =>
      save(() => client.collections.reorder.mutate({ project, slug, parent, position, tab })),
    deleteCollection: (slug: string) => save(() => client.collections.delete.mutate({ project, slug })),
    /** Adds a tab (`slug` null), or saves its settings or who can read it: the fields its form has (tabInput). */
    saveTab: (slug: string | null, formData: FormData) => {
      const sent = tabInput(slug, formData);
      return save(() =>
        sent.kind === "create" ? client.tabs.create.mutate({ project, ...sent.input }) : client.tabs.update.mutate({ project, ...sent.input, landing: sent.input.landing as DocsLanding | undefined }),
      );
    },
    /** A tab's up and down buttons: tab `slug` to `position`. */
    moveTab: (slug: string, position: number) => save(() => client.tabs.reorder.mutate({ project, slug, position })),
    deleteTab: (slug: string) => save(() => client.tabs.delete.mutate({ project, slug })),
    /** Like moveCollection, for article `slug`: into `collection` (null: none; undefined: where it is) at `position`. */
    moveArticle: (slug: string, collection: string | null | undefined, position?: number) => save(() => client.articles.reorder.mutate({ project, slug, collection, position })),
    /** A collection's, a tab's or a board's name (and description), or the docs home's title and subtitle (`slug` unused), in `language`: the team's own, or kept up to date. */
    saveTranslation: (kind: "collection" | "tab" | "board" | "docsHome", slug: string, language: string, input: LabelTranslationInput) => {
      const own = !input.keepUpToDate;
      const sent = { project, slug, language: language as Language, keepUpToDate: input.keepUpToDate };
      return save(() =>
        kind === "docsHome"
          ? client.docsHome.updateTranslation.mutate({ project, language: language as Language, keepUpToDate: input.keepUpToDate, ...(own && { title: input.name, subtitle: input.description }) })
          : kind === "tab"
            ? client.tabs.updateTranslation.mutate({ ...sent, ...(own && { name: input.name }) })
            : (kind === "collection" ? client.collections.updateTranslation : client.boards.updateTranslation).mutate({ ...sent, ...(own && { name: input.name, description: input.description }) }),
      );
    },
  };
}
