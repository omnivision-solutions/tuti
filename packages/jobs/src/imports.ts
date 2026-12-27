import { randomUUID } from "node:crypto";

import { type DataImport, type ImportSource, type Prisma, prisma } from "@tuti/db";
import type { JobInput } from "@tuti/shared";
import { openValue } from "@tuti/shared/signed";
import { MAX_PROPERTY_TEXT, type PropertyChanges, propertyChanges } from "@tuti/shared/user-properties";

import type { FeaturebaseAdmin, FeaturebaseContact } from "./featurebase";
import { addCompanyMembers, COMPANY_DOMAIN, saveCompany } from "./companies";
import { changelogPage } from "./import-changelog";
import { DOCS_STEPS } from "./import-docs";
import { avatarsPage, feedbackSteps } from "./import-feedback";
import { conversationsPage } from "./import-inbox";
import { teamPage } from "./import-team";
import { type ImportCompany, type ImportPart, IMPORT_SOURCES, type ImportReaders } from "./import-sources";
import { type Keep, keeper, StillReading } from "./import-sources/keep";
import { enqueue, type JobLogger, type JobResult } from "./index";
import { lockConflict } from "./lock-retries";
import { isUniqueViolation, placeholderEmail, syncUsersIn, type UserDetails } from "./project-users";
import { lockProject } from "./running-draft";

/**
 * Imports from another tool (docs/plan.md, Switching from Featurebase): a chain of import-step jobs, each doing page
 * after page of the import for a while (IMPORT_RUN), then queuing the next. A page is one of the import's current step:
 * it's read from the source (no lock held), then its records, where it got to and what came across are saved in one
 * short transaction under the project's lock (as a placeholder's handover takes it).
 */

type Tx = Prisma.TransactionClient;

/** What an import brought across, per kind (contacts, …): how many, and how many it left out, by reason. */
export type ImportCounts = Record<string, { imported: number; leftOut: Record<string, number> }>;

/** One page's work: the import, its source's readers (import-sources), and its counts, to add to. */
export type ImportJob = {
  id: string;
  projectId: string;
  source: ImportSource;
  startedById: string | null;
  read: ImportReaders;
  /** Keeps what was read whole for the run's next pages. */
  keep: Keep;
  counts: ImportCounts;
  /** Whether articles and changelog entries published in the source come published (DataImport.publishArticles), else as drafts. */
  publishArticles: boolean;
  /** Whether posts come as they were (DataImport.publicPosts), else onto Private boards, each post Private. */
  publicPosts: boolean;
  /** Whether a page brings more than a source read over an API gives at once: a file's, till one is refused (importPage). */
  bigPages: boolean;
  /** The source's admins, read before a page's transaction that needs them (loadAdmins). */
  admins?: Map<string, FeaturebaseAdmin>;
};

/** Adds `n` to a kind's imported (no `reason`) or left out for `reason`. */
export function tally(counts: ImportCounts, kind: string, reason: string | null, n = 1) {
  const entry = (counts[kind] ??= { imported: 0, leftOut: {} });
  if (reason === null) {
    entry.imported += n;
  } else {
    entry.leftOut[reason] = (entry.leftOut[reason] ?? 0) + n;
  }
}

/**
 * A step's page (cursor null: its first): read from the source, with no transaction or lock held, it says where the
 * next page starts (null: the step is done) and how to save this one, in the page's transaction under the project's lock
 * (short writes only: never the network there).
 */
export type StepPage = {
  next: string | null;
  save: (tx: Tx) => Promise<void>;
  /** Once its save is in (not for a duplicate run, which saves nothing): what follows from it, such as articles indexed for search. */
  after?: () => Promise<void>;
  /**
   * The source asked to be left this long as the page read (a Retry-After) after it had work to save: the page saves
   * that, and the import waits this long before the next page (or longer, by its tries), rather than asking again at once.
   */
  waitMs?: number;
};
type Step = { name: string; page: (job: ImportJob, cursor: string | null) => Promise<StepPage> };

/**
 * The parts an import can bring, in the order they run, and their steps (docs/plan.md, I1, I3–I6); which of them a
 * source has, and how its credential is checked for each, is its own (import-sources).
 */
export const IMPORT_PARTS: Record<ImportPart, { steps: Step[] }> = {
  // First, so the team's invitations are ready to send while the rest comes across.
  team: { steps: [{ name: "team", page: teamPage }] },
  contacts: { steps: [{ name: "contacts", page: contactsPage }] },
  feedback: { steps: feedbackSteps },
  changelog: { steps: [{ name: "changelog", page: changelogPage }] },
  docs: { steps: DOCS_STEPS },
  inbox: { steps: [{ name: "conversations", page: conversationsPage }] },
  // Last: the least of it, and the slowest, so nothing waits for it.
  avatars: { steps: [{ name: "avatars", page: avatarsPage }] },
};

const STEPS = Object.entries(IMPORT_PARTS).flatMap(([part, { steps }]) => steps.map((step) => ({ ...step, part })));

/** The step after `after` (null: the first) of the picked parts, null when there's none left. */
export function nextStep(parts: string[], after: string | null): string | null {
  const from = after === null ? 0 : STEPS.findIndex((step) => step.name === after) + 1;
  return STEPS.slice(from).find((step) => parts.includes(step.part))?.name ?? null;
}

/**
 * An import that hasn't moved this long is stuck (its job went away): resume-imports resumes it, each minute (inline
 * installs run it on the web server's timer), as does looking at it. Longer than a page may take: PAGE_READ_MS, then
 * up to three tries of a minute each to save (`locked`).
 */
export const IMPORT_STUCK_MS = 8 * 60_000;
/**
 * How long an import waits before its page is tried again, by how many times it has been begun (DataImport.tries):
 * after a failure that may pass (its source's rate limit, a 5xx, no answer, or one of our own), or longer when the
 * source says so. A page that fails after the last of them fails the import, as does one begun more often than that
 * without ever ending (its job dies there each time, and it's resumed as stuck). Tests shorten them.
 */
export const IMPORT_WAITS = { ms: [1, 2, 5, 15, 30, 60].map((minutes) => minutes * 60_000) };
/** The longest a source may ask an import to wait: one asking for more fails it, so it never waits past STALE_MS. */
const LONGEST_WAIT_MS = 6 * 60 * 60_000;
/**
 * One that hasn't saved a page for a day (DataImport.progressAt: resuming it, however often, isn't progress) is failed
 * by fail-stale-imports (or when it's looked at), its key cleared.
 */
const STALE_MS = 24 * 60 * 60_000;
/**
 * How long a page may spend reading its source, retries and their waits included, so it has time left to save (a run's
 * last page, read and saved, fits import-step's time limit: apps/worker tasks.ts), and IMPORT_STUCK_MS is longer.
 */
const PAGE_READ_MS = 3 * 60_000;
/**
 * How long a run goes on to its next page before it queues the next run instead: queuing each page cost seconds of
 * waiting for its turn, more than the page took, and one run for the whole import would hold a worker's slot for hours.
 * Tests shorten it.
 */
export const IMPORT_RUN = { ms: 10 * 60_000 };
/** How much longer a run goes on while its source's list is still being read: what reading it with more than the list may cost (nolt.ts VOTES_SLOWER_MS). */
const LIST_GRACE_MS = 60_000;
const AGAIN = "Start it again to go on: what came across already is skipped.";
/** Why records an earlier import (or an earlier try of this one) brought aren't brought again, as the summary says it. */
export const ALREADY_HERE = "already brought across earlier";

/** Imports' next pages not waited for (continueImport's `wait: false`), till each chain ends. */
const inBackground = new Set<Promise<void>>();

/** The page an import is at, as a run is queued for it (import-step's `at`). */
const placeOf = (row: Pick<DataImport, "step" | "cursor">) => `${row.step}:${row.cursor ?? ""}`;

/**
 * Queues the import's next run, for the page it's at. An import found stuck while its run is only waiting its turn
 * (ten run at once: apps/worker tasks.ts) gets a second run for the same page: whichever comes first goes on, so the
 * import keeps its place in the queue, and the other, finding the import past that page, ends. `wait: false` doesn't
 * wait for the run: inline (JOBS_DRIVER=inline) the job, and every page after it, would run inside the request that
 * started it. One that can't be queued goes on once it's found stuck (resumeImports).
 */
export async function continueImport(importId: string, log: JobLogger, { wait = true } = {}): Promise<void> {
  const going = prisma.dataImport
    .findUnique({ where: { id: importId }, select: { step: true, cursor: true } })
    .then((row) => enqueue("importStep", { importId, at: row ? placeOf(row) : undefined }))
    .then(
    () => undefined,
    (error: unknown) => log.warn(`Import ${importId}: couldn't queue its next run (${String(error)}); it goes on once it's found stuck`),
  );
  if (wait) {
    return going;
  }
  inBackground.add(going);
  void going.finally(() => inBackground.delete(going));
}

/** Resolves once every import going on in the background here has ended: for tests. */
export async function importsSettled(): Promise<void> {
  while (inBackground.size > 0) {
    await Promise.all(inBackground);
  }
}

/** Whether a running import is due to be resumed: its wait is over, or (not waiting) it has stopped moving (see IMPORT_STUCK_MS). */
export const importDue = (row: Pick<DataImport, "state" | "updatedAt" | "resumeAt">) =>
  row.state === "RUNNING" && (row.resumeAt ? row.resumeAt.getTime() <= Date.now() : Date.now() - row.updatedAt.getTime() > IMPORT_STUCK_MS);

/** Whether a running import hasn't saved a page for a day: fail-stale-imports fails it. */
export const importStale = (row: Pick<DataImport, "state" | "progressAt">) => row.state === "RUNNING" && Date.now() - row.progressAt.getTime() > STALE_MS;

/** Resumes an import whose wait is over, or a stuck one, once however many look at once (each claims it by moving it). */
export async function resumeImport(importId: string, log: JobLogger, options: { wait?: boolean } = {}): Promise<void> {
  const now = new Date();
  const { count } = await prisma.dataImport.updateMany({
    where: { id: importId, state: "RUNNING", OR: [{ resumeAt: { lte: now } }, { resumeAt: null, updatedAt: { lt: new Date(now.getTime() - IMPORT_STUCK_MS) } }] },
    data: { resumeAt: null, updatedAt: now },
  });
  if (count === 1) {
    await continueImport(importId, log, options);
  }
}

/** Resumes every import whose wait is over or that's stuck (each minute): none waits to be looked at. */
export async function resumeImports(log: JobLogger): Promise<JobResult> {
  const due = await prisma.dataImport.findMany({
    where: { state: "RUNNING", OR: [{ resumeAt: { lte: new Date() } }, { resumeAt: null, updatedAt: { lt: new Date(Date.now() - IMPORT_STUCK_MS) } }] },
    select: { id: true },
  });
  // Inline (JOBS_DRIVER=inline: the web server's timer), each goes on in the background, not one import's pages after another's.
  for (const { id } of due) {
    await resumeImport(id, log, { wait: process.env.JOBS_DRIVER !== "inline" });
  }
  return { resumed: due.length };
}

/** A page's work for an import (null: it isn't running, or its key is gone); `small`: a file's in small pages too; `keep`: the run's (none: this page's alone). */
export function importJob(row: DataImport, { small = false, keep = keeper() }: { small?: boolean; keep?: Keep } = {}): ImportJob | null {
  if (row.state !== "RUNNING" || !row.apiKey) {
    return null;
  }
  const counts = structuredClone(row.counts ?? {}) as ImportCounts;
  const source = IMPORT_SOURCES[row.source];
  const bigPages = !small && source.credential === "file";
  const { read } = source.connect(openValue(IMPORT_KEY, row.apiKey), { deadline: Date.now() + PAGE_READ_MS, state: row.sourceState ?? undefined, projectId: row.projectId, bigPages, keep });
  return { id: row.id, projectId: row.projectId, source: row.source, startedById: row.startedById, read, keep, counts, publishArticles: row.publishArticles, publicPosts: row.publicPosts, bigPages };
}

/** What an import's API key is sealed for while it's kept (sealValue: encrypted at rest). */
export const IMPORT_KEY = "import-key";

/** Why a page failed, in words, for the team. */
function failure(source: ImportSource, error: unknown): string {
  const { name, credential, status: statusOf } = IMPORT_SOURCES[source];
  const status = statusOf(error);
  if (status === null || !(error instanceof Error)) {
    return `Something went wrong. ${AGAIN}`;
  }
  // A site read by its address, or uploaded files, say what happened themselves (there's no key to stop accepting); one that asked to be
  // left a while says when to start again itself.
  if (credential === "url" || credential === "file") {
    return (error as { reason?: unknown }).reason === "wait" ? error.message : `${error.message} ${AGAIN}`;
  }
  if (status === 401 || status === 403) {
    return `${name} stopped accepting the API key (${error.message}). ${AGAIN}`;
  }
  return status === 0 ? `${error.message} ${AGAIN}` : `${name} answered ${status} (${error.message}). ${AGAIN}`;
}

/**
 * How long to wait before a page that failed is tried again (null: it's failed for good): what may pass is the source's
 * rate limit (429), its own trouble (5xx), no answer, a crawled site out of time or asking for a pause, and anything of
 * our own (the database). Never a refusal (a key it stopped accepting, another 4xx), nor a page tried too often. The
 * wait is the source's own (`retryAfterMs` on its error) when that's longer.
 */
export function waitBefore(row: Pick<DataImport, "source" | "tries">, error: unknown): number | null {
  const status = IMPORT_SOURCES[row.source].status(error);
  const { reason, retryAfterMs } = error as { reason?: unknown; retryAfterMs?: unknown };
  const passing = error instanceof StarterGone || reason === "refused" || reason === "unknown" ? false : status === null || status === 0 || status === 429 || status >= 500 || reason === "late" || reason === "wait";
  const asked = typeof retryAfterMs === "number" && retryAfterMs > 0 ? retryAfterMs : 0;
  // `tries`: how many times the page was begun before this one.
  const wait = IMPORT_WAITS.ms[row.tries];
  return passing && wait !== undefined && asked <= LONGEST_WAIT_MS ? Math.max(asked, wait) : null;
}

/** Why an import stopped, in words, for the team: whoever started it is no longer an owner or admin of the project. */
class StarterGone extends Error {
  constructor() {
    super(`Whoever started it is no longer an owner or admin of this project. ${AGAIN}`);
  }
}

/**
 * Stops the import (StarterGone) unless whoever started it is still an owner or admin of its project: checked as a page
 * starts and again in its save, where their team row is held till the save commits, so removing them or changing their
 * role waits for the page (which they were still allowed to bring), and the next page sees it.
 */
async function assertStarterAdmin(db: Tx, row: Pick<DataImport, "projectId" | "startedById">): Promise<void> {
  const [admin] = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM team_member
    WHERE "projectId" = ${row.projectId} AND "userId" = ${row.startedById} AND role IN ('OWNER', 'ADMIN')
    FOR SHARE`;
  if (!admin) {
    throw new StarterGone();
  }
}

/** Runs a page's transaction under the project's lock; one that lost a race to someone's first sight (a sign-in) runs again. */
async function locked<T>(projectId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const run = () =>
    prisma.$transaction(
      async (tx) => {
        await lockProject(tx, projectId);
        return fn(tx);
      },
      { timeout: 60_000 },
    );
  // Run again when it lost a race to someone's first sight (a sign-in making the same user: a unique key), or when
  // Postgres gave up on it for its locks (a deadlock with that sign-in's foreign-key check on the project's row).
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= 3 || !(isUniqueViolation(error) || lockConflict(error))) {
        throw error;
      }
    }
  }
}

/**
 * An import's pages, one after another (import-step), till it ends, a page saves nothing (another run has it, or it
 * failed in a way that may pass, and the import waits to try it again: waitBefore), or the
 * run's time is up (IMPORT_RUN) or it's asked to stop (`stop`: the worker is shutting down, for a deploy): then the
 * next run is queued, and goes on from the page after. Its result is its last page's. A run queued for a page the
 * import is past (`at`) does nothing.
 */
export async function importStep({ importId, at }: JobInput<"importStep">, log: JobLogger, stop: () => boolean = () => false): Promise<JobResult> {
  // Queued for a page the import is past: another run queued for it (the import looked stuck while they waited their turn) has it.
  const row = at === undefined ? null : await prisma.dataImport.findUnique({ where: { id: importId }, select: { step: true, cursor: true } });
  if (row && placeOf(row) !== at) {
    return { skipped: true };
  }
  const until = Date.now() + IMPORT_RUN.ms;
  const keep = keeper();
  for (;;) {
    const { more, result, reading } = await importPage(importId, log, keep);
    if (!more) {
      return result;
    }
    if (stop() || Date.now() >= until + (reading ? LIST_GRACE_MS : 0)) {
      await continueImport(importId, log);
      return result;
    }
    if (reading) {
      // Not a try gone wrong. The run's last one stays counted: a list no run can finish ends the import.
      await prisma.dataImport.updateMany({ where: { id: importId, state: "RUNNING", tries: { gt: 0 } }, data: { tries: { decrement: 1 } } });
    }
  }
}

/**
 * One page of an import's current step: read from the source, then its records, where it got to and its counts are
 * saved together under the project's lock and a claim (the step and cursor it read), so a duplicate run of the same
 * page saves nothing; its records are remembered (ImportedRecord), so nothing comes across twice. The last page ends
 * it, done, and one that fails for good fails it; either way its key is cleared. One whose failure may pass leaves it
 * running, to be tried again after a wait. `more`: it saved, and a page follows (or, `reading`,
 * its source's list needs more than a page's time: StillReading).
 */
async function importPage(importId: string, log: JobLogger, keep: Keep): Promise<{ result: JobResult; more: boolean; reading?: boolean }> {
  const ended = (result: JobResult) => ({ result, more: false });
  // A source this worker doesn't have (it's the release before the web that started the import, mid-deploy): its
  // client can't read the row (the enum value is unknown to it), so the source is read as text first, and the import
  // failed as a part it doesn't have is, never left running with its key.
  const [raw] = await prisma.$queryRaw<{ source: string }[]>`SELECT source::text AS source FROM data_import WHERE id = ${importId}`;
  if (raw && !(raw.source in IMPORT_SOURCES)) {
    await prisma.$executeRaw`
      UPDATE data_import SET state = 'FAILED', "apiKey" = NULL, error = ${`Tuti was updating as it started. ${AGAIN}`}, "finishedAt" = now(), "updatedAt" = now()
      WHERE id = ${importId} AND state = 'RUNNING'`;
    return ended({ failed: true });
  }
  const row = await prisma.dataImport.findUnique({ where: { id: importId } });
  let job: ImportJob | null;
  try {
    job = row && importJob(row, { keep });
  } catch {
    // The key can't be opened: this worker hasn't the web app's BETTER_AUTH_SECRET (a self-hosted worker set up apart).
    await prisma.dataImport.updateMany({
      where: { id: importId, state: "RUNNING" },
      data: { state: "FAILED", apiKey: null, error: `The worker couldn't read the API key: give it the web app's BETTER_AUTH_SECRET. ${AGAIN}`, finishedAt: new Date() },
    });
    return ended({ failed: true });
  }
  if (!row || !job) {
    return ended({ skipped: true });
  }
  // Waiting for its source: a run that comes early (a duplicate) leaves it be.
  if (row.resumeAt && row.resumeAt.getTime() > Date.now()) {
    return ended({ waiting: true });
  }
  const claim = { id: row.id, state: "RUNNING", step: row.step, cursor: row.cursor } as const;
  // A part this worker doesn't have (it's the release before the web that started the import, mid-deploy) fails it,
  // never skipped: an import that ended "done" without it would say nothing of what it left behind.
  const unknown = row.parts.find((part) => !(part in IMPORT_PARTS));
  if (unknown) {
    await prisma.dataImport.updateMany({ where: claim, data: { state: "FAILED", apiKey: null, error: `Tuti was updating as it started. ${AGAIN}`, finishedAt: new Date() } });
    return ended({ failed: true });
  }
  // One from before avatars were a part of their own, last (Feedback's, before its duplicate check): it goes on with the
  // rest, and copies them last.
  if (row.step === "avatars" && !row.parts.includes("avatars")) {
    const parts = [...row.parts, "avatars"];
    const step = nextStep(parts, "comments")!;
    const { count } = await prisma.dataImport.updateMany({ where: claim, data: { parts, step, cursor: null } });
    return count > 0 ? { result: { step }, more: true } : ended({ skipped: true });
  }
  // Counted as begun before anything is read: a page whose job dies each time (found stuck, it's resumed) fails the
  // import once it has been begun too often, rather than taking a worker down for ever.
  if (row.tries > IMPORT_WAITS.ms.length) {
    await prisma.dataImport.updateMany({ where: claim, data: { state: "FAILED", apiKey: null, error: `It kept stopping at the same place. ${AGAIN}`, finishedAt: new Date() } });
    return ended({ failed: true });
  }
  await prisma.dataImport.updateMany({ where: claim, data: { tries: { increment: 1 } } });
  let next: string | null = null;
  let saved: boolean;
  let after: StepPage["after"];
  let waitMs: number | undefined;
  try {
    const step = STEPS.find((s) => s.name === row.step);
    if (!step) {
      throw new Error(`no step “${row.step}”`);
    }
    await assertStarterAdmin(prisma, row);
    const bring = async (job: ImportJob) => {
      const page = await step.page(job, row.cursor);
      after = page.after;
      // Past what an import waits, not waited: the next page asks again, and fails the import with the source's message.
      waitMs = page.waitMs !== undefined && page.waitMs <= LONGEST_WAIT_MS ? page.waitMs : undefined;
      next = page.next ? step.name : nextStep(row.parts, step.name);
      const counted = structuredClone(job.counts);
      return locked(row.projectId, async (tx) => {
        // Counted afresh on each try: a retried save mustn't count its page twice.
        job.counts = structuredClone(counted);
        // The import's row, held till this commits: the same page failing in another run (its updateMany on the claim)
        // waits for this save, then finds the claim moved on, so it can't fail an import this page saved, or the reverse.
        const [held] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM data_import
          WHERE id = ${row.id} AND state = 'RUNNING' AND step = ${row.step} AND cursor IS NOT DISTINCT FROM ${row.cursor}::text
          FOR UPDATE`;
        if (!held) {
          return false;
        }
        await assertStarterAdmin(tx, row);
        await page.save(tx);
        const data = next ? { step: next, cursor: page.next, counts: job.counts } : { state: "DONE" as const, apiKey: null, step: "", cursor: null, counts: job.counts, finishedAt: new Date() };
        const resumeAt = next && waitMs ? new Date(Date.now() + waitMs) : null;
        await tx.dataImport.update({ where: { id: row.id }, data: { ...data, resumeAt, tries: 0, progressAt: new Date() } });
        return true;
      });
    };
    saved = await bring(job).catch((error: unknown) => {
      // A row the database refuses fails its page: brought again as small pages, so it holds back no more rows than theirs.
      const small = job.bigPages && importJob(row, { small: true, keep });
      if (!small) {
        throw error;
      }
      log.warn(`Import ${importId}: a big page of ${row.step} failed (${String(error)}); in small ones`);
      return bring(small);
    });
  } catch (error) {
    if (error instanceof StillReading) {
      // Begun again at once, in this run, which has what was read so far.
      return { result: { step: row.step }, more: true, reading: true };
    }
    const wait = waitBefore(row, error);
    log.warn(`Import ${importId}: ${row.step} failed (${String(error)})${wait === null ? "" : `; tried again in ${Math.round(wait / 1000)}s`}`);
    if (wait !== null) {
      // Still running, its key kept: resume-imports (or a look at it) goes on from this page once the wait is over.
      await prisma.dataImport.updateMany({ where: claim, data: { resumeAt: new Date(Date.now() + wait) } });
      return ended({ waiting: true });
    }
    await prisma.dataImport.updateMany({ where: claim, data: { state: "FAILED", apiKey: null, error: error instanceof StarterGone ? error.message : failure(row.source, error), finishedAt: new Date() } });
    return ended({ failed: true });
  }
  if (saved) {
    await after?.();
  }
  if (saved && next && waitMs) {
    return ended({ step: next, waiting: true });
  }
  return saved ? { result: { step: next ?? "done" }, more: next !== null } : ended({ skipped: true });
}

/** Fails imports that haven't saved a page for a day, clearing their keys: they can be started again. */
export async function failStaleImports(): Promise<JobResult> {
  const { count } = await prisma.dataImport.updateMany({
    where: { state: "RUNNING", progressAt: { lt: new Date(Date.now() - STALE_MS) } },
    data: { state: "FAILED", apiKey: null, error: `It stopped moving for a day. ${AGAIN}`, finishedAt: new Date() },
  });
  return { failed: count };
}

/**
 * Records of `kind` (contact, admin) the project's imports from this source made users of, by their source id, for
 * those ids: ones whose user was deleted since are forgotten, to be made again.
 */
async function recordedUsers(tx: Tx, job: ImportJob, kind: string, externalIds: string[]): Promise<Map<string, string>> {
  const rows = await tx.importedRecord.findMany({ where: { projectId: job.projectId, source: job.source, kind, externalId: { in: externalIds } }, select: { id: true, externalId: true, localId: true } });
  const users = new Set((await tx.user.findMany({ where: { id: { in: rows.map((row) => row.localId) } }, select: { id: true } })).map((user) => user.id));
  const gone = rows.filter((row) => !users.has(row.localId));
  if (gone.length > 0) {
    // With what was noted of them (`lead`, `linked`), so a user made again is noted afresh.
    await tx.importedRecord.deleteMany({
      where: { projectId: job.projectId, source: job.source, externalId: { in: gone.map((row) => row.externalId) }, localId: { in: gone.map((row) => row.localId) } },
    });
  }
  return new Map(rows.filter((row) => users.has(row.localId)).map((row) => [row.externalId, row.localId]));
}

/** A user's external id for someone of a source's without an id in the team's app (`featurebase:<id>`): one namespace per source. */
export const sourceUserId = (source: ImportSource, id: string) => `${source.toLowerCase()}:${id}`;

/** Featurebase's generated avatars (coloured shapes): left out, so Tuti draws its own. */
const PLACEHOLDER_AVATAR = /^https:\/\/global\.featurebase-attachments\.com\/a\/shapes\//;

/** An avatar's address worth keeping: a web address that isn't one of Featurebase's placeholders. */
const avatar = (url: string | null | undefined) => {
  const trimmed = url?.trim();
  return trimmed && /^https?:\/\//.test(trimmed) && !PLACEHOLDER_AVATAR.test(trimmed) ? trimmed : undefined;
};

/**
 * A source's contact as one of the project's users: their id in the team's app (`userId`, so its SSO finds them),
 * else `<source>:<id>` (`featurebase:<id>`), so two sources' ids never meet; their name, email and avatar where they have one (what they don't have stays as it is); their
 * custom fields as properties, those Tuti's properties take (the rest left out), and their first company's name as `company`.
 */
export function contactDetails(contact: FeaturebaseContact, source: ImportSource): UserDetails {
  const company = contact.companies?.[0]?.name?.trim();
  const fields = Object.entries(contact.customFields ?? {}).filter(([name, value]) => value !== null && !(company && name.trim() === "company"));
  const properties = Object.entries(propertyChanges(Object.fromEntries(company ? [["company", company], ...fields] : fields)));
  return {
    // As the app's SSO sends it (`sub` isn't trimmed), so the two find the same user.
    externalId: contact.userId?.trim() ? contact.userId : sourceUserId(source, contact.id),
    name: contact.name?.trim() || undefined,
    email: contact.email?.trim() || undefined,
    image: avatar(contact.profilePicture),
    properties: Object.fromEntries(properties.filter(([, value]) => value !== null)) as PropertyChanges,
  };
}

/** Brings contacts across as users and counts them (those imported before skipped, and counted so); returns each one's user. */
async function importContacts(tx: Tx, job: ImportJob, contacts: FeaturebaseContact[]): Promise<Map<string, string>> {
  const known = await recordedUsers(tx, job, "contact", contacts.map((contact) => contact.id));
  const fresh = contacts.filter((contact) => !known.has(contact.id));
  if (fresh.length > 0) {
    // One per id in their app: two Featurebase contacts with the same one are one user. And one per address in a
    // project: a customer without an id in their app whose address a user here has (signed in, or brought by any
    // import) is that user, and one whose address another customer on the page has is theirs. Never by a lead's: anyone
    // can type any address as a lead, and would see that person's conversations. Someone with an id in their app keeps
    // it, so the app's SSO finds them.
    const all = fresh.map((contact) => contactDetails(contact, job.source));
    const byAddress = (contact: FeaturebaseContact) => (contact.type !== "lead" && !contact.userId?.trim() && contact.email?.trim().toLowerCase()) || null;
    const emails = fresh.flatMap((contact) => byAddress(contact) ?? []);
    const byEmail = new Map(
      emails.length === 0
        ? []
        : (
            // Never one an import made of a lead (remembered as `lead`): their address is as unproven.
            await tx.$queryRaw<{ email: string; userId: string }[]>`
              SELECT DISTINCT ON (email) email, "userId" FROM sso_identity s
              WHERE "projectId" = ${job.projectId} AND email = ANY(${emails}::text[])
                AND NOT EXISTS (SELECT 1 FROM imported_record r WHERE r."projectId" = s."projectId" AND r.kind = 'lead' AND r."localId" = s."userId")
              ORDER BY email, "createdAt" ASC`
          ).map((row) => [row.email, row.userId]),
    );
    const details = new Map<string, UserDetails>();
    const firstWith = new Map<string, string>();
    const linked = new Map<string, { userId: string } | { externalId: string }>();
    fresh.forEach((contact, i) => {
      const d = all[i]!;
      const email = byAddress(contact);
      const user = email && byEmail.get(email);
      const first = email && firstWith.get(email);
      if (user) {
        linked.set(contact.id, { userId: user });
      } else if (first) {
        linked.set(contact.id, { externalId: first });
      } else {
        details.set(d.externalId, d);
        linked.set(contact.id, { externalId: d.externalId });
        const own = contact.type !== "lead" && d.email?.toLowerCase();
        if (own && !firstWith.has(own)) {
          firstWith.set(own, d.externalId);
        }
      }
    });
    const { userIds } = await syncUsersIn(tx, job.projectId, [...details.values()]);
    const records = fresh.map((contact) => {
      const to = linked.get(contact.id)!;
      // Linked by their address to someone else's user (there before, or another contact's): not theirs to change.
      const byLink = "userId" in to || to.externalId !== all[fresh.indexOf(contact)]!.externalId;
      return { externalId: contact.id, localId: "userId" in to ? to.userId : userIds.get(to.externalId)!, byLink };
    });
    // Only those of their own: a lead with an id in the team's app is that app's user.
    const leads = new Set(fresh.filter((contact) => contact.type === "lead" && !contact.userId?.trim()).map((contact) => contact.id));
    await tx.importedRecord.createMany({
      // `lead`: their address is never matched; `linked`: their user's avatar isn't the import's to copy (avatarsPage).
      data: records.flatMap(({ byLink, ...record }) => [
        { projectId: job.projectId, source: job.source, kind: "contact", ...record },
        ...(leads.has(record.externalId) ? [{ projectId: job.projectId, source: job.source, kind: "lead", ...record }] : []),
        ...(byLink ? [{ projectId: job.projectId, source: job.source, kind: "linked", ...record }] : []),
      ]),
      skipDuplicates: true,
    });
    records.forEach((record) => known.set(record.externalId, record.localId));
  }
  tally(job.counts, "contacts", null, fresh.length);
  if (fresh.length < contacts.length) {
    tally(job.counts, "contacts", ALREADY_HERE, contacts.length - fresh.length);
  }
  return known;
}

/** Where the contacts step's cursor is once it's on a source's companies (its own cursor after it). */
const COMPANIES = "companies:";

/**
 * Contacts: every one (customers and leads), a page at a time; then, from a source that has companies as records, its
 * companies (the step's last pages, so their members are here), one at a time with a page of its members.
 */
async function contactsPage(job: ImportJob, cursor: string | null): Promise<StepPage> {
  if (job.read.companies && cursor?.startsWith(COMPANIES)) {
    const { items, next } = await job.read.companies(cursor.slice(COMPANIES.length) || null);
    return { next: next && COMPANIES + next, save: (tx) => importCompanies(tx, job, items) };
  }
  const { items, next } = await job.read.contacts!(cursor);
  return { next: next ?? (job.read.companies ? COMPANIES : null), save: (tx) => importContacts(tx, job, items).then(() => undefined) };
}

/**
 * Each company as the companies API writes it (saveCompany: by its external id, else its name; its domain and
 * properties), and its members the contacts step brought put at it as the API puts them (source API); members it
 * didn't bring (the team, people not in the contacts' list) are left out. A company is remembered (ImportedRecord
 * "company"): one an earlier import (or page) brought isn't written again, so what the team changed since stays; one
 * deleted here since is made again. So is each membership ("companyMember", by the company here and the member there,
 * at the user here): only those not brought before are added, so one the team removed since isn't put back, and one
 * whose user was deleted here since is made again with them.
 */
async function importCompanies(tx: Tx, job: ImportJob, companies: ImportCompany[]) {
  for (const company of companies) {
    const record = await tx.importedRecord.findFirst({ where: { projectId: job.projectId, source: job.source, kind: "company", externalId: company.id }, select: { id: true, localId: true } });
    let id = record && (await tx.company.findFirst({ where: { id: record.localId, projectId: job.projectId }, select: { id: true } }))?.id;
    if (!id && !company.first) {
      // Its first page left it out (no name), or it was deleted here since: its further members with it.
      continue;
    }
    if (id) {
      if (company.first) {
        tally(job.counts, "companies", ALREADY_HERE);
      }
    } else {
      const name = company.name.trim().slice(0, MAX_PROPERTY_TEXT);
      if (!name) {
        if (company.first) {
          tally(job.counts, "companies", "without a name");
        }
        continue;
      }
      const domain = company.domain?.trim().toLowerCase();
      ({ id } = await saveCompany(tx, job.projectId, {
        id: company.externalId?.trim() || undefined,
        name,
        domain: domain && domain.length <= 253 && COMPANY_DOMAIN.test(domain) ? domain : undefined,
        properties: Object.fromEntries(Object.entries(propertyChanges(company.properties)).filter(([, value]) => value !== null)),
      }));
      // Deleted here since: remembered as the company made now.
      if (record) {
        await tx.importedRecord.delete({ where: { id: record.id } });
      }
      await tx.importedRecord.create({ data: { projectId: job.projectId, source: job.source, kind: "company", externalId: company.id, localId: id } });
      if (company.first) {
        tally(job.counts, "companies", null);
      }
    }
    const users = await recordedUsers(tx, job, "contact", company.memberIds);
    // By the company here and the member there, at the user here: a company or user deleted here since and made again is
    // a new key or user, so their membership is made again; one the team removed isn't.
    const memberships = new Map([...users].map(([member, user]) => [`${id}/${member}`, user]));
    const brought = await tx.importedRecord.findMany({
      where: { projectId: job.projectId, source: job.source, kind: "companyMember", externalId: { in: [...memberships.keys()] } },
      select: { externalId: true, localId: true },
    });
    for (const { externalId, localId } of brought) {
      if (memberships.get(externalId) === localId) {
        memberships.delete(externalId);
      }
    }
    if (memberships.size > 0) {
      await addCompanyMembers(tx, job.projectId, id, [...new Set(memberships.values())], "API");
      const keys = [...memberships.keys()];
      await tx.importedRecord.deleteMany({ where: { projectId: job.projectId, source: job.source, kind: "companyMember", externalId: { in: keys } } });
      await tx.importedRecord.createMany({ data: [...memberships].map(([externalId, user]) => ({ projectId: job.projectId, source: job.source, kind: "companyMember", externalId, localId: user })) });
    }
  }
}

/**
 * The users some Featurebase contacts are here (by contact id; one Featurebase doesn't have is missing), for a page's
 * authors and voters. Those the contacts step didn't bring (missing from the list, or Contacts imported earlier
 * without them) are read now, before the page's transaction; `save`, in it, brings them across.
 */
export async function contactUsers(job: ImportJob, contactIds: string[]): Promise<{ save: (tx: Tx) => Promise<Map<string, string>> }> {
  const ids = [...new Set(contactIds)];
  const known = await recordedUsers(prisma, job, "contact", ids);
  const fetched: FeaturebaseContact[] = [];
  for (const id of ids.filter((id) => !known.has(id))) {
    const contact = await job.read.contact!(id);
    if (contact) {
      fetched.push(contact);
    }
  }
  return {
    save: async (tx) => {
      const users = await recordedUsers(tx, job, "contact", ids);
      const brought = await importContacts(tx, job, fetched.filter((contact) => !users.has(contact.id)));
      return new Map([...users, ...brought]);
    },
  };
}

/** Reads the source's admins once for the run, before a page's transaction that looks them up (adminMember). */
export async function loadAdmins(job: ImportJob): Promise<void> {
  job.admins ??= new Map((await job.keep("admins", job.read.admins!)).map((admin) => [admin.id, admin]));
}

/**
 * Who a Featurebase admin is here, in a page's transaction (loadAdmins first): the team member with the same verified
 * email (`member`; an address anyone could sign up with proves nothing), else a placeholder person of the project's under the admin's name (no account anyone can sign in to, a
 * placeholder address), made once per admin, so nobody else signs their words; handed over if they join the team
 * (handOverPlaceholders). `seen` is what the caller knows of them, for an admin Featurebase no longer lists.
 */
export async function adminMember(tx: Tx, job: ImportJob, adminId: string, seen: { name?: string | null; email?: string | null } = {}): Promise<{ userId: string; member: boolean }> {
  if (!job.admins) {
    throw new Error("loadAdmins before adminMember: the network isn't read in a page's transaction");
  }
  const admin = job.admins.get(adminId) ?? { id: adminId, ...seen };
  const email = admin.email?.trim().toLowerCase() || null;
  if (email) {
    // Theirs by a verified address, or by joining with this project's invite to it (handOverPlaceholders).
    const [member] = await tx.$queryRaw<{ userId: string }[]>`
      SELECT m."userId" FROM team_member m JOIN "user" u ON u.id = m."userId"
      WHERE m."projectId" = ${job.projectId} AND lower(u.email) = ${email}
        AND (u."emailVerified" OR EXISTS (SELECT 1 FROM invitation i WHERE i."projectId" = m."projectId" AND i."acceptedById" = u.id AND i.email = ${email}))
      LIMIT 1`;
    if (member) {
      return { userId: member.userId, member: true };
    }
  }
  const known = await recordedUsers(tx, job, "admin", [adminId]);
  if (known.has(adminId)) {
    return { userId: known.get(adminId)!, member: false };
  }
  // Under the project's lock, so no other page makes them at the same time.
  const user = await tx.user.create({
    data: {
      id: randomUUID(),
      name: admin.name?.trim() || "Former teammate",
      email: placeholderEmail(job.projectId, `${job.source}:admin:${adminId}`, "imported"),
      image: avatar(admin.profilePicture) ?? null,
      placeholderProjectId: job.projectId,
      placeholderFor: email,
    },
    select: { id: true },
  });
  await tx.importedRecord.create({ data: { projectId: job.projectId, source: job.source, kind: "admin", externalId: adminId, localId: user.id } });
  return { userId: user.id, member: false };
}

/**
 * A team member whose verified address is a placeholder's (their address in the other tool) takes over from it, on
 * joining or on verifying their address later: what the placeholder wrote (posts, votes, comments, notes, uploads,
 * articles and their versions, messages), the conversations it still holds (heldById, still unassigned), and the record
 * map's row; then it's deleted, once nothing points at it. Under the project's lock (as import pages write). Nothing for
 * someone not on the team, or whose address isn't verified, unless `invited`: they joined by this project's invite to
 * their address, which its team chose to trust (it doesn't verify the address: see acceptInvitation).
 */
export async function handOverPlaceholders(tx: Tx, projectId: string, userId: string, invited = false) {
  await lockProject(tx, projectId);
  const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true, teamMemberships: { where: { projectId }, select: { id: true } } } });
  if (!user || !(user.emailVerified || invited) || user.teamMemberships.length === 0) {
    return;
  }
  const email = user.email;
  const placeholders = await tx.user.findMany({ where: { placeholderProjectId: projectId, placeholderFor: email.toLowerCase() }, select: { id: true } });
  for (const { id: from } of placeholders) {
    await tx.post.updateMany({ where: { authorId: from }, data: { authorId: userId } });
    // A post they both voted for keeps the joined user's vote, and its count drops by the duplicate.
    const voted = (await tx.vote.findMany({ where: { userId: from }, select: { postId: true } })).map((vote) => vote.postId);
    await tx.$executeRaw`UPDATE vote SET "userId" = ${userId} WHERE "userId" = ${from} AND NOT EXISTS (SELECT 1 FROM vote mine WHERE mine."postId" = vote."postId" AND mine."userId" = ${userId})`;
    await tx.vote.deleteMany({ where: { userId: from } });
    await tx.$executeRaw`UPDATE post SET "voteCount" = (SELECT count(*) FROM vote WHERE "postId" = post.id) WHERE id = ANY(${voted}::text[])`;
    await tx.comment.updateMany({ where: { authorId: from }, data: { authorId: userId } });
    await tx.postNote.updateMany({ where: { authorId: from }, data: { authorId: userId } });
    await tx.media.updateMany({ where: { uploaderId: from }, data: { uploaderId: userId } });
    await tx.article.updateMany({ where: { createdById: from }, data: { createdById: userId } });
    await tx.changelogEntry.updateMany({ where: { createdById: from }, data: { createdById: userId } });
    await tx.articleRevision.updateMany({ where: { authorId: from }, data: { authorId: userId } });
    await tx.conversationMessage.updateMany({ where: { authorId: from }, data: { authorId: userId } });
    // The conversations they held, if nobody was assigned since (new code clears heldById on any change of assignee,
    // unassigning too; the release before it didn't, so an assignee is checked as well).
    // The ones this update changed: one assigned meanwhile isn't, and gets no row.
    const claimed = await tx.conversation.updateManyAndReturn({ where: { projectId, heldById: from, assigneeId: null }, data: { assigneeId: userId }, select: { id: true } });
    // Each one assigned, in its Activity (docs/plan.md, Inbox automation, W16), by Tuti: written with the claim, after
    // the conversation's latest row, as the app's own writes time them.
    if (claimed.length > 0) {
      await tx.$executeRaw`INSERT INTO "conversation_event" ("id", "conversationId", "kind", "actor", "details", "createdAt")
        SELECT gen_random_uuid()::text, w.id, 'assignee', 'tuti', ${JSON.stringify({ assigneeId: userId, imported: true })}::jsonb,
          GREATEST(${new Date()}::timestamp, (SELECT MAX(e."createdAt") + interval '1 millisecond' FROM "conversation_event" e WHERE e."conversationId" = w.id))
        FROM unnest(${claimed.map((c) => c.id)}::text[]) AS w(id)`;
    }
    await tx.conversation.updateMany({ where: { projectId, heldById: from }, data: { heldById: null } });
    // Later imports find them as the team member they are now.
    await tx.importedRecord.updateMany({ where: { projectId, kind: "admin", localId: from }, data: { localId: userId } });
    // Deleting a user deletes what's theirs: only once nothing is.
    const left = await Promise.all([
      tx.post.count({ where: { authorId: from } }),
      tx.vote.count({ where: { userId: from } }),
      tx.comment.count({ where: { authorId: from } }),
      tx.postNote.count({ where: { authorId: from } }),
      tx.media.count({ where: { uploaderId: from } }),
    ]);
    if (left.every((n) => n === 0)) {
      await tx.user.delete({ where: { id: from } });
    }
  }
}

/** Someone verified their address: placeholders for it in the projects they're on hand over to them (handOverPlaceholders). */
export async function handOverOnVerified(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true, teamMemberships: { select: { projectId: true } } } });
  if (!user?.emailVerified) {
    return;
  }
  // The projects they're on with a placeholder for them, or an import running (a page may be saving one right now,
  // uncommitted): each read again under its lock (handOverPlaceholders locks, then reads), so a page's placeholder is
  // seen once it commits, never missed. A page only runs while its import is RUNNING, so nothing else needs the lock.
  const email = user.email.toLowerCase();
  const candidates = await prisma.project.findMany({
    where: {
      id: { in: user.teamMemberships.map((m) => m.projectId) },
      OR: [{ placeholders: { some: { placeholderFor: email } } }, { dataImports: { some: { state: "RUNNING" } } }],
    },
    select: { id: true },
  });
  for (const { id: projectId } of candidates) {
    await prisma.$transaction((tx) => handOverPlaceholders(tx, projectId, userId), { timeout: 60_000 });
  }
}
