import { TRPCError } from "@trpc/server";

import { OperationError } from "@/server/operations/define";

/**
 * An API reference's saves and reads as its page, Settings and add dialog send them (components/api-reference-saves.ts):
 * the apiReferences.* procedures through the router, as whoever actAs() signed in, with what each answers or why it was
 * refused (its message), as the screens show them.
 */

async function caller() {
  const [{ createCaller }, { sessionContext }, { getSession }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context"), import("@/server/session")]);
  return createCaller(sessionContext(await getSession()));
}

/** What a call answers (`answer` of its result), or its refusal's message. */
async function said<T, A extends object>(call: () => Promise<T>, answer: (result: T) => A = () => ({}) as A): Promise<A | { error: string }> {
  try {
    return answer(await call());
  } catch (error) {
    return { error: (error as Error).message };
  }
}

type Changes = { changes: { added: number; removed: number; changed: boolean } | null; failure?: string | null };
const synced = (result: Changes) => result.changes ?? { error: result.failure ?? "Another sync finished first. The page shows what it read." };

export const setApiReferenceShown = async (project: string, slug: string, what: "operation" | "group", key: string, on: boolean) => {
  const c = await caller();
  return said(() => c.apiReferences.update({ project, slug, ...(what === "group" ? (on ? { showGroups: [key] } : { hideGroups: [key] }) : on ? { show: [key] } : { hide: [key] }) }));
};
export const markApiReferenceSeen = async (project: string, slug: string, keys: string[]) => {
  const c = await caller();
  return said(() => c.apiReferences.update({ project, slug, seen: keys }));
};
export const setApiReferencePublished = async (project: string, slug: string, published: boolean) => {
  const c = await caller();
  return said(() => c.apiReferences.update({ project, slug, published }));
};
export const deleteApiReference = async (project: string, slug: string) => {
  const c = await caller();
  return said(() => c.apiReferences.delete({ project, slug }));
};
export const replaceApiReferenceSpec = async (project: string, slug: string, form: FormData) => {
  const c = await caller();
  const file = form.get("spec");
  const spec = typeof file === "string" ? file : ((await file?.text()) ?? "");
  return said(() => c.apiReferences.replace({ project, slug, spec }), (result) => result.changes);
};
export const syncApiReferenceNow = async (project: string, slug: string) => {
  const c = await caller();
  return said(() => c.apiReferences.sync({ project, slug }), synced);
};
export const changeApiReferenceUrl = async (project: string, slug: string, url: string) => {
  const c = await caller();
  return said(() => c.apiReferences.sync({ project, slug, url }), synced);
};
export const changeApiReferenceGithub = async (project: string, slug: string, github: { repoId?: number; path?: string; ref?: string }) => {
  const c = await caller();
  return said(() => c.apiReferences.sync({ project, slug, github }), synced);
};
export const listApiReferenceRepositories = async (project: string) => {
  const c = await caller();
  return said(() => c.githubRepositories.list({ project }), ({ repositories }) => ({ repositories: repositories.map(({ id, fullName }) => ({ id, fullName })) }));
};
export const previewApiReferenceUrl = async (project: string, url: string) => {
  const c = await caller();
  return said(() => c.apiReferences.preview({ project, url }), ({ suggests }) => ({ suggests }));
};
export const previewApiReferenceGithub = async (project: string, github: { repoId: number; path: string; ref?: string }) => {
  const c = await caller();
  return said(() => c.apiReferences.preview({ project, github }), ({ suggests, ref }) => ({ suggests, ref }));
};

/**
 * The add dialog's Add, from its form (`name`, `tab`, and `spec`, `url` or `repoId`/`path`/`ref`), with the field a
 * refusal is about as the dialog shows it: the name or the tab when the router names them (OperationError's `field`),
 * else the spec or its address.
 */
export const addApiReference = async (project: string, form: FormData) => {
  const c = await caller();
  const text = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : undefined;
  };
  const file = form.get("spec");
  const repoId = text("repoId");
  const input = {
    name: text("name") ?? "",
    ...(text("tab") && { tab: text("tab") }),
    ...(text("url") !== undefined
      ? { url: text("url")! }
      : repoId !== undefined
        ? { github: { repoId: Number(repoId), path: text("path") ?? "", ...(text("ref") && { ref: text("ref") }) } }
        : { spec: typeof file === "string" ? file : ((await file?.text()) ?? "") }),
  };
  try {
    return { slug: (await c.apiReferences.create({ project, ...input })).slug };
  } catch (error) {
    const named = error instanceof TRPCError && error.cause instanceof OperationError ? error.cause.field : undefined;
    const source = "url" in input ? "url" : "github" in input ? "github" : "spec";
    return { error: (error as Error).message, field: named === "name" || named === "tab" ? named : source };
  }
};
