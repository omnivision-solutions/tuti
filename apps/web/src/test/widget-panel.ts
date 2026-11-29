import type { Reaction } from "@/lib/reactions";
import type { createCaller } from "@/server/trpc/server";

import { callerNow } from "./helpers";
import { request } from "./next-headers";

/**
 * The widget panel's calls as its pages send them (server/operations/widget-panel.ts, through /api/trpc's context): as
 * the person a widget token is for (`Authorization: Widget <token>`, widgetCall), else the request's own cookie (actAs,
 * onPortal), from the portal's host (the request's, else the project's). Refusals are what the panel makes of them.
 */
async function call<T>(projectSlug: string, token: string | null, run: (caller: ReturnType<typeof createCaller>) => Promise<T>): Promise<T> {
  const host = request.host;
  // On the portal the panel is: public procedures (widgetSession.*) take the project from the request's host.
  request.host = host || `${projectSlug}.localhost:3100`;
  try {
    return await run(await caller(token));
  } finally {
    request.host = host;
  }
}

async function caller(token: string | null): Promise<ReturnType<typeof createCaller>> {
  const [{ createCaller }, { requestContext }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context")]);
  const headers = new Headers({
    ...request.headers,
    host: request.host,
    // From the panel's own page: the browser says so.
    "sec-fetch-site": "same-origin",
    ...(request.cookie && { cookie: request.cookie }),
    ...(token && { authorization: `Widget ${token}` }),
  });
  return createCaller(await requestContext(headers));
}

const message = (error: unknown) => ({ error: (error as Error).message });

/** widgetSession.signIn: who signed in, or `{ error }` (its refusal). */
export const widgetSignIn = (projectSlug: string, ssoToken: string) =>
  call(projectSlug, null, (c) => c.widgetSession.signIn({ token: ssoToken })).then(
    ({ person, refused }) => person ?? { error: refused ?? "" },
    message,
  );

/** widgetSession.signOut, on the portal at `projectSlug`. */
export const widgetSignOut = (projectSlug: string) => call(projectSlug, null, (c) => c.widgetSession.signOut({}));

/** widgetIdeas.list: none where it's refused (a private portal they may not read), as the panel shows. */
export const widgetIdeas = (projectSlug: string, token: string | null, mine = false) =>
  call(projectSlug, token, (c) => c.widgetIdeas.list({ project: projectSlug, mine })).then(
    ({ ideas }) => ideas,
    () => [],
  );

/** widgetIdeas.news: none where it's refused (a token that doesn't check out), as Home shows. */
export const widgetIdeaNews = (projectSlug: string, token: string) =>
  call(projectSlug, token, (c) => c.widgetIdeas.news({ project: projectSlug })).then(
    ({ news }) => news,
    () => [],
  );

/** changelog.myReactions: none where it's refused (nobody, or a portal they may not read), as the panel shows. */
export const widgetReacted = (projectSlug: string, token: string | null, number: number) =>
  call(projectSlug, token, (c) => c.changelog.myReactions({ project: projectSlug, number })).then(
    ({ reactions }) => reactions,
    (): Reaction[] => [],
  );

/** changelog.react as the widget's person: the entry's counts, or `{ error }`. */
export const widgetReact = (projectSlug: string, token: string | null, number: number, reaction: Reaction, reacted: boolean) =>
  call(projectSlug, token, (c) => c.changelog.react({ project: projectSlug, number, reaction, reacted })).then(({ reactions }) => ({ reactions }), message);

/** appWidget.token as the request's account (actAs): `{ token }`, `{}` while there's none to give, or `{ error }`. */
export const appWidgetToken = (): Promise<{ token?: string; error?: string }> =>
  callerNow()
    .then((c) => c.appWidget.token({}))
    .then(({ token }) => (token ? { token } : {}), message);
