import { ConcurrencyLimitStrategy } from "@hatchet-dev/typescript-sdk";
import { changelogEmailed, codeChange, handlers, importStep, translateArticle, translateChangelogEntry, translateMessage, webhookDelivery } from "@tuti/jobs";
import { codeChangesSettings, type JobInput, type JobKey, jobs, log } from "@tuti/shared";

/** A job's definition, as `jobs` (in @tuti/shared) declares them. */
type Job = { name: string; cron?: string; retries?: number; backoff?: { factor: number; maxSeconds: number }; concurrencyKey?: string };

/**
 * Jobs the worker runs at once. Most of a job is waiting (for a model, a mail server, a site), so many fit in one process;
 * what bounds the work is each heavy job's own cap below. Together those caps stay under this, so long jobs can never hold
 * every slot while a customer's message, a webhook or a published article waits. The jobs share the database's 10
 * connections: a transaction waits its turn for one (tsup.config.ts).
 */
export const WORKER_SLOTS = 100;

/**
 * How long a job may wait for its turn before Hatchet drops it, without a word (its default is 5 minutes): a day, since
 * nothing brings most jobs back (an article's search sections, a post's duplicate check, a webhook's next try). An hour for
 * the emails whose safety net queues them again every 10 minutes, so copies don't pile up. A job on a schedule keeps
 * Hatchet's 5 minutes: its next run comes anyway. Jobs with a reason to wait less or more say so below.
 */
const QUEUE = "24h" as const;
const RESUBMITTED_QUEUE = "1h" as const;
const RESUBMITTED: JobKey[] = ["postShipped", "replyEmailed", "commentsEmailed"];

/**
 * Uploaded images processed at once on the whole server: each is held in memory decoded (up to 17 MB, and its file):
 * a hundred at once took over 2 GB, and were done no sooner than eight.
 */
const IMAGE_RUNS = 8;

/**
 * Translations at once on the whole server: each is a few model requests, so more run at once than anything else, by what
 * the provider takes rather than what the worker bears (one refused for now waits it out: whenNotBusy in @tuti/jobs). Split
 * between articles, changelog entries, docs labels and API references' words, as a task's concurrency group is its own
 * (Hatchet's SDK: entries are workflow-scoped unless tenant-scoped, which not every Hatchet server has). Labels get one (a
 * project's are a request or two). API references' words get one of their own (a large spec's run takes minutes: in the
 * labels' slot it would hold every project's labels up). Entries' announcements wait for their languages (ANNOUNCEMENT_WAITS_MS).
 */
const TRANSLATE_RUNS = { translateArticle: 12, translateChangelogEntry: 6, translateLabels: 1, translateReferences: 1 } as const;
/**
 * Of those, one project's at once: a whole language's pages queue together, and another project's page never waits behind
 * them. One queued without its project (by the previous release) is a group of its own.
 */
const PROJECT_TRANSLATE_RUNS = {
  translateArticle: { expression: "has(input.projectId) ? input.projectId : input.articleId", maxRuns: 6 },
  translateChangelogEntry: { expression: "has(input.projectId) ? input.projectId : input.entryId", maxRuns: 4 },
} as const;

/**
 * The team's email and push about a customer's message, each at once on the whole server: capped, a burst of messages
 * can't fill the worker with notices. The rest wait their turn.
 */
const NOTICE_RUNS = 4;
/** Customers' messages translated at once on the whole server (most take seconds; a long one minutes). */
const MESSAGE_TRANSLATION_RUNS = 6;
/** Of those, one project's at once: half, so a burst of one's messages leaves room for the others'. */
const PROJECT_MESSAGE_TRANSLATION_RUNS = 3;
/** The AI's replies translated for the team at once on the whole server: short, and only for the team to read. */
const AI_REPLY_TRANSLATION_RUNS = 2;
/**
 * How long a capped notice may wait its turn before Hatchet drops it (its default is 5 minutes, which a burst can pass):
 * an email is still news within the hour (and conversation-notices-resubmit finds one dropped); a push is for now.
 */
const NOTICE_QUEUE = { conversationMessage: "1h", conversationPush: "15m" } as const;

/** Projects' link checks at once on the whole server: each may hold a worker slot for its 10 minutes. */
const LINK_CHECK_RUNS = 4;
/** Knowledge sources read at once on the whole server: each may hold a worker slot for its 20 minutes of pages and its embedding. */
const KNOWLEDGE_READ_RUNS = 3;

/** Verify alls' articles checked at once on the whole server (a project's are VERIFIED_TOGETHER, in @tuti/jobs, at most). */
const VERIFY_ALL_RUNS = 10;

/** How long a queued code change may wait for its turn before Hatchet gives up on it (its default is 5 minutes). */
const CODE_CHANGE_QUEUE = "24h" as const;

/**
 * How long an import's run may take (Hatchet's default is 60 seconds): it goes from page to page for 10 minutes
 * (@tuti/jobs IMPORT_RUN), and its last page may take 3 to read (the source's rate limit can hold it up) and, at
 * worst, 3 tries of a minute each to save (imports.ts `locked`): 20 minutes leaves room for both.
 */
const IMPORT_STEP_TIMEOUT = "20m" as const;
/**
 * Imports' runs at once on the whole server: each holds a worker slot for its ten minutes, and the worker's other jobs
 * (emails, webhooks) need theirs. The rest wait their turn, up to an hour rather than Hatchet's 5 minutes; one Hatchet
 * gives up on is queued again when the import is found stuck.
 */
const IMPORT_RUNS = 10;
const IMPORT_QUEUE = "1h" as const;

/**
 * How long indexing an API reference may take (Hatchet's default is 60 seconds): a spec of thousands of operations is
 * embedded a hundred at a time, and each description read through the converter, before its one write.
 */
const API_REFERENCE_INDEX_TIMEOUT = "10m" as const;

/**
 * How long a screenshot run may take: two tries of the agent, 15 minutes each at most (@tuti/jobs screenshots.ts), and
 * keeping its images. A few at once on the whole server: each holds a worker slot that long, and the rest wait their
 * turn up to an hour (SCREENSHOT_QUEUE_MS: a run still queued after it is settled as failed).
 */
const SCREENSHOT_RUN_TIMEOUT = "40m" as const;
const SCREENSHOT_RUNS = 3;
const SCREENSHOT_QUEUE = "1h" as const;

/**
 * How long a read of an app's sign-in services may wait its turn: the screen stops waiting for it after 30 seconds, and
 * a read not done within 3 minutes is taken for lost (a look starts another).
 */
const SIGN_IN_SCAN_QUEUE = "2m" as const;
/** Reads of sign-in services at once on the whole server: each holds up to ~45 MB and 15 seconds of connections. */
const SIGN_IN_SCANS = 4;

/**
 * How long a run of a changelog entry's emails may take (Hatchet's default is 60 seconds): it sends for 4 minutes
 * (@tuti/jobs CHANGELOG_RUN), then queues the next; the rest is room for the sends under way then.
 * Entries emailed at once on the whole server: each holds a worker slot while its list goes, and the worker's other
 * jobs need theirs. The rest wait their turn (a run Hatchet gives up on is queued again by changelog-emails-resubmit).
 */
const CHANGELOG_EMAIL_TIMEOUT = "10m" as const;
const CHANGELOG_EMAIL_RUNS = 4;
const CHANGELOG_EMAIL_QUEUE = "1h" as const;

/**
 * Posts whose followers are emailed at once on the whole server (a status change, a reply; each its own): a run holds a
 * worker slot while its list goes, as a changelog's does, and a team may move a hundred posts at once.
 */
const POST_EMAIL_RUNS = 10;

/** A job's Hatchet task options, but its input and function. */
export function taskOptions(key: JobKey) {
  const job: Job = jobs[key];
  // Queued behind the run with the same key, not cancelling it (Hatchet's default).
  const own = job.concurrencyKey && { expression: job.concurrencyKey, maxRuns: 1, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN };
  const { limits } = codeChangesSettings();
  return {
    name: job.name,
    retries: job.retries ?? 3,
    ...(job.backoff && { backoff: job.backoff }),
    ...(job.cron ? { on: { cron: job.cron } } : { scheduleTimeout: RESUBMITTED.includes(key) ? RESUBMITTED_QUEUE : QUEUE }),
    ...(key === "codeChange"
      ? {
          // Hatchet ends a task after 60 seconds by default: an analysis (the docs agent) has its own time limit, and a
          // few minutes past it to save what it found. A few at once on the whole server (`limits.concurrentAnalyses`),
          // retries included: each holds a worker slot that long and the repository in memory, and the worker's other
          // jobs need their slots. The rest wait their turn, up to a day, rather than Hatchet's 5 minutes.
          executionTimeout: `${limits.timeoutMinutes + 5}m` as const,
          scheduleTimeout: CODE_CHANGE_QUEUE,
          concurrency: [
            ...(own ? [own] : []),
            { expression: "'code-change'", maxRuns: limits.concurrentAnalyses, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN },
          ],
        }
      : own && { concurrency: own }),
    // Everyone who follows a post, one email after another: as long as a changelog's run may take, not Hatchet's 60 seconds,
    // past which its retries ran beside it.
    ...((key === "postShipped" || key === "replyEmailed") && {
      executionTimeout: CHANGELOG_EMAIL_TIMEOUT,
      concurrency: [...(own ? [own] : []), { expression: `'${job.name}'`, maxRuns: POST_EMAIL_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }],
    }),
    ...(key === "imageUploaded" && { concurrency: [{ expression: "'image-uploaded'", maxRuns: IMAGE_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }] }),
    ...(key === "changelogEmailed" && {
      executionTimeout: CHANGELOG_EMAIL_TIMEOUT,
      scheduleTimeout: CHANGELOG_EMAIL_QUEUE,
      concurrency: [...(own ? [own] : []), { expression: "'changelog-emailed'", maxRuns: CHANGELOG_EMAIL_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }],
    }),
    ...(key === "importStep" && {
      executionTimeout: IMPORT_STEP_TIMEOUT,
      scheduleTimeout: IMPORT_QUEUE,
      concurrency: [...(own ? [own] : []), { expression: "'import-step'", maxRuns: IMPORT_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }],
    }),
    // A long article is several requests of up to a minute each, and one more round for segments that failed their
    // checks (Hatchet's default is 60 seconds); a whole language queued at once waits its turn rather than being dropped.
    // A few at once for each project, so one's language (hundreds of pages) never holds up another's page. Hatchet takes the
    // limits in order, and a run keeps its place in one while it waits at the next: the page's own first, so a page queued
    // twice doesn't hold one of its project's places while the first run goes, nor a project's waiting pages the server's.
    // A changelog entry's, a project's labels' and its API references' words' the same, each its share of the server's
    // translations (TRANSLATE_RUNS).
    ...((key === "translateArticle" || key === "translateChangelogEntry" || key === "translateLabels" || key === "translateReferences") && {
      executionTimeout: "10m" as const,
      scheduleTimeout: "24h" as const,
      concurrency: [
        ...(own ? [own] : []),
        ...(key === "translateArticle" || key === "translateChangelogEntry" ? [{ ...PROJECT_TRANSLATE_RUNS[key], limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }] : []),
        { expression: `'${job.name}'`, maxRuns: TRANSLATE_RUNS[key], limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN },
      ],
    }),
    ...((key === "conversationMessage" || key === "conversationPush") && {
      scheduleTimeout: NOTICE_QUEUE[key],
      concurrency: [...(own ? [own] : []), { expression: `'${job.name}'`, maxRuns: NOTICE_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }],
    }),
    // A long message's request may take up to 5 minutes (translationTimeout), and one that failed its checks is asked
    // again: past Hatchet's default 60 seconds. A few at once on the whole server, so a burst of long messages (or a slow
    // provider) can't hold every worker slot that long; the rest wait their turn, up to a day, rather than Hatchet's 5 minutes.
    // The AI's replies (`ai`, for the team to read) have slots of their own, at most AI_REPLY_TRANSLATION_RUNS: customers'
    // messages never wait behind them, and together they hold few more of the worker's slots than before.
    ...(key === "translateMessage" && {
      executionTimeout: "15m" as const,
      scheduleTimeout: "24h" as const,
      concurrency: [
        // Hatchet takes the limits in order, and a run keeps its place in one while it waits at the next: the conversation's
        // first (concurrencyKey), so its waiting messages hold none of the project's places, nor a project's the server's.
        ...(own ? [own] : []),
        // The AI's replies are groups of their own here: one at a time a project already.
        { expression: "has(input.projectId) && !(has(input.ai) && input.ai) ? input.projectId : input.messageId", maxRuns: PROJECT_MESSAGE_TRANSLATION_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN },
        { expression: "has(input.ai) && input.ai ? 'translate-message:ai' : 'translate-message'", maxRuns: MESSAGE_TRANSLATION_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN },
        // A customer's message is a group of its own here: no limit beyond the one above.
        { expression: "has(input.ai) && input.ai ? 'translate-message:ai' : input.messageId", maxRuns: AI_REPLY_TRANSLATION_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN },
      ],
    }),
    // No page is asked for after 8 minutes (@tuti/jobs linkCheck.budgetMs), and each has 10 seconds for HEAD and 10 for GET. A few
    // at once on the whole server; one still queued once its project's check could be taken again (CHECK_STALE_MS, an hour) is dropped.
    ...(key === "checkLinks" && {
      executionTimeout: "10m" as const,
      scheduleTimeout: "1h" as const,
      concurrency: [...(own ? [own] : []), { expression: "'check-links'", maxRuns: LINK_CHECK_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }],
    }),
    // No page is asked for after 20 minutes (@tuti/jobs knowledgeRead.budgetMs); then its sections are embedded. One still
    // queued after an hour is dropped (its source's hold lasts two, its wait and its run).
    ...(key === "readKnowledgeSource" && {
      executionTimeout: "30m" as const,
      scheduleTimeout: "1h" as const,
      concurrency: [...(own ? [own] : []), { expression: "'read-knowledge-source'", maxRuns: KNOWLEDGE_READ_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }],
    }),
    // Two requests to the model of up to a minute each, and GitHub's files: past Hatchet's 60 seconds when they're slow.
    ...(key === "verifyAllArticle" && {
      executionTimeout: "10m" as const,
      concurrency: [{ expression: "'verify-all-article'", maxRuns: VERIFY_ALL_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }],
    }),
    // No read starts after 8 minutes (SYNC_BUDGET_MS), and each has 15 seconds.
    ...(key === "syncApiReferences" && { executionTimeout: "10m" as const }),
    // Every project's people, a batch at a time: far past Hatchet's default 60 seconds.
    ...(key === "moveTextCompanies" && { executionTimeout: "1h" as const }),
    ...(key === "apiReferenceChanged" && { executionTimeout: API_REFERENCE_INDEX_TIMEOUT }),
    // A project's whole export, a batch of rows at a time: two at once on the server, each try up to an hour (the app
    // reads one still running after EXPORT_STALE_HOURS, past three tries of both, as failed). The rest wait their turn.
    ...(key === "buildExport" && {
      executionTimeout: "1h" as const,
      scheduleTimeout: "2h" as const,
      concurrency: [{ expression: "'build-export'", maxRuns: 2, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }],
    }),
    ...(key === "screenshotSignInScan" && {
      scheduleTimeout: SIGN_IN_SCAN_QUEUE,
      concurrency: [...(own ? [own] : []), { expression: `'${job.name}'`, maxRuns: SIGN_IN_SCANS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }],
    }),
    ...(key === "screenshotRun" && {
      executionTimeout: SCREENSHOT_RUN_TIMEOUT,
      scheduleTimeout: SCREENSHOT_QUEUE,
      concurrency: [{ expression: "'screenshot-run'", maxRuns: SCREENSHOT_RUNS, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN }],
    }),
  };
}

/** What a task's function is told of its run by Hatchet's context. */
type Run = { retryCount: () => number; cancelled: boolean };

/**
 * A job's function, as its Hatchet task runs it. A code change's run is told whether it's the last try: until then a
 * failure leaves it analysing (it's retried). An import's run stops going from page to page (it queues the next run)
 * once the worker is stopping, or Hatchet has given up on the run; a changelog entry's emails stop the same way. A
 * webhook delivery's run is told whether it's the first try (a copy's retries go on, where a copy itself may stop).
 */
export function taskFn(key: JobKey, retries: number, stopping: () => boolean) {
  return (input: unknown, ctx: Run) =>
    key === "codeChange"
      ? codeChange(input as JobInput<"codeChange">, log, { lastTry: ctx.retryCount() >= retries })
      : key === "translateMessage"
        ? translateMessage(input as JobInput<"translateMessage">, log, { lastTry: ctx.retryCount() >= retries })
        : key === "translateArticle"
          ? translateArticle(input as JobInput<"translateArticle">, log, { lastTry: ctx.retryCount() >= retries })
          : key === "translateChangelogEntry"
            ? translateChangelogEntry(input as JobInput<"translateChangelogEntry">, log, { lastTry: ctx.retryCount() >= retries })
        : key === "webhookDelivery"
        ? webhookDelivery(input as JobInput<"webhookDelivery">, log, { firstTry: ctx.retryCount() === 0 })
        : key === "importStep"
        ? importStep(input as JobInput<"importStep">, log, () => stopping() || ctx.cancelled)
        : key === "changelogEmailed"
        ? changelogEmailed(input as JobInput<"changelogEmailed">, log, () => stopping() || ctx.cancelled)
        : handlers[key](input as never, log);
}

/**
 * Whether the worker has been asked to stop (a deploy's SIGTERM, Ctrl-C): Hatchet's worker then waits for its runs to
 * end. Listened for once Hatchet's worker has its own listeners (they're what exits): alone, these would keep the
 * process from stopping.
 */
export function stopSignal(on: Pick<NodeJS.Process, "once"> = process) {
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    on.once(signal, () => (stopping = true));
  }
  return () => stopping;
}
