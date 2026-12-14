import { excerpt } from "@tuti/content";
import { type Prisma, prisma } from "@tuti/db";
import { DEFAULT_LANGUAGE, isLanguage, type Language, languageLimit, liveLanguages, type PlanKey } from "@tuti/shared";

import { displayDoc } from "@/lib/display-doc";
import { preferredLanguage } from "@/lib/language-addresses";
import { changelogKey } from "@/lib/post-urls";

import { inLanguage, reactionCounts } from "./changelog-queries";
import { lastingImage } from "./media-urls";

/**
 * The widget popup's card (lib/widget-loader.ts) for an announced entry, as /api/widget/latest gives everyone's and
 * /api/widget/seen the newest one its signed-in person may read.
 */

/** What a project's languages are read with. */
export const cardLanguagesSelect = {
  plan: true,
  language: true,
  languages: { select: { code: true, live: true }, orderBy: [{ createdAt: "asc" }, { code: "asc" }] },
} satisfies Prisma.ProjectSelect;

/**
 * The portal's languages, its default first (`languages`), and the one the script asks for (`asked`: the widget's locale,
 * or the browser's languages as an Accept-Language list; de-AT is de) where it's one of them and not the default
 * (`language`; else null).
 */
export function cardLanguages(project: { plan: PlanKey; language: string; languages: { code: string; live: boolean }[] }, asked: string | null) {
  const languages: Language[] = [isLanguage(project.language) ? project.language : DEFAULT_LANGUAGE, ...liveLanguages(project.languages, languageLimit(project.plan))];
  const wanted = asked ? preferredLanguage(asked, languages) : null;
  return { languages, language: wanted && wanted !== languages[0] ? wanted : null };
}

/**
 * Entry `id`'s card: its slug, title, a short excerpt, cover and reaction counts. Plain text only (the script puts it in as
 * text), its cover a lasting link to its smallest size. In `language` where the entry is translated into it (its version
 * there current), else the default language's, as its page (docs/plan.md L17). With `fallback` (the default language,
 * when the script asked for one), `lang`: the language its title and excerpt are in.
 */
export async function announcementCard(id: string, language: string | null, fallback?: Language) {
  const entry = await prisma.changelogEntry.findUnique({
    where: { id },
    select: { id: true, number: true, slug: true, title: true, body: true, content: true, cover: { select: { id: true, status: true, width: true, height: true } } },
  });
  if (!entry) {
    return null;
  }
  const [[shown], counts] = await Promise.all([inLanguage([entry], language), reactionCounts([entry.id])]);
  return {
    slug: changelogKey(shown!),
    title: shown!.title,
    excerpt: excerpt(displayDoc(shown!), 200).text.replace(/\s+/g, " "),
    image: lastingImage(shown!.cover)?.url ?? null,
    reactions: counts(shown!.id),
    ...(fallback && { lang: shown!.lang ?? fallback }),
  };
}
