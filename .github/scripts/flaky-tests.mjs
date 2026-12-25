#!/usr/bin/env node
// Keeps the list of flaky tests (.github/workflows/flaky-tests.yml): reads the last days' CI runs and adds each
// flake to the ledger, flaky.json, and its table, README.md, both on the flaky-tests branch.
//
//   flaky-tests.mjs <directory with flaky.json>   GH_TOKEN and REPO in the environment
//
// A failure is a flake when it's proven (the same commit's shard passed later, in a rerun or another run) or a one-off on
// main (going out from it, before and after, the test passes before it fails again). A failure only a pull request saw isn't
// counted: it may be that pull request's own bug. Nor is anything a fork's pull request ran: its logs say what it likes.
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** How far back a daily run looks: a rerun, or main's next run, can come days after the failure. */
const DAYS = 7;
/** More tests than this failing in one job is the job's trouble (a server that never started), not theirs. */
const TOGETHER = 10;
const DAY = 86_400_000;
const SHARD = /^(E2E tests \(|Database tests \(|Unit tests$)/;

/** The tests a job's log names as failed: [file, title] each. */
export function failedTests(log) {
  const text = log.replace(/\x1b\[[0-9;]*m/g, "").replace(/^\ufeff?\d{4}-\d\d-\d\dT\S+Z /gm, "");
  const found = new Map();
  // Playwright's summary, then Vitest's.
  for (const [, file, title] of text.matchAll(/^\s+\d+\) \[[\w-]+\] › (\S+?\.spec\.ts):\d+:\d+ › (.+?)\s*─*\s*$/gm)) found.set(`${file} › ${title}`, [file, title]);
  for (const [, file, title] of text.matchAll(/^\s*FAIL\s+(?:\|?[\w-]+\|?\s+)?(\S+\.test\.tsx?) > (.+?)\s*$/gm)) found.set(`${file} › ${title}`, [file, title]);
  // Jest's (the mobile app): a file's line, then its failed tests'.
  let file = "";
  for (const [, failed, title] of text.matchAll(/^\s*FAIL\s+(__tests__\/\S+-test\.tsx?)|^\s+● (.+?)\s*$/gm)) {
    if (failed) file = `apps/mobile/${failed}`;
    else if (file && title.includes(" › ")) found.set(`${file} › ${title}`, [file, title]);
  }
  return [...found.values()];
}

/** The runs of this repository's own branches: a fork's, or a deleted fork's (null), never count. */
export const ours = (listed, repo) => listed.filter((run) => run.head_repository?.full_name === repo);

/** Whether a run's jobs are read: its logs can hold a flake, or it's a push, whose jobs say which suites it skipped. Most failures are a pull request's own, and GitHub's hourly limit wouldn't cover them all. */
export const toRead = (run, listed) =>
  Boolean(run.conclusion) &&
  (run.event === "push" ||
    run.run_attempt > 1 ||
    (run.conclusion !== "success" && ((run.event !== "pull_request" && run.head_branch === "main") || listed.some((other) => other.head_sha === run.head_sha && other.conclusion === "success" && other.created_at > run.created_at))));

/** Whether a run passed a file's tests: every shard that could hold them succeeded. A failed one may have stopped before them. */
function passes(run, file) {
  const suite = file.startsWith("e2e/") ? "E2E tests" : file.includes(".db.test.") ? "Database tests" : "Unit tests";
  // main skips suites a pull request's run passed on the same files: its success says nothing about them.
  if (run.jobs.some((job) => job.name.startsWith(suite) && job.conclusion === "skipped")) return false;
  if (run.conclusion === "success") return true;
  const last = new Map();
  for (const job of run.jobs) if (job.name.startsWith(suite) && job.attempt >= (last.get(job.name)?.attempt ?? 0)) last.set(job.name, job);
  return last.size > 0 && [...last.values()].every((job) => job.conclusion === "success");
}

/**
 * The flakes among some runs. A run: { id, sha, branch, at, conclusion, jobs: [{ id, name, attempt, at, conclusion, tests }] },
 * where `tests` is what failedTests found in a failed job. One-offs only from runs before `settled`: a newer one may
 * be rerun yet, and nothing takes an entry off the ledger.
 */
export function flakes(runs, settled = "9") {
  const main = runs.filter((run) => run.branch === "main").sort((a, b) => a.at.localeCompare(b.at));
  const failed = (run, key) => run.jobs.some((job) => job.tests?.some((test) => test.join(" › ") === key));
  // Going out from a failure: whether the test passes before it fails again. A run still going (or running again) may
  // fail it yet: not counted today, the failure is looked at again tomorrow.
  const clear = (others, file, key) => {
    const next = others.find((run) => !run.conclusion || failed(run, key) || passes(run, file));
    return Boolean(next?.conclusion) && !failed(next, key);
  };
  const found = [];
  for (const run of runs) {
    for (const job of run.jobs) {
      if (!job.tests?.length || job.tests.length > TOGETHER) continue;
      const passed =
        run.jobs.some((other) => other.name === job.name && other.attempt > job.attempt && other.conclusion === "success") ||
        // Only a later one: the nightly runs a commit that passed before, to catch what changes without one (browsers, the date).
        runs.some((other) => other.at > run.at && other.sha === run.sha && other.conclusion === "success");
      const at = main.indexOf(run);
      for (const [file, title] of job.tests) {
        const key = `${file} › ${title}`;
        const again = run.jobs.some((other) => other.id !== job.id && other.tests?.some((test) => test.join(" › ") === key));
        const oneOff = at >= 0 && run.at < settled && !again && clear(main.slice(0, at).reverse(), file, key) && clear(main.slice(at + 1), file, key);
        if (passed || oneOff) found.push({ file, title, at: job.at, run: run.id, job: job.id, proven: passed });
      }
    }
  }
  return found;
}

/** How many of a day's runs finished with every suite run. */
export const completed = (runs, day) => runs.filter((run) => run.at.startsWith(day) && ["success", "failure"].includes(run.conclusion) && !run.jobs.some((job) => job.conclusion === "skipped")).length;

/** Adds flakes to the ledger, each job's once. */
export function record(ledger, found) {
  for (const { file, title, ...event } of found) {
    let test = ledger.tests.find((one) => one.file === file && one.title === title);
    if (!test) ledger.tests.push((test = { file, title, events: [] }));
    const known = test.events.find((one) => one.job === event.job);
    if (!known) test.events.push(event);
    else known.proven ||= event.proven;
    test.events.sort((a, b) => a.at.localeCompare(b.at));
  }
  return ledger;
}

/** The ledger as the branch's README: what flaked in the last 30 days first, then the quiet ones. */
export function table(ledger, now, exists, repo) {
  const since = (at) => Object.entries(ledger.runs).reduce((sum, [day, count]) => sum + (day > at.slice(0, 10) ? count : 0), 0);
  const month = new Date(now - 30 * DAY).toISOString();
  const rows = ledger.tests.map((test) => {
    const last = test.events.at(-1);
    return { ...test, last, recent: test.events.filter((event) => event.at >= month).length, proven: test.events.filter((event) => event.proven).length };
  });
  // Titles come from logs: as code, so none of them makes a link or an image here.
  const cell = (text) => `\`${text.replaceAll("`", "'").replaceAll("|", "\\|")}\``;
  const lines = (list) => [
    "| Test | Last 30 days | All time | Proven | Last flaked | CI runs on later days |",
    "| --- | ---: | ---: | ---: | --- | ---: |",
    ...list.map((test) => `| ${cell(test.file)}<br>${cell(test.title)} | ${test.recent} | ${test.events.length} | ${test.proven} | [${test.last.at.slice(0, 10)}](https://github.com/${repo}/actions/runs/${test.last.run}) | ${since(test.last.at)} |`),
  ];
  const here = rows.filter((test) => exists(test));
  const active = here.filter((test) => test.recent).sort((a, b) => b.recent - a.recent || b.last.at.localeCompare(a.last.at));
  const quiet = here.filter((test) => !test.recent).sort((a, b) => b.events.length - a.events.length);
  const runs = since(month);
  return [
    "# Flaky tests",
    "",
    `Updated ${new Date(now).toISOString().slice(0, 10)} by the Flaky tests workflow; don't edit by hand. In the last 30 days: ${active.reduce((sum, test) => sum + test.recent, 0)} flakes in ${runs} completed CI runs, from ${active.length} tests.`,
    "",
    "Counted: a failure whose commit passed later, in a rerun or another run (**Proven**), and a one-off failure on `main`. A failure only a pull request saw isn't.",
    "How to fix one: `.claude/skills/test-audit/SKILL.md` on `main`, Flaky tests.",
    "",
    "## Flaked in the last 30 days",
    "",
    ...lines(active),
    "",
    "## Quiet for 30 days",
    "",
    ...lines(quiet),
    "",
    `Not listed: ${rows.length - here.length} tests since renamed or removed (in flaky.json).`,
    "",
  ].join("\n");
}

async function github(path, raw) {
  const response = await fetch(`https://api.github.com/repos/${process.env.REPO}/${path}`, { headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: "application/vnd.github+json" } });
  if (raw && response.status === 404) return "";
  if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${path}`);
  return raw ? response.text() : response.json();
}

async function pages(path, key) {
  const all = [];
  for (let page = 1; ; page++) {
    const items = (await github(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`))[key];
    all.push(...items);
    if (items.length < 100) return all;
  }
}

async function update(directory, now = Date.now()) {
  const path = `${directory}/flaky.json`;
  const ledger = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { runs: {}, tests: [] };
  const read = new Set(ledger.tests.flatMap((test) => test.events.map((event) => `${event.job} ${test.file} ${test.title}`)));
  const days = [];
  const listed = [];
  for (let back = DAYS; back >= 0; back--) {
    const day = new Date(now - back * DAY).toISOString().slice(0, 10);
    days.push(day);
    listed.push(...ours(await pages(`actions/workflows/ci.yml/runs?created=${day}`, "workflow_runs"), process.env.REPO));
  }
  const runs = [];
  for (const run of listed) {
    const one = { id: run.id, sha: run.head_sha, branch: run.event === "pull_request" ? "" : run.head_branch, at: run.created_at, conclusion: run.conclusion, jobs: [] };
    if (toRead(run, listed)) {
      const jobs = (await pages(`actions/runs/${run.id}/jobs?filter=all`, "jobs")).filter((job) => SHARD.test(job.name));
      for (const job of jobs) {
        const failed = job.conclusion === "failure";
        one.jobs.push({ id: job.id, name: job.name, attempt: job.run_attempt, at: job.started_at, conclusion: job.conclusion, ...(failed && { tests: failedTests(await github(`actions/jobs/${job.id}/logs`, true)) }) });
      }
    }
    runs.push(one);
  }
  for (const day of days) ledger.runs[day] = completed(runs, day);
  record(ledger, flakes(runs, new Date(now - 2 * DAY).toISOString()));
  const added = ledger.tests.flatMap((test) => test.events.filter((event) => !read.has(`${event.job} ${test.file} ${test.title}`)).map((event) => `${event.at.slice(0, 10)} ${test.file} › ${test.title}`));
  save(ledger, directory, now);
  console.log(added.length ? `New flakes:\n${added.join("\n")}` : "No new flakes.");
}

/** Whether a test file's source still has a test by its printed title, the values filled into it (`${n}`, %s, $name) aside. */
export function hasTitle(source, title) {
  // A title is a call's first argument, with more after it.
  for (const [, , literal] of source.matchAll(/\(\s*(["'`])((?:\\.|(?!\1|\\).)+)\1\s*,/g)) {
    const parts = literal.replace(/\\(.)/g, "$1").split(/\$\{[^}]*\}|%[sdifjo]|\$[a-z][\w.]*/i);
    if (new RegExp(`(^| [>›] )${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(title)) return true;
  }
  return false;
}

export function save(ledger, directory, now) {
  const sources = new Map();
  const exists = ({ file, title }) => {
    if (!sources.has(file)) sources.set(file, existsSync(file) ? readFileSync(file, "utf8") : "");
    return hasTitle(sources.get(file), title);
  };
  writeFileSync(`${directory}/flaky.json`, `${JSON.stringify(ledger, null, 1)}\n`);
  writeFileSync(`${directory}/README.md`, table(ledger, now, exists, process.env.REPO));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await update(process.argv[2]);
