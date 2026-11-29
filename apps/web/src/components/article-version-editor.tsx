"use client";

import { TRPCClientError } from "@trpc/client";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";

import { ChangelogVersionEditor } from "@/components/changelog-languages";
import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";
import { articleVersionInput } from "@/lib/docs-forms";

type EditorProps = ComponentProps<typeof ChangelogVersionEditor>;

/**
 * An article's version in another language, in the version editor (ChangelogVersionEditor): its Save (and Publish),
 * Keep up to date and Update those sections through tRPC (articles.saveVersion, articles.keepTranslationUpToDate,
 * articles.updateTranslation) in the page's save queue, the page read again before each answers.
 */
export function ArticleVersionEditor({
  projectSlug,
  articleSlug,
  language,
  sections,
  readVersion,
  ai,
  behind,
  ...editor
}: Omit<EditorProps, "projectSlug" | "save" | "keep" | "behind" | "kind"> & {
  projectSlug: string;
  articleSlug: string;
  language: string;
  /** The sections behind the default language the page showed, and the read they're from (Update those sections). */
  sections: string[];
  readVersion: string;
  /** Update those sections is offered (AI on). */
  ai: boolean;
  behind: Omit<NonNullable<EditorProps["behind"]>, "update">;
}) {
  const client = useTRPCClient();
  const inOrder = useInOrder();
  const router = useRouter();
  const project = projectSlug;
  const slug = articleSlug;
  const code = language as "de";
  /** A save in the page's order, the page read again before it answers; refused, why (with the operation's code). */
  const saved = async <T,>(call: () => Promise<T>): Promise<{ result?: T; error?: string; code?: string }> => {
    try {
      const result = await inOrder(call);
      router.refresh();
      return { result };
    } catch (error) {
      return { error: errorMessage(error), code: error instanceof TRPCClientError && error.shape ? String(error.data?.code ?? "") : undefined };
    }
  };
  const save: EditorProps["save"] = async (_state, formData) => {
    const { result, error } = await saved(() =>
      client.articles.saveVersion.mutate({ project, slug, language: code, ...articleVersionInput(formData) }),
    );
    return error ? { error } : { version: result!.version };
  };
  const keep: EditorProps["keep"] = async (on, version) => {
    const { result, error, code: refused } = await saved(() => client.articles.keepTranslationUpToDate.mutate({ project, slug, language: code, keepUpToDate: on, version }));
    // Changed meanwhile (translated again, saved by someone): the editor reads the page again, or keeps what's typed.
    return error ? { error, ...(refused === "changed" && { changed: true }) } : { version: result!.version };
  };
  // Against the read the sections were shown from: an edit saved since is refused rather than replaced.
  const update = async () => {
    const { error } = await saved(() => client.articles.updateTranslation.mutate({ project, slug, language: code, sections, version: readVersion }));
    return error ? { error } : {};
  };
  return <ChangelogVersionEditor {...editor} kind="article" projectSlug={projectSlug} save={save} keep={keep} behind={{ ...behind, update: ai ? update : null }} />;
}
