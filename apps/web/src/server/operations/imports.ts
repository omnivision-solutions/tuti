import { type ImportSource, prisma, type Prisma } from "@tuti/db";
import {
  continueImport,
  CSV_FIELDS,
  CSV_KINDS,
  CsvError,
  csvFile,
  type CsvImportState,
  type CsvKind,
  csvMappingOf,
  failStaleImports,
  type ImportCounts,
  IMPORT_KEY,
  IMPORT_SOURCES as SOURCES,
  type ImportSourceDefinition,
  importStale,
  importDue,
  lockProject,
  mappingProblem,
  nextStep,
  offeredLanguage,
  resumeImport,
  rowsProblem,
} from "@tuti/jobs";
import { isLanguage, LANGUAGES, log } from "@tuti/shared";
import { MESSAGES } from "@tuti/shared/messages";
import { sealValue } from "@tuti/shared/signed";
import { mediaStorage } from "@tuti/shared/storage";
import { z } from "zod";

import { IMPORT_PARTS, IMPORT_SOURCES, type ImportPart, type ImportSourceInfo, type ImportSourceKey, missingNeed } from "@/lib/import-parts";

import { forgetLanguages } from "../language-addresses";
import { forgetRedirects } from "../portal-redirects";
import { defineOperation, OperationError } from "./define";
import { projectSlug } from "./read";

/**
 * Imports from another tool (docs/plan.md, Switching from Featurebase): the first run's "Where are you coming from?"
 * starts one with the tool's API key and the parts picked, and shows its progress. It runs in the background, a page at
 * a time (@tuti/jobs imports.ts); the key is kept only while it runs.
 */

const importSelect = {
  id: true,
  projectId: true,
  source: true,
  parts: true,
  state: true,
  step: true,
  counts: true,
  error: true,
  createdAt: true,
  updatedAt: true,
  progressAt: true,
  resumeAt: true,
  finishedAt: true,
  startedBy: { select: { name: true } },
} satisfies Prisma.DataImportSelect;

type ImportRow = Prisma.DataImportGetPayload<{ select: typeof importSelect }>;

/** An import as the API and the app show it (never its key). */
async function importView(row: ImportRow) {
  return {
    id: row.id,
    source: row.source.toLowerCase() as ImportSourceKey,
    /** running, done, or failed (`error` says why; started again, what came across already is skipped). */
    state: row.state.toLowerCase() as "running" | "done" | "failed",
    parts: row.parts as ImportPart[],
    /** The step under way (contacts, …), while it runs; where it stopped, once failed. */
    step: row.state === "DONE" ? null : row.step || null,
    /** What came across so far, per kind: how many, and how many it left out, by reason. */
    counts: row.counts as ImportCounts,
    error: row.error || null,
    startedBy: row.startedBy?.name ?? null,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    /** While it waits for its source (a rate limit, or a failure that may pass): when it goes on, by itself. */
    resumesAt: row.state === "RUNNING" ? (row.resumeAt?.toISOString() ?? null) : null,
    /** The invitations an import (this one or an earlier one) left waiting to be sent, as Team lists them. */
    invitationsToSend: await prisma.invitation.count({ where: { projectId: row.projectId, sentAt: null, acceptedAt: null, revokedAt: null } }),
  };
}

export type ImportView = Awaited<ReturnType<typeof importView>>;

const sourceKeys = Object.keys(IMPORT_SOURCES) as [ImportSourceKey, ...ImportSourceKey[]];
const partKeys = Object.keys(IMPORT_PARTS) as [ImportPart, ...ImportPart[]];

/** An import as imports.start and imports.get return it (importView). */
const importOutput = z
  .object({
    id: z.string().describe("The import's id").meta({ examples: ["cm3import0001"] }),
    source: z.enum(sourceKeys).describe("The tool it came from").meta({ examples: ["featurebase"] }),
    state: z
      .enum(["running", "done", "failed"])
      .describe("running, done, or failed (`error` says why; started again, what came across already is skipped)")
      .meta({ examples: ["running"] }),
    parts: z.array(z.enum(partKeys)).describe("The parts it brings").meta({ examples: [["contacts", "feedback"]] }),
    step: z.string().nullable().describe("The step under way (contacts, posts, …) while it runs; where it stopped, once failed; null once done").meta({ examples: ["posts"] }),
    counts: z
      .record(
        z.string(),
        z.object({
          imported: z.number().int().describe("How many came across").meta({ examples: [1200] }),
          leftOut: z.record(z.string(), z.number().int()).describe("How many it left out, by reason").meta({ examples: [{ duplicate: 3 }] }),
        }),
      )
      .describe("What came across so far, per kind (contacts, posts, …): how many, and how many it left out and why")
      .meta({ examples: [{ contacts: { imported: 1200, leftOut: {} }, posts: { imported: 340, leftOut: { duplicate: 3 } } }] }),
    error: z.string().nullable().describe("Why it failed, or null").meta({ examples: [null] }),
    startedBy: z.string().nullable().describe("Who started it, or null for someone who left").meta({ examples: ["Olive Owner"] }),
    createdAt: z.string().describe("When it started (ISO 8601)").meta({ examples: ["2026-11-19T09:00:00.000Z"] }),
    finishedAt: z.string().nullable().describe("When it ended (ISO 8601), or null while it runs").meta({ examples: [null] }),
    resumesAt: z
      .string()
      .nullable()
      .describe("While it runs but waits for the tool it reads (its rate limit, or a failure that may pass): when it goes on by itself (ISO 8601); else null")
      .meta({ examples: [null] }),
    invitationsToSend: z
      .number()
      .int()
      .describe("The invitations an import (this one or an earlier one) left waiting to be sent, as Team lists them")
      .meta({ examples: [0] }),
  })
  .meta({ id: "Import", description: "An import from another tool (never its key)" });

/** Inline (JOBS_DRIVER=inline), the import's pages go on without the request that started or looked at it waiting for them. */
const inBackground = () => ({ wait: process.env.JOBS_DRIVER !== "inline" });

/**
 * The project's latest import (null: none yet); one whose wait is over or that's stuck (its job went away) goes on
 * here, without waiting for resume-imports' minute, and one that hasn't moved for a day is failed, its key cleared,
 * as fail-stale-imports would.
 */
export async function latestImport(projectId: string): Promise<ImportView | null> {
  const latest = await prisma.dataImport.findFirst({ where: { projectId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: importSelect });
  if (!latest || !importDue(latest)) {
    return latest && (await importView(latest));
  }
  if (importStale(latest)) {
    await failStaleImports();
  } else {
    await resumeImport(latest.id, log, inBackground());
  }
  return importView(await prisma.dataImport.findUniqueOrThrow({ where: { id: latest.id }, select: importSelect }));
}

const label = (part: ImportPart) => IMPORT_PARTS[part].label;

/** How long starting an import may spend asking the source (the key, then each part's list). */
export const START_CHECK_MS = 20_000;

/**
 * The source's answer to a check, as the form says it: `cant` is what a refusal (401, 403) means. A site read by its
 * address says why itself: Tuti's own refusals (not public, robots.txt, nothing found: `reason` "refused") and a page
 * that isn't there (404) are mistakes in the address; its other answers (a 422 of the site's own too), to try again.
 */
function refusal(source: ImportSourceDefinition, error: unknown, cant: { code: string; message: string }): never {
  const status = source.status(error);
  if (source.credential === "url" && ((error as { reason?: unknown }).reason === "refused" || status === 404) && error instanceof Error) {
    throw new OperationError(400, "bad_address", error.message);
  }
  if (status === 401 || status === 403) {
    throw new OperationError(400, cant.code, source.credential === "url" ? `${error instanceof Error ? error.message : ""} Tuti reads only help centers anyone can open, without signing in.`.trim() : cant.message);
  }
  if (status !== null && error instanceof Error) {
    throw new OperationError(
      502,
      "unavailable",
      status === 0 || source.credential === "url" ? `${error.message} Try again in a moment.` : `${source.name} answered ${status} (${error.message}). Try again in a moment.`,
    );
  }
  throw error;
}

/**
 * Settings → Import & export, page-shaped (internal): what the screen shows beside the latest import (imports.get): whether this
 * server keeps uploads (images come across with them).
 */
export const getImportSettings = defineOperation({
  name: "settings.import",
  title: "Get the import settings",
  summary: "Settings → Import & export: whether uploads are set up.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ mediaStorage: z.boolean() }),
  run: async () => ({ mediaStorage: mediaStorage() !== null }),
});

/** What imports.start answers when the team must confirm the portal's language first (its message asks it). */
export const CONFIRM_LANGUAGE = "confirm_language";

/** The board a project comes with, as it came (projects.create): its name in the project's language, nothing else of the team's. */
const DEFAULT_BOARD = { slug: "feature-requests", name: MESSAGES.en.project.defaultBoard };
/** Its name in any language: one a help center's language renamed it to is still as it came. */
const DEFAULT_BOARD_NAMES = new Set(Object.values(MESSAGES).map((messages) => messages.project.defaultBoard));

/**
 * Whether the project has no text of its own yet: no other languages, no articles, collections, tabs, changelog entries or
 * posts, and only the board it came with, as it came.
 */
async function textless(tx: Prisma.TransactionClient, projectId: string) {
  const where = { projectId };
  const [languages, articles, collections, tabs, entries, posts, boards] = await Promise.all([
    tx.projectLanguage.count({ where }),
    tx.article.count({ where }),
    tx.collection.count({ where }),
    tx.docsTab.count({ where }),
    tx.changelogEntry.count({ where }),
    tx.post.count({ where }),
    tx.board.findMany({ where, select: { slug: true, name: true, description: true, postButton: true, titlePlaceholder: true, detailsPlaceholder: true } }),
  ]);
  const asCame = boards.every(
    (board) =>
      board.slug === DEFAULT_BOARD.slug && DEFAULT_BOARD_NAMES.has(board.name) && !board.description && !board.postButton && !board.titlePlaceholder && !board.detailsPlaceholder,
  );
  return languages + articles + collections + tabs + entries + posts === 0 && boards.length <= 1 && asCame;
}

/**
 * The source's help center's default language must be the project's (docs/plan.md L19), so none of its text is relabelled:
 * a project with no text of its own yet takes it, once the team confirms (`take`), if it's a language Tuti offers; any
 * other is refused, saying why. A source that doesn't say passes. In the start's transaction, under the project's lock,
 * so the import it starts is checked against the language as it stays. Whether it took the language.
 */
async function sourceLanguage(tx: Prisma.TransactionClient, projectId: string, source: ImportSourceDefinition, said: string | null, take: boolean) {
  if (!said) {
    return false;
  }
  const code = offeredLanguage(said);
  const { language } = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { language: true } });
  if (code === language) {
    return false;
  }
  const ours = isLanguage(language) ? LANGUAGES[language].name : language;
  if (!code) {
    throw new OperationError(400, "other_language", `${source.name}'s help center is in a language Tuti doesn't offer yet (${said}), and its articles can't come in as ${ours}. Leave Help center out.`);
  }
  if (!(await textless(tx, projectId))) {
    throw new OperationError(
      400,
      "other_language",
      `${source.name}'s help center is in ${LANGUAGES[code].name} and your portal is in ${ours}, so its articles can't come in. Import it into a new project, or leave Help center out.`,
    );
  }
  if (!take) {
    throw new OperationError(409, CONFIRM_LANGUAGE, `Your portal's language becomes ${LANGUAGES[code].native}, including its own text.`);
  }
  await tx.project.update({ where: { id: projectId }, data: { language: code } });
  // Its own text in the language too: the board it came with, named as a new project in it would name it.
  await tx.board.updateMany({ where: { projectId, slug: DEFAULT_BOARD.slug, name: { in: [...DEFAULT_BOARD_NAMES] } }, data: { name: MESSAGES[code].project.defaultBoard } });
  return true;
}

/** An uploaded CSV file and its mapping, as imports.start takes it. */
const csvFileInput = z.object({
  mediaId: z.string().trim().min(1).max(100).describe("The file's upload (uploads.create with a .csv name, then uploads.finish)").meta({ examples: ["cm3media0001"] }),
  fields: z
    .array(z.string().max(40).nullable())
    .max(200)
    .describe("Per column, in order, the field it maps to (imports.csvMapping's, as the team corrected it), or null to leave it out")
    .meta({ examples: [["email", "name", null]] }),
});
const csvInput = z
  .object({ people: csvFileInput.optional(), posts: csvFileInput.optional(), comments: csvFileInput.optional() })
  .describe("For csv: the files, each with its mapping (people need email; posts title; comments post and text)");

export const startImport = defineOperation({
  name: "imports.start",
  title: "Start an import",
  summary:
    "Start an import from another tool. It runs in the background (imports.get shows its progress); started again later, it brings only what's new, nothing twice. Only people can start it, in the app (its first run, or Settings → Import & export): API keys and MCP get 403. One runs per project at a time.",
  method: "POST",
  // The apps' only (their session on /api/trpc): no key may call it, so it isn't in the API or MCP.
  internal: true,
  path: "/imports",
  scope: "write",
  access: "admin",
  // `key`: the source's API key, or its site's address (import-parts IMPORT_SOURCES' credential); `parts`: only those it has.
  input: z
    .object({
      source: z
        .enum(sourceKeys)
        .describe(
          "The tool, and the parts it has: featurebase (all of them); intercom (contacts, docs and avatars); ferndesk (team: its helpdesk's teammates, those removed left out; contacts; changelog: every changelog's entries, its tags as tags; docs, its changelogs left out; inbox: its helpdesk's conversations as they stand, with their notes and files, spam left out, then its AI assistant's, closed); canny (contacts, feedback, changelog and avatars: a changelog entry linked to the posts it shipped, a published one only to those already completed, when feedback comes in with it or before); frill (the same: its ideas in one board, bugs (and ideas Frill sends as private) as Private, those waiting for approval, rejected or archived left out); nolt (contacts, feedback and avatars: its board coming turned off, as its API doesn't say who sees it); userjot (team: its owners and admins; contacts: its users, with their traits, and its companies as records, with their members; avatars); csv (contacts and feedback from up to three uploaded CSV files, given as `csv` with no key, their posts on a Private board unless `publicPosts`); website (docs only: a public help center, its pages under the address, from its sitemap, else its links; robots.txt respected, public addresses only; each page's main content an article, always as a draft, in collections from its folders, its images copied and its old paths redirected to the new articles, redirects.list)",
        )
        .meta({ examples: ["featurebase"] }),
      key: z
        .string()
        .trim()
        .max(500)
        .describe(
          "The source's credential: Featurebase's API key of its own, an Intercom app's access token, a Ferndesk API key with Full access, a Canny, Frill or Nolt API key, a UserJot API token; for website, the help center's https address (no key needed). The key is checked, then each part's list read once: a key the source refuses, or one that can't read a part, is refused (400, saying which). It's kept only while the import runs",
        )
        .meta({ examples: ["fb_live_a1b2c3d4e5"] }),
      parts: z
        .array(z.enum(partKeys))
        .min(1, "Pick what to bring")
        .describe(
          "The parts to bring, of those the source has (any other is 400): team (your team, as invitations to send); contacts (as the project's users, by their id in your app); feedback (boards, posts, votes, comments and the team's private comments as notes, quietly, with their dates); docs (the help center's collections and articles, with their media and the links between them, published as they were); changelog (its entries, published at their dates or as drafts, with their images, quietly); inbox (conversations with their messages); avatars (contacts' uploaded profile pictures, copied last). Feedback, inbox and avatars need Contacts (400 without). Started again, it brings only what's new since (contacts, posts, votes, comments, changelog entries, articles, conversations and their new messages)",
        )
        .meta({ examples: [["contacts", "feedback"]] }),
      publishArticles: z
        .boolean()
        .optional()
        .describe(
          "For a source whose API doesn't say who may read each article (Ferndesk): whether its published articles and changelog entries come published; without it they come as drafts, to publish once checked (400 for another source)",
        )
        .meta({ examples: [false] }),
      publicPosts: z
        .boolean()
        .optional()
        .describe(
          "For a source whose API doesn't say who may see each post (Frill): whether its posts come onto a Public board; without it the board is made Private and each post Private (400 for another source)",
        )
        .meta({ examples: [false] }),
      csv: csvInput.optional(),
      takeLanguage: z
        .boolean()
        .optional()
        .describe(
          "With Help center: its default language must be the portal's. One with no text of its own yet takes the help center's (a language Tuti offers) once this is true; without it that's a 409 (confirm_language) saying the change. Any other mismatch is 400",
        )
        .meta({ examples: [false] }),
    })
    .superRefine(({ source, key, parts, publishArticles, publicPosts, csv }, ctx) => {
      const { name, credential, parts: has, askPublish, askPostVisibility } = IMPORT_SOURCES[source] as ImportSourceInfo;
      if (credential.kind === "file") {
        if (!csv || !CSV_KINDS.some((kind) => csv[kind])) {
          ctx.addIssue({ code: "custom", path: ["csv"], message: "Upload a CSV file" });
        } else if (parts.includes("feedback") && !csv.posts && !csv.comments) {
          ctx.addIssue({ code: "custom", path: ["csv"], message: "Feedback needs a posts or comments file" });
        }
      } else if (csv) {
        ctx.addIssue({ code: "custom", path: ["csv"], message: `${name} takes no CSV files` });
      }
      if (publicPosts !== undefined && !askPostVisibility) {
        ctx.addIssue({ code: "custom", path: ["publicPosts"], message: `${name} says who may see each post: its posts come as they were` });
      }
      if (publishArticles !== undefined && !askPublish) {
        ctx.addIssue({ code: "custom", path: ["publishArticles"], message: `${name} says who may read each article: its articles come as they were` });
      }
      if (credential.kind === "file") {
        // No key: its files are `csv`'s.
      } else if (credential.kind === "key" ? key === "" : !z.url({ protocol: /^https?$/ }).safeParse(key).success) {
        ctx.addIssue({ code: "custom", path: ["key"], message: credential.kind === "key" ? `Paste your ${name} API key` : `Paste ${name}'s address` });
      }
      for (const part of parts.filter((p) => !has.includes(p))) {
        ctx.addIssue({ code: "custom", path: ["parts"], message: `${name} has no ${IMPORT_PARTS[part].label} to bring` });
      }
    }),
  output: importOutput.describe("The import started, or the one running: starting it again returns that one"),
  run: async ({ actor, projectId }, input) => {
    // It takes another tool's key, pasted into the app.
    if (actor.kind !== "user") {
      throw new OperationError(403, "people_only", "Only a person can start an import, in the app.");
    }
    const parts = [...new Set(input.parts)];
    const missing = missingNeed(parts, IMPORT_PARTS);
    if (missing) {
      throw new OperationError(400, "needs_part", `${label(missing.part)} needs ${label(missing.need)}: pick it too.`);
    }
    const latest = await latestImport(projectId);
    if (latest?.state === "running") {
      return latest;
    }
    const sourceRow = input.source.toUpperCase() as ImportSource;
    const source = SOURCES[sourceRow];
    // CSV files: each read and checked with its mapping now, so a bad one is said before anything starts.
    const csvState = input.csv && (await csvImport(projectId, input.csv));
    // Someone waits on "Checking the key…": a slow or rate-limited source is said at once, not waited out.
    const connection = source.connect(input.key, { deadline: Date.now() + START_CHECK_MS, ...(csvState && { state: csvState }) });
    await connection.checkCredential().catch((error: unknown) =>
      refusal(source, error, { code: "bad_key", message: `${source.name} didn't accept this API key. Check you copied all of it, or make a new one.` }),
    );
    for (const part of parts) {
      await connection.checks[part]!().catch((error: unknown) => {
        // Turned off in the source's workspace (its check's `reason` "off"): no other key reads it either, so its own words (the
        // same code, so the form opens the parts as for any part it can't read).
        if ((error as { reason?: unknown }).reason === "off") {
          throw new OperationError(400, "cant_read", `${label(part)} is turned off in your ${source.name} workspace. Turn it on in ${source.name}, or leave ${label(part)} out.`);
        }
        return refusal(source, error, { code: "cant_read", message: `This key can't read ${label(part)} in ${source.name}. Use a key that can, or leave ${label(part)} out.` });
      });
    }
    const said =
      parts.includes("docs") && connection.read.language
        ? await connection.read.language().catch((error: unknown) =>
            refusal(source, error, { code: "cant_read", message: `This key can't read ${label("docs")} in ${source.name}. Use a key that can, or leave ${label("docs")} out.` }),
          )
        : null;
    let tookLanguage = false;
    // Under the project's lock: two starts at once make one.
    const started = await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const running = await tx.dataImport.findFirst({ where: { projectId, state: "RUNNING" }, select: { id: true } });
      if (running) {
        return running;
      }
      tookLanguage = await sourceLanguage(tx, projectId, source, said, input.takeLanguage ?? false);
      // Its step skipped on Home, and now started: no longer skipped, so Get set up says it's running, or that it stopped.
      const { setupSkipped } = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { setupSkipped: true } });
      if (setupSkipped.includes("import")) {
        await tx.project.update({ where: { id: projectId }, data: { setupSkipped: setupSkipped.filter((key) => key !== "import") } });
      }
      if (csvState) {
        // Kept while the import runs (releaseMedia keeps those a running import names), then released as any unused upload.
        await tx.media.updateMany({ where: { projectId, id: { in: Object.values(csvState.files).map((file) => file.mediaId) } }, data: { attachedAt: new Date() } });
      }
      return tx.dataImport.create({
        data: {
          projectId,
          source: sourceRow,
          startedById: actor.userId,
          // A CSV import has no key, but runs only while it has one (cleared as it ends): its files are its state.
          apiKey: sealValue(IMPORT_KEY, input.key || input.source),
          ...(csvState && { sourceState: csvState }),
          parts,
          publishArticles: (IMPORT_SOURCES[input.source] as ImportSourceInfo).askPublish ? (input.publishArticles ?? false) : true,
          publicPosts: (IMPORT_SOURCES[input.source] as ImportSourceInfo).askPostVisibility ? (input.publicPosts ?? false) : true,
          step: nextStep(parts, null) ?? "",
        },
        select: { id: true },
      });
    });
    const slug = await projectSlug(projectId);
    if (tookLanguage) {
      forgetLanguages(slug);
    }
    // The portal's redirects as kept are from before it: while it runs they're kept a second at a time (portal-redirects.ts).
    forgetRedirects(slug);
    await continueImport(started.id, log, inBackground());
    return importView(await prisma.dataImport.findUniqueOrThrow({ where: { id: started.id }, select: importSelect }));
  },
});

/** The team's uploaded CSV file in this project, as a table: 404 for none, 400 for one that can't be read (saying why). */
async function csvTableOf(projectId: string, kind: CsvKind, mediaId: string) {
  const media = await prisma.media.findFirst({ where: { id: mediaId, projectId, status: "READY", filename: { endsWith: ".csv", mode: "insensitive" } }, select: { id: true } });
  if (!media) {
    throw new OperationError(404, "not_found", `The ${kind} file isn't here: upload it again.`);
  }
  try {
    return await csvFile(media.id);
  } catch (error) {
    if (error instanceof CsvError) {
      throw new OperationError(400, "bad_file", `The ${kind} file: ${error.message}`);
    }
    throw error;
  }
}

/** imports.start's CSV files, each read and its mapping checked: the import's state. */
async function csvImport(projectId: string, csv: z.infer<typeof csvInput>): Promise<CsvImportState> {
  const files: CsvImportState["files"] = {};
  for (const kind of CSV_KINDS) {
    const file = csv[kind];
    if (!file) {
      continue;
    }
    const table = await csvTableOf(projectId, kind, file.mediaId);
    const problem = mappingProblem(kind, table.header, file.fields);
    if (problem) {
      throw new OperationError(400, "bad_mapping", `The ${kind} file: ${problem}`);
    }
    const rows = rowsProblem(kind, table, file.fields);
    if (rows) {
      throw new OperationError(400, "bad_file", `The ${kind} file: ${rows}`);
    }
    files[kind] = { mediaId: file.mediaId, fields: file.fields };
  }
  return { files };
}

const csvField = z.string().nullable();

export const csvMapping = defineOperation({
  name: "imports.csvMapping",
  title: "Map a CSV file's columns",
  summary:
    "An uploaded CSV file's columns, each with the field it maps to (null: left out), for the team to correct before imports.start. The decision model picks them from the header and the first three rows only; without it, by the columns' names.",
  method: "POST",
  // The app's only: its files are uploads, which only the app makes.
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({
    mediaId: z.string().trim().min(1).max(100).describe("The file's upload (uploads.create with a .csv name, then uploads.finish)").meta({ examples: ["cm3media0001"] }),
    kind: z.enum(CSV_KINDS as [CsvKind, ...CsvKind[]]).describe("What the file holds: people, posts or comments").meta({ examples: ["posts"] }),
  }),
  output: z.object({
    columns: z
      .array(
        z.object({
          name: z.string().describe("The column's header"),
          field: csvField.describe("The field it maps to, or null: left out"),
          values: z.array(z.string()).describe("Its first three values"),
        }),
      )
      .describe("The file's columns, in order"),
    fields: z.array(z.string()).describe("The fields a column of this kind of file may map to"),
    rows: z.number().int().describe("How many rows the file has, the header aside"),
    by: z.enum(["model", "names"]).describe("Who mapped it: the decision model, or the columns' names (no model here)"),
  }),
  run: async ({ projectId }, { mediaId, kind }) => {
    const table = await csvTableOf(projectId, kind, mediaId);
    const { fields, by } = await csvMappingOf(projectId, kind, table);
    return {
      columns: table.header.map((name, i) => ({ name, field: fields[i] ?? null, values: table.rows.slice(0, 3).map((row) => row[i]!) })),
      fields: Object.keys(CSV_FIELDS[kind]),
      rows: table.rows.length,
      by,
    };
  },
});

export const getImport = defineOperation({
  name: "imports.get",
  title: "Get the latest import",
  summary: "The project's latest import (imports.start), running or ended, with what came across so far.",
  method: "GET",
  path: "/imports/latest",
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ import: importOutput.nullable().describe("The latest import; null: none yet") }).describe("The latest import"),
  run: async ({ projectId }) => ({ import: await latestImport(projectId) }),
});
