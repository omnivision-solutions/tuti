import { LANGUAGE } from "@/lib/language-addresses";

import { readerDocsAs } from "./ask-ai";
import { request } from "./next-headers";

/**
 * The portal's and the widget's readers as their pages call readerDocs.* (components/article-feedback.tsx,
 * components/docs-search-calls.ts), with the request's own cookies (actAs, onPortal) from the portal's host. As at
 * /api/trpc: the page's language only as the call says it (readerDocsAs), never the proxy's headers for a page's address.
 */
async function asCalled<T>(projectSlug: string, call: (readerDocs: Awaited<ReturnType<typeof readerDocsAs>>) => Promise<T>): Promise<T> {
  const readerDocs = await readerDocsAs(projectSlug);
  const page = request.headers;
  request.headers = Object.fromEntries(Object.entries(page).filter(([name]) => !Object.values<string>(LANGUAGE).includes(name)));
  try {
    return await call(readerDocs);
  } finally {
    request.headers = page;
  }
}

/** "Was this helpful?": `{}`, or `{ error }` with the refusal's message. */
export async function answerArticle(projectSlug: string, slug: string, helpful: boolean, comment?: string): Promise<{ error?: string }> {
  return asCalled(projectSlug, (readerDocs) =>
    readerDocs
      .answer({ project: projectSlug, slug, helpful, ...(comment !== undefined && { comment }) })
      .then(() => ({}))
      .catch((error: Error) => ({ error: error.message })),
  );
}

/** A view: counted or not, it never fails the page. */
export async function countArticleView(projectSlug: string, slug: string): Promise<void> {
  await asCalled(projectSlug, (readerDocs) => readerDocs.view({ project: projectSlug, slug }).catch(() => {}));
}

/** The search box's results as the reader types; a refusal throws, as the box's call does. */
export async function searchDocsAsTyped(projectSlug: string, q: string, { operations = false }: { operations?: boolean } = {}) {
  return asCalled(projectSlug, async (readerDocs) => (await readerDocs.search({ project: projectSlug, q, operations })).results);
}

/** A search counted in the team's insights: counted or not, it never fails the page. */
export async function logDocsSearch(projectSlug: string, q: string, results: number): Promise<void> {
  await asCalled(projectSlug, (readerDocs) => readerDocs.logSearch({ project: projectSlug, q, results }).catch(() => {}));
}
