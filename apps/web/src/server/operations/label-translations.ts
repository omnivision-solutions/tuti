import { Prisma, prisma } from "@tuti/db";
import { type LabelTranslation, type LabelTranslations, labelSource, ownText, queueLabels, TEXT_SETS, type TextSet, textsOf, type TextTranslations } from "@tuti/jobs";
import { aiEnabled, collectionName, LANGUAGE_CODES, LANGUAGES } from "@tuti/shared";
import { z } from "zod";

import { DOCS_SUBTITLE_MAX, DOCS_TITLE_MAX } from "@/lib/portal-look";


import { defineOperation, OperationError } from "./define";

/**
 * Labels' translations (docs/plan.md, Languages, L13 and L14): a docs collection's name and description, a tab's name, and a
 * board's name and description, in each of the project's languages, as their settings' Translations show them. Kept up to date (made by the translate-labels job,
 * made again when its text changes) or the team's own (never replaced).
 */

/** What differs between a collection's, a tab's and a board's: its table, its noun, and whether it has a description. */
type Kind = { table: "collection" | "docs_tab" | "board"; noun: "collection" | "tab" | "board"; description: boolean };
const COLLECTION: Kind = { table: "collection", noun: "collection", description: true };
const TAB: Kind = { table: "docs_tab", noun: "tab", description: false };
const BOARD: Kind = { table: "board", noun: "board", description: true };

const language = z.enum(LANGUAGE_CODES).describe("The language's code (one of the project's languages)").meta({ examples: ["de"] });
const keepUpToDateOutput = z.boolean().describe("Made and kept up to date by AI (else the team's own, never replaced)").meta({ examples: [true] });
const nameOutput = z.string().nullable().describe("Its name there: the translation readers see (null: none yet, readers see the default language's)");

const collectionTranslation = z
  .object({
    language: z.string().describe("The language's code").meta({ examples: ["de"] }),
    name: nameOutput.meta({ examples: ["Erste Schritte"] }),
    description: z.string().nullable().describe("Its description there (null as for name)").meta({ examples: ["Die Grundlagen in fünf Minuten."] }),
    keepUpToDate: keepUpToDateOutput,
  })
  .describe("A collection's name and description in one of the project's languages");
const tabTranslation = z
  .object({
    language: z.string().describe("The language's code").meta({ examples: ["de"] }),
    name: nameOutput.meta({ examples: ["Anleitungen"] }),
    keepUpToDate: keepUpToDateOutput,
  })
  .describe("A tab's name in one of the project's languages");
const boardTranslation = z
  .object({
    language: z.string().describe("The language's code").meta({ examples: ["de"] }),
    name: nameOutput.meta({ examples: ["Funktionswünsche"] }),
    description: z.string().nullable().describe("Its description there (null as for name)").meta({ examples: ["Was wir als Nächstes bauen sollen."] }),
    keepUpToDate: keepUpToDateOutput,
  })
  .describe("A board's name and description in one of the project's languages");

/** `sample`: not translated (a sample collection; a board readers don't see, while they don't). */
type Label = { name: string; description: string; translations: unknown; sample: boolean };

/**
 * What a label shows in a language: a translation only while it's current (labelIn), and whether it's kept up to date. One
 * with none yet is, where the job will make it: the language Automatic for new pages (`automatic`), AI on, not a sample.
 */
function translationIn(label: Label, code: string, automatic: boolean) {
  const translation = (label.translations as LabelTranslations | null)?.[code];
  const current = !!translation && (!translation.auto || translation.source === labelSource(label.name, label.description));
  return {
    language: code,
    name: current ? translation.name : null,
    description: current ? (translation.description ?? "") : null,
    keepUpToDate: translation ? translation.auto : automatic && aiEnabled() && !label.sample,
  };
}

/**
 * A label's text and translations (a tab's description empty, never a sample; a board's description empty for none, a
 * sample while it's off or the team's alone), as the labels job reads it.
 */
async function labelFor(db: Prisma.TransactionClient | typeof prisma, kind: Kind, projectId: string, slug: string, lock = false): Promise<(Label & { id: string }) | null> {
  const forUpdate = lock ? Prisma.sql`FOR UPDATE` : Prisma.empty;
  const [row] =
    kind === COLLECTION
      ? await db.$queryRaw<(Label & { id: string })[]>`SELECT id, name, description, translations, sample FROM collection WHERE "projectId" = ${projectId} AND slug = ${slug} ${forUpdate}`
      : kind === TAB
        ? await db.$queryRaw<(Label & { id: string })[]>`SELECT id, name, '' AS description, translations, false AS sample FROM docs_tab WHERE "projectId" = ${projectId} AND slug = ${slug} ${forUpdate}`
        : await db.$queryRaw<(Label & { id: string })[]>`
            SELECT id, name, coalesce(description, '') AS description, translations, (off OR "postVisibility" = 'TEAM') AS sample
            FROM board WHERE "projectId" = ${projectId} AND slug = ${slug} ${forUpdate}`;
  return row ?? null;
}

/** The project's languages besides its own, in the order they were added, as Translations lists them. */
export const translationLanguages = (projectId: string) =>
  prisma.projectLanguage.findMany({ where: { projectId }, orderBy: [{ createdAt: "asc" }, { code: "asc" }], select: { code: true, automatic: true } });

/** A label's translations in each of the project's languages (in the order they were added), as get…Translations answers. */
async function translationsOf(kind: Kind, projectId: string, slug: string) {
  const [label, languages] = await Promise.all([labelFor(prisma, kind, projectId, slug), translationLanguages(projectId)]);
  if (!label) {
    throw new OperationError(404, "not_found", `There's no ${kind.noun} “${slug}”`);
  }
  return languages.map(({ code, automatic }) => translationIn(label, code, automatic));
}

/** A collection's translations, as collections.getTranslations answers. */
export const collectionTranslations = (projectId: string, slug: string) => translationsOf(COLLECTION, projectId, slug);
/** A tab's translation as its operations answer: no description. */
const tabOnly = ({ language, name, keepUpToDate }: ReturnType<typeof translationIn>) => ({ language, name, keepUpToDate });
/** A tab's translations, as tabs.getTranslations answers. */
export const tabTranslations = async (projectId: string, slug: string) => (await translationsOf(TAB, projectId, slug)).map(tabOnly);
/** A board's translations, as boards.getTranslations answers. */
export const boardTranslations = (projectId: string, slug: string) => translationsOf(BOARD, projectId, slug);
/** The same from a board already read (as labelFor reads it: hidden while it's off or the team's alone), and translationLanguages. */
export const boardTranslationsOf = (
  board: { name: string; description: string | null; translations: unknown; off: boolean; postVisibility: string },
  languages: Awaited<ReturnType<typeof translationLanguages>>,
) =>
  languages.map(({ code, automatic }) =>
    translationIn({ name: board.name, description: board.description ?? "", translations: board.translations, sample: board.off || board.postVisibility === "TEAM" }, code, automatic),
  );

/**
 * A label's name (and a collection's or board's description) in one language: the team's own, or kept up to date (made again in the
 * background, readers seeing the default language's meanwhile).
 */
async function saveTranslation(kind: Kind, projectId: string, input: { slug: string; language: (typeof LANGUAGE_CODES)[number]; keepUpToDate: boolean; name?: string; description?: string }) {
  if (input.keepUpToDate && !aiEnabled()) {
    throw new OperationError(409, "ai_off", "Translating needs AI, and it's off on this server");
  }
  if (!input.keepUpToDate && !input.name) {
    throw new OperationError(400, "invalid_input", "Give it a name");
  }
  const saved = await prisma.$transaction(async (tx) => {
    // As the labels job's write locks them: the language's row (shared), then the label's.
    const [found] = await tx.$queryRaw<{ automatic: boolean }[]>`SELECT automatic FROM project_language WHERE "projectId" = ${projectId} AND code = ${input.language} FOR SHARE`;
    if (!found) {
      throw new OperationError(400, "invalid_input", `${LANGUAGES[input.language].name} isn't one of your languages`);
    }
    const row = await labelFor(tx, kind, projectId, input.slug, true);
    if (!row) {
      throw new OperationError(404, "not_found", `There's no ${kind.noun} “${input.slug}”`);
    }
    // Sample content is never translated (as sample articles aren't): only the team's own there. (A board readers don't
    // see may be kept up to date: it's translated once they do.)
    if (input.keepUpToDate && row.sample && kind === COLLECTION) {
      throw new OperationError(409, "sample", "Sample collections aren't translated: write its name there instead");
    }
    const was = (row.translations as LabelTranslations)[input.language];
    const source = labelSource(row.name, row.description);
    // What's there now, as readers get it: the team's own, or one kept up to date made from its text as it is (labelIn). An
    // old one (made from text since changed) is never kept as the team's: it would read as current, and never be made again.
    const current = !!was && (!was.auto || was.source === source);
    const description =
      kind.description ? { description: input.keepUpToDate ? (was?.description ?? "") : (input.description ?? (current ? (was.description ?? "") : "")) } : {};
    // Kept up to date: made again (its source cleared, so the job finds it), unless it's already current. The team's own: a
    // description left out stays as it was there.
    const entry: LabelTranslation = input.keepUpToDate
      ? { name: was?.name ?? "", ...description, auto: true, source: was?.auto && was.source === source ? was.source : null }
      : { name: input.name!, ...description, auto: false, source };
    const translations = { ...(row.translations as LabelTranslations), [input.language]: entry };
    // The team's change: a collection's and a tab's updatedAt move, as for any edit of theirs (Autopilot's Undo keeps a
    // collection it made once it has; code-changes.ts asMade). A board's doesn't: it's the sitemap's lastmod, its page's.
    const touched = kind === BOARD ? Prisma.empty : Prisma.sql`, "updatedAt" = now()`;
    await tx.$executeRaw`UPDATE ${Prisma.raw(kind.table)} SET translations = ${JSON.stringify(translations)}::jsonb ${touched} WHERE id = ${row.id}`;
    return { label: { ...row, translations }, automatic: found.automatic };
  });
  if (input.keepUpToDate) {
    await queueLabels(projectId, [input.language]);
  }
  return translationIn(saved.label, input.language, saved.automatic);
}

const collectionSlug = z.string().min(1).max(200).describe("The collection's slug").meta({ examples: ["basics"] });
const tabSlug = z.string().min(1).max(200).describe("The tab's slug").meta({ examples: ["guides"] });

export const getCollectionTranslations = defineOperation({
  name: "collections.getTranslations",
  title: "Get collection translations",
  summary: "A docs collection's name and description in each of the project's languages: the translation readers see, and whether it's kept up to date.",
  method: "GET",
  path: "/collections/{slug}/translations",
  scope: "read",
  access: "team",
  input: z.object({ slug: collectionSlug }),
  output: z.object({ translations: z.array(collectionTranslation).describe("One per language, in the project's order") }).describe("The collection's translations"),
  run: async ({ projectId }, { slug }) => ({ translations: await collectionTranslations(projectId, slug) }),
});

export const updateCollectionTranslation = defineOperation({
  name: "collections.updateTranslation",
  title: "Update collection translation",
  summary:
    "Set a docs collection's name and description in one of the project's languages: the team's own (never replaced), or kept up to date (`keepUpToDate`), translated again in the background from its name and description (costs credits where they're on).",
  method: "PATCH",
  path: "/collections/{slug}/translations/{language}",
  scope: "write",
  access: "team",
  errors: [409],
  input: z.object({
    slug: collectionSlug,
    language,
    keepUpToDate: z.boolean().describe("Kept up to date by AI (not for a sample collection, nor with AI off); the name and description sent are then left out").meta({ examples: [false] }),
    name: collectionName.optional().describe("Its name there, up to 60 characters (required unless kept up to date)").meta({ examples: ["Erste Schritte"] }),
    description: z.string().trim().max(300).optional().describe("Its description there, up to 300 characters; left out, it stays as it was there").meta({ examples: ["Die Grundlagen in fünf Minuten."] }),
  }),
  output: collectionTranslation,
  example: { keepUpToDate: false, name: "Erste Schritte", description: "Die Grundlagen in fünf Minuten." },
  run: ({ projectId }, input) => saveTranslation(COLLECTION, projectId, input),
});

export const getTabTranslations = defineOperation({
  name: "tabs.getTranslations",
  title: "Get tab translations",
  summary: "A docs tab's name in each of the project's languages: the translation readers see, and whether it's kept up to date.",
  method: "GET",
  path: "/tabs/{slug}/translations",
  scope: "read",
  access: "team",
  input: z.object({ slug: tabSlug }),
  output: z.object({ translations: z.array(tabTranslation).describe("One per language, in the project's order") }).describe("The tab's translations"),
  run: async ({ projectId }, { slug }) => ({ translations: await tabTranslations(projectId, slug) }),
});

export const updateTabTranslation = defineOperation({
  name: "tabs.updateTranslation",
  title: "Update tab translation",
  summary:
    "Set a docs tab's name in one of the project's languages: the team's own (never replaced), or kept up to date (`keepUpToDate`), translated again in the background from its name (costs credits where they're on).",
  method: "PATCH",
  path: "/tabs/{slug}/translations/{language}",
  scope: "write",
  access: "team",
  errors: [409],
  input: z.object({
    slug: tabSlug,
    language,
    keepUpToDate: z.boolean().describe("Kept up to date by AI (not with AI off); the name sent is then left out").meta({ examples: [false] }),
    name: z.string().trim().min(1, "Name is required").max(40).optional().describe("Its name there, up to 40 characters (required unless kept up to date)").meta({ examples: ["Anleitungen"] }),
  }),
  output: tabTranslation,
  example: { keepUpToDate: false, name: "Anleitungen" },
  run: async ({ projectId }, input) => tabOnly(await saveTranslation(TAB, projectId, input)),
});

const boardSlug = z.string().min(1).max(200).describe("The board's slug").meta({ examples: ["feature-requests"] });

export const getBoardTranslations = defineOperation({
  name: "boards.getTranslations",
  title: "Get board translations",
  summary: "A feedback board's name and description in each of the project's languages: the translation readers see, and whether it's kept up to date.",
  method: "GET",
  path: "/boards/{slug}/translations",
  scope: "read",
  access: "team",
  input: z.object({ slug: boardSlug }),
  output: z.object({ translations: z.array(boardTranslation).describe("One per language, in the project's order") }).describe("The board's translations"),
  run: async ({ projectId }, { slug }) => ({ translations: await boardTranslations(projectId, slug) }),
});

export const updateBoardTranslation = defineOperation({
  name: "boards.updateTranslation",
  title: "Update board translation",
  summary:
    "Set a feedback board's name and description in one of the project's languages: the team's own (never replaced), or kept up to date (`keepUpToDate`), translated again in the background from its name and description (costs credits where they're on).",
  method: "PATCH",
  path: "/boards/{slug}/translations/{language}",
  scope: "write",
  access: "admin",
  errors: [409],
  input: z.object({
    slug: boardSlug,
    language,
    keepUpToDate: z.boolean().describe("Kept up to date by AI (not with AI off); the name and description sent are then left out").meta({ examples: [false] }),
    name: z.string().trim().min(2, "Name is too short").max(60).optional().describe("Its name there, 2 to 60 characters (required unless kept up to date)").meta({ examples: ["Funktionswünsche"] }),
    description: z.string().trim().max(280).optional().describe("Its description there, up to 280 characters; left out, it stays as it was there").meta({ examples: ["Was wir als Nächstes bauen sollen."] }),
  }),
  output: boardTranslation,
  example: { keepUpToDate: false, name: "Funktionswünsche", description: "Was wir als Nächstes bauen sollen." },
  run: ({ projectId }, input) => saveTranslation(BOARD, projectId, input),
});

/**
 * The docs home's title and subtitle in each language (docs/plan.md, Languages, L15), as a label's name and description
 * (`project.docsHomeTranslations`). Only one with words of the team's is translated: else readers see the portal's own,
 * already in their language (as `sample`, so nothing says it's being translated).
 */
const docsHomeTranslation = z
  .object({
    language: z.string().describe("The language's code").meta({ examples: ["de"] }),
    title: z.string().nullable().describe("Its title there (empty: the portal's own; null: none yet, readers see the default language's)").meta({ examples: ["Wie können wir helfen?"] }),
    subtitle: z.string().nullable().describe("Its subtitle there (as for title)").meta({ examples: ["Anleitungen und Antworten."] }),
    keepUpToDate: keepUpToDateOutput,
  })
  .describe("The docs home's title and subtitle in one of the project's languages");

async function docsHomeLabel(db: Prisma.TransactionClient | typeof prisma, projectId: string, lock = false): Promise<Label> {
  const forUpdate = lock ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.empty;
  const [row] = await db.$queryRaw<{ name: string; description: string; translations: unknown }[]>`
    SELECT "docsTitle" AS name, "docsSubtitle" AS description, "docsHomeTranslations" AS translations FROM project WHERE id = ${projectId} ${forUpdate}`;
  return { ...row!, sample: !row!.name && !row!.description };
}

const asDocsHome = ({ language, name, description, keepUpToDate }: ReturnType<typeof translationIn>) => ({ language, title: name, subtitle: description, keepUpToDate });

/** The docs home's translations, as docsHome.getTranslations answers. */
export async function docsHomeTranslations(projectId: string) {
  const [label, languages] = await Promise.all([docsHomeLabel(prisma, projectId), translationLanguages(projectId)]);
  return languages.map(({ code, automatic }) => asDocsHome(translationIn(label, code, automatic)));
}

export const getDocsHomeTranslations = defineOperation({
  name: "docsHome.getTranslations",
  title: "Get docs home translations",
  summary: "The docs home's title and subtitle in each of the project's languages: the translation readers see, and whether it's kept up to date.",
  method: "GET",
  path: "/docs-home/translations",
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({ translations: z.array(docsHomeTranslation).describe("One per language, in the project's order") }).describe("The docs home's translations"),
  run: async ({ projectId }) => ({ translations: await docsHomeTranslations(projectId) }),
});

export const updateDocsHomeTranslation = defineOperation({
  name: "docsHome.updateTranslation",
  title: "Update docs home translation",
  summary:
    "Set the docs home's title and subtitle in one of the project's languages: the team's own (never replaced), or kept up to date (`keepUpToDate`), translated again in the background from its title and subtitle (costs credits where they're on).",
  method: "PATCH",
  path: "/docs-home/translations/{language}",
  scope: "write",
  access: "admin",
  errors: [409],
  input: z.object({
    language,
    keepUpToDate: z.boolean().describe("Kept up to date by AI (not with AI off); the title and subtitle sent are then left out").meta({ examples: [false] }),
    title: z.string().trim().max(DOCS_TITLE_MAX).optional().describe(`Its title there, up to ${DOCS_TITLE_MAX} characters; left out, it stays as it was there`).meta({ examples: ["Wie können wir helfen?"] }),
    subtitle: z.string().trim().max(DOCS_SUBTITLE_MAX).optional().describe(`Its subtitle there, up to ${DOCS_SUBTITLE_MAX} characters; left out, it stays as it was there`).meta({ examples: ["Anleitungen und Antworten."] }),
  }),
  output: docsHomeTranslation,
  example: { keepUpToDate: false, title: "Wie können wir helfen?", subtitle: "Anleitungen und Antworten." },
  run: async ({ projectId }, input) => {
    if (input.keepUpToDate && !aiEnabled()) {
      throw new OperationError(409, "ai_off", "Translating needs AI, and it's off on this server");
    }
    const saved = await prisma.$transaction(async (tx) => {
      // The project's row (the docs home's) before the language's, as every languages save and the labels job's write lock them.
      const label = await docsHomeLabel(tx, projectId, true);
      const [found] = await tx.$queryRaw<{ automatic: boolean }[]>`SELECT automatic FROM project_language WHERE "projectId" = ${projectId} AND code = ${input.language} FOR SHARE`;
      if (!found) {
        throw new OperationError(400, "invalid_input", `${LANGUAGES[input.language].name} isn't one of your languages`);
      }
      const was = (label.translations as LabelTranslations)[input.language];
      const source = labelSource(label.name, label.description);
      // As a label's (saveTranslation): one made from text since changed is never kept as the team's.
      const current = !!was && (!was.auto || was.source === source);
      const entry: LabelTranslation = input.keepUpToDate
        ? { name: was?.name ?? "", description: was?.description ?? "", auto: true, source: was?.auto && was.source === source ? was.source : null }
        : { name: input.title ?? (current ? was.name : ""), description: input.subtitle ?? (current ? (was.description ?? "") : ""), auto: false, source };
      if (!input.keepUpToDate && !entry.name && !entry.description) {
        throw new OperationError(400, "invalid_input", "Give it a title or a subtitle");
      }
      const translations = { ...(label.translations as LabelTranslations), [input.language]: entry };
      await tx.$executeRaw`UPDATE project SET "docsHomeTranslations" = ${JSON.stringify(translations)}::jsonb WHERE id = ${projectId}`;
      return { label: { ...label, translations }, automatic: found.automatic };
    });
    if (input.keepUpToDate) {
      await queueLabels(projectId, [input.language]);
    }
    return asDocsHome(translationIn(saved.label, input.language, saved.automatic));
  },
});

/**
 * The navigation's link labels (header, footer and docs sidebar) and the widget panel's words (Home's heading and greeting,
 * its quick links' labels) in each language (docs/plan.md, Languages, L15): each text by its own words
 * (`project.navigationTranslations`, `project.widgetTranslations`, text-translation.ts), kept up to date or the team's own
 * per language.
 */
const textTranslation = (what: string) =>
  z
    .object({
      language: z.string().describe("The language's code").meta({ examples: ["de"] }),
      texts: z
        .array(
          z.object({
            text: z.string().describe("The text, as the team wrote it").meta({ examples: ["Pricing"] }),
            translation: z.string().nullable().describe("Its translation there (null: none yet, readers see it as written)").meta({ examples: ["Preise"] }),
          }),
        )
        .describe(what),
      keepUpToDate: keepUpToDateOutput,
    })
    .describe("The texts in one of the project's languages");
const navigationTranslation = textTranslation("Each link's label (header, footer, then docs sidebar; once each)");
const widgetTranslation = textTranslation("The launcher's label, Home's heading and greeting where the team set them, then each quick link's label (once each)");

/** A translation's most: roomier than its source's (a link label's 40), since languages run longer, so one the AI made can be kept as the team's. */
const MAX_TEXT_TRANSLATION = 100;

async function textSetOf(db: Prisma.TransactionClient | typeof prisma, set: TextSet, projectId: string, lock = false) {
  const { column, select } = TEXT_SETS[set];
  const columns = Prisma.raw(Object.keys(select).map((name) => `"${name}"`).join(", "));
  const [row] = await db.$queryRaw<{ translations: TextTranslations }[]>`
    SELECT ${columns}, ${Prisma.raw(`"${column}"`)} AS translations FROM project WHERE id = ${projectId} ${lock ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.empty}`;
  return { texts: textsOf(set, row!), translations: row!.translations };
}

/** One language's, as *.getTranslations answers: kept up to date where it has no entry yet, if one will be made (Automatic, AI on). */
function textsIn(texts: string[], translations: TextTranslations, code: string, automatic: boolean) {
  const entry = translations[code];
  return { language: code, texts: texts.map((text) => ({ text, translation: ownText(entry, text) })), keepUpToDate: entry ? entry.auto : automatic && aiEnabled() };
}

/** A set's texts in each of the project's languages. */
export async function textTranslations(set: TextSet, projectId: string) {
  const [{ texts, translations }, languages] = await Promise.all([textSetOf(prisma, set, projectId), translationLanguages(projectId)]);
  return languages.map(({ code, automatic }) => textsIn(texts, translations, code, automatic));
}

const textsInput = (what: string) =>
  z.object({
    language,
    keepUpToDate: z.boolean().describe("Kept up to date by AI (not with AI off); `texts` is then left out").meta({ examples: [false] }),
    texts: z
      .record(z.string(), z.string().trim().max(MAX_TEXT_TRANSLATION))
      .optional()
      .describe(
        `${what}' translations, by the text as the team wrote it (up to ${MAX_TEXT_TRANSLATION} characters): each one sent is set, an empty one removes it, those left out stay as they are there (a text that isn't one: ignored)`,
      )
      .meta({ examples: [{ Pricing: "Preise" }] }),
  });

/** A set's texts in one language: the team's own, or kept up to date (translated anew if it wasn't). */
async function saveTexts(set: TextSet, projectId: string, input: z.infer<ReturnType<typeof textsInput>>) {
  if (input.keepUpToDate && !aiEnabled()) {
    throw new OperationError(409, "ai_off", "Translating needs AI, and it's off on this server");
  }
  const saved = await prisma.$transaction(async (tx) => {
    // The project's row before the language's, as every languages save and the labels job's write lock them.
    const { texts, translations: was } = await textSetOf(tx, set, projectId, true);
    const [found] = await tx.$queryRaw<{ automatic: boolean }[]>`SELECT automatic FROM project_language WHERE "projectId" = ${projectId} AND code = ${input.language} FOR SHARE`;
    if (!found) {
      throw new OperationError(400, "invalid_input", `${LANGUAGES[input.language].name} isn't one of your languages`);
    }
    const before = was[input.language];
    // Kept up to date: as it is if it already was, else translated anew (the team's words there aren't the model's). The
    // team's own: the texts there now (those still the set's), with those sent on top, an empty one taken out.
    const own = () => {
      const kept = new Map(Object.entries(before?.texts ?? {}).filter(([text]) => texts.includes(text)));
      for (const [text, translation] of Object.entries(input.texts ?? {})) {
        if (!texts.includes(text.trim())) continue;
        if (translation) kept.set(text.trim(), translation);
        else kept.delete(text.trim());
      }
      return Object.fromEntries(kept);
    };
    const entry = input.keepUpToDate ? { auto: true, texts: before?.auto ? before.texts : {} } : { auto: false, texts: own() };
    const translations = { ...was, [input.language]: entry };
    await tx.$executeRaw`UPDATE project SET ${Prisma.raw(`"${TEXT_SETS[set].column}"`)} = ${JSON.stringify(translations)}::jsonb WHERE id = ${projectId}`;
    return { texts, translations, automatic: found.automatic };
  });
  if (input.keepUpToDate) {
    await queueLabels(projectId, [input.language]);
  }
  return textsIn(saved.texts, saved.translations, input.language, saved.automatic);
}

export const getNavigationTranslations = defineOperation({
  name: "navigation.getTranslations",
  title: "Get navigation translations",
  summary: "The header's, footer's and docs sidebar's link labels in each of the project's languages: the translations readers see, and whether they're kept up to date.",
  method: "GET",
  path: "/navigation/translations",
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({ translations: z.array(navigationTranslation).describe("One per language, in the project's order") }).describe("The navigation's translations"),
  run: async ({ projectId }) => ({ translations: await textTranslations("navigation", projectId) }),
});

export const updateNavigationTranslation = defineOperation({
  name: "navigation.updateTranslation",
  title: "Update navigation translation",
  summary:
    "Set the link labels in one of the project's languages: the team's own (never replaced; a link added later shows as written there until the team adds its label), or kept up to date (`keepUpToDate`), translated in the background (costs credits where they're on).",
  method: "PATCH",
  path: "/navigation/translations/{language}",
  scope: "write",
  access: "admin",
  errors: [409],
  input: textsInput("Link labels"),
  output: navigationTranslation,
  example: { keepUpToDate: false, texts: { Pricing: "Preise" } },
  run: ({ projectId }, input) => saveTexts("navigation", projectId, input),
});

export const getWidgetTranslations = defineOperation({
  name: "widget.getTranslations",
  title: "Get widget translations",
  summary: "The widget's launcher label, Home's heading and greeting, and its quick links' labels in each of the project's languages: the translations readers see, and whether they're kept up to date.",
  method: "GET",
  path: "/widget/translations",
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({ translations: z.array(widgetTranslation).describe("One per language, in the project's order") }).describe("The widget's translations"),
  run: async ({ projectId }) => ({ translations: await textTranslations("widget", projectId) }),
});

export const updateWidgetTranslation = defineOperation({
  name: "widget.updateTranslation",
  title: "Update widget translation",
  summary:
    "Set the widget's words (launcher label, Home's heading and greeting, quick links) in one of the project's languages: the team's own (never replaced; a changed text shows as written until added), or kept up to date (`keepUpToDate`), translated in the background (costs credits where they're on).",
  method: "PATCH",
  path: "/widget/translations/{language}",
  scope: "write",
  access: "admin",
  errors: [409],
  input: textsInput("The panel's texts"),
  output: widgetTranslation,
  example: { keepUpToDate: false, texts: { "How can we help?": "Wie können wir helfen?" } },
  run: ({ projectId }, input) => saveTexts("widget", projectId, input),
});
