import { redirectFrom, redirectKey } from "@/lib/portal-redirects";

/** Settings → Help center's Old addresses with a new redirect's old address filled in: Broken links' "Add redirect". */
export const redirectLink = (project: string, oldPath: string) => `/app/${project}/settings/help-center?redirect=${encodeURIComponent(oldPath)}#redirects`;

/** Help center's `?redirect=`: a path on the portal a redirect can take (as it's saved), else null. */
export function redirectPrefill(param: string | string[] | undefined): string | null {
  if (typeof param !== "string" || !param.startsWith("/") || param.length > 2000) {
    return null;
  }
  const parsed = redirectFrom(param);
  return "from" in parsed ? parsed.from : null;
}

/**
 * A broken link to a missing docs page (`<portal address>/help/<slug>`, under a team's site's path too) as the portal's
 * own path, for redirectLink: `/help/<slug>`, whatever trailing slash, query or #heading it was written with.
 */
export const missingPagePath = (url: string) => `/help/${redirectKey(new URL(url).pathname).split("/").pop()}`;
