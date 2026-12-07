import { hasTextToTranslate, segmentOfText, translateSegments } from "@tuti/content";
import { Prisma, prisma } from "@tuti/db";
import { aiEnabled, complete, type JobInput, log as serverLog, providerRefused } from "@tuti/shared";
import { type ApiDoc, type ApiReferenceState, type ApiReferenceTranslations, type ApiWords, apiWords, markdownLinkTargets } from "@tuti/shared/api-reference";

import { aiFor } from "./ai-usage";
import { languageName, lostAfterMs, queueAll, retryDelay, translationInstructions } from "./article-translation";
import { OutOfCredits } from "./credits";
import { glossaryFor, projectGlossary } from "./glossary";
import { enqueue, type JobLogger, type JobResult } from "./index";
import { sameSetting, type Versions } from "./label-translation";

/**
 * API references' words in a project's languages (docs/plan.md, Languages, L18): their own job, beside the labels' (whose
 * runs are a request or two; a large spec's take minutes), with its own share of the server's translate slots, its own
 * backoff (`referencesTries`, `referencesRetryAt`) and the labels' Retranslate counter (a Retranslate stops both).
 */

/** An API reference's words in one language (docs/plan.md, Languages, L18; @tuti/shared/api-reference ApiReferenceTranslations). */
type ReferenceTranslation = ApiReferenceTranslations[string];

/**
 * The most characters of an API reference's words one run sends (one block at least): a large spec is translated over
 * several runs, each written as it ends and well inside the job's time, the next queued at once.
 */
const REFERENCE_CHARS_PER_RUN = 40_000;

/**
 * Whether a translated Markdown block keeps its source's link targets exactly. The model sees them as text (only absolute
 * addresses are placeholders), and a relative path or an anchor is a path: never translated.
 */
const sameLinkTargets = (source: string, translated: string) => {
  const [a, b] = [markdownLinkTargets(source), markdownLinkTargets(translated)];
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
type Reference = { id: string; source: string; doc: ApiDoc; state: ApiReferenceState; words: ApiWords; old: ApiWords; failed: Record<string, number> };

const referencesToTranslate = async (projectId: string, language: string, automatic: boolean) =>
  !automatic
    ? []
    : prisma.$queryRaw<Reference[]>`
    SELECT id, "updatedAt"::text AS source, doc, state, coalesce(translations -> ${language} -> 'words', '{}'::jsonb) AS words,
      coalesce(translations -> ${language} -> 'old', '{}'::jsonb) AS old, CASE WHEN jsonb_typeof(translations -> ${language} -> 'failed') = 'object' THEN translations -> ${language} -> 'failed' ELSE '{}'::jsonb END AS failed
    FROM api_reference WHERE "projectId" = ${projectId} AND ${STALE_REFERENCE(Prisma.sql`${language}`)} ORDER BY "createdAt", id`;

/**
 * Translates a project's published API references' words into one language that's Automatic for new pages: the blocks they
 * use with no translation there yet, each once, at most REFERENCE_CHARS_PER_RUN characters a run (the next queued at once);
 * those no longer used are dropped. A reference whose blocks failed (their checks, the provider) keeps the rest and waits,
 * backing off; a Retranslate or the product setting changing meanwhile stops it, writing nothing.
 */
export async function translateReferences({ projectId, language }: JobInput<"translateReferences">, log: JobLogger): Promise<JobResult> {
  if (!aiEnabled()) {
    return { skipped: "AI isn't set up" };
  }
  const setting = await prisma.projectLanguage.findUnique({
    where: { projectId_code: { projectId, code: language } },
    select: { automatic: true, productAvailable: true, productVersion: true, labelsVersion: true, createdAt: true, instructions: true, referencesTries: true, project: { select: { language: true } } },
  });
  if (!setting) {
    return { skipped: "not a language of the project" };
  }
  const references = await referencesToTranslate(projectId, language, setting.automatic);
  const settled = (data: { referencesTries: number; referencesRetryAt: Date | null }) => prisma.projectLanguage.updateMany({ where: { projectId, code: language }, data });
  if (references.length === 0) {
    await settled({ referencesTries: 0, referencesRetryAt: null });
    return { skipped: "up to date" };
  }
  // `progressed`: this run made something, which ends the failures in a row: this one is the first of a new run of them.
  const waits = async (why: string, progressed = false) => {
    const tries = (progressed ? 0 : setting.referencesTries) + 1;
    await settled({ referencesTries: tries, referencesRetryAt: new Date(Date.now() + retryDelay(tries)) });
    return { failed: why };
  };
  // Each reference's words on the help center, and those no reference has translated yet (each once, however many share it).
  const wordsOf = new Map(references.map((reference) => [reference.id, apiWords(reference.doc, reference.state)]));
  const untranslated = [...new Set(references.flatMap((reference) => wordsOf.get(reference.id)!.filter((text) => wordOf(reference.words, text) === undefined && hasTextToTranslate(text))))];
  // Blocks that failed in an earlier run go last: the rest first, so one that keeps failing never holds a large spec up;
  // they're sent again once nothing else is left.
  // When each failed block was last tried: a number counting up across the language's references (no clock), the latest
  // where references share a block.
  const lastTried = new Map<string, number>();
  for (const reference of references) {
    for (const [text, at] of Object.entries(reference.failed)) lastTried.set(text, Math.max(lastTried.get(text) ?? 0, at));
  }
  const fresh = untranslated.filter((text) => !lastTried.has(text));
  // Only failed ones left: least recently tried first, whichever reference they're in (ties in the document's order), so
  // one that always fails, and fills a run, never keeps the others from being sent.
  const missing = fresh.length > 0 ? fresh : untranslated.toSorted((a, b) => (lastTried.get(a) ?? 0) - (lastTried.get(b) ?? 0));
  // This run's number, for the blocks that fail in it.
  let tryNumber = 1;
  for (const at of lastTried.values()) tryNumber = Math.max(tryNumber, at + 1);
  // This run's share of them; the rest go in the next run.
  let chars = 0;
  const sent = missing.filter((text) => {
    const fits = chars === 0 || chars + text.length <= REFERENCE_CHARS_PER_RUN;
    if (fits) chars += text.length;
    return fits;
  });
  let written = 0;
  if (untranslated.length === 0) {
    // Nothing to send (what's hidden changed, say): the words they still use kept, the rest dropped. No credits needed.
    for (const reference of references) {
      written += await writeReference(reference, projectId, language, setting, wordsOf.get(reference.id)!, {}, new Set(), tryNumber);
    }
    await settled({ referencesTries: 0, referencesRetryAt: null });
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
  // The words not yet translated, `r<n>`, each one plain text as a label's is (its `code` and addresses kept).
  const parts = sent.map((text, i) => ({ id: `r${i}`, text, ...segmentOfText(text) }));
  const byId = new Map(parts.map((part) => [part.id, part]));
  let stale = false;
  const result = await translateSegments(
    parts.map(({ segment, id }) => ({ id, text: segment.text })),
    {
      from: languageName(setting.project.language),
      to: languageName(language),
      instructions: translationInstructions(languageName(language), setting.productAvailable, setting.instructions),
      // The glossary's terms these texts use (docs/plan.md L12), checked after as an article's are.
      glossary: glossaryFor(await projectGlossary(projectId), language, sent.join("\n")).terms,
      about: REFERENCE_ABOUT,
      ask: async (system, user) => {
        if (!(await sameSetting(prisma, projectId, language, setting))) {
          stale = true;
          throw new Error("The product's language setting changed, or Retranslate was asked for");
        }
        return complete({ system, user, timeoutMs: 60_000, ...ai });
      },
    },
    (id, text) => {
      const part = byId.get(id)!;
      const out = part.apply(text);
      if (typeof out !== "string") return out.reason;
      return sameLinkTargets(part.text, out) ? null : "a link's target changed: keep every ](…) and [label]: target exactly as it is";
    },
  );
  if (stale) {
    // Its own change queued them again.
    return { skipped: "the product's language setting changed, or Retranslate was asked for" };
  }
  // No prototype: a block may read "__proto__".
  const made: ApiWords = Object.create(null);
  for (const part of parts) {
    const text = result.translations[part.id];
    const out = text === undefined ? undefined : part.apply(text);
    if (typeof out === "string") made[part.text] = out;
  }
  // A reference with a block sent but not translated keeps those that were, and waits for the rest.
  const failedNow = new Set(sent.filter((text) => wordOf(made, text) === undefined));
  let failed = 0;
  for (const reference of references) {
    const words = wordsOf.get(reference.id)!;
    if (words.some((text) => failedNow.has(text))) failed++;
    written += await writeReference(reference, projectId, language, setting, words, made, failedNow, tryNumber);
  }
  // Some made and more left (the next chunk, or blocks that failed before), or blocks never sent yet whatever this run made
  // (its chunk was one long block that failed its checks): the next run at once, never at backoff pace. Only a run that made
  // nothing and left nothing unsent backs off, or one whose provider didn't answer.
  const left = untranslated.filter((text) => wordOf(made, text) === undefined).length;
  const sentNow = new Set(sent);
  const unsent = fresh.filter((text) => !sentNow.has(text)).length;
  // A provider error (the model didn't answer) backs off whatever is left: the next run would only ask it again.
  if (!result.providerError && ((Object.keys(made).length > 0 && left > 0) || unsent > 0)) {
    // Progress ends a run of failures (`referencesTries` counts them in a row): a later failure backs off from the start.
    if (Object.keys(made).length > 0) await settled({ referencesTries: 0, referencesRetryAt: null });
    if (failed > 0) log.warn(`Translating project ${projectId}'s API references into ${language}: ${failedNow.size} block(s) failed, tried again after the rest (${(result.providerError ?? result.problems[0]?.reason ?? "").slice(0, 200)})`);
    await queueReferences(projectId, [language]);
    return { translated: written, left };
  }
  if (failed > 0) {
    log.warn(`Translating project ${projectId}'s API references into ${language}: ${failed} of ${references.length} waiting (${(result.providerError ?? result.problems[0]?.reason ?? "").slice(0, 200)})`);
    return { translated: written, ...(await waits(result.providerError ? (providerRefused(result.providerError) ?? "The translation provider didn't answer") : "The translation failed its checks", Object.keys(made).length > 0)) };
  }
  await settled({ referencesTries: 0, referencesRetryAt: null });
  return { translated: written };
}

/**
 * A reference's words in a language: those it uses (`words`), each its translation as it had it or as just `made`, the rest
 * left out; the old ones still waiting for theirs kept to show meanwhile. Written under its row's lock while the language is
 * Automatic for new pages and its product setting and Retranslates are the ones the job started under (sameSetting). Marked
 * up to date (`source`) only when none is missing and the reference is still as it was read: one changed meanwhile keeps
 * what was made, and is looked at again.
 */
async function writeReference(
  reference: Reference,
  projectId: string,
  language: string,
  started: Versions,
  words: string[],
  made: ApiWords,
  failedNow: Set<string>,
  tryNumber: number,
): Promise<number> {
  const translated = Object.fromEntries(words.flatMap((text) => {
    // A block with nothing to translate (code, an address, a number) is its own translation.
    const out = wordOf(reference.words, text) ?? wordOf(made, text) ?? (hasTextToTranslate(text) ? undefined : text);
    return out === undefined ? [] : [[text, out]];
  }));
  // Its blocks still not made that failed, now (this run's number) or before (theirs kept): the next runs send the rest first.
  // No prototype: a block may read "__proto__".
  const failed: Record<string, number> = Object.create(null);
  for (const text of new Set(words)) {
    if (wordOf(translated, text) !== undefined) continue;
    if (failedNow.has(text)) failed[text] = tryNumber;
    else if (Object.hasOwn(reference.failed, text)) failed[text] = reference.failed[text]!;
  }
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
    const entry: ReferenceTranslation = { words: translated, source: whole ? reference.source : null, ...(Object.keys(waiting).length > 0 && { old: waiting }), ...(Object.keys(failed).length > 0 && { failed }) };
    // Raw, so its updatedAt stays the team's last change (it's what `source` is checked against).
    await tx.$executeRaw`UPDATE api_reference SET translations = translations || jsonb_build_object(${language}::text, ${JSON.stringify(entry)}::jsonb) WHERE id = ${reference.id}`;
    return 1;
  });
}

/**
 * Queues a project's API references' words' translating into each of its languages (or `languages`), in the background,
 * never failing the caller: the retry job finds what's left (as queueLabels). Tests wait for it with languageTranslationsDone.
 */
export async function queueReferences(projectId: string, languages?: string[]) {
  if (!aiEnabled()) return;
  queueAll(async () => {
    const codes = languages ?? (await prisma.projectLanguage.findMany({ where: { projectId }, select: { code: true } })).map(({ code }) => code);
    for (const language of codes) {
      await queueOne(projectId, language);
    }
  });
}

/**
 * The project languages whose references are being queued here (inline: translated), each with whether it was asked for
 * again meanwhile: as labels' (label-translation.ts labelRuns), one at a time per project and language.
 * ponytail: one process's; several processes on the inline driver can still overlap (Hatchet is for that).
 */
const referenceRuns = new Map<string, { again: boolean }>();

async function queueOne(projectId: string, language: string) {
  const key = `${projectId}:${language}`;
  const running = referenceRuns.get(key);
  if (running) {
    running.again = true;
    return;
  }
  const run = { again: false };
  referenceRuns.set(key, run);
  try {
    do {
      run.again = false;
      await enqueue("translateReferences", { projectId, language }).catch(async (error: unknown) => {
        serverLog.error("Queuing a project's API references' translating failed", { projectId, language, error });
        await prisma.$executeRaw`UPDATE project_language SET "referencesRetryAt" = (now() AT TIME ZONE 'UTC') + make_interval(secs => ${retryDelay(1) / 1000})
          WHERE "projectId" = ${projectId} AND code = ${language}`.catch((marking: unknown) => serverLog.error("Saving a reference translating's failure failed", { projectId, language, error: marking }));
      });
    } while (run.again);
  } finally {
    referenceRuns.delete(key);
  }
}

/**
 * A language switched to Manual for new pages: its API references' words go (nothing keeps them up to date there, and the
 * team has no editor for them), so its readers get the spec as written. Run in the languages save's transaction; a job
 * translating meanwhile writes nothing (writeReference checks the setting).
 */
export async function forgetReferenceWords(tx: Prisma.TransactionClient, projectId: string, language: string) {
  await tx.$executeRaw`UPDATE api_reference SET translations = translations - ${language}::text WHERE "projectId" = ${projectId} AND translations ? ${language}`;
}

/**
 * The retry job's part (every 15 minutes): each Automatic project language with published references to translate whose
 * wait (if any) is over gets its job, whatever changed them. Claimed as queueStaleLabels claims labels. How many it queued.
 */
export async function queueStaleReferences(): Promise<number> {
  const due = await prisma.$queryRaw<{ projectId: string; code: string }[]>`
    WITH due AS (
      SELECT l."projectId", l.code FROM project_language l
      WHERE l.automatic AND (l."referencesRetryAt" IS NULL OR l."referencesRetryAt" <= now() AT TIME ZONE 'UTC')
        AND EXISTS (SELECT 1 FROM api_reference r WHERE r."projectId" = l."projectId" AND ${STALE_REFERENCE(Prisma.sql`l.code`)})
      ORDER BY l."projectId", l.code
      FOR NO KEY UPDATE OF l SKIP LOCKED
    )
    UPDATE project_language p SET "referencesRetryAt" = (now() AT TIME ZONE 'UTC') + make_interval(secs => ${lostAfterMs() / 1000})
    FROM due WHERE p."projectId" = due."projectId" AND p.code = due.code
    RETURNING p."projectId", p.code`;
  for (const { projectId, code } of due) {
    await queueReferences(projectId, [code]);
  }
  return due.length;
}
