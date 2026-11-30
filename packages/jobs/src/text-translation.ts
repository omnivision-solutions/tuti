import { Prisma } from "@tuti/db";

/**
 * Short texts' translations (docs/plan.md, Languages, L15): the navigation's link labels (header, footer and docs sidebar,
 * `project.navigationTranslations`) and the widget panel's words (Home's heading and greeting and its quick links' labels,
 * `project.widgetTranslations`), per language `{ de: { auto, texts: { "Pricing": "Preise" } } }`: each text by its own
 * words, so one changed is a new text (its old translation is never shown for it) and two saying the same thing share one.
 * Kept up to date (`auto`: made by the labels job, made again when a text is new) or the team's own, per language (never
 * replaced; a new text there is the team's to add, readers seeing it as written meanwhile).
 */
export type TextTranslation = { auto: boolean; texts: Record<string, string> };
export type TextTranslations = Record<string, TextTranslation>;

type Link = { label?: unknown };

const labelsOf = (...lists: unknown[]) => lists.flatMap((list) => (Array.isArray(list) ? (list as Link[]) : [])).map(({ label }) => (typeof label === "string" ? label : ""));
const distinct = (texts: string[]) => [...new Set(texts.map((text) => text.trim()).filter(Boolean))];

/** The navigation's texts: each link's label, header, footer then sidebar, once each. */
export function navigationTexts(project: { headerLinks: unknown; footerLinks: unknown; sidebarLinks: unknown }): string[] {
  return distinct(labelsOf(project.headerLinks, project.footerLinks, project.sidebarLinks));
}

/** The launcher's label until the team names it (the column's default): left as it is, as the panel's own words are. */
export const DEFAULT_LAUNCHER_LABEL = "Feedback";

/**
 * The widget's texts: the launcher's label, Home's heading and greeting (where the team set them: else the widget's own,
 * left as they are or already in the reader's language), then its quick links' labels, once each.
 */
export function widgetTexts(project: { widgetLabel: string; widgetTitle: string; widgetGreeting: string; widgetLinks: unknown }): string[] {
  return distinct([project.widgetLabel === DEFAULT_LAUNCHER_LABEL ? "" : project.widgetLabel, project.widgetTitle, project.widgetGreeting, ...labelsOf(project.widgetLinks)]);
}

/** Each set of texts: its column, its texts' columns, and its texts (as the project row has them). */
export const TEXT_SETS = {
  navigation: { column: "navigationTranslations", select: { headerLinks: true, footerLinks: true, sidebarLinks: true }, texts: navigationTexts },
  widget: { column: "widgetTranslations", select: { widgetLabel: true, widgetTitle: true, widgetGreeting: true, widgetLinks: true }, texts: widgetTexts },
} as const;
export type TextSet = keyof typeof TEXT_SETS;
/** `set`'s texts, from a project row with its columns (TEXT_SETS[set].select). */
export const textsOf = (set: TextSet, row: object): string[] => (TEXT_SETS[set].texts as (row: object) => string[])(row);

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

/** As textsToTranslate, in SQL, for project `p`'s texts (`texts`, a set of rows of `text`) and its column, in project language `l`. */
const staleText = (column: Prisma.Sql, texts: Prisma.Sql) => Prisma.sql`EXISTS (
  SELECT 1 FROM project p, ${texts}
  WHERE p.id = l."projectId" AND btrim(text) <> ''
    AND ((p.${column} -> l.code IS NULL AND l.automatic) OR (p.${column} -> l.code ->> 'auto')::boolean)
    AND NOT coalesce(p.${column} -> l.code -> 'texts' ? btrim(text), false)
)`;

/** The project languages (`l`, as queueStaleLabels reads them) with a navigation or widget text to translate, for the retry job. */
export const STALE_TEXTS = Prisma.sql`(
  ${staleText(Prisma.raw(`"navigationTranslations"`), Prisma.sql`LATERAL (SELECT link ->> 'label' AS text FROM jsonb_array_elements(p."headerLinks" || p."footerLinks" || p."sidebarLinks") link) t`)}
  OR ${staleText(
    Prisma.raw(`"widgetTranslations"`),
    Prisma.sql`LATERAL (SELECT NULLIF(p."widgetLabel", ${DEFAULT_LAUNCHER_LABEL}) AS text UNION ALL SELECT p."widgetTitle" UNION ALL SELECT p."widgetGreeting" UNION ALL SELECT link ->> 'label' FROM jsonb_array_elements(p."widgetLinks") link) t`,
  )}
)`;
