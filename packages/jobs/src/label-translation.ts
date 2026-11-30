import { createHash } from "node:crypto";

import { hasTextToTranslate, type Segment, segmentOfText, type Translated, translateSegments } from "@tuti/content";
import { Prisma, prisma } from "@tuti/db";
import { aiEnabled, complete, type JobInput, log as serverLog } from "@tuti/shared";
import { type ApiDoc, type ApiReferenceState, type ApiReferenceTranslations, type ApiWords, apiWords } from "@tuti/shared/api-reference";

import { aiFor } from "./ai-usage";
import { languageName, lostAfterMs, queueAll, retryDelay, translationInstructions } from "./article-translation";
import { OutOfCredits } from "./credits";
import { glossaryFor, projectGlossary } from "./glossary";
import { enqueue, type JobLogger, type JobResult } from "./index";

/**
 * Labels' translations (docs/plan.md, Languages, L13 and L14): a docs collection's name and description, a tab's name, and a
 * feedback board's name and description (only a board readers see: not one turned off nor the team's alone), in each of
 * the project's languages, in a `translations` column on each: `{ de: { name, description, auto, source } }`. Automatic
 * ones (`auto`) are made by the `translate-labels` job and kept up to date; the team's own stay as they wrote them.
 */
export type LabelTranslation = {
  name: string;
  description?: string;
  /** Kept up to date by the job (else the team wrote it). */
  auto: boolean;
  /** labelSource of the name and description it was made from (null: to be made again, Retranslate). */
  source: string | null;
};
export type LabelTranslations = Record<string, LabelTranslation>;

/**
 * A label's text as one hash: an md5 of its name and description, so the database works it out the same way
 * (STALE_COLLECTIONS, STALE_TABS) and the retry job finds labels to translate whatever wrote them (imports, Autopilot).
 */
export const labelSource = (name: string, description = "") => createHash("md5").update(`${name}\u001f${description}`).digest("hex");

/**
 * A label in `language`: its translation there while it's current (the team's, or one kept up to date made from the name and
 * description as they are, never an old one), else null (readers see the default language's).
 */
export function labelIn(label: { name: string; description?: string; translations: unknown }, language: string | null | undefined): { name: string; description: string } | null {
  const translation = language ? (label.translations as LabelTranslations | null)?.[language] : undefined;
  if (!translation || (translation.auto && translation.source !== labelSource(label.name, label.description))) {
    return null;
  }
  return { name: translation.name, description: translation.description ?? "" };
}

const ABOUT = "the names and descriptions of a software product's help center sections and feedback boards (short labels, each one on its own)";

/** An API reference's words in one language (docs/plan.md, Languages, L18; @tuti/shared/api-reference ApiReferenceTranslations). */
type ReferenceTranslation = ApiReferenceTranslations[string];

/**
 * The most characters of an API reference's words one run sends (one block at least): a large spec is translated over
 * several runs, each written as it ends and well inside the job's time, the next queued at once.
 */
const REFERENCE_CHARS_PER_RUN = 40_000;

/**
 * A Markdown block's link targets, in order: inline ones (`](target)`) and reference definitions (`[label]: target`). The
 * model sees them as text (only absolute addresses are placeholders), so a translation must keep them exactly: a relative
 * path or an anchor is a path, never translated. Plain loops over bounded patterns: nothing backtracks.
 */
function linkTargets(markdown: string): string[] {
  const inline = [...markdown.matchAll(/\]\(([^()\s]*)\)/g)].map((match) => match[1]!);
  const defined = markdown.split("\n").flatMap((line) => /^ {0,3}\[[^\]\n]{1,999}\]:[ \t]{0,8}(\S+)/.exec(line)?.[1] ?? []);
  return [...inline, ...defined].sort();
}
const sameLinkTargets = (source: string, translated: string) => {
  const [a, b] = [linkTargets(source), linkTargets(translated)];
  return a.length === b.length && a.every((target, i) => target === b[i]);
};

/** A translation of `text` in `words` (its own keys only: a block that reads "toString" isn't the object's method). */
const wordOf = (words: ApiWords, text: string) => (Object.hasOwn(words, text) ? words[text] : undefined);

const REFERENCE_ABOUT =
  "the descriptions in a software product's API reference, each block of Markdown on its own: keep its Markdown marks, and leave names of endpoints, fields, parameters, types and code as they are";

/**
 * References to translate into a language (SQL): published ones changed since their words there were made. Only into a
 * language that's Automatic for new pages, as labels: a Manual one starts no translating (the team has no editor for these,
 * so its readers get the spec as written).
 */
const STALE_REFERENCE = (language: Prisma.Sql) => Prisma.sql`"publishedAt" IS NOT NULL AND (translations -> ${language} ->> 'source') IS DISTINCT FROM "updatedAt"::text`;

/** `words`: those made under the language's setting; `old`: those being made again, shown meanwhile (never reused). */
type Reference = { id: string; source: string; doc: ApiDoc; state: ApiReferenceState; words: ApiWords; old: ApiWords };

const referencesToTranslate = async (projectId: string, language: string, automatic: boolean) =>
  !automatic
    ? []
    : prisma.$queryRaw<Reference[]>`
    SELECT id, "updatedAt"::text AS source, doc, state, coalesce(translations -> ${language} -> 'words', '{}'::jsonb) AS words,
      coalesce(translations -> ${language} -> 'old', '{}'::jsonb) AS old
    FROM api_reference WHERE "projectId" = ${projectId} AND ${STALE_REFERENCE(Prisma.sql`${language}`)} ORDER BY "createdAt", id`;

/** Labels to translate in a language (SQL, for `language` and whether it's Automatic for new pages): new ones, and automatic ones whose text changed. */
const stale = (source: Prisma.Sql, language: string, automatic: Prisma.Sql) => Prisma.sql`(
  (translations -> ${language} IS NULL AND ${automatic})
  OR ((translations -> ${language} ->> 'auto')::boolean AND (translations -> ${language} ->> 'source') IS DISTINCT FROM md5(${source}))
)`;
const COLLECTION_SOURCE = Prisma.sql`name || chr(31) || description`;
const TAB_SOURCE = Prisma.sql`name || chr(31)`;
// A board's description may be null: its source as for an empty one (labelSource(name, "")).
const BOARD_SOURCE = Prisma.sql`name || chr(31) || coalesce(description, '')`;
/** Boards readers see: on, and not the team's alone (only those are translated). */
const SHOWN_BOARD = Prisma.sql`NOT off AND "postVisibility" <> 'TEAM'`;

type Label = { table: "collection" | "tab" | "board"; id: string; name: string; description: string };

/** A project's labels to translate into `language` (sample collections never are, as sample articles aren't). */
async function labelsToTranslate(projectId: string, language: string, automatic: boolean): Promise<Label[]> {
  const auto = automatic ? Prisma.sql`true` : Prisma.sql`false`;
  const [collections, tabs, boards] = await Promise.all([
    prisma.$queryRaw<{ id: string; name: string; description: string }[]>`
      SELECT id, name, description FROM collection
      WHERE "projectId" = ${projectId} AND NOT sample AND ${stale(COLLECTION_SOURCE, language, auto)} ORDER BY "createdAt", id`,
    prisma.$queryRaw<{ id: string; name: string }[]>`
      SELECT id, name FROM docs_tab WHERE "projectId" = ${projectId} AND ${stale(TAB_SOURCE, language, auto)} ORDER BY "order", id`,
    prisma.$queryRaw<{ id: string; name: string; description: string }[]>`
      SELECT id, name, coalesce(description, '') AS description FROM board
      WHERE "projectId" = ${projectId} AND ${SHOWN_BOARD} AND ${stale(BOARD_SOURCE, language, auto)} ORDER BY "createdAt", id`,
  ]);
  return [
    ...collections.map((row) => ({ table: "collection" as const, ...row })),
    ...tabs.map((row) => ({ table: "tab" as const, ...row, description: "" })),
    ...boards.map((row) => ({ table: "board" as const, ...row })),
  ];
}

/**
 * Translates a project's labels into one language: new ones (where it's Automatic for new pages) and those kept up to date
 * whose name or description changed. Each is written only while its text is still the one translated and the language's
 * "Our product is available in" is the setting it started under; a label whose translation failed its checks waits, the
 * rest are written. Failing (no credits, the provider), it's tried again by the retry job, backing off.
 */
export async function translateLabels({ projectId, language }: JobInput<"translateLabels">, log: JobLogger): Promise<JobResult> {
  if (!aiEnabled()) {
    return { skipped: "AI isn't set up" };
  }
  const setting = await prisma.projectLanguage.findUnique({
    where: { projectId_code: { projectId, code: language } },
    select: { automatic: true, productAvailable: true, productVersion: true, labelsVersion: true, createdAt: true, instructions: true, labelsTries: true, project: { select: { language: true } } },
  });
  if (!setting) {
    return { skipped: "not a language of the project" };
  }
  const labels = await labelsToTranslate(projectId, language, setting.automatic);
  const references = await referencesToTranslate(projectId, language, setting.automatic);
  const settled = (data: { labelsTries: number; labelsRetryAt: Date | null }) => prisma.projectLanguage.updateMany({ where: { projectId, code: language }, data });
  if (labels.length === 0 && references.length === 0) {
    await settled({ labelsTries: 0, labelsRetryAt: null });
    return { skipped: "up to date" };
  }
  const waits = async (why: string) => {
    const tries = setting.labelsTries + 1;
    await settled({ labelsTries: tries, labelsRetryAt: new Date(Date.now() + retryDelay(tries)) });
    return { failed: why };
  };
  // Each reference's words on the help center, and those no reference has translated yet (each once, however many share it).
  const wordsOf = new Map(references.map((reference) => [reference.id, apiWords(reference.doc, reference.state)]));
  const missing = [...new Set(references.flatMap((reference) => wordsOf.get(reference.id)!.filter((text) => wordOf(reference.words, text) === undefined && hasTextToTranslate(text))))];
  // This run's share of them (referenceBatch); the rest go in the next run.
  let chars = 0;
  const sent = missing.filter((text) => {
    const fits = chars === 0 || chars + text.length <= REFERENCE_CHARS_PER_RUN;
    if (fits) chars += text.length;
    return fits;
  });
  if (labels.length === 0 && missing.length === 0) {
    // Nothing to send (what's hidden changed, say): the words they still use kept, the rest dropped. No credits needed.
    let written = 0;
    for (const reference of references) {
      written += await writeReference(reference, projectId, language, setting, wordsOf.get(reference.id)!, {});
    }
    await settled({ labelsTries: 0, labelsRetryAt: null });
    return { translated: written };
  }
  let ai;
  try {
    ai = await aiFor(projectId, "translation");
  } catch (error) {
    if (error instanceof OutOfCredits) {
      return waits("Out of credits");
    }
    throw error;
  }
  // One segment per name and description, `<label>.n` and `<label>.d`: plain text, as an Inbox message's.
  const parts = labels.flatMap((label, i) =>
    [
      ["n", label.name],
      ["d", label.description],
    ]
      .filter(([, text]) => text)
      .map(([part, text]) => ({ id: `${i}.${part}`, ...segmentOfText(text!) })),
  );
  const segments: Segment[] = parts.map(({ id, segment }) => ({ id, text: segment.text }));
  const byId = new Map(parts.map((part) => [part.id, part]));
  // The references' words not yet translated, `r<n>`, each one plain text as a label's is (its `code` and addresses kept).
  const wordParts = sent.map((text, i) => ({ id: `r${i}`, text, ...segmentOfText(text) }));
  const wordById = new Map(wordParts.map((part) => [part.id, part]));
  let stale = false;
  const glossary = await projectGlossary(projectId);
  const translate = (list: Segment[], texts: string[], about: string, fits: (id: string, text: string) => string | null) =>
    translateSegments(
      list,
      {
        from: languageName(setting.project.language),
        to: languageName(language),
        instructions: translationInstructions(languageName(language), setting.productAvailable, setting.instructions),
        // The glossary's terms these texts use (docs/plan.md L12), checked after as an article's are.
        glossary: glossaryFor(glossary, language, texts.join("\n")).terms,
        about,
        ask: async (system, user) => {
          if (!(await sameSetting(prisma, projectId, language, setting))) {
            stale = true;
            throw new Error("The product's language setting changed, or Retranslate was asked for");
          }
          return complete({ system, user, timeoutMs: 60_000, ...ai });
        },
      },
      fits,
    );
  const none: Translated = { translations: {}, problems: [], memory: {} };
  const result =
    segments.length > 0
      ? await translate(segments, labels.flatMap((label) => [label.name, label.description]), ABOUT, (id, text) => byId.get(id)!.check("1", text))
      : none;
  const wordResult =
    wordParts.length > 0 && !stale
      ? await translate(
          wordParts.map(({ segment, id }) => ({ id, text: segment.text })),
          sent,
          REFERENCE_ABOUT,
          (id, text) => {
            const part = wordById.get(id)!;
            const out = part.apply(text);
            if (typeof out !== "string") return out.reason;
            return sameLinkTargets(part.text, out) ? null : "a link's target changed: keep every ](…) and [label]: target exactly as it is";
          },
        )
      : none;
  if (stale) {
    // Its own change queued the labels again.
    return { skipped: "the product's language setting changed, or Retranslate was asked for" };
  }
  const translated = (id: string) => {
    const text = result.translations[id];
    const out = text === undefined ? undefined : byId.get(id)!.apply(text);
    return typeof out === "string" ? out : undefined;
  };
  // Written, and not translated (failed its checks, or the provider didn't answer). One that changed meanwhile is neither:
  // its change queued it again.
  let [written, failed] = [0, 0];
  for (const [i, label] of labels.entries()) {
    const name = translated(`${i}.n`);
    const description = label.description ? translated(`${i}.d`) : "";
    if (name === undefined || description === undefined) {
      failed++;
      continue;
    }
    const entry: LabelTranslation = { name, ...(label.table !== "tab" && { description }), auto: true, source: labelSource(label.name, label.description) };
    written += await writeLabel(label, projectId, language, setting, entry);
  }
  // No prototype: a block may read "__proto__".
  const made: ApiWords = Object.create(null);
  for (const part of wordParts) {
    const text = wordResult.translations[part.id];
    const out = text === undefined ? undefined : part.apply(text);
    if (typeof out === "string") made[part.text] = out;
  }
  // A reference with a block sent but not translated keeps those that were, and waits for the rest.
  const asked = new Set(sent);
  for (const reference of references) {
    const words = wordsOf.get(reference.id)!;
    if (words.some((text) => asked.has(text) && wordOf(made, text) === undefined)) failed++;
    written += await writeReference(reference, projectId, language, setting, words, made);
  }
  if (failed > 0) {
    const providerError = result.providerError ?? wordResult.providerError;
    const problem = [...result.problems, ...wordResult.problems][0]?.reason;
    log.warn(`Translating project ${projectId}'s labels and API references into ${language}: ${failed} of ${labels.length + references.length} waiting (${(providerError ?? problem ?? "").slice(0, 200)})`);
    return { translated: written, ...(await waits(providerError ? "The translation provider didn't answer" : "The translation failed its checks")) };
  }
  await settled({ labelsTries: 0, labelsRetryAt: null });
  if (sent.length < missing.length) {
    // The rest of a large spec's words: the next run, at once.
    await queueLabels(projectId, [language]);
    return { translated: written, left: missing.length - sent.length };
  }
  return { translated: written };
}

type Versions = { productVersion: number; labelsVersion: number; createdAt: Date };

/**
 * Whether the language's product setting is still the one a job started under, no Retranslate was asked for since, and
 * it's the same language (removed and added again, its counters start again: `createdAt` tells them apart).
 */
async function sameSetting(db: Prisma.TransactionClient | typeof prisma, projectId: string, language: string, started: Versions) {
  const now = await db.projectLanguage.findUnique({ where: { projectId_code: { projectId, code: language } }, select: { productVersion: true, labelsVersion: true, createdAt: true } });
  return now?.productVersion === started.productVersion && now.labelsVersion === started.labelsVersion && now.createdAt.getTime() === started.createdAt.getTime();
}

/**
 * One label's translation, written under its row's lock only while it still has the text translated, it's still new or
 * kept up to date there (the team's own is never replaced), and the language's product setting and Retranslates are the
 * ones it started under (sameSetting).
 */
async function writeLabel(label: Label, projectId: string, language: string, started: Versions, entry: LabelTranslation): Promise<number> {
  return prisma.$transaction(async (tx) => {
    // The language's row first (as its changes lock it: removing it, its product setting, Retranslate), shared: a change
    // under way is waited for, and one after waits for this write (and then clears or remakes it).
    await tx.$queryRaw`SELECT 1 FROM project_language WHERE "projectId" = ${projectId} AND code = ${language} FOR SHARE`;
    const rows =
      label.table === "collection"
        ? await tx.$queryRaw<{ name: string; description: string; translations: LabelTranslations }[]>`SELECT name, description, translations FROM collection WHERE id = ${label.id} FOR UPDATE`
        : label.table === "board"
          ? await tx.$queryRaw<{ name: string; description: string; translations: LabelTranslations }[]>`SELECT name, coalesce(description, '') AS description, translations FROM board WHERE id = ${label.id} AND ${SHOWN_BOARD} FOR UPDATE`
          : await tx.$queryRaw<{ name: string; description: string; translations: LabelTranslations }[]>`SELECT name, '' AS description, translations FROM docs_tab WHERE id = ${label.id} FOR UPDATE`;
    const now = rows[0];
    const current = now?.translations[language];
    if (!now || labelSource(now.name, now.description) !== entry.source || (current && !current.auto) || !(await sameSetting(tx, projectId, language, started))) {
      return 0;
    }
    // Raw, so its updatedAt (a board's is the sitemap's lastmod) stays the team's last change, not a translation's.
    const translations = JSON.stringify({ ...now.translations, [language]: entry });
    await tx.$executeRaw`UPDATE ${Prisma.raw(label.table === "tab" ? "docs_tab" : label.table)} SET translations = ${translations}::jsonb WHERE id = ${label.id}`;
    return 1;
  });
}

/**
 * A reference's words in a language: those it uses (`words`), each its translation as it had it or as just `made`, the rest
 * left out; the old ones still waiting for theirs kept to show meanwhile. Written under its row's lock while the language is
 * Automatic for new pages and its product setting and Retranslates are the ones the job started under (sameSetting). Marked
 * up to date (`source`) only when none is missing and the reference is still as it was read: one changed meanwhile keeps
 * what was made, and is looked at again.
 */
async function writeReference(reference: Reference, projectId: string, language: string, started: Versions, words: string[], made: ApiWords): Promise<number> {
  const translated = Object.fromEntries(words.flatMap((text) => {
    // A block with nothing to translate (code, an address, a number) is its own translation.
    const out = wordOf(reference.words, text) ?? wordOf(made, text) ?? (hasTextToTranslate(text) ? undefined : text);
    return out === undefined ? [] : [[text, out]];
  }));
  const waiting = Object.fromEntries(words.flatMap((text) => (wordOf(translated, text) === undefined && wordOf(reference.old, text) !== undefined ? [[text, wordOf(reference.old, text)!]] : [])));
  return prisma.$transaction(async (tx) => {
    // The language's row first, shared, as writeLabel takes it: switched to Manual meanwhile, nothing is written (the switch
    // took its words away).
    const [setting] = await tx.$queryRaw<{ automatic: boolean }[]>`SELECT automatic FROM project_language WHERE "projectId" = ${projectId} AND code = ${language} FOR SHARE`;
    const [now] = await tx.$queryRaw<{ source: string }[]>`SELECT "updatedAt"::text AS source FROM api_reference WHERE id = ${reference.id} FOR UPDATE`;
    if (!now || !setting?.automatic || !(await sameSetting(tx, projectId, language, started))) {
      return 0;
    }
    const whole = now.source === reference.source && Object.keys(translated).length === words.length;
    const entry: ReferenceTranslation = { words: translated, source: whole ? reference.source : null, ...(Object.keys(waiting).length > 0 && { old: waiting }) };
    // Raw, so its updatedAt stays the team's last change (it's what `source` is checked against).
    await tx.$executeRaw`UPDATE api_reference SET translations = translations || jsonb_build_object(${language}::text, ${JSON.stringify(entry)}::jsonb) WHERE id = ${reference.id}`;
    return 1;
  });
}

/**
 * Queues a project's labels' translating into each of its languages (or `languages`), in the background (never awaited, as
 * an article's languages are: inline, the save would wait for the model), never failing the caller: the retry job finds
 * what's left. Tests wait for it with languageTranslationsDone.
 */
export async function queueLabels(projectId: string, languages?: string[]) {
  if (!aiEnabled()) return;
  queueAll(async () => {
    const codes = languages ?? (await prisma.projectLanguage.findMany({ where: { projectId }, select: { code: true } })).map(({ code }) => code);
    for (const language of codes) {
      await queueOne(projectId, language);
    }
  });
}

/**
 * The project languages whose labels are being queued here (inline: translated), each with whether it was asked for again
 * meanwhile. Hatchet runs one at a time per project and language (its concurrency key); inline, this does: one asked for
 * while another runs goes once it ends, so quick saves never translate (and pay for) the same labels twice at once.
 * ponytail: one process's; several processes on the inline driver can still overlap (Hatchet is for that).
 */
const labelRuns = new Map<string, { again: boolean }>();

async function queueOne(projectId: string, language: string) {
  const key = `${projectId}:${language}`;
  const running = labelRuns.get(key);
  if (running) {
    running.again = true;
    return;
  }
  const run = { again: false };
  labelRuns.set(key, run);
  try {
    do {
      run.again = false;
      await enqueue("translateLabels", { projectId, language }).catch(async (error: unknown) => {
        serverLog.error("Queuing a project's label translations failed", { projectId, language, error });
        // Tried again at the retry job's next run but one (as an article's queuing is), not after a claim's safety net.
        await prisma.$executeRaw`UPDATE project_language SET "labelsRetryAt" = (now() AT TIME ZONE 'UTC') + make_interval(secs => ${retryDelay(1) / 1000})
          WHERE "projectId" = ${projectId} AND code = ${language}`.catch((marking: unknown) => serverLog.error("Saving a label translating's failure failed", { projectId, language, error: marking }));
      });
    } while (run.again);
  } finally {
    labelRuns.delete(key);
  }
}

/**
 * Retranslate, or "Our product is available in" changing: the labels kept up to date in a language are made again (their
 * `source` cleared, so they're found stale; read meanwhile, readers see the default language's), and a labels job already
 * running writes nothing (`labelsVersion`). Run in the change's transaction.
 */
export async function retranslateLabels(tx: Prisma.TransactionClient | typeof prisma, projectId: string, language: string) {
  await tx.projectLanguage.updateMany({ where: { projectId, code: language }, data: { labelsVersion: { increment: 1 } } });
  for (const table of [Prisma.raw("collection"), Prisma.raw("docs_tab"), Prisma.raw("board")]) {
    await tx.$executeRaw`
      UPDATE ${table} SET translations = jsonb_set(translations, ${[language, "source"]}::text[], 'null'::jsonb)
      WHERE "projectId" = ${projectId} AND (translations -> ${language} ->> 'auto')::boolean`;
  }
  // An API reference's words are all made again, none reused from the other setting: shown meanwhile (`old`), as labels are.
  await tx.$executeRaw`
    UPDATE api_reference SET translations = jsonb_set(translations, ${[language]}::text[], jsonb_build_object(
      'words', '{}'::jsonb, 'source', NULL, 'old', coalesce(translations -> ${language} -> 'old', '{}'::jsonb) || coalesce(translations -> ${language} -> 'words', '{}'::jsonb)))
    WHERE "projectId" = ${projectId} AND translations ? ${language}`;
}

/**
 * A language switched to Manual for new pages: its API references' words go (nothing keeps them up to date there, and the
 * team has no editor for them), so its readers get the spec as written. Run in the languages save's transaction; a job
 * translating meanwhile writes nothing (writeReference checks the setting).
 */
export async function forgetReferenceWords(tx: Prisma.TransactionClient, projectId: string, language: string) {
  await tx.$executeRaw`UPDATE api_reference SET translations = translations - ${language}::text WHERE "projectId" = ${projectId} AND translations ? ${language}`;
}

/** Languages removed from a project: their label translations (and API references' words) go with them (as their articles' versions do), so adding one again translates its labels anew. */
export async function forgetLabels(tx: Prisma.TransactionClient, projectId: string, languages: string[]) {
  if (languages.length === 0) return;
  for (const table of [Prisma.raw("collection"), Prisma.raw("docs_tab"), Prisma.raw("board"), Prisma.raw("api_reference")]) {
    await tx.$executeRaw`UPDATE ${table} SET translations = translations - ${languages}::text[] WHERE "projectId" = ${projectId} AND translations ?| ${languages}::text[]`;
  }
}

/**
 * The retry job's part (every 15 minutes): each project language with labels to translate whose wait (if any) is over gets
 * its job, whatever wrote the labels (imports, Autopilot, a job lost in a restart). How many it queued.
 */
export async function queueStaleLabels(): Promise<number> {
  // Claimed in one update, its time moved to the safety net's (as articles' retries are): a run overlapping this one, or the
  // next while its job is still on its way, doesn't queue it again; a job lost in a restart is found once that time comes.
  // The job's end clears it, or sets the next try's. Its rows locked in the order a languages save takes them (by project,
  // then code), skipping one a save or a label's write holds (the next run takes it): never the other way round, which could
  // deadlock.
  const due = await prisma.$queryRaw<{ projectId: string; code: string }[]>`
    WITH due AS (
      SELECT l."projectId", l.code FROM project_language l
      WHERE (l."labelsRetryAt" IS NULL OR l."labelsRetryAt" <= now() AT TIME ZONE 'UTC')
        AND (
          EXISTS (SELECT 1 FROM collection c WHERE c."projectId" = l."projectId" AND NOT c.sample AND ${staleIn(COLLECTION_SOURCE)})
          OR EXISTS (SELECT 1 FROM docs_tab t WHERE t."projectId" = l."projectId" AND ${staleIn(TAB_SOURCE)})
          OR EXISTS (SELECT 1 FROM board b WHERE b."projectId" = l."projectId" AND NOT b.off AND b."postVisibility" <> 'TEAM' AND ${staleIn(BOARD_SOURCE)})
          OR (l.automatic AND EXISTS (SELECT 1 FROM api_reference r WHERE r."projectId" = l."projectId" AND ${STALE_REFERENCE(Prisma.sql`l.code`)}))
        )
      ORDER BY l."projectId", l.code
      -- NO KEY: as the update it was takes, so a translation being written in that language (its row pointing here) isn't skipped.
      FOR NO KEY UPDATE OF l SKIP LOCKED
    )
    UPDATE project_language p SET "labelsRetryAt" = (now() AT TIME ZONE 'UTC') + make_interval(secs => ${lostAfterMs() / 1000})
    FROM due WHERE p."projectId" = due."projectId" AND p.code = due.code
    RETURNING p."projectId", p.code`;
  for (const { projectId, code } of due) {
    await queueLabels(projectId, [code]);
  }
  return due.length;
}

/** `stale` with the project language's own code and setting (a column, in queueStaleLabels's query). */
const staleIn = (source: Prisma.Sql) => Prisma.sql`(
  (translations -> l.code IS NULL AND l.automatic)
  OR ((translations -> l.code ->> 'auto')::boolean AND (translations -> l.code ->> 'source') IS DISTINCT FROM md5(${source}))
)`;
