import { cookies, headers } from "next/headers";

import { PREVIEW_READER_COOKIE, teamPreview } from "@/server/auth/portal-readers";
import { pageLanguages } from "@/server/language-addresses";
import { portalLanguage } from "@/lib/portal-request";

/**
 * Whether this request may have the portal's files in the language it asks for: the default or a live one, or another
 * for the team's preview only, as proxy.ts checks before it says the language. proxy.ts sets the language headers only on
 * the portal's pages and files (servePortal) and drops a request's own anywhere else, /api/trpc included; this holds
 * whatever is in front of the router all the same.
 */
export async function mayReadLanguage(slug: string): Promise<boolean> {
  return (await askedLanguageLive(slug)) || teamPreview(slug, await headers(), (await cookies()).get(PREVIEW_READER_COOKIE)?.value);
}

/** Whether the language this request asks for is for everyone: the default or a live one (else it's the team's preview). */
export async function askedLanguageLive(slug: string): Promise<boolean> {
  // Against the project's own default, never the request's: that's a header too.
  const { language } = await portalLanguage().catch(() => ({ language: null }));
  const languages = await pageLanguages(slug);
  return !language || language === languages?.default || !!languages?.live.some((code) => code === language);
}
