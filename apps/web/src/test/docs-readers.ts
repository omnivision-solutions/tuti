import { readerDocsAs } from "./ask-ai";

/**
 * The portal's and the widget's readers as their pages call readerDocs.* (components/article-feedback.tsx,
 * components/docs-search-calls.ts), with the request's own cookies (actAs, onPortal) from the portal's host.
 */

/** "Was this helpful?": `{}`, or `{ error }` with the refusal's message. */
export async function answerArticle(projectSlug: string, slug: string, helpful: boolean, comment?: string): Promise<{ error?: string }> {
  return (await readerDocsAs(projectSlug))
    .answer({ project: projectSlug, slug, helpful, ...(comment !== undefined && { comment }) })
    .then(() => ({}))
    .catch((error: Error) => ({ error: error.message }));
}

/** A view: counted or not, it never fails the page. */
export async function countArticleView(projectSlug: string, slug: string): Promise<void> {
  await (await readerDocsAs(projectSlug)).view({ project: projectSlug, slug }).catch(() => {});
}

/** The search box's results as the reader types; a refusal throws, as the box's call does. */
export async function searchDocsAsTyped(projectSlug: string, q: string, { operations = false }: { operations?: boolean } = {}) {
  return (await (await readerDocsAs(projectSlug)).search({ project: projectSlug, q, operations })).results;
}

/** A search counted in the team's insights: counted or not, it never fails the page. */
export async function logDocsSearch(projectSlug: string, q: string, results: number): Promise<void> {
  await (await readerDocsAs(projectSlug)).logSearch({ project: projectSlug, q, results }).catch(() => {});
}
