import { cookies, headers } from "next/headers";

import { PREVIEW_READER_COOKIE, teamPreview } from "@/server/auth/portal-readers";
import { entryLanguageAsked } from "@/server/changelog-queries";
import { pageLanguages } from "@/server/language-addresses";

/**
 * Whether this request may have the portal's files in the language it asks for: the default or a live one, or another
 * for the team's preview only, as proxy.ts checks before it says the language. Asked through /api/trpc, which proxy.ts
 * passes as it came, the language headers are the caller's own.
 */
export async function mayReadLanguage(slug: string): Promise<boolean> {
  const asked = await entryLanguageAsked();
  if (!asked || (await pageLanguages(slug))?.live.some((code) => code === asked)) {
    return true;
  }
  return teamPreview(slug, await headers(), (await cookies()).get(PREVIEW_READER_COOKIE)?.value);
}
