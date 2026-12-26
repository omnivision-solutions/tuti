"use client";

import { TRPCClientError } from "@trpc/client";
import { useRouter } from "next/navigation";

import { errorMessage, useInOrder, useTRPCClient } from "@/components/trpc";

/** An article action's answer: nothing, or why it was refused, with the operation's code ("edits_required", "forbidden"; "unreachable": no answer). */
export type ArticleActionResult = { error?: string; code?: string };

/**
 * A refusal's code: an operation's own, lower case (the error formatter's `data.code`: "not_found" is one article gone);
 * else the router's, in capitals, lowered, but its NOT_FOUND (the project isn't the caller's: off the team now) is
 * "forbidden", which stops the publish queue's batch, as the server actions' refusal did. No answer: "unreachable".
 */
const codeOf = (error: unknown) => {
  if (!(error instanceof TRPCClientError && error.shape)) {
    return "unreachable";
  }
  const code = String(error.data?.code ?? "");
  return code === "NOT_FOUND" ? "forbidden" : code.toLowerCase() || undefined;
};

/**
 * An article's actions (the articles.* operations): publish, its changes' publish and discard, unpublish, delete,
 * screenshots and restore, each through tRPC in the page's order (useInOrder), the page refreshed (or, deleted, the docs
 * opened) before it answers, so a caller awaiting it in its transition refreshes inside it (AGENTS.md). `refresh` false:
 * the caller, saving several in one transition, calls the answer's `refresh` once after the last.
 */
export function useArticleSaves(projectSlug: string, { refresh = true }: { refresh?: boolean } = {}) {
  const client = useTRPCClient();
  const inOrder = useInOrder();
  const router = useRouter();
  const project = projectSlug;
  const save = (call: () => Promise<unknown>, then = refresh ? () => router.refresh() : () => {}): Promise<ArticleActionResult> =>
    inOrder(call).then(
      () => {
        then();
        return {};
      },
      // No answer at all (the connection dropped): said so, as the publish queue's summary lists it.
      (error: unknown) => ({ error: errorMessage(error, "Couldn't reach the server"), code: codeOf(error) }),
    );
  return {
    refresh: () => router.refresh(),
    /** Publish a draft; `edits`: the Autopilot edits reviewed with it (one landing since refuses it); `revision`: the newest version reviewed, null if none existed. */
    publish: (slug: string, edits?: string[], revision?: string | null) => save(() => client.articles.publish.mutate({ project, slug, edits, revision })),
    /** "Publish changes": if they're still those saved at `savedAt` (and `revision`, the newest reviewed). */
    publishChanges: (slug: string, savedAt?: string, revision?: string | null) => save(() => client.articles.publishChanges.mutate({ project, slug, savedAt, revision })),
    /** "Discard changes": if they're still those saved at `savedAt`. */
    discardChanges: (slug: string, savedAt?: string) => save(() => client.articles.discardChanges.mutate({ project, slug, savedAt })),
    unpublish: (slug: string) => save(() => client.articles.unpublish.mutate({ project, slug })),
    /** Deleted: the docs' home opens (its page is gone), then refreshed: the docs' tree, which the navigation keeps, loses it. */
    delete: (slug: string) =>
      save(
        () => client.articles.delete.mutate({ project, slug }),
        () => {
          router.push(`/app/${project}/help-center`);
          router.refresh();
        },
      ),
    /** "Take screenshots": the "[Screenshot: …]" lines confirmed, filled in the background. */
    takeScreenshots: (slug: string, shows: string[]) => save(() => client.articles.takeScreenshots.mutate({ project, slug, shots: shows.map((show) => ({ show })) })),
    /**
     * Restores version `revision` of article `slug` (or the deleted article whose newest version it is), dismissing
     * `dismissEdits`. One that takes out Autopilot's waiting edits answers `confirm`, naming them, to restore anyway
     * with those; none left by then (decided meanwhile), it's restored as asked. Restored: its slug now.
     */
    restore: async (slug: string, revision: string, dismissEdits: string[] = []): Promise<ArticleActionResult & { slug?: string; confirm?: { message: string; edits: string[] } }> => {
      let restored: string | undefined;
      const restore = (dismiss: string[]) =>
        save(async () => {
          restored = (await client.articles.restore.mutate({ project, slug, revision, ...(dismiss.length > 0 && { dismissEdits: dismiss }) })).slug;
        });
      const result = await restore(dismissEdits);
      if (result.code !== "edits_waiting") {
        return result.error ? result : { slug: restored };
      }
      // The names and ids from one look, so what's confirmed is what's named (one landing after it is named next time).
      const taken = await client.articles.restoreTakesOut.query({ project, slug, revision }).catch((error: unknown) => ({ error: errorMessage(error) }));
      if ("error" in taken) {
        return taken;
      }
      if (taken.message) {
        return { confirm: { message: taken.message, edits: taken.edits } };
      }
      const again = await restore(dismissEdits);
      return again.error ? again : { slug: restored };
    },
  };
}
