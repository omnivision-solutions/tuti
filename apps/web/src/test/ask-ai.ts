import type { WidgetAuth } from "@/server/widget-person";

import { request } from "./next-headers";

/**
 * "Ask AI" as the portal's and the widget's pages send it (components/ask-ai-calls.ts): readerDocs.* through
 * /api/trpc's context, as the request's own cookies (actAs, onPortal) from the portal's host, or for "Ask a person" in
 * the widget as whoever the panel says is here (`who`). From a language's address (the proxy's headers a test sets on
 * `request.headers`), the call says the page's language, as the app's tRPC client does. Each answers what it did, or
 * `{ error }` with the refusal's message (and its `code`, as the browser gets it).
 */

/** readerDocs.* as the page calls them (see above). */
export async function readerDocsAs(projectSlug: string, who: WidgetAuth = {}) {
  const [{ createCaller }, { requestContext }, { PAGE_LANGUAGE_HEADER }] = await Promise.all([
    import("@/server/trpc/server"),
    import("@/server/trpc/context"),
    import("@/lib/language-addresses"),
  ]);
  const language = request.headers["x-tuti-language-prefix"] ? request.headers["x-tuti-language"] : undefined;
  const headers = new Headers({
    ...(request.userAgent && { "user-agent": request.userAgent }),
    host: request.host || `${projectSlug}.localhost:3100`,
    // From the page itself: the browser says so.
    "sec-fetch-site": "same-origin",
    ...(request.cookie && { cookie: request.cookie }),
    ...(language && { [PAGE_LANGUAGE_HEADER]: language }),
    ...(who.token ? { authorization: `Widget ${who.token}` } : who.visitor ? { authorization: `Visitor ${who.visitor}` } : {}),
  });
  return createCaller(await requestContext(headers)).readerDocs;
}

/** The refusal as the browser gets it: its message, and the operation's own code where it has one (init.ts's errorFormatter). */
const refused = (error: unknown): { error: string; code?: string } => {
  const { message, code, cause } = error as { message: string; code?: string; cause?: { code?: unknown } };
  return { error: message, code: typeof cause?.code === "string" ? cause.code : code };
};

export async function askDocs(projectSlug: string, question: string, from: "portal" | "widget" = "portal", followUpTo?: string) {
  return (await readerDocsAs(projectSlug)).ask({ project: projectSlug, q: question, from, followUpTo }).catch(refused);
}

export async function rateDocsAnswer(projectSlug: string, questionId: string, helpful: boolean): Promise<{ error?: string }> {
  return (await readerDocsAs(projectSlug))
    .rate({ project: projectSlug, questionId, helpful })
    .then(() => ({}))
    .catch((error) => ({ error: refused(error).error }));
}

export async function escalateDocs(
  projectSlug: string,
  questionId: string,
  email: string,
  note: string,
  from: "portal" | "widget" = "portal",
  who: WidgetAuth = {},
): Promise<{ error?: string; conversation?: number; visitor?: string }> {
  return (await readerDocsAs(projectSlug, who)).escalate({ project: projectSlug, questionId, email, note, from }).catch((error) => ({ error: refused(error).error }));
}
