import { prisma } from "@tuti/db";
import { FEEDBACK_PAGE, IMPORT_RUN, IMPORT_WAITS, importsSettled, NOLT_PAGE, resetNoltPace } from "@tuti/jobs";
import { FAKE_NOLT_KEY, type NoltFake, noltFixtures, type S3Fake, startNoltFake, startS3Fake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { importSummary } from "@/lib/import-parts";
import { createPost } from "@/server/operations/create";
import { getImport, startImport } from "@/server/operations/imports";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";

/** Imports from Nolt (docs/plan.md, Import from Nolt), against the Nolt and S3 fakes. */

let fake: NoltFake;
let s3: S3Fake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  [fake, s3] = await Promise.all([startNoltFake(), startS3Fake()]);
});
afterAll(() => Promise.all([fake.close(), s3.close()]));
const limits = { feedback: { ...FEEDBACK_PAGE }, run: { ...IMPORT_RUN }, waits: { ...IMPORT_WAITS } };
afterEach(() => {
  NOLT_PAGE.commentRequests = 30;
  Object.assign(FEEDBACK_PAGE, limits.feedback);
  Object.assign(IMPORT_RUN, limits.run);
  Object.assign(IMPORT_WAITS, limits.waits);
  vi.useRealTimers();
  resetNoltPace();
});
beforeEach(async () => {
  for (const [name, value] of Object.entries({ ...fake.env, ...s3.env, WEBHOOK_ALLOW_PRIVATE_URLS: "true" })) {
    vi.stubEnv(name, value);
  }
  // Two to a page, so every list (and a post's comments) takes several.
  Object.assign(fake, { fixtures: noltFixtures(), pageSize: 2, listedVotes: "given", onRequest: undefined });
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});

const asOwner = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const start = (parts: string[], key = FAKE_NOLT_KEY) => call(startImport, asOwner(), { source: "nolt", key, parts: parts as never });
async function importParts(parts: string[]) {
  await start(parts);
  await importsSettled();
  return (await call(getImport, asOwner(), {})).import!;
}
const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: { status: number; code: string; message: string }) => ({ status: error.status, code: error.code, message: error.message }));

const usersOf = () =>
  prisma.ssoIdentity.findMany({ where: { projectId: project.id }, orderBy: { externalId: "asc" }, select: { externalId: true, email: true, user: { select: { name: true } } } });
const postsOf = () =>
  prisma.post.findMany({
    where: { projectId: project.id },
    orderBy: { number: "asc" },
    select: {
      title: true,
      body: true,
      status: true,
      visibility: true,
      createdAt: true,
      voteCount: true,
      board: { select: { name: true, postVisibility: true, off: true } },
      author: { select: { name: true } },
      comments: { orderBy: { createdAt: "asc" }, select: { body: true, author: { select: { name: true } } } },
    },
  });

test("a key Nolt refuses is refused, nothing started; Nolt has no team, changelog, help center or inbox to bring", async () => {
  expect(await refusal(start(["contacts"], "not_a_real_key"))).toEqual({ status: 400, code: "bad_key", message: "Nolt didn't accept this API key. Check you copied all of it, or make a new one." });
  expect(await refusal(start(["team", "contacts"]))).toMatchObject({ status: 400, code: "invalid_input", message: "Nolt has no Team to bring" });
  expect(await refusal(start(["contacts", "changelog"]))).toMatchObject({ status: 400, code: "invalid_input", message: "Nolt has no Changelog to bring" });
  expect(await prisma.dataImport.count({ where: { projectId: project.id } })).toBe(0);
});

test("contacts: Nolt's users with an id in the team's app or an address, by that", async () => {
  const done = await importParts(["contacts"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { contacts: { imported: 3, leftOut: {} } } });
  expect(await usersOf()).toEqual([
    { externalId: "app-mira", email: "e2e-nolt-mira@example.com", user: { name: "Mira Fenwick" } },
    // Without an id in the team's app: their address, as Nolt's own.
    { externalId: "nolt:email:e2e-nolt-olive@example.com", email: "e2e-nolt-olive@example.com", user: { name: "Olive Owner" } },
    { externalId: "nolt:email:e2e-nolt-tobias@example.com", email: "e2e-nolt-tobias@example.com", user: { name: "Tobias Quill" } },
  ]);
});

test("feedback: the board comes turned off; posts oldest first with their first comment as their text, statuses, upvotes and comments; what waits for moderation or was rejected stays out", async () => {
  const done = await importParts(["contacts", "feedback"]);
  expect(done.counts).toMatchObject({
    boards: { imported: 1, leftOut: {} },
    posts: { imported: 4, leftOut: { "waiting for moderation": 1, "hidden from the portal": 1 } },
    // Each author's own, and two more: a downvote, and votes by no one Nolt names or with neither id nor address, aren't brought.
    votes: { imported: 6, leftOut: {} },
    comments: { imported: 3, leftOut: { "waiting for moderation": 1 } },
    images: { imported: 2, leftOut: {} },
  });
  // Nolt's API doesn't say who sees the board: turned off (the team's alone) till they turn it on, its posts as the board's.
  const board = { name: "Acme Feedback", postVisibility: "PUBLIC", off: true };
  expect(await postsOf()).toEqual([
    {
      title: "Dark mode",
      body: "Night owls need it.\nEspecially <on> phones.",
      status: "COMPLETED",
      visibility: "PUBLIC",
      createdAt: new Date("2024-01-10T08:00:00.000Z"),
      voteCount: 2,
      board,
      author: { name: "Mira Fenwick" },
      // Nolt's own status-change comment isn't anyone's.
      comments: [
        { body: "Yes please!", author: { name: "Tobias Quill" } },
        { body: "Planning it for June.", author: { name: "Olive Owner" } },
      ],
    },
    expect.objectContaining({ title: "CSV export", body: "For our accountants.", status: "UNDER_REVIEW", voteCount: 2, author: { name: "Tobias Quill" }, comments: [{ body: "On our list, thanks!", author: { name: "Olive Owner" } }] }),
    // A status of the team's own comes as Open; someone with neither id nor address under their name.
    expect.objectContaining({ title: "Keyboard shortcuts", status: "OPEN", voteCount: 1, author: { name: "Juno Park" } }),
    expect.objectContaining({ title: "Quarterly planning", status: "PLANNED", voteCount: 1, author: { name: "Olive Owner" } }),
  ]);
});

test("importing again brings nothing twice", async () => {
  const all = ["contacts", "feedback", "avatars"];
  const first = await importParts(all);
  expect(importSummary(first)).toBe(
    "3 contacts, 1 board, 4 posts, 6 votes, 3 comments, 2 images, 1 profile picture brought across. Left out: 1 post hidden from the portal; 1 post waiting for moderation; 1 comment waiting for moderation.",
  );
  const counted = async () => Promise.all([usersOf(), postsOf(), prisma.vote.count({ where: { projectId: project.id } }), prisma.media.count({ where: { projectId: project.id } })]);
  const before = await counted();
  const again = await importParts(all);
  expect(await counted()).toEqual(before);
  expect(again.counts).toMatchObject({
    contacts: { imported: 0, leftOut: { "already brought across earlier": 3 } },
    posts: { imported: 0, leftOut: { "already brought across earlier": 4 } },
    comments: { imported: 0, leftOut: { "already brought across earlier": 3 } },
  });
});

test("a second board's key makes a board of its own, turned off too; the first stays as the team left it", async () => {
  await importParts(["contacts", "feedback"]);
  await prisma.board.updateMany({ where: { projectId: project.id }, data: { off: false } });
  Object.assign(fake.fixtures, { board: { id: "nb2", name: "Bugs" } });
  for (const post of fake.fixtures.posts) {
    post.id = `bug-${post.id}`;
    post.comments.forEach((comment) => (comment.id = `bug-${String(comment.id)}`));
  }
  const done = await importParts(["contacts", "feedback"]);
  expect(done.counts).toMatchObject({ boards: { imported: 1, leftOut: {} }, posts: { imported: 4 } });
  expect(await prisma.board.findMany({ where: { projectId: project.id }, orderBy: { createdAt: "asc" }, select: { name: true, off: true, _count: { select: { posts: true } } } })).toEqual([
    { name: "Acme Feedback", off: false, _count: { posts: 4 } },
    { name: "Bugs", off: true, _count: { posts: 4 } },
  ]);
});

test("a Nolt board named as a board the team has on with posts of its own comes as a new board, turned off: the team's stays on", async () => {
  await call(createPost, asOwner(), { board: "feature-requests", title: "Our own idea" });
  Object.assign(fake.fixtures, { board: { id: "nb1", name: "Feature requests" } });
  await importParts(["contacts", "feedback"]);
  expect(
    await prisma.board.findMany({ where: { projectId: project.id }, orderBy: { createdAt: "asc" }, select: { name: true, off: true, posts: { orderBy: { number: "asc" }, select: { title: true } } } }),
  ).toEqual([
    { name: "Feature requests", off: false, posts: [{ title: "Our own idea" }] },
    { name: "Feature requests", off: true, posts: [{ title: "Dark mode" }, { title: "CSV export" }, { title: "Keyboard shortcuts" }, { title: "Quarterly planning" }] },
  ]);
});

test("a Nolt board named as the new project's untouched board takes it, turned off", async () => {
  Object.assign(fake.fixtures, { board: { id: "nb1", name: "Feature requests" } });
  await importParts(["contacts", "feedback"]);
  expect(await prisma.board.findMany({ where: { projectId: project.id }, select: { name: true, off: true, _count: { select: { posts: true } } } })).toEqual([
    { name: "Feature requests", off: true, _count: { posts: 4 } },
  ]);
});

test("comments over several pages, each a request's worth, all come and the import ends", async () => {
  // Two to a page (beforeEach): Dark mode and CSV export each need a further request, so the comments step takes pages.
  NOLT_PAGE.commentRequests = 1;
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { comments: { imported: 3, leftOut: { "waiting for moderation": 1 } } } });
  expect(await prisma.comment.count({ where: { post: { projectId: project.id } } })).toBe(3);
});

const lists = () => fake.requests.filter((request) => request.startsWith("NoltPosts")).length;

test("the board's list is read once for all the pages that bring its posts and comments", async () => {
  FEEDBACK_PAGE.posts = 1;
  NOLT_PAGE.commentRequests = 1;
  fake.requests.length = 0;
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { posts: { imported: 4 }, comments: { imported: 3 } } });
  // The start's check, then its three pages.
  expect(lists()).toBe(4);
  // Every page of posts needs the board and its statuses: once, and the start's check of the key by its board.
  expect(fake.requests.filter((request) => request.startsWith("NoltBoard"))).toHaveLength(2);
  expect(fake.requests.filter((request) => request.startsWith("NoltStatuses"))).toHaveLength(1);
});

/** Each time the fake answers with this row, `ms` have gone by (while `when`), by the test's clock. */
function takes(row: Record<string, unknown>, field: string, ms: number, when = () => true) {
  const value = row[field];
  Object.defineProperty(row, field, {
    enumerable: true,
    get: () => {
      if (when()) {
        vi.setSystemTime(Date.now() + ms);
      }
      return value;
    },
  });
}
/** A minute and a half for each of the list's three pages, where a page of the import has three minutes: two of them. */
function slowList() {
  vi.useFakeTimers({ toFake: ["Date"] });
  fake.fixtures.posts.filter((_, i) => i % 2 === 0).forEach((post) => takes(post, "title", 90_000));
  fake.requests.length = 0;
}

test("a board whose list takes longer than a page may read for comes across: the next try goes on from where it got to", async () => {
  slowList();
  // A page is never tried again after a failure: reading on isn't one.
  IMPORT_WAITS.ms = [];
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { posts: { imported: 4 }, comments: { imported: 3 } } });
  expect(lists()).toBe(4);
});

test("a list begun too late in a run is read whole in the next, which reads on for as long as it needs", async () => {
  slowList();
  // The people, read by the import (the start's check has read them once), leave the run a minute for the list.
  fake.fixtures.users[0] = { ...fake.fixtures.users[0] };
  takes(fake.fixtures.users[0]!, "name", 9 * 60_000, () => fake.requests.filter((request) => request.startsWith("NoltUsers")).length === 2);
  // One try to spare, which the run that ends among the list takes.
  IMPORT_WAITS.ms = [0];
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { posts: { imported: 4 }, comments: { imported: 3 } } });
  // The start's check, two pages, then all three from the first.
  expect(lists()).toBe(6);
});

test("a list no run can read whole ends the import, after as many runs as a page has tries", async () => {
  slowList();
  // Over before the list's third page.
  IMPORT_RUN.ms = 0;
  IMPORT_WAITS.ms = [0, 0];
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "failed", error: expect.stringContaining("It kept stopping at the same place"), counts: { contacts: { imported: 3 } } });
  // The start's check, then two pages in each of three runs.
  expect(lists()).toBe(7);
});

const votesOf = async () =>
  (
    await prisma.vote.findMany({ where: { projectId: project.id }, orderBy: [{ post: { number: "asc" } }, { user: { name: "asc" } }], select: { post: { select: { title: true } }, user: { select: { name: true } } } })
  ).map((vote) => [vote.post.title, vote.user.name]);
/** CSV export has two votes, a page's; Dark mode five, over three. */
const VOTES = [
  ["Dark mode", "Mira Fenwick"],
  ["Dark mode", "Tobias Quill"],
  ["CSV export", "Olive Owner"],
  ["CSV export", "Tobias Quill"],
  ["Keyboard shortcuts", "Juno Park"],
  ["Quarterly planning", "Olive Owner"],
];

test("votes that come with the list of posts aren't asked for post by post: only those of one with more than a page of them", async () => {
  fake.requests.length = 0;
  await importParts(["contacts", "feedback"]);
  expect(await votesOf()).toEqual(VOTES);
  expect(lists()).toBe(4);
  // CSV export's once, to see that the list says the same, then Dark mode's three pages.
  expect(fake.requests.filter((request) => request.startsWith("NoltVotes")).map((request) => (JSON.parse(request.slice("NoltVotes ".length)) as { id: string }).id)).toEqual(["np2", "np1", "np1", "np1"]);
});

test.each(["refused", "too complex", "rate limited", "broken", "left out", "empty", "cut off at one", "without the last", "without voters"] as const)("where a list of posts asked for their votes answers with them %s, none is missed", async (listedVotes) => {
  fake.listedVotes = listedVotes;
  // Dark mode's only vote but its author's: cut off at one, the list is right of it, and not of CSV export's two.
  fake.fixtures.posts[0]!.votes = fake.fixtures.posts[0]!.votes.slice(1, 2);
  fake.requests.length = 0;
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { posts: { imported: 4 }, votes: { imported: 6 }, comments: { imported: 3 } } });
  expect(await votesOf()).toEqual(VOTES);
  // One request for the votes too, refused (a rate limit is tried again, once), and never again in the run.
  const failed = { refused: 1, "too complex": 1, "rate limited": 2, broken: 1 } as Partial<Record<typeof listedVotes, number>>;
  expect(lists()).toBe(4 + (failed[listedVotes] ?? 0));
});

test("a page that failed is read without votes in the list, whatever was wrong with them", async () => {
  // No list where there should be one: nothing Nolt says is wrong, so the page fails.
  fake.listedVotes = "null";
  IMPORT_WAITS.ms = [0];
  expect(await importParts(["contacts", "feedback"])).toMatchObject({ state: "running" });
  // Looking at it goes on with it, its wait over.
  await importsSettled();
  expect((await call(getImport, asOwner(), {})).import).toMatchObject({ state: "done", error: null, counts: { posts: { imported: 4 }, votes: { imported: 6 }, comments: { imported: 3 } } });
  expect(await votesOf()).toEqual(VOTES);
});

test.each([
  // The start's check, then the list's three pages for the posts, for the votes and for the comments.
  ["given", 10],
  // Each of those runs asks once more; the votes' reads one page.
  ["refused", 11],
  ["empty", 8],
] as const)("a run that begins among the votes brings the rest of them; the list, asked for votes, answers with them %s: it's read whole for them only when they come with it", async (listedVotes, requests) => {
  fake.listedVotes = listedVotes;
  // Its author's, on the newest post: the list's first page shows whether votes come with it.
  const newest = fake.fixtures.posts.at(-1)!;
  newest.votes = [{ type: "UP", user: newest.comments[0]!.user }];
  fake.requests.length = 0;
  // Each page a run of its own.
  IMPORT_RUN.ms = 0;
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { votes: { imported: 6 }, comments: { imported: 3 } } });
  expect(await votesOf()).toEqual(VOTES);
  expect(lists()).toBe(requests);
});

test.each([
  // With its votes: two and a half minutes, more than a page of the import may read for, and the run's over then. No try to spare.
  { board: "too long to read with them", run: 0, waits: [], withVotes: 25_000, without: 0 },
  // Two minutes without votes, the run's whole time: the run that asks for them ends first, and the next doesn't ask.
  { board: "that only just fits without them", run: 120_000, waits: [0], withVotes: 45_000, without: 20_000 },
])("where Nolt is slow to give votes with the list, a board $board comes across all the same", async ({ run, waits, withVotes, without }) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // Six pages of posts.
  fake.pageSize = 1;
  IMPORT_RUN.ms = run;
  IMPORT_WAITS.ms = waits;
  fake.onRequest = (query) => {
    if (query.startsWith("query NoltPosts")) {
      vi.setSystemTime(Date.now() + (query.includes("votes(") ? withVotes : without));
    }
  };
  expect(await importParts(["contacts", "feedback"])).toMatchObject({ state: "done", error: null, counts: { posts: { imported: 4 }, votes: { imported: 6 }, comments: { imported: 3 } } });
  expect(await votesOf()).toEqual(VOTES);
});

test("an SSO user whose id is an address and someone who only typed that address are two people, each with their own posts", async () => {
  const jane = "e2e-nolt-jane@example.com";
  fake.fixtures.users.push({ ssoId: jane, name: "Jane Signed In", email: jane, image: null }, { ssoId: null, name: "Jane Typed", email: jane, image: null });
  const [, csv, , keys] = fake.fixtures.posts;
  csv!.comments[0]!.user = { ssoId: jane, name: "Jane Signed In", email: jane, image: null };
  keys!.comments[0]!.user = { ssoId: null, name: "Jane Typed", email: jane, image: null };
  await importParts(["contacts", "feedback"]);
  expect((await usersOf()).filter((user) => user.email === jane)).toEqual([
    { externalId: jane, email: jane, user: { name: "Jane Signed In" } },
    { externalId: `nolt:email:${jane}`, email: jane, user: { name: "Jane Typed" } },
  ]);
  const authors = await prisma.post.findMany({ where: { projectId: project.id, title: { in: ["CSV export", "Keyboard shortcuts"] } }, orderBy: { number: "asc" }, select: { title: true, author: { select: { name: true } } } });
  expect(authors).toEqual([
    { title: "CSV export", author: { name: "Jane Signed In" } },
    { title: "Keyboard shortcuts", author: { name: "Jane Typed" } },
  ]);
});

test("statuses: Nolt's own by their type (completed → Completed; archived, merged → Closed; unassigned → Open), the team's own by name", async () => {
  const statusOf: Record<string, string> = { np1: "s-shipped", np2: "s-archived", np4: "s-merged", np6: "s-open" };
  fake.fixtures.posts.forEach((post) => (post.statusId = statusOf[post.id] ?? post.statusId));
  await importParts(["contacts", "feedback"]);
  expect((await postsOf()).map((post) => [post.title, post.status])).toEqual([
    // "Shipped" by its name would be Open: its type makes it Completed.
    ["Dark mode", "COMPLETED"],
    ["CSV export", "CLOSED"],
    ["Keyboard shortcuts", "CLOSED"],
    ["Quarterly planning", "OPEN"],
  ]);
});

test("two Nolt boards of the same name, the first still off, are two boards, each with its own posts", async () => {
  await importParts(["contacts", "feedback"]);
  // A second board's key, its board named as the first: the first was never turned on.
  Object.assign(fake.fixtures, { board: { id: "nb2", name: "Acme Feedback" } });
  for (const post of fake.fixtures.posts) {
    post.id = `two-${post.id}`;
    post.title = `${String(post.title)} (two)`;
    post.comments.forEach((comment) => (comment.id = `two-${String(comment.id)}`));
  }
  await importParts(["contacts", "feedback"]);
  expect(await prisma.board.findMany({ where: { projectId: project.id }, orderBy: [{ createdAt: "asc" }, { slug: "asc" }], select: { name: true, off: true, posts: { orderBy: { number: "asc" }, select: { title: true } } } })).toEqual([
    { name: "Acme Feedback", off: true, posts: ["Dark mode", "CSV export", "Keyboard shortcuts", "Quarterly planning"].map((title) => ({ title })) },
    { name: "Acme Feedback", off: true, posts: ["Dark mode", "CSV export", "Keyboard shortcuts", "Quarterly planning"].map((title) => ({ title: `${title} (two)` })) },
  ]);
});
