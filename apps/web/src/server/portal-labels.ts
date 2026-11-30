import { labelIn, textIn } from "@tuti/jobs";

import type { DocsHome, LookLink } from "@/lib/portal-look";
import { portalLanguage } from "@/lib/portal-request";

/**
 * Names the team gives boards, for this portal page (docs/plan.md, Languages, L14; as L9 does a collection's): a board's
 * name and description in the page's language where they're translated and current (labelIn), marked with that language's
 * `lang`; else the team's, marked with the team's (the project's default). Off the portal (no page language), the team's,
 * with no `lang`. `languages`: the page's and the project's, for a call that isn't the page's own request (a procedure's,
 * which has the page's language from its context: proxy.ts's headers are only on the page's).
 */
export async function boardNames(languages?: { language: string | null; defaultLanguage: string | null }) {
  const { language, defaultLanguage } = languages ?? (await portalLanguage().catch(() => ({ language: null, defaultLanguage: null })));
  // Its description required (null for none): a translation is current only for the name and description it was made from.
  return <T extends { name: string; description: string | null; translations: unknown }>(board: T): T & { lang?: string } => {
    const translated = labelIn({ ...board, description: board.description ?? "" }, language);
    if (translated) {
      // Its description there too (none where it has none there: never the team's beside a translated name).
      return { ...board, name: translated.name, description: translated.description || null, lang: language! };
    }
    return { ...board, lang: defaultLanguage ?? undefined };
  };
}

/**
 * The docs home's title and subtitle in `language` where they're translated and current (docs/plan.md, Languages, L15),
 * with that language as its `lang`; else the team's, as they are (marked with the team's language by the page). None
 * where the team has neither.
 */
export function docsHomeIn(home: DocsHome, translations: unknown, language: string | null | undefined): DocsHome {
  // Without words of the team's, the portal's own (already in the reader's language), whatever translation is left.
  if (!home.title && !home.subtitle) {
    return home;
  }
  const translated = labelIn({ name: home.title, description: home.subtitle, translations }, language);
  return translated ? { ...home, title: translated.name, subtitle: translated.description, lang: language! } : home;
}

/**
 * The team's links with their labels in `language` where they're translated (docs/plan.md, Languages, L15), each marked
 * with that language as its `lang`; else as they are (marked with the team's language by the page).
 */
export function linksIn(links: LookLink[], translations: unknown, language: string | null | undefined): LookLink[] {
  return links.map((link) => {
    const translated = textIn(translations, language, link.label);
    return translated ? { ...link, label: translated, lang: language! } : link;
  });
}
