"use client";

import { refusalOr, useTRPCClient } from "@/components/trpc";

/**
 * The team's actions on Autopilot's updates (any team role), through the codeChanges.* and codeChangeActions.*
 * procedures: each answers what happened, or `error` saying why not (a refusal's own words; anything else, this).
 */
const FAILED = "Something went wrong. Try again.";
const said = (error: unknown) => ({ error: refusalOr(error, FAILED) });

export function useAutopilotActions(projectSlug: string) {
  const client = useTRPCClient();
  const project = projectSlug;
  return {
    /** "Analyse anyway" (nothing to do) or "Analyse again" (failed): `queued` while it's still being analysed (on Hatchet the job runs later). */
    analyse: (id: string): Promise<{ error?: string; queued?: boolean }> =>
      client.codeChanges.analyse.mutate({ project, id }).then((change) => ({ queued: change.state === "analysing" }), said),
    /** "Resume all" on Home: every code change paused for want of credits; `failed`, those that stopped. */
    resume: (): Promise<{ error?: string; failed?: number }> => client.codeChanges.resume.mutate({ project }).then(({ failed }) => ({ failed }), said),
    /**
     * An article's edit approved (`revision`, the version reviewed, and `reviewedAs`), or a new article's draft created
     * (`collection`, the one picked instead of its place; `publishDraft`, published at once): `published`, whether it published; `notPublished`, why not when asked.
     */
    apply: (id: string, options: { revision?: string; reviewedAs?: "published" | "draft"; collection?: string | null; publishDraft?: boolean } = {}): Promise<{ error?: string; published?: boolean; notPublished?: string }> =>
      client.codeChangeActions.apply.mutate({ project, id, ...options }).then((applied) => {
        const { published, notPublished } = applied as { published?: boolean; notPublished?: string };
        return { published, notPublished };
      }, said),
    /** The review page's Approve of a post's update, with its comment (empty: none posted) and its version: `error`, why it didn't go. */
    approve: (update: { id: string; comment?: string; revision?: string }): Promise<{ error?: string }> =>
      client.codeChangeActions.applyMany.mutate({ project, actions: [update] }).then(({ results }) => {
        const failed = results.find((result) => result.status === "failed");
        return failed?.status === "failed" ? { error: failed.message } : {};
      }, said),
    /** Undo on an approved update: puts back what it changed. */
    undo: (id: string): Promise<{ error?: string }> => client.codeChangeActions.undo.mutate({ project, id }).then(() => ({}), said),
    /** Dismissed, with why; `revision`, a post's whole update as reviewed (any string: one that isn't a version is refused). */
    dismiss: (id: string, reason?: string, revision?: string): Promise<{ error?: string }> =>
      client.codeChangeActions.dismiss
        .mutate({ project, id, ...(reason?.trim() && { reason }), ...(revision !== undefined && { revision }) })
        .then(() => ({}), said),
    /** Publish now: scheduled updates applied at once. */
    publishNow: (ids: string[]): Promise<{ error?: string }> => client.codeChangeActions.publishSeveralNow.mutate({ project, ids }).then(() => ({}), said),
    /** Stop: scheduled updates wait for the team instead. */
    stop: (ids: string[]): Promise<{ error?: string }> => client.codeChangeActions.stopSeveral.mutate({ project, ids }).then(() => ({}), said),
  };
}
