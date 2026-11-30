import { Prisma } from "@tuti/db";

/**
 * Short texts' translations (docs/plan.md, Languages, L15): the navigation's link labels (header, footer and docs sidebar),
 * in `project.navigationTranslations`, per language `{ de: { auto, texts: { "Pricing": "Preise" } } }`: each text by its
 * own words, so a link renamed is a new text (its old translation is never shown for it) and two links saying the same
 * thing share one. Kept up to date (`auto`: made by the labels job, made again when a text is new) or the team's own,
 * per language (never replaced; a new link's text there is the team's to add, readers seeing it as written meanwhile).
 */
export type TextTranslation = { auto: boolean; texts: Record<string, string> };
export type TextTranslations = Record<string, TextTranslation>;

type Link = { label?: unknown };

/** The navigation's texts: each link's label, header, footer then sidebar, once each. */
export function navigationTexts(project: { headerLinks: unknown; footerLinks: unknown; sidebarLinks: unknown }): string[] {
  const links = [project.headerLinks, project.footerLinks, project.sidebarLinks].flatMap((list) => (Array.isArray(list) ? (list as Link[]) : []));
  return [...new Set(links.map(({ label }) => (typeof label === "string" ? label.trim() : "")).filter(Boolean))];
}

/**
 * `text`'s translation in a language's entry, or null: its own key only, so a text like "constructor" or "toString" isn't
 * read as the object's inherited one.
 */
export function ownText(entry: TextTranslation | undefined, text: string): string | null {
  return entry && Object.hasOwn(entry.texts, text) ? entry.texts[text] || null : null;
}

/** `text` in `language` where it's translated, else null (readers see it as written). */
export function textIn(translations: unknown, language: string | null | undefined, text: string): string | null {
  const entry = language ? (translations as TextTranslations | null)?.[language] : undefined;
  return ownText(entry, text.trim());
}

/**
 * A language's texts to translate (`automatic`: Automatic for new pages): where it's kept up to date (or has no entry yet
 * and is Automatic), each one it has no translation for.
 */
export function textsToTranslate(texts: string[], translations: unknown, language: string, automatic: boolean): string[] {
  const entry = (translations as TextTranslations | null)?.[language];
  return (entry ? entry.auto : automatic) ? texts.filter((text) => !ownText(entry, text)) : [];
}

/**
 * The project languages (`l`, as queueStaleLabels reads them) with a navigation text to translate, in SQL: as
 * textsToTranslate, for the retry job.
 */
export const STALE_NAVIGATION = Prisma.sql`EXISTS (
  SELECT 1 FROM project p, jsonb_array_elements(p."headerLinks" || p."footerLinks" || p."sidebarLinks") link
  WHERE p.id = l."projectId" AND btrim(link ->> 'label') <> ''
    AND ((p."navigationTranslations" -> l.code IS NULL AND l.automatic) OR (p."navigationTranslations" -> l.code ->> 'auto')::boolean)
    AND NOT coalesce(p."navigationTranslations" -> l.code -> 'texts' ? btrim(link ->> 'label'), false)
)`;
