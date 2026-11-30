import type { createCaller } from "@/server/trpc/server";

import { headers, request } from "./next-headers";

/**
 * A portal page's own settings as its components send them, through /api/trpc's context: the reader's email settings on
 * their Account (components/email-settings.tsx) and the header's language switcher (components/portal-language.tsx). As
 * the request's own cookies (actAs, onPortal), on the portal's host (the request's, else the project's); from a
 * language's address (the proxy's headers a test sets), the call says the page's language, as the portal's tRPC client
 * does. Each answers what the component makes of it: `{ error }` with the refusal's message.
 */
async function call<T>(projectSlug: string, run: (caller: ReturnType<typeof createCaller>) => Promise<T>): Promise<T> {
  const [{ createCaller }, { requestContext }, { PAGE_LANGUAGE_HEADER }] = await Promise.all([
    import("@/server/trpc/server"),
    import("@/server/trpc/context"),
    import("@/lib/language-addresses"),
  ]);
  const host = request.host;
  // On the portal: the switcher (`access: "public"`) takes the project from the request's host.
  request.host = host || `${projectSlug}.localhost:3100`;
  try {
    const said = await headers();
    // From the page itself: the browser says so.
    said.set("sec-fetch-site", "same-origin");
    if (said.get("x-tuti-language-prefix")) {
      said.set(PAGE_LANGUAGE_HEADER, said.get("x-tuti-language") ?? "");
    }
    return await run(createCaller(await requestContext(said)));
  } finally {
    request.host = host;
  }
}

const refused = (error: Error): { error: string } => ({ error: error.message });

/** emailPreferences.update for one switch: `{}`, with `changelog` (where the changelog reaches them now) for "Email me nothing". */
export const setEmailPreference = (
  projectSlug: string,
  setting: "ownPosts" | "followedPosts" | "unsubscribed" | "changelog",
  on: boolean,
): Promise<{ changelog?: boolean; error?: string }> =>
  call(projectSlug, (c) => c.emailPreferences.update({ project: projectSlug, [setting]: on })).then(
    (now): { changelog?: boolean; error?: string } => (setting === "unsubscribed" ? { changelog: now.changelog } : {}),
    refused,
  );

/** readerLanguage.choose: `{}`, or `{ path }` (the same page in that language, where it's built here), or `{ error }`. */
export const chooseLanguage = (projectSlug: string, code: string, at?: { from: string; path: string }): Promise<{ path?: string; error?: string }> =>
  call(projectSlug, (c) => c.readerLanguage.choose({ code, at })).then(
    ({ path }): { path?: string; error?: string } => (path ? { path } : {}),
    refused,
  );
