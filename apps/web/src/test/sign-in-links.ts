import { isLanguage } from "@tuti/shared";

import { resolveHost } from "@/lib/hosts";
import { PAGE_LANGUAGE_HEADER } from "@/lib/language-addresses";
import { BASE_HEADER } from "@/lib/portal-base";

import { request } from "./next-headers";
import { said } from "./team";

/**
 * A portal's sign-in links (signInLinks.*) through tRPC as its pages call them, on the portal the request came to: the
 * host a test set (a custom domain, a portal under a site's path), or else (none, or the app's) `slug`'s own. What they
 * answer, or `{ error }`.
 */
async function onPortal<T>(slug: string | null, call: () => Promise<T>): Promise<T> {
  const host = request.host;
  // On the app's host with a portal's path (Tuti's own portal, BASE_HEADER), the test's host stands.
  if (slug && (!host || (resolveHost(host).kind === "app" && request.headers[BASE_HEADER] === undefined))) {
    request.host = `${slug}.localhost:3100`;
  }
  try {
    return await call();
  } finally {
    request.host = host;
  }
}

/** The caller as the portal's page calls: the session's, with the page's language its tRPC client says (PAGE_LANGUAGE_HEADER). */
export async function portalCaller() {
  const [{ createCaller }, { sessionContext }, { getSession }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context"), import("@/server/session")]);
  const said = request.headers[PAGE_LANGUAGE_HEADER] ?? "";
  return createCaller({ ...sessionContext(await getSession()), ...(isLanguage(said) && { pageLanguage: said }) });
}

/** "Email me a sign-in link", as the portal's sign-in form sends it. */
export const emailSignInLink = (slug: string, next: string, form: FormData) =>
  onPortal(slug, async () => {
    const name = form.get("name");
    return said((await portalCaller()).signInLinks.send({ email: String(form.get("email") ?? ""), ...(typeof name === "string" && { name }), next }));
  });

/** "Sign in" on the page the link opens: where to go next (on the host the test set). */
export const confirmSignInLink = async (form: FormData) =>
  onPortal(null, async () => (await portalCaller()).signInLinks.confirm({ token: String(form.get("token") ?? ""), next: String(form.get("next") ?? "") }));
