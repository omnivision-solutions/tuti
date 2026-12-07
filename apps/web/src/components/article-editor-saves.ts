"use client";

import type { Doc, MediaUrls } from "@tuti/content";
import { TRPCClientError } from "@trpc/client";
import { useRouter } from "next/navigation";

import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { articleInput, articleSettingsInput } from "@/lib/docs-forms";

/** An article's newest saved version (its unpublished changes, else what's published), for an editor whose save was refused. */
export type NewestVersion = { revision: string | null; title: string; content: Doc; mediaUrls: MediaUrls | null; byAutopilot: boolean };

/**
 * The editor's save, as `save` answers it: refused because the article changed since the editor opened (Autopilot's
 * edit to the same part, or a teammate's save), with `newest`: that version, shown beside the text, which the editor
 * keeps.
 */
export type ArticleSaveState = {
  error?: string;
  newest?: NewestVersion;
  /**
   * Saved: the version it left newest, and whether the text was merged onto Autopilot's edits since (not stored as
   * sent); merged, that version as saved, for an editor still typing to show beside its text.
   */
  saved?: { revision: string | null; merged: boolean; newVersion: boolean; title: string; version?: NewestVersion };
};

/** A save refused because the article changed since the editor opened: Autopilot's edit to the same part, or someone's save. */
const CHANGED = new Set(["autopilot_changed", "revision_required", "changed"]);

type ArticleInput = ReturnType<typeof articleInput>;
/** What the editor's save calls (the articles.* operations), and how it reads a refusal: the app's tRPC client, or a test's caller. */
export type EditorCalls = {
  create: (input: ArticleInput & { title: string }) => Promise<{ slug: string }>;
  update: (input: ArticleInput & { slug: string }) => Promise<{ slug: string; title: string; revision: string | null; merged: boolean; newVersion: boolean; changes?: { title: string } | null }>;
  version: (input: { slug: string; revision?: string; since?: string }) => Promise<unknown>;
  /** A refusal's operation code ("changed") and message to show. */
  refusal: (error: unknown) => { code: string; message: string };
};

/**
 * The editor's form saved (`slug` null: a new draft; else changes to article `slug`'s title and text): what the form
 * shows next (ArticleSaveState), and where the article is now (`at`), unless refused.
 */
export async function saveArticleForm(calls: EditorCalls, slug: string | null, formData: FormData): Promise<{ state: ArticleSaveState; at?: string }> {
  const input = articleInput(slug, formData);
  try {
    if (slug === null) {
      return { state: {}, at: (await calls.create({ ...input, title: input.title ?? "" })).slug };
    }
    const updated = await calls.update({ ...input, slug });
    // (Its title as the newest has it: an editor whose own is different doesn't take that version up as its own.)
    const saved: NonNullable<ArticleSaveState["saved"]> = { revision: updated.revision, merged: updated.merged, newVersion: updated.newVersion, title: updated.changes?.title ?? updated.title };
    if (updated.merged && updated.newVersion && updated.revision) {
      // That version as saved: what the editor shows as seen. Saved whatever happens to this read (a dropped connection, a
      // rename since): then it's just not shown.
      const version = await calls.version({ slug: updated.slug, revision: updated.revision, since: input.revision }).catch(() => undefined);
      if (version) {
        saved.version = version as NewestVersion;
      }
    }
    return { state: { saved }, at: updated.slug };
  } catch (error) {
    const { code, message } = calls.refusal(error);
    if (slug === null || !CHANGED.has(code)) {
      return { state: { error: message } };
    }
    // The newest version, shown beside the text (none if the article is gone since).
    const newest = (await calls.version({ slug }).catch(() => undefined)) as NewestVersion | undefined;
    if (!newest) {
      return { state: { error: message } };
    }
    // In the editor's words (not "reload it": that would lose the text; not the API's `revision`).
    return {
      state: {
        error:
          code === "changed"
            ? "Someone saved the article since you opened it. Your text is kept: compare it with the newest version, then save again."
            : code === "revision_required"
              ? "Tuti AI changed the article since you opened it. Your text is kept: compare it with the newest version, then save again."
              : message,
        newest: { ...newest, byAutopilot: code !== "changed" },
      },
    };
  }
}

/**
 * The article editor's saves (articles.create, articles.update): through tRPC in the page's save queue (useInOrder), the
 * page refreshed before they answer, or, saved at a new address (a draft's title, a slug set in Settings), that address
 * opened and refreshed (the docs' tree, which the navigation keeps, has the new name).
 */
export function useArticleEditorSaves(projectSlug: string) {
  const client = useTRPCClient();
  const inOrder = useInOrder();
  const router = useRouter();
  const project = projectSlug;
  /** After a save: at `saved`, not where it was (`slug`), its page opens; the page refreshed either way. */
  const after = (slug: string | null, saved: string) => {
    if (saved !== slug) {
      router.push(`/app/${project}/help-center/${saved}`);
    }
    router.refresh();
  };
  const calls: EditorCalls = {
    create: (input) => client.articles.create.mutate({ project, ...input }),
    update: (input) => client.articles.update.mutate({ project, ...input }),
    version: (input) => client.articles.version.query({ project, ...input }),
    refusal: (error) => ({ code: error instanceof TRPCClientError && error.shape ? String(error.data?.code ?? "") : "", message: errorMessage(error) }),
  };
  return {
    /** The editor's form: a new draft (`slug` null), or changes to article `slug`'s title and text (saveArticleForm). */
    save: (slug: string | null, formData: FormData): Promise<ArticleSaveState> =>
      inOrder(async () => {
        const { state, at } = await saveArticleForm(calls, slug, formData);
        if (at !== undefined) {
          after(slug, at);
        }
        return state;
      }),
    /** The article's Settings panel (articleSettingsInput). Not its title or text. `moved`: its page opened at the new address. */
    saveSettings: (slug: string, formData: FormData): Promise<{ error?: string; moved?: boolean }> =>
      inOrder(async () => {
        try {
          const { slug: at } = await client.articles.update.mutate({ project, ...articleSettingsInput(slug, formData) });
          after(slug, at);
          return { moved: at !== slug };
        } catch (error) {
          return { error: errorMessage(error) };
        }
      }),
  };
}
