import { EventEmitter } from "node:events";

import { ConcurrencyLimitStrategy } from "@hatchet-dev/typescript-sdk";
import { type JobKey, jobs } from "@tuti/shared";
import { configFile } from "@tuti/testkit";
import { afterEach, expect, test, vi } from "vitest";

import { stopSignal, taskFn, taskOptions, WORKER_SLOTS } from "./tasks";

const { changelogEmailed, importStep, translateArticle, translateChangelogEntry, webhookDelivery } = vi.hoisted(() => ({
  changelogEmailed: vi.fn(async (_input: unknown, _log: unknown, stop: () => boolean) => ({ stopped: stop() })),
  importStep: vi.fn(async (_input: unknown, _log: unknown, stop: () => boolean) => ({ stopped: stop() })),
  translateArticle: vi.fn(async (_input: unknown, _log: unknown, run: { lastTry: boolean }) => run),
  translateChangelogEntry: vi.fn(async (_input: unknown, _log: unknown, run: { lastTry: boolean }) => run),
  webhookDelivery: vi.fn(async (_input: unknown, _log: unknown, run: { firstTry: boolean }) => run),
}));
vi.mock("@tuti/jobs", () => ({ changelogEmailed, importStep, translateArticle, translateChangelogEntry, webhookDelivery, codeChange: vi.fn(), handlers: {} }));

afterEach(() => {
  vi.unstubAllEnvs();
});

test("a code change's task: the analysis's time limit and a few minutes, a few at once on the whole server, and a day to wait its turn", () => {
  expect(taskOptions("codeChange")).toMatchObject({
    name: "code-change",
    retries: 4,
    executionTimeout: "15m",
    scheduleTimeout: "24h",
    concurrency: [
      // One run of a code change at a time (a retry waits for the run before it)…
      { expression: "input.codeChangeId", maxRuns: 1 },
      // …and a few of them on the whole server.
      { expression: "'code-change'", maxRuns: 4 },
    ],
  });
  vi.stubEnv("TUTI_CONFIG", configFile({ autopilot: { limits: { timeoutMinutes: 20, concurrentAnalyses: 2 } } }));
  expect(taskOptions("codeChange")).toMatchObject({ executionTimeout: "25m", concurrency: [{ maxRuns: 1 }, { maxRuns: 2 }] });
});

test("other jobs keep Hatchet's time limit, and their own key's runs wait their turn, one at a time", () => {
  expect(taskOptions("postCreated")).toEqual({ name: "post-created", retries: 3, scheduleTimeout: "24h" });
  // Queued behind the run with the same key: Hatchet's own default strategy would cancel it.
  expect(taskOptions("commentsEmailed")).toEqual({
    name: "comments-emailed",
    retries: 5,
    backoff: { factor: 5, maxSeconds: 3600 },
    scheduleTimeout: "1h",
    concurrency: { expression: "input.postId", maxRuns: 1, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN },
  });
});

test("every job that's queued says how long it may wait for its turn (left out, Hatchet drops it after 5 minutes, without a word)", () => {
  const queued = (Object.keys(jobs) as JobKey[]).filter((key) => !("cron" in jobs[key]));
  expect(queued.filter((key) => !("scheduleTimeout" in taskOptions(key)))).toEqual([]);
  // A webhook's next try has nothing else to bring it back; copies of one that waited long (webhook-resubmit) never run beside it.
  expect(taskOptions("webhookDelivery")).toMatchObject({ scheduleTimeout: "24h", concurrency: { expression: "input.deliveryId", maxRuns: 1 } });
});

test("a webhook delivery's run is told whether it's its first try: a copy may stop there, its retries never", async () => {
  const run = (retryCount: number) => taskFn("webhookDelivery", 8, () => false)({ deliveryId: "d", resubmitted: true }, { retryCount: () => retryCount, cancelled: false });
  expect(await run(0)).toEqual({ firstTry: true });
  expect(await run(1)).toEqual({ firstTry: false });
});

test("the jobs that may run for minutes, all at their caps, leave the worker slots for the rest", () => {
  type Options = { executionTimeout?: string; concurrency?: { expression: string; maxRuns: number } | { expression: string; maxRuns: number }[] };
  // A cap on the whole server: a group that's the same for every input ('import-step'), or one of two (translate-message's).
  const cap = (key: JobKey) => [(taskOptions(key) as Options).concurrency ?? []].flat().filter(({ expression }) => expression.includes("'") && !expression.includes("+")).map(({ maxRuns }) => maxRuns);
  const long = (Object.keys(jobs) as JobKey[]).filter((key) => (taskOptions(key) as Options).executionTimeout && !("cron" in jobs[key]));
  // Not capped: indexing an API reference, minutes only for a spec of thousands of operations.
  expect(long.filter((key) => cap(key).length === 0)).toEqual(["apiReferenceChanged"]);
  expect(long.flatMap(cap).reduce((sum, runs) => sum + runs, 0)).toBeLessThanOrEqual(WORKER_SLOTS * 0.9);
});

test("a post's followers are emailed in one run of up to ten minutes, not cut off at Hatchet's 60 seconds with a retry beside it, ten posts at once", () => {
  for (const [key, own] of [["postShipped", "input.postId"], ["replyEmailed", "input.commentId"]] as const) {
    // One run of a post at a time first: the copies its safety net queues while it waits or sends take none of the ten.
    expect(taskOptions(key)).toMatchObject({ executionTimeout: "10m", scheduleTimeout: "1h", concurrency: [{ expression: own, maxRuns: 1 }, { maxRuns: 10 }] });
  }
});

test("uploaded images are processed eight at once: each is in memory decoded", () => {
  expect(taskOptions("imageUploaded")).toMatchObject({ concurrency: [{ expression: "'image-uploaded'", maxRuns: 8 }] });
});

test("an import's run may take twenty minutes (ten of pages, and a worst-case last page's read and saves), one at a time per import and ten on the whole server, the rest waiting up to an hour", () => {
  expect(taskOptions("importStep")).toMatchObject({
    name: "import-step",
    retries: 0,
    executionTimeout: "20m",
    scheduleTimeout: "1h",
    concurrency: [
      { expression: "input.importId", maxRuns: 1 },
      { expression: "'import-step'", maxRuns: 10 },
    ],
  });
  // Indexing a large API reference embeds and converts thousands of operations: longer than Hatchet's 60 seconds.
  expect(taskOptions("apiReferenceChanged")).toMatchObject({ name: "api-reference-changed", executionTimeout: "10m" });
});

test("a Verify all's article isn't cut off at Hatchet's 60 seconds, ten at once on the whole server, the rest waiting", () => {
  expect(taskOptions("verifyAllArticle")).toMatchObject({ name: "verify-all-article", retries: 0, executionTimeout: "10m", scheduleTimeout: "24h", concurrency: [{ expression: "'verify-all-article'", maxRuns: 10 }] });
});

test("a screenshot run may take forty minutes (two tries of the agent and keeping its images), three at once on the whole server, the rest waiting up to an hour", () => {
  expect(taskOptions("screenshotRun")).toMatchObject({ name: "screenshot-run", retries: 0, executionTimeout: "40m", scheduleTimeout: "1h", concurrency: [{ expression: "'screenshot-run'", maxRuns: 3 }] });
});

test("an export may take an hour, two at once on the whole server, tried again if its run is lost", () => {
  expect(taskOptions("buildExport")).toMatchObject({ name: "build-export", retries: 2, executionTimeout: "1h", concurrency: [{ expression: "'build-export'", maxRuns: 2 }] });
});

test("the team's email and push about a message run a few at once each, so waiting for translations can't fill the worker's slots", () => {
  // A burst waits its turn past Hatchet's 5 minutes rather than being dropped: an email within the hour, a push a while.
  expect(taskOptions("conversationMessage")).toMatchObject({ name: "conversation-message", scheduleTimeout: "1h", concurrency: [{ expression: "'conversation-message'", maxRuns: 4 }] });
  expect(taskOptions("conversationPush")).toMatchObject({ name: "conversation-push", retries: 2, scheduleTimeout: "15m", concurrency: [{ expression: "'conversation-push'", maxRuns: 4 }] });
  // The translations they wait for aren't capped by them.
  expect(taskOptions("translateMessage").concurrency).not.toContainEqual(expect.objectContaining({ expression: "'conversation-message'" }));
});

test("translating a long message isn't cut off at Hatchet's default 60 seconds, and a burst of them can't take every worker slot", () => {
  // Two requests of up to 5 minutes each (translationTimeout): the first, and the one asked again after failed checks.
  expect(taskOptions("translateMessage")).toMatchObject({
    name: "translate-message",
    executionTimeout: "15m",
    scheduleTimeout: "24h",
    // One at a time for each conversation, then three for each project, so one project's long messages can't take every slot
    // from the others; the AI's replies in lanes and slots of their own, so customers' messages never wait behind them.
    concurrency: [{ expression: "has(input.ai) && input.ai ? (has(input.projectId) ? input.projectId : input.messageId) + ':ai' : has(input.conversationId) ? input.conversationId : has(input.projectId) ? input.projectId : input.messageId", maxRuns: 1 }, { expression: "has(input.projectId) && !(has(input.ai) && input.ai) ? input.projectId : input.messageId", maxRuns: 3 }, { expression: "has(input.ai) && input.ai ? 'translate-message:ai' : 'translate-message'", maxRuns: 6 }, { expression: "has(input.ai) && input.ai ? 'translate-message:ai' : input.messageId", maxRuns: 2 }],
  });
});

test("syncing API references from their URLs may take ten minutes", () => {
  expect(taskOptions("syncApiReferences")).toMatchObject({ name: "sync-api-references", executionTimeout: "10m", on: { cron: "41 * * * *" } });
});

test("bringing text companies across may take an hour, one run at a time", () => {
  expect(taskOptions("moveTextCompanies")).toMatchObject({
    name: "move-text-companies",
    executionTimeout: "1h",
    on: { cron: "*/10 * * * *" },
    concurrency: { expression: "'move-text-companies'", maxRuns: 1 },
  });
});

test("a project's link check may take ten minutes, a few at once on the server, and waits its turn no longer than its hold lasts", () => {
  expect(taskOptions("checkLinks")).toMatchObject({
    name: "check-links",
    executionTimeout: "10m",
    scheduleTimeout: "1h",
    concurrency: [{ expression: "input.projectId", maxRuns: 1 }, { expression: "'check-links'", maxRuns: 4 }],
  });
});

test("a knowledge source's read may take half an hour, one at a time per source and a few on the server, and waits its turn no longer than its hold lasts", () => {
  expect(taskOptions("readKnowledgeSource")).toMatchObject({
    name: "read-knowledge-source",
    retries: 0,
    executionTimeout: "30m",
    scheduleTimeout: "1h",
    concurrency: [{ expression: "input.sourceId", maxRuns: 1 }, { expression: "'read-knowledge-source'", maxRuns: 3 }],
  });
});

test("a changelog entry's emails go one run at a time per entry and four entries at once, each run with ten minutes (it sends for four), told to stop like an import's", async () => {
  expect(taskOptions("changelogEmailed")).toEqual({
    name: "changelog-emailed",
    retries: 5,
    backoff: { factor: 5, maxSeconds: 3600 },
    executionTimeout: "10m",
    scheduleTimeout: "1h",
    concurrency: [
      { expression: "input.entryId", maxRuns: 1, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN },
      { expression: "'changelog-emailed'", maxRuns: 4, limitStrategy: ConcurrencyLimitStrategy.GROUP_ROUND_ROBIN },
    ],
  });
  const signals = new EventEmitter();
  const run = (cancelled: boolean) => taskFn("changelogEmailed", 5, stopSignal(signals as never))({ entryId: "entry-1" }, { retryCount: () => 0, cancelled });
  expect(await run(false)).toEqual({ stopped: false });
  expect(await run(true)).toEqual({ stopped: true });
});

test("an import's run is told to stop going from page to page once the worker is asked to stop, or Hatchet has given up on the run", async () => {
  const signals = new EventEmitter();
  const stopping = stopSignal(signals as never);
  const run = (cancelled: boolean) => taskFn("importStep", 0, stopping)({ importId: "import-1" }, { retryCount: () => 0, cancelled });
  expect(await run(false)).toEqual({ stopped: false });
  expect(await run(true)).toEqual({ stopped: true });
  // A deploy stops the worker with SIGTERM; Ctrl-C is SIGINT.
  signals.emit("SIGTERM");
  expect(await run(false)).toEqual({ stopped: true });
  const interrupted = new EventEmitter();
  const interrupt = stopSignal(interrupted as never);
  interrupted.emit("SIGINT");
  expect(interrupt()).toBe(true);
});

test("an article's translation may take ten minutes and wait a day for its turn, one run per page and language, told which try is its last", async () => {
  expect(taskOptions("translateArticle")).toMatchObject({
    name: "translate-article",
    retries: 3,
    executionTimeout: "10m",
    scheduleTimeout: "24h",
    concurrency: [
      // The page's own first: a page queued twice waits there, holding none of its project's places…
      { expression: "input.articleId + ':' + input.language", maxRuns: 1 },
      // …then six of a project's, so its language never holds up another's page (one queued by the previous release, with no
      // project, is a group of its own rather than failing on the missing key)…
      { expression: "has(input.projectId) ? input.projectId : input.articleId", maxRuns: 6 },
      // …and twelve on the whole server (TRANSLATE_RUNS).
      { expression: "'translate-article'", maxRuns: 12 },
    ],
  });
  const run = (retryCount: number) => taskFn("translateArticle", 3, () => false)({ articleId: "a", language: "de" }, { retryCount: () => retryCount, cancelled: false });
  expect(await run(2)).toEqual({ lastTry: false });
  expect(await run(3)).toEqual({ lastTry: true });
});

test("a changelog entry's translation is an article's: the same limits, four of a project's and six on the server beside the articles', told which try is its last", () => {
  expect(taskOptions("translateChangelogEntry")).toMatchObject({
    name: "translate-changelog-entry",
    retries: 3,
    executionTimeout: "10m",
    scheduleTimeout: "24h",
    concurrency: [
      { expression: "input.entryId + ':' + input.language", maxRuns: 1 },
      { expression: "has(input.projectId) ? input.projectId : input.entryId", maxRuns: 4 },
      { expression: "'translate-changelog-entry'", maxRuns: 6 },
    ],
  });
  return expect(taskFn("translateChangelogEntry", 3, () => false)({ entryId: "e", language: "de" }, { retryCount: () => 3, cancelled: false })).resolves.toEqual({ lastTry: true });
});

test("a project's labels' translation gets two quick retries (the retry job backs off after), may take ten minutes and wait a day, one run per project and language and one on the whole server", () => {
  expect(taskOptions("translateLabels")).toMatchObject({
    name: "translate-labels",
    retries: 2,
    executionTimeout: "10m",
    scheduleTimeout: "24h",
    concurrency: [
      { expression: "input.projectId + ':' + input.language", maxRuns: 1 },
      { expression: "'translate-labels'", maxRuns: 1 },
    ],
  });
});

test("API references' words translate in their own job and slot, so a large spec's runs never hold a project's labels up", () => {
  expect(taskOptions("translateReferences")).toMatchObject({
    name: "translate-references",
    retries: 2,
    executionTimeout: "10m",
    scheduleTimeout: "24h",
    concurrency: [
      { expression: "input.projectId + ':' + input.language", maxRuns: 1 },
      { expression: "'translate-references'", maxRuns: 1 },
    ],
  });
  // A group of its own, apart from the labels' one slot.
  const groups = (key: "translateReferences" | "translateLabels") => (taskOptions(key) as { concurrency: { expression: string }[] }).concurrency.map(({ expression }) => expression);
  expect(groups("translateReferences")).not.toContain("'translate-labels'");
});

test("a read of an app's sign-in services: tried once, one at a time per project and 4 on the server, waiting its turn 2 minutes at most", () => {
  expect(taskOptions("screenshotSignInScan")).toMatchObject({ name: "screenshot-sign-in-scan", retries: 0, scheduleTimeout: "2m", concurrency: [{ expression: "input.projectId", maxRuns: 1 }, { expression: "'screenshot-sign-in-scan'", maxRuns: 4 }] });
});
