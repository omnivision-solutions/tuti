import { prisma } from "@tuti/db";
import { continueVerifyAll, grantCredits, handlers, lockProject, verifyAllsSettled } from "@tuti/jobs";
import { creditsOn, type GithubFake, type ModelFake, type OpenAIFake, startGithubFake, startModelFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { createArticle, deleteArticle, publishArticle, unpublishArticle } from "@/server/operations/docs";
import { latestVerifyAll, verifyAll, verifyAllEstimate, type VerifyAllView } from "@/server/operations/verify";
import { call } from "@/test/call";
import { actAs, callerNow, createProject, landArticleEdit, sectionsDoc, signUp, type TestUser } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

// aiFor, as it is, unless a test makes its next call (counting verifyAll's own check) fail unexpectedly.
const aiFailure = vi.hoisted(() => ({ onCall: 0, calls: 0 }));
vi.mock("../../../../packages/jobs/src/ai-usage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../packages/jobs/src/ai-usage")>();
  return {
    ...actual,
    aiFor: (...args: Parameters<typeof actual.aiFor>) => (aiFailure.onCall > 0 && ++aiFailure.calls === aiFailure.onCall ? Promise.reject(new Error("The database went away")) : actual.aiFor(...args)),
  };
});

/**
 * Verify all (docs/plan.md, V7): Verify on every published article, five at a time, each its own run, against the
 * GitHub fake's repository with the fake model.
 */

let github: GithubFake;
let model: ModelFake;
let openai: OpenAIFake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let installationId = 9_000;
let repo: string;

beforeAll(async () => {
  [github, model] = await Promise.all([startGithubFake(), startModelFake()]);
  openai = model.embeddings;
});
afterAll(() => Promise.all([github.close(), model.close(), openai.close()]));
beforeEach(async () => {
  for (const [name, value] of Object.entries({ ...github.env, ...model.env })) {
    vi.stubEnv(name, value);
  }
  model.requests.splice(0);
  Object.assign(aiFailure, { onCall: 0, calls: 0 });
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
  installationId++;
  repo = `acme/all-${installationId}`;
  await prisma.githubInstallation.create({
    data: { projectId: project.id, installationId, accountLogin: "acme", createdById: owner.id, included: { create: { repoId: installationId, fullName: repo } } },
  });
  github.repository(repo, { commit: "c0ffee1234567", files: { "src/seats.ts": "export const SEATS_PER_PLAN = 10;" } });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  model.done();
});

const log = { info: () => {}, warn: () => {} };
const team = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });

/** A published article in two sections, its title its own. */
async function published(title: string) {
  const created = await call(createArticle, team(), { title, content: sectionsDoc("Invite your team from Settings.", ["Seats", "Each plan has 5 seats."]) });
  await call(publishArticle, team(), { slug: created.slug });
  return prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: created.slug }, select: { id: true, slug: true } });
}

const PICK = JSON.stringify({ files: ["src/seats.ts"] });
const CURRENT = JSON.stringify({ statements: [{ statement: "Each plan has 5 seats", verdict: "current", evidence: ["src/seats.ts"], note: "" }], reason: "", sections: {} });
const OUTDATED = JSON.stringify({
  statements: [{ statement: "Each plan has 5 seats", verdict: "outdated", evidence: ["src/seats.ts"], note: "SEATS_PER_PLAN is 10." }],
  reason: "Plans have 10 seats now, not 5.",
  sections: { "2": "## Seats\n\nEach plan has 10 seats." },
});
/** The model's two answers for the article titled `title`: the files it picks, then what it finds. */
const replies = (title: string, check: string, during?: () => Promise<unknown>) => {
  model.reply(PICK, undefined, `"title": "${title}"`);
  model.reply(check, during, `"title": "${title}"`);
};

const FIVE = ["One", "Two", "Three", "Four", "Five"];
/**
 * Five articles checked at once, then `next`, published in that order: the five wait in the model's check till each has
 * got there and `meanwhile` is done, so the next ones' turn only comes after it. One is out of date.
 */
async function fiveThen(next: string[], meanwhile: () => Promise<unknown> = async () => {}) {
  for (const title of [...FIVE, ...next]) {
    await published(title);
  }
  let there = 0;
  let go = () => {};
  const done = new Promise<void>((resolve) => (go = resolve));
  for (const title of FIVE) {
    replies(title, title === "One" ? OUTDATED : CURRENT, async () => {
      if (++there === FIVE.length) {
        await meanwhile();
        go();
      }
      await done;
    });
  }
}

/**
 * Waits for the Verify all to end: inline, its articles run after the start (or the look that resumed it) returns.
 * Returns it as the app shows it.
 */
async function ended(verifyAllId: string) {
  await verifyAllsSettled();
  const all = (await latestVerifyAll(project.id))!;
  expect(all).toMatchObject({ id: verifyAllId });
  expect(all.state).not.toBe("running");
  return all;
}

/** Verify all, started and waited for. */
const verifiedAll = async () => ended((await call(verifyAll, team(), {})).id);

/** Resolves once the job of the article titled `title` has ended (inline, enqueue is the job's handler). */
function jobEnded(title: string) {
  const job = handlers.verifyAllArticle;
  return new Promise<void>((resolve) => {
    vi.spyOn(handlers, "verifyAllArticle").mockImplementation(async (input, log) => {
      const result = await job(input, log);
      const run = await prisma.articleVerification.findUniqueOrThrow({ where: { id: input.verificationId }, select: { article: { select: { title: true } } } });
      if (run.article.title === title) {
        resolve();
      }
      return result;
    });
  });
}

/** The owner's Verify all emails (sent as a run ends: after ended()). */
const summaries = () => mailbox.emails.filter((email) => email.to.includes(owner.email) && email.subject.startsWith("Verify all:"));

const runs = (verifyAllId: string) =>
  prisma.articleVerification.findMany({ where: { verifyAllId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { state: true, article: { select: { title: true } } } });

test("Verify all checks every published article, each its own run, and the owners get one email for the whole run", async () => {
  await published("Seats");
  await published("Billing");
  const draft = await call(createArticle, team(), { title: "Draft", content: sectionsDoc("Not out yet.") });
  const gone = await published("Gone");
  await call(deleteArticle, team(), { slug: gone.slug });
  replies("Seats", OUTDATED);
  replies("Billing", OUTDATED);

  const started = await call(verifyAll, team(), {});
  // It's started, and goes on without the request waiting for it.
  expect(started).toMatchObject({ state: "running", total: 2, checked: 0 });
  const all = await ended(started.id);
  // Only the published articles: not the draft, nor the deleted one.
  expect(all).toMatchObject({ state: "done", total: 2, checked: 2, fixed: 2, failed: 0, startedBy: "Olive Owner" });
  expect((await runs(all.id)).map((run) => [run.article.title, run.state])).toEqual([
    ["Seats", "DONE"],
    ["Billing", "DONE"],
  ]);
  expect(await prisma.articleVerification.count({ where: { article: { slug: draft.slug } } })).toBe(0);
  // One email for the run, naming both, not one per article.
  const summary = summaries();
  expect(summary).toHaveLength(1);
  expect(mailbox.emails.filter((email) => email.to.includes(owner.email) && email.subject.startsWith("Verify:"))).toEqual([]);
  expect(summary[0]!.subject).toBe("Verify all: 2 articles out of date");
  expect(summary[0]!.text).toContain("Seats");
  expect(summary[0]!.text).toContain("Billing");
});

test("five articles are checked at once, not six, and the repository's files are read once for all of them", async () => {
  let runsThen: unknown;
  await fiveThen(["Six"], async () => {
    runsThen = await prisma.articleVerification.groupBy({ by: ["state"], where: { projectId: project.id }, _count: true });
  });
  replies("Six", CURRENT);
  expect(await verifiedAll()).toMatchObject({ state: "done", checked: 6, fixed: 1 });
  expect(runsThen).toEqual([{ state: "RUNNING", _count: 5 }]);
  const reads = (part: string) => github.reads.filter((path) => path.startsWith(`/repos/${repo}/${part}`));
  expect(reads("git/trees/")).toHaveLength(1);
  expect(reads("contents/")).toHaveLength(1);
  // Each still checks the latest commit.
  expect(reads("branches/")).toHaveLength(6);
});

test("with no published article, or Verify off, it doesn't start", async () => {
  await expect(call(verifyAll, team(), {})).rejects.toMatchObject({ status: 409, code: "no_articles", message: "There's no published article to verify." });
  await published("Seats");
  await prisma.project.update({ where: { id: project.id }, data: { analyseCodeChanges: false } });
  await expect(call(verifyAll, team(), {})).rejects.toMatchObject({ status: 409, code: "analysis_off" });
  expect(await prisma.verifyAll.count({ where: { projectId: project.id } })).toBe(0);
});

test("its cost before it runs: with credits off, how many articles; with them on, an estimate per article, then from the project's own runs", async () => {
  await published("Seats");
  await published("Billing");
  expect(await verifyAllEstimate(project.id)).toEqual({ articles: 2, credits: null });

  vi.stubEnv("TUTI_CONFIG", creditsOn());
  await grantCredits(project.id, "MANUAL", 100, { days: null });
  // No run yet: the typical article's ($0.05, at 100 credits a dollar).
  expect(await verifyAllEstimate(project.id)).toEqual({ articles: 2, credits: { each: 5, total: 10, measured: false, balance: 100 } });

  replies("Seats", CURRENT);
  replies("Billing", CURRENT);
  expect(await verifiedAll()).toMatchObject({ state: "done", checked: 2 });
  // Measured: the average of what its runs cost, as charged.
  const spent = await prisma.aiUsage.aggregate({ where: { projectId: project.id }, _sum: { credits: true } });
  const estimate = await verifyAllEstimate(project.id);
  expect(estimate.credits).toMatchObject({ measured: true });
  expect(estimate.credits!.each).toBeCloseTo(spent._sum.credits!.toNumber() / 2, 4);
  expect(estimate.credits!.total).toBeCloseTo(spent._sum.credits!.toNumber(), 4);
  expect(estimate.credits!.balance).toBeCloseTo(100 - spent._sum.credits!.toNumber(), 4);
});

test("starting it again while it runs returns the one running, with its progress, not a second", async () => {
  await published("Seats");
  await published("Billing");
  let again: VerifyAllView | undefined;
  replies("Seats", CURRENT, async () => {
    again = await call(verifyAll, team(), {});
  });
  replies("Billing", CURRENT);
  const all = await verifiedAll();
  expect(again).toMatchObject({ id: all.id, state: "running", total: 2 });
  expect(all).toMatchObject({ state: "done", checked: 2 });
  expect(await prisma.verifyAll.count({ where: { projectId: project.id } })).toBe(1);
  expect(await prisma.articleVerification.count({ where: { projectId: project.id } })).toBe(2);
});

test("an article's job only slow, answering past the 30 minutes, is settled as failed as it answers, and the run ends without anyone looking", async () => {
  await published("Seats");
  await published("Billing");
  // Once Billing is done, while the AI answers for Seats, its run reaches the cutoff (started 31 minutes ago), and nothing settled it.
  const billingEnded = jobEnded("Billing");
  replies("Seats", CURRENT, async () => {
    await billingEnded;
    await prisma.articleVerification.updateMany({ where: { projectId: project.id, article: { title: "Seats" }, state: "RUNNING" }, data: { startedAt: new Date(Date.now() - 31 * 60_000) } });
  });
  replies("Billing", CURRENT);
  const { id } = await call(verifyAll, team(), {});
  await verifyAllsSettled();
  // Read straight from the runs (Docs' home's look would move a stuck one on): both ended, Seats as failed, and so has it.
  expect((await runs(id)).map((run) => run.state)).toEqual(["FAILED", "DONE"]);
  expect(await prisma.verifyAll.findUniqueOrThrow({ where: { id }, select: { state: true } })).toEqual({ state: "DONE" });
});

test("one article failing doesn't stop the rest", async () => {
  await published("Seats");
  await published("Billing");
  replies("Seats", "{}");
  replies("Billing", OUTDATED);
  const all = await verifiedAll();
  expect(all).toMatchObject({ state: "done", checked: 2, failed: 1, fixed: 1, waiting: 1 });
  expect((await runs(all.id)).map((run) => run.state)).toEqual(["FAILED", "DONE"]);
});

test("with credits on, running out partway takes up no more: those under way end, and it stops, saying how far it got", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn());
  // Enough to start, not for more than one article.
  await grantCredits(project.id, "MANUAL", 0.01, { days: null });
  await fiveThen(["Six", "Seven"]);
  const all = await verifiedAll();
  expect(all).toMatchObject({ state: "stopped", checked: 5, total: 7, fixed: 1, reason: "It stopped after checking 5 of 7 articles: the project ran out of credits." });
  expect(await prisma.articleVerification.count({ where: { projectId: project.id } })).toBe(5);
  // Owners still hear of what it fixed, once, with where it stopped.
  const summary = summaries();
  expect(summary).toHaveLength(1);
  expect(summary[0]!.text).toContain("ran out of credits");
  // Out of credits from the start, it's refused.
  await expect(call(verifyAll, team(), {})).rejects.toMatchObject({ status: 402 });
});

test("run again, it skips articles verified at the same commit and unchanged since, and verifies one edited since", async () => {
  await published("Seats");
  const billing = await published("Billing");
  replies("Seats", CURRENT);
  replies("Billing", CURRENT);
  await verifiedAll();
  await landArticleEdit(project.id, billing.id, 51, (doc) => ({ ...doc, content: [{ type: "paragraph", content: [{ type: "text", text: "Invite people from Team." }] }, ...doc.content!.slice(1)] }));
  // Only the edited one is asked about.
  replies("Billing", CURRENT);
  const again = await verifiedAll();
  expect(again).toMatchObject({ state: "done", checked: 2 });
  expect((await runs(again.id)).map((run) => [run.article.title, run.state])).toEqual([
    ["Seats", "SKIPPED"],
    ["Billing", "DONE"],
  ]);
});

test("one whose article's run stopped (its worker went away): Docs' home reads it as stuck, moving nothing; its ask (verify.resume) moves it on to the next article", async () => {
  const seats = await published("Seats");
  const billing = await published("Billing");
  const all = await prisma.verifyAll.create({ data: { projectId: project.id, startedById: owner.id, articleIds: [seats.id, billing.id], taken: 1 } });
  await prisma.articleVerification.create({
    data: { projectId: project.id, articleId: seats.id, verifyAllId: all.id, startedAt: new Date(Date.now() - 31 * 60_000), createdAt: new Date(Date.now() - 32 * 60_000) },
  });
  replies("Billing", CURRENT);
  actAs(owner);
  const caller = await callerNow();
  // The page's read: stuck, and nothing written (its run still marked running, no next article).
  expect((await caller.docs.home({ project: project.slug })).verify).toMatchObject({ stuck: true, latest: { id: all.id, state: "running" } });
  expect(await prisma.articleVerification.findMany({ where: { verifyAllId: all.id }, select: { state: true } })).toEqual([{ state: "RUNNING" }]);
  // Its ask: the stopped run settled as failed, and the next article verified.
  expect(await caller.verify.resume({ project: project.slug })).toEqual({ resumed: true });
  expect(await ended(all.id)).toMatchObject({ id: all.id, state: "done", checked: 2, failed: 1 });
  expect((await caller.docs.home({ project: project.slug })).verify).toMatchObject({ stuck: false });
  expect((await runs(all.id)).map((run) => [run.article.title, run.state])).toEqual([
    ["Seats", "FAILED"],
    ["Billing", "DONE"],
  ]);
});

test("one whose worker went away with its articles' runs is moved on by the worker, without anyone opening Docs' home; not while one of them still runs", async () => {
  const [seats, billing, roles] = [await published("Seats"), await published("Billing"), await published("Roles")];
  const all = await prisma.verifyAll.create({ data: { projectId: project.id, startedById: owner.id, articleIds: [seats.id, billing.id, roles.id], taken: 2 } });
  const run = (articleId: string, minutes: number) =>
    prisma.articleVerification.create({ data: { projectId: project.id, articleId, verifyAllId: all.id, startedAt: new Date(Date.now() - minutes * 60_000), createdAt: new Date(Date.now() - 32 * 60_000) } });
  await run(seats.id, 31);
  const later = await run(billing.id, 29);
  await handlers.retryCodeChanges({}, log);
  expect((await runs(all.id)).map(({ state }) => state)).toEqual(["RUNNING", "RUNNING"]);
  await prisma.articleVerification.update({ where: { id: later.id }, data: { startedAt: new Date(Date.now() - 31 * 60_000) } });
  replies("Roles", CURRENT);
  await handlers.retryCodeChanges({}, log);
  await verifyAllsSettled();
  expect(await prisma.verifyAll.findUniqueOrThrow({ where: { id: all.id }, select: { state: true } })).toEqual({ state: "DONE" });
  expect((await runs(all.id)).map(({ state }) => state).sort()).toEqual(["DONE", "FAILED", "FAILED"]);
});

test("one that didn't go on after an article's run ended goes on once it's looked at a minute later, not in the moment between", async () => {
  const seats = await published("Seats");
  const billing = await published("Billing");
  const all = await prisma.verifyAll.create({ data: { projectId: project.id, startedById: owner.id, articleIds: [seats.id, billing.id], taken: 1 } });
  const run = await prisma.articleVerification.create({ data: { projectId: project.id, articleId: seats.id, verifyAllId: all.id, state: "DONE", finishedAt: new Date() } });
  // Just ended: its job starts the next, not a look at its progress.
  expect(await latestVerifyAll(project.id)).toMatchObject({ state: "running", checked: 1 });
  expect(await prisma.articleVerification.count({ where: { verifyAllId: all.id } })).toBe(1);
  await prisma.articleVerification.update({ where: { id: run.id }, data: { finishedAt: new Date(Date.now() - 2 * 60_000) } });
  replies("Billing", CURRENT);
  await latestVerifyAll(project.id);
  expect(await ended(all.id)).toMatchObject({ state: "done", checked: 2 });
});

test("an article unpublished since it started, or being verified by hand when its turn comes, is left out", async () => {
  const bySlug = (title: string) => prisma.article.findFirstOrThrow({ where: { projectId: project.id, title }, select: { id: true, slug: true } });
  await fiveThen(["Billing", "Roles"], async () => {
    await call(unpublishArticle, team(), { slug: (await bySlug("Billing")).slug });
    await prisma.articleVerification.create({ data: { projectId: project.id, articleId: (await bySlug("Roles")).id, startedAt: new Date() } });
  });
  const all = await verifiedAll();
  expect(all).toMatchObject({ state: "done", checked: 5, leftOut: 2, done: 7, total: 7 });
  expect((await runs(all.id)).map((run) => run.article.title).sort()).toEqual([...FIVE].sort());
});

test("an article failing to queue is failed, and those under way go on to the rest, with one email for what they fixed", async () => {
  await fiveThen(["Six", "Seven"], async () => {
    // Past the first five, queuing fails once (inline, enqueue is the job's handler).
    vi.spyOn(handlers, "verifyAllArticle").mockRejectedValueOnce(new Error("The queue went away"));
  });
  replies("Seven", CURRENT);
  const all = await verifiedAll();
  expect(all).toMatchObject({ state: "done", checked: 7, fixed: 1, failed: 1 });
  expect((await runs(all.id)).filter((run) => run.state === "FAILED").map((run) => run.article.title)).toEqual(["Six"]);
  expect(summaries()).toHaveLength(1);
});

test("nothing queued and nothing under way stops it, saying so; with no article left to take up, it's done", async () => {
  for (const title of FIVE) {
    await published(title);
  }
  vi.spyOn(handlers, "verifyAllArticle").mockRejectedValue(new Error("The queue went away"));
  expect(await verifiedAll()).toMatchObject({ state: "done", checked: 5, failed: 5 });
  await published("Six");
  expect(await verifiedAll()).toMatchObject({ state: "stopped", checked: 5, failed: 5, total: 6, reason: "It couldn't start the next article. Verify all again to go on." });
});

test("an article failing to queue as another's end takes up the next one doesn't stop it", async () => {
  const [seats, billing] = [await published("Seats"), await published("Billing")];
  const all = await prisma.verifyAll.create({ data: { projectId: project.id, startedById: owner.id, articleIds: [seats.id, billing.id] } });
  // Billing left to the other's end.
  await prisma.article.update({ where: { id: billing.id }, data: { publishedAt: null } });
  let other = Promise.resolve();
  vi.spyOn(handlers, "verifyAllArticle").mockImplementation(async () => {
    await new Promise<void>((locked) => {
      other = prisma.$transaction(async (tx) => {
        await lockProject(tx, project.id);
        await tx.articleVerification.create({ data: { projectId: project.id, articleId: billing.id, verifyAllId: all.id } });
        locked();
        // Not saved till Seats' failure waits for the project's lock.
        for (let waiting = 0; waiting === 0; ) {
          [{ waiting }] = await prisma.$queryRaw<[{ waiting: number }]>`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        }
      });
    });
    throw new Error("The queue went away");
  });
  await continueVerifyAll(all.id, log);
  await other;
  expect((await runs(all.id)).map((run) => [run.article.title, run.state]).sort()).toEqual([["Billing", "RUNNING"], ["Seats", "FAILED"]]);
  expect(await prisma.verifyAll.findUniqueOrThrow({ where: { id: all.id }, select: { state: true } })).toEqual({ state: "RUNNING" });
  expect(summaries()).toEqual([]);
});

test("what it found says how many fixes still wait: one decided since doesn't", async () => {
  const seats = await published("Seats");
  replies("Seats", OUTDATED);
  const all = await verifiedAll();
  expect(all).toMatchObject({ fixed: 1, waiting: 1 });
  await prisma.codeChangeAction.updateMany({ where: { verification: { articleId: seats.id } }, data: { status: "DISMISSED" } });
  expect(await latestVerifyAll(project.id)).toMatchObject({ fixed: 1, waiting: 0 });
});

test("an article's job throwing (inline, after the rest of the run went on and ended) sends the owners one email, not two", async () => {
  await published("Seats");
  await published("Billing");
  // verifyAll's own check, then one of the two articles' jobs: that one throws.
  aiFailure.onCall = 2;
  model.otherwise(PICK, '{\n "article"');
  model.otherwise(OUTDATED, '{\n "repository"');
  const all = await verifiedAll();
  expect(all).toMatchObject({ state: "done", checked: 2, failed: 1, fixed: 1 });
  expect(summaries()).toHaveLength(1);
});

test("the email names only fixes still waiting: one dismissed while the run went on isn't in it", async () => {
  const seats = await published("Seats");
  await published("Billing");
  await published("Roles");
  replies("Seats", OUTDATED);
  const seatsEnded = jobEnded("Seats");
  replies("Billing", OUTDATED, async () => {
    await seatsEnded;
    await prisma.codeChangeAction.updateMany({ where: { verification: { articleId: seats.id } }, data: { status: "DISMISSED" } });
  });
  replies("Roles", CURRENT);
  await verifiedAll();
  const [summary] = summaries();
  expect(summary!.subject).toBe("Verify all: 1 article out of date");
  expect(summary!.text).toContain("Billing");
  expect(summary!.text).not.toContain("Seats");
});

test("an article whose run by hand stopped (its worker went away) is settled and checked, not left out as being verified", async () => {
  const seats = await published("Seats");
  await prisma.articleVerification.create({ data: { projectId: project.id, articleId: seats.id, startedAt: new Date(Date.now() - 31 * 60_000), createdAt: new Date(Date.now() - 32 * 60_000) } });
  replies("Seats", CURRENT);
  const all = await verifiedAll();
  expect(all).toMatchObject({ state: "done", checked: 1, leftOut: 0 });
  expect(await prisma.articleVerification.findMany({ where: { articleId: seats.id }, orderBy: { createdAt: "asc" }, select: { state: true, verifyAllId: true } })).toEqual([
    { state: "FAILED", verifyAllId: null },
    { state: "DONE", verifyAllId: all.id },
  ]);
});

test("the most read articles first: with credits running out, the ones readers open most are the ones checked", async () => {
  vi.stubEnv("TUTI_CONFIG", creditsOn());
  await published("Seats");
  await fiveThen([]);
  // Created later, read more in the last 30 days.
  const { id } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, title: "Seats" }, select: { id: true } });
  const others = await prisma.article.findMany({ where: { projectId: project.id, id: { not: id } }, select: { id: true } });
  await prisma.articleViewDay.createMany({ data: others.map((article) => ({ articleId: article.id, day: new Date(Date.now() - 86_400_000), views: 40 })) });
  await grantCredits(project.id, "MANUAL", 0.01, { days: null });
  const all = await verifiedAll();
  expect(all).toMatchObject({ state: "stopped", checked: 5, total: 6 });
  expect((await runs(all.id)).map((run) => run.article.title)).not.toContain("Seats");
});

test.each([
  ["Analyse merged pull requests was turned off (Settings → Code changes).", () => prisma.project.update({ where: { id: project.id }, data: { analyseCodeChanges: false } })],
  ["the project has no repository any more (Settings → Integrations → GitHub).", () => prisma.githubRepository.deleteMany({ where: { repoId: installationId } })],
])("Verify turned off mid-run stops it before the next article, saying why: %s", async (why, off) => {
  await fiveThen(["Six"], off);
  const all = await verifiedAll();
  expect(all).toMatchObject({ state: "stopped", checked: 5, total: 6, reason: `It stopped after checking 5 of 6 articles: ${why}` });
  expect(await prisma.articleVerification.count({ where: { verifyAllId: all.id } })).toBe(5);
});
