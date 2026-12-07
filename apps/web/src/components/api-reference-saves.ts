"use client";

import { TRPCClientError } from "@trpc/client";
import { useRouter } from "next/navigation";

import { useState } from "react";

import { errorMessage, queue, useInOrder, useTRPCClient } from "@/components/trpc";

/** What a new spec did, for the toast: how many operations it added and removed, and whether anything changed. */
type Changes = { added?: number; removed?: number; changed?: boolean };
type Refused = { error?: string };
/** A file on GitHub: one of the project's repositories, its path, and a branch. */
type GithubFile = { repoId: number; path: string; ref?: string };
/** The add dialog's answer: the new reference's slug, or why not and which of its fields that's about. */
type Added = Refused & { slug?: string; field?: "name" | "spec" | "url" | "github" | "tab" };

/** What a call that never got an answer (offline, a proxy's page) says, by what it was doing, as the page always has. */
const UNREACHED = {
  save: "Couldn't save that. Try again.",
  sync: "Couldn't sync. Try again.",
  upload: "Couldn't upload that file. Try again.",
  address: "Couldn't read that address. Try again.",
  file: "Couldn't read that file. Try again.",
  repositories: "Couldn't list the repositories. Try again.",
};

/** A sync that read nothing and said nothing: another finished first (the page shows what it read), or the address changed. */
const SYNC_LOST = "Another sync finished first. The page shows what it read.";

/** The input field a refusal is about (the router's input check names it, OperationError's `field`). */
const fieldOf = (error: unknown) => (error instanceof TRPCClientError ? (error.data as { field?: string } | undefined)?.field : undefined);

/**
 * An API reference's saves and reads in the app (the apiReferences.* operations, through tRPC): each save in the page's
 * order (useInOrder), the page refreshed once it's done and before it answers (AGENTS.md), with what it says or why it
 * was refused, as the reference's page, Settings and add dialog show them.
 */
export function useApiReferenceSaves(projectSlug: string) {
  const client = useTRPCClient();
  const inOrder = useInOrder();
  // A spec's read (a sync, a new version, an add) can take long, or hang on a dropped connection: in a queue of its own,
  // never holding back the page's other saves (the docs' tree, an article's editor) in the shared one.
  const [reads] = useState(queue);
  const router = useRouter();
  const project = projectSlug;
  const save = <T, A extends object = Refused>(
    call: () => Promise<T>,
    answer: (result: T) => A & Refused = () => ({}) as A & Refused,
    unreached = UNREACHED.save,
    inQueue = inOrder,
  ): Promise<A & Refused> =>
    inQueue(call).then(
      (result) => {
        router.refresh();
        return answer(result);
      },
      (error: unknown) => ({ error: errorMessage(error, unreached) }) as A & Refused,
    );
  const synced = (result: { changes: Changes | null; failure: string | null }): Changes & Refused => result.changes ?? { error: result.failure ?? SYNC_LOST };
  const asked = <T, A extends object>(call: Promise<T>, answer: (result: T) => A, unreached: string): Promise<Partial<A> & Refused> =>
    call.then(answer, (error: unknown) => ({ error: errorMessage(error, unreached) }) as Partial<A> & Refused);
  return {
    /** A switch on Endpoints: operation or group `key` on or off the help center. */
    setShown: (slug: string, what: "operation" | "group", key: string, on: boolean) =>
      save(() => client.apiReferences.update.mutate({ project, slug, ...(what === "group" ? (on ? { showGroups: [key] } : { hideGroups: [key] }) : on ? { show: [key] } : { hide: [key] }) })),
    /** The team has opened Endpoints and seen operations `keys` as new: they aren't any more. */
    markSeen: (slug: string, keys: string[]) => save(() => client.apiReferences.update.mutate({ project, slug, seen: keys })),
    /** "Unpublish" and "Publish" under More. */
    setPublished: (slug: string, published: boolean) => save(() => client.apiReferences.update.mutate({ project, slug, published })),
    /** "Delete" under More. */
    remove: (slug: string) => save(() => client.apiReferences.delete.mutate({ project, slug })),
    /** "Upload new version": the form's `spec` file replaces the reference's spec. */
    replaceSpec: async (slug: string, formData: FormData) => {
      const file = formData.get("spec");
      const spec = typeof file === "string" ? file : ((await file?.text()) ?? "");
      return save(() => client.apiReferences.replace.mutate({ project, slug, spec }), (result) => result.changes, UNREACHED.upload, reads);
    },
    /** "Sync now": read it again from where it's read. */
    syncNow: (slug: string) => save(() => client.apiReferences.sync.mutate({ project, slug }), synced, UNREACHED.sync, reads),
    /** Settings' Source: read from `url` from now on, once it's read there. */
    changeUrl: (slug: string, url: string) => save(() => client.apiReferences.sync.mutate({ project, slug, url }), synced, UNREACHED.save, reads),
    /** Settings' Source: read from this file on GitHub from now on; only the parts given change. */
    changeGithub: (slug: string, github: Partial<GithubFile>) => save(() => client.apiReferences.sync.mutate({ project, slug, github }), synced, UNREACHED.save, reads),
    /** Settings' Save, and its controls that save as they change. A new slug goes to Settings at the new address. */
    saveSettings: (slug: string, changes: { name?: string; newSlug?: string; baseUrl?: string | null; treeStyle?: "folders" | "headings" | "entry"; groupOrder?: string[]; tryIt?: boolean }) =>
      inOrder(() => client.apiReferences.update.mutate({ project, slug, ...changes })).then(
        (saved): Refused => {
          // A new address leaves none at the old one: its Settings are at the new one, the refresh after it (the router runs
          // them in turn), so the docs' tree, which the navigation keeps, has its new name and link, and the old address is
          // never asked for again (it would send the page to Docs). Both before the save answers, inside its action.
          if (saved.slug !== slug) {
            router.push(`/app/${project}/help-center/references/${saved.slug}/settings`);
          }
          router.refresh();
          return {};
        },
        (error: unknown) => ({ error: errorMessage(error, UNREACHED.save) }),
      ),
    /** The add dialog's GitHub panel: the repositories the project added, to pick one. */
    listRepositories: () => asked(client.githubRepositories.list.query({ project }), ({ repositories }) => ({ repositories: repositories.map(({ id, fullName }) => ({ id, fullName })) }), UNREACHED.repositories),
    /** The add dialog's Fetch from an address: the name it suggests, or why it can't be added. Nothing is stored. */
    previewUrl: (url: string) => asked(client.apiReferences.preview.mutate({ project, url }), ({ suggests }) => ({ suggests }), UNREACHED.address),
    /** The add dialog's Fetch from GitHub: the name it suggests and the branch it read. Nothing is stored. */
    previewGithub: ({ ref, ...file }: GithubFile) =>
      // No branch typed: the repository's default one (an empty one is none, as adding it takes it).
      asked(client.apiReferences.preview.mutate({ project, github: { ...file, ...(ref && { ref }) } }), ({ suggests, ref: read }) => ({ suggests, ref: read }), UNREACHED.file),
    /**
     * The add dialog: a new reference from a spec's text, its address or its file on GitHub, in tab `tab`, for its page
     * (`slug`). A refusal says which of the dialog's fields it's about (`field`), so the reason shows there: the name or
     * the tab when the check names them, else the spec or its address.
     */
    add: (input: { name: string; tab?: string } & ({ spec: string } | { url: string } | { github: GithubFile })) =>
      reads(() => client.apiReferences.create.mutate({ project, ...input })).then(
        ({ slug }): Added => {
          // The page again before the dialog goes to the new one: the docs' tree (which a navigation keeps) has its row.
          router.refresh();
          return { slug };
        },
        (error: unknown): Added => {
          const named = fieldOf(error);
          const source = "url" in input ? "url" : "github" in input ? "github" : "spec";
          return { error: errorMessage(error, UNREACHED.save), field: named === "name" || named === "tab" ? named : source };
        },
      ),
  };
}
