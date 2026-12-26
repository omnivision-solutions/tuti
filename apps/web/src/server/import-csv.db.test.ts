import { fileKey } from "@tuti/content/media";
import { prisma } from "@tuti/db";
import { continueImport, CSV_PAGE, handlers, IMPORT_KEY, IMPORT_RUN, IMPORT_SOURCES, importsSettled } from "@tuti/jobs";
import { sealValue } from "@tuti/shared/signed";
import { type ModelFake, type S3Fake, startModelFake, startS3Fake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { csvMapping, getImport, startImport } from "@/server/operations/imports";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";

/** Imports from CSV files (docs/plan.md, Level with UserJot, CSV import), against the S3 and model fakes. */

let s3: S3Fake;
let model: ModelFake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  [s3, model] = await Promise.all([startS3Fake(), startModelFake()]);
});
afterAll(() => Promise.all([s3.close(), model.close()]));
afterEach(() => model.done());
beforeEach(async () => {
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
  // No AI provider, unless a test sets the model fake's.
  for (const name of Object.keys(model.env)) {
    vi.stubEnv(name, "");
  }
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});

const asOwner = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: { status: number; code: string; message: string }) => ({ status: error.status, code: error.code, message: error.message }));

/** An uploaded CSV file, as uploads.finish keeps one. */
async function upload(text: string, name = "file.csv") {
  const media = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: text.length, status: "READY", filename: name } });
  s3.objects.set(fileKey(media.id), { body: Buffer.from(text), contentType: "text/csv" });
  return media.id;
}

const PEOPLE = "Email,Name,Company,Plan\ne2e-ann@example.com,Ann Lee,Acme,pro\nE2E-BO@example.com,Bo Kim,,free\n";
const POSTS = [
  "Title,Details,Board,Status,Created,Author email,Voters,Tags",
  'Dark mode,"Night owls, mostly.\nOn phones too.",Ideas,Shipped,2024-01-10,e2e-ann@example.com,"e2e-bo@example.com, e2e-cy@example.com",UI; Mobile',
  "CSV export,For accountants.,,In progress,2024-02-01,e2e-bo@example.com,e2e-ann@example.com,",
].join("\r\n");
const COMMENTS = "Post,Author,Comment,Date\nDark mode,e2e-bo@example.com,Yes please!,2024-01-11\ncsv export,e2e-ann@example.com,Me too,2024-02-02\nNo such post,e2e-ann@example.com,Lost,2024-02-03\n";

async function importAll() {
  const csv = {
    people: { mediaId: await upload(PEOPLE), fields: ["email", "name", "company", "property"] },
    posts: { mediaId: await upload(POSTS), fields: ["title", "details", "board", "status", "createdAt", "authorEmail", "voters", "tags"] },
    comments: { mediaId: await upload(COMMENTS), fields: ["post", "authorEmail", "text", "createdAt"] },
  };
  await call(startImport, asOwner(), { source: "csv", key: "", parts: ["contacts", "feedback"], publicPosts: true, csv });
  await importsSettled();
  return (await call(getImport, asOwner(), {})).import!;
}

test("the mapping: the decision model's, from the header and three rows only, each field once", async () => {
  for (const [name, value] of Object.entries(model.env)) {
    vi.stubEnv(name, value);
  }
  const id = await upload("Subject,Body,Upvoted by,Row\nA,a,e2e-x@example.com,1\nB,b,,2\nC,c,,3\nFourth row,d,,4\n");
  const options = ["id", "title", "details", "board", "status", "createdAt", "authorEmail", "voters", "tags", "none"];
  const choice = (field: string) => ({ ...Object.fromEntries(options.map((option) => [option, 0.01])), [field]: 0.9 });
  model.decide({ column_1: choice("title"), column_2: choice("details"), column_3: choice("voters"), column_4: { ...choice("title"), title: 0.5 } });
  expect(await call(csvMapping, asOwner(), { mediaId: id, kind: "posts" })).toEqual({
    columns: [
      { name: "Subject", field: "title", values: ["A", "B", "C"] },
      { name: "Body", field: "details", values: ["a", "b", "c"] },
      { name: "Upvoted by", field: "voters", values: ["e2e-x@example.com", "", ""] },
      // Picked as the title too, less likely: left out.
      { name: "Row", field: null, values: ["1", "2", "3"] },
    ],
    fields: ["id", "title", "details", "board", "status", "createdAt", "authorEmail", "voters", "tags"],
    rows: 4,
    by: "model",
  });
  expect(JSON.stringify(model.decisions.at(-1)!.state)).not.toContain("Fourth row");
});

test("the mapping without the decision model: by the columns' names", async () => {
  const id = await upload(PEOPLE);
  const asked = model.decisions.length;
  expect(await call(csvMapping, asOwner(), { mediaId: id, kind: "people" })).toMatchObject({
    columns: [{ field: "email" }, { field: "name" }, { field: "company" }, { name: "Plan", field: "property" }],
    by: "names",
  });
  expect(model.decisions.length).toBe(asked);
});

test("people, posts with their voters, tags and statuses, and comments; importing again brings nothing twice", async () => {
  // A tag the project has already, whatever its case, is the one posts get.
  await prisma.postTag.create({ data: { projectId: project.id, name: "ui" } });
  const first = await importAll();
  expect(first).toMatchObject({ state: "done", error: null });
  expect(first.counts).toMatchObject({
    // The two people, then Cy, a voter with no row of their own.
    contacts: { imported: 3, leftOut: {} },
    boards: { imported: 2, leftOut: {} },
    posts: { imported: 2, leftOut: {} },
    // Each author's own, two voters on Dark mode and one on CSV export.
    votes: { imported: 5, leftOut: {} },
    comments: { imported: 2, leftOut: { "on posts left out": 1 } },
  });
  const users = await prisma.ssoIdentity.findMany({ where: { projectId: project.id }, orderBy: { email: "asc" }, select: { email: true, properties: true, user: { select: { name: true } } } });
  expect(users).toEqual([
    { email: "e2e-ann@example.com", properties: { company: "Acme", Plan: "pro" }, user: { name: "Ann Lee" } },
    { email: "e2e-bo@example.com", properties: { Plan: "free" }, user: { name: "Bo Kim" } },
    { email: "e2e-cy@example.com", properties: {}, user: expect.anything() },
  ]);
  const posts = await prisma.post.findMany({
    where: { projectId: project.id },
    orderBy: { number: "asc" },
    select: {
      title: true,
      body: true,
      status: true,
      createdAt: true,
      voteCount: true,
      board: { select: { name: true } },
      author: { select: { ssoIdentity: { select: { email: true } } } },
      taggings: { orderBy: { tag: { createdAt: "asc" } }, select: { tag: { select: { name: true } } } },
      comments: { select: { body: true, author: { select: { ssoIdentity: { select: { email: true } } } } } },
    },
  });
  expect(await prisma.postTag.count({ where: { projectId: project.id } })).toBe(2);
  expect(posts).toEqual([
    {
      title: "Dark mode",
      body: "Night owls, mostly.\nOn phones too.",
      status: "COMPLETED",
      createdAt: new Date("2024-01-10T00:00:00.000Z"),
      voteCount: 3,
      board: { name: "Ideas" },
      author: { ssoIdentity: { email: "e2e-ann@example.com" } },
      taggings: [{ tag: { name: "ui" } }, { tag: { name: "Mobile" } }],
      comments: [{ body: "Yes please!", author: { ssoIdentity: { email: "e2e-bo@example.com" } } }],
    },
    {
      title: "CSV export",
      body: "For accountants.",
      status: "IN_PROGRESS",
      createdAt: new Date("2024-02-01T00:00:00.000Z"),
      voteCount: 2,
      // Posts without a board: in one named so (the new project's untouched board, renamed).
      board: { name: "Feedback" },
      author: { ssoIdentity: { email: "e2e-bo@example.com" } },
      taggings: [],
      // Found by its title, whatever its case.
      comments: [{ body: "Me too", author: { ssoIdentity: { email: "e2e-ann@example.com" } } }],
    },
  ]);

  const tables = async () => [await prisma.user.count(), await prisma.post.count(), await prisma.vote.count(), await prisma.comment.count(), await prisma.postTagging.count(), await prisma.board.count()];
  const before = await tables();
  const again = await importAll();
  expect(again.counts).toMatchObject({ contacts: { imported: 0 }, posts: { imported: 0 }, votes: { imported: 0 }, comments: { imported: 0 } });
  expect(await tables()).toEqual(before);
});

const startCsv = async (files: object) => {
  await call(startImport, asOwner(), { source: "csv", key: "", parts: ["contacts", "feedback"], publicPosts: true, csv: files });
  await importsSettled();
  return (await call(getImport, asOwner(), {})).import!;
};
const commentsOn = () =>
  prisma.post.findMany({ where: { projectId: project.id }, orderBy: { number: "asc" }, select: { title: true, voteCount: true, comments: { orderBy: { body: "asc" }, select: { body: true } } } });

test("posts with an id column: comments find them by id within their own posts file, or by title in a later import", async () => {
  const posts = { mediaId: await upload("ID,Title\n17,Dark mode\n18,CSV export\n"), fields: ["id", "title"] };
  await startCsv({ posts, comments: { mediaId: await upload("Post,Comment\nDark mode,By title\n17,By id\n"), fields: ["post", "text"] } });
  // A comments file alone, later: by the titles of the posts the first import brought; an id means nothing without its file.
  const later = await startCsv({ comments: { mediaId: await upload("Post,Comment\n18,Later by id\ncsv  EXPORT,Later by title\n"), fields: ["post", "text"] } });
  expect(later.counts.comments).toEqual({ imported: 1, leftOut: { "on posts left out": 1 } });
  expect(await commentsOn()).toEqual([
    { title: "Dark mode", voteCount: 1, comments: [{ body: "By id" }, { body: "By title" }] },
    { title: "CSV export", voteCount: 1, comments: [{ body: "Later by title" }] },
  ]);
});

test("two spreadsheets numbering their posts alike stay apart, each with its own votes and comments; a file repeating an id keeps each row", async () => {
  const file = (rows: string) => ({ mediaId: "", text: `ID,Title,Voters\n${rows}` });
  const first = file("1,Dark mode,e2e-ann@example.com\n2,CSV export,\n");
  await startCsv({
    posts: { mediaId: await upload(first.text), fields: ["id", "title", "voters"] },
    comments: { mediaId: await upload("Post,Comment\n1,On dark mode\n"), fields: ["post", "text"] },
  });
  // Another tool's export: the same numbers, other posts, and one id given three times (one of them as "a#2").
  const second = file("1,Webhooks,e2e-bo@example.com\na,Zapier,\na,Slack,\na#2,Teams,\n");
  await startCsv({
    posts: { mediaId: await upload(second.text), fields: ["id", "title", "voters"] },
    comments: { mediaId: await upload("Post,Comment\n1,On webhooks\n"), fields: ["post", "text"] },
  });
  const expected = [
    { title: "Dark mode", voteCount: 2, comments: [{ body: "On dark mode" }] },
    { title: "CSV export", voteCount: 1, comments: [] },
    { title: "Webhooks", voteCount: 2, comments: [{ body: "On webhooks" }] },
    { title: "Zapier", voteCount: 1, comments: [] },
    { title: "Slack", voteCount: 1, comments: [] },
    { title: "Teams", voteCount: 1, comments: [] },
  ];
  expect(await commentsOn()).toEqual(expected);
  // The second file again: nothing doubled.
  await startCsv({ posts: { mediaId: await upload(second.text), fields: ["id", "title", "voters"] } });
  expect(await commentsOn()).toEqual(expected);
});

test("a comment naming its post by title is on this import's own post of that title, before an earlier import's", async () => {
  const comment = (text: string) => upload(`Post,Comment\nDark mode,${text}\n`);
  await startCsv({ posts: { mediaId: await upload("ID,Title\n1,Dark mode\n"), fields: ["id", "title"] }, comments: { mediaId: await comment("On the first"), fields: ["post", "text"] } });
  await startCsv({ posts: { mediaId: await upload("ID,Title\n7,Dark mode\n"), fields: ["id", "title"] }, comments: { mediaId: await comment("On the second"), fields: ["post", "text"] } });
  expect(await commentsOn()).toEqual([
    { title: "Dark mode", voteCount: 1, comments: [{ body: "On the first" }] },
    { title: "Dark mode", voteCount: 1, comments: [{ body: "On the second" }] },
  ]);
});

test("comments imported with their posts, by id or by title, are the same comments imported again alone by title", async () => {
  const posts = { mediaId: await upload("ID,Title\n17,Dark mode\n"), fields: ["id", "title"] };
  await startCsv({ posts, comments: { mediaId: await upload("Post,Comment\n17,Nice\nDark mode,Also\n"), fields: ["post", "text"] } });
  const again = await startCsv({ comments: { mediaId: await upload("Post,Comment\nDark mode,Nice\ndark  MODE,Also\n"), fields: ["post", "text"] } });
  expect(again.counts.comments).toEqual({ imported: 0, leftOut: { "already brought across earlier": 2 } });
  expect(await commentsOn()).toEqual([{ title: "Dark mode", voteCount: 1, comments: [{ body: "Also" }, { body: "Nice" }] }]);
});

test("the same comment on two spreadsheets' post 1 is two comments, one on each", async () => {
  const comments = async () => ({ mediaId: await upload("Post,Author,Comment,Date\n1,e2e-ann@example.com,+1,2024-01-11\n"), fields: ["post", "authorEmail", "text", "createdAt"] });
  await startCsv({ posts: { mediaId: await upload("ID,Title\n1,Dark mode\n"), fields: ["id", "title"] }, comments: await comments() });
  await startCsv({ posts: { mediaId: await upload("ID,Title\n1,Webhooks\n"), fields: ["id", "title"] }, comments: await comments() });
  expect(await commentsOn()).toEqual([
    { title: "Dark mode", voteCount: 1, comments: [{ body: "+1" }] },
    { title: "Webhooks", voteCount: 1, comments: [{ body: "+1" }] },
  ]);
});

test("people and comments come a page at a time, each page its own run: resumed mid-comments, each comes once", async () => {
  const was = { ...CSV_PAGE, ms: IMPORT_RUN.ms };
  Object.assign(CSV_PAGE, { rows: 1, big: 1 });
  IMPORT_RUN.ms = 0;
  onTestFinished(() => {
    Object.assign(CSV_PAGE, { rows: was.rows, big: was.big });
    IMPORT_RUN.ms = was.ms;
  });
  const comments = { mediaId: await upload("Post,Comment,Date\nDark mode,First,2024-01-11\nDark mode,Second,2024-01-12\nCSV export,Third,2024-02-02\n"), fields: ["post", "text", "createdAt"] };
  const state = { files: { comments } };
  const posts = { mediaId: await upload(POSTS), fields: ["title", "details", "board", "status", "createdAt", "authorEmail", "voters", "tags"] };
  const done = await startCsv({ people: { mediaId: await upload(PEOPLE), fields: ["email", "name", "company", "property"] }, posts, comments });
  expect(done.counts).toMatchObject({ contacts: { imported: 3, leftOut: {} }, comments: { imported: 3, leftOut: {} } });
  // The comments' reader from its second page: the rest, oldest first, on the posts the import brought.
  const { read } = IMPORT_SOURCES.CSV.connect("csv", { deadline: Date.now() + 60_000, state, projectId: project.id });
  const second = await read.comments!("1");
  expect(second.items.map((comment) => comment.content)).toEqual(["<p>Second</p>"]);
  expect(second.next).toBe("2");
  expect((await read.comments!("2")).next).toBeNull();
});

test("posts and comments of one date are listed in the file's order", async () => {
  const names = Array.from({ length: 30 }, (_, i) => `Number ${i}`);
  await startCsv({
    posts: { mediaId: await upload(`Title,Created\n${names.map((name) => `${name},2024-01-10\n`).join("")}`), fields: ["title", "createdAt"] },
    comments: { mediaId: await upload(`Post,Comment,Date\n${names.map((name) => `Number 0,${name},2024-01-11\n`).join("")}`), fields: ["post", "text", "createdAt"] },
  });
  // As the app lists them: by date, then id.
  const orderBy = [{ createdAt: "asc" as const }, { id: "asc" as const }];
  expect((await prisma.post.findMany({ where: { projectId: project.id }, orderBy })).map((post) => post.title)).toEqual(names);
  expect((await prisma.comment.findMany({ where: { projectId: project.id }, orderBy })).map((comment) => comment.body)).toEqual(names);
});

test("a page the database refuses halfway leaves nothing behind, and goes on with each row once: repeated people, strangers, guests, voters and tags", async () => {
  const posts = [
    "Title,Author email,Voters,Tags",
    // Voters: the author, one twice, and one the people file doesn't have. Of one post's spellings of a tag, the last is made.
    'Dark mode,E2E-ANN@example.com,"e2e-ann@example.com, e2e-bo@example.com, E2E-BO@example.com, e2e-cy@example.com","UI, ui"',
    "Webhooks,e2e-dee@example.com,,Ui",
    "Zapier,E2E-Dee@example.com,,API",
    "Slack,,,",
    "Teams,,,",
  ].join("\n");
  // The database refuses the last comment's record: the page's comments are written by then.
  await prisma.$executeRaw`CREATE FUNCTION refuse() RETURNS trigger AS $$ BEGIN
    IF NEW.kind = 'comment' AND (SELECT count(*) FROM comment WHERE "projectId" = NEW."projectId") = 3 THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`;
  await prisma.$executeRaw`CREATE TRIGGER refuse BEFORE INSERT ON imported_record FOR EACH ROW EXECUTE FUNCTION refuse()`;
  const lift = () => prisma.$executeRaw`DROP FUNCTION IF EXISTS refuse CASCADE`;
  onTestFinished(() => void lift());
  const stopped = await startCsv({
    people: { mediaId: await upload("Email,Name,Company\ne2e-ann@example.com,Ann Lee,Acme\nE2E-ANN@example.com,Someone else,Globex\ne2e-bo@example.com,Bo Kim,ACME\n"), fields: ["email", "name", "company"] },
    posts: { mediaId: await upload(posts), fields: ["title", "authorEmail", "voters", "tags"] },
    comments: { mediaId: await upload("Post,Author,Comment\nDark mode,e2e-bo@example.com,Yes\nDark mode,e2e-bo@example.com,Yes\nSlack,,Me too\n"), fields: ["post", "authorEmail", "text"] },
  });
  expect(stopped).toMatchObject({ state: "running", resumesAt: expect.any(String) });
  expect(await prisma.comment.count({ where: { projectId: project.id } })).toBe(0);
  await lift();
  await prisma.dataImport.updateMany({ where: { projectId: project.id }, data: { resumeAt: new Date(Date.now() - 1000) } });
  await handlers.resumeImports({}, { info: () => {}, warn: () => {} });
  await importsSettled();
  const done = (await call(getImport, asOwner(), {})).import!;
  expect(done).toMatchObject({ state: "done", counts: { contacts: { imported: 4 }, posts: { imported: 5, leftOut: {} }, votes: { imported: 7, leftOut: {} }, comments: { imported: 3, leftOut: {} } } });

  const author = { select: { id: true, name: true, ssoIdentity: { select: { email: true } } } };
  const made = await prisma.post.findMany({
    where: { projectId: project.id },
    orderBy: { number: "asc" },
    select: { number: true, title: true, voteCount: true, commentCount: true, author, votes: { select: { user: { select: { ssoIdentity: { select: { email: true } } } } } }, taggings: { select: { tag: { select: { name: true } } } } },
  });
  expect(made.map((post) => [post.number, post.title, post.author.ssoIdentity!.email, post.voteCount, post.commentCount, post.taggings.map(({ tag }) => tag.name).join()])).toEqual([
    [1, "Dark mode", "e2e-ann@example.com", 3, 2, "ui"],
    [2, "Webhooks", "e2e-dee@example.com", 1, 0, "ui"],
    [3, "Zapier", "e2e-dee@example.com", 1, 0, "API"],
    [4, "Slack", null, 1, 1, ""],
    [5, "Teams", null, 1, 0, ""],
  ]);
  expect(made[0]!.votes.map(({ user }) => user.ssoIdentity!.email).sort()).toEqual(["e2e-ann@example.com", "e2e-bo@example.com", "e2e-cy@example.com"]);
  // One stranger wrote two posts; nobody named wrote the others, each someone of their own.
  expect(made[1]!.author.id).toBe(made[2]!.author.id);
  expect(made[3]!.author.id).not.toBe(made[4]!.author.id);
  // Both companies' spellings are one, with both people.
  expect(await prisma.company.findMany({ where: { projectId: project.id }, select: { name: true, _count: { select: { members: true } } } })).toEqual([{ name: "Acme", _count: { members: 2 } }]);
});

test("a row the database refuses holds back no more than its own small page: the rows before it come, and the import waits there", async () => {
  // A character Postgres doesn't take, in the 41st title.
  const rows = Array.from({ length: 60 }, (_, i) => (i === 40 ? "Post 40\u0000" : `Post ${i}`));
  const stopped = await startCsv({ posts: { mediaId: await upload(`Title\n${rows.join("\n")}\n`), fields: ["title"] } });
  expect(stopped).toMatchObject({ state: "running", resumesAt: expect.any(String), counts: { posts: { imported: 25, leftOut: {} }, votes: { imported: 25 } } });
  const made = await prisma.post.findMany({ where: { projectId: project.id }, orderBy: { number: "asc" }, select: { number: true, title: true } });
  expect(made).toEqual(rows.slice(0, 25).map((title, i) => ({ number: i + 1, title })));
});

test("the same upload imported again with its columns mapped otherwise is read by the new mapping", async () => {
  const mediaId = await upload("Title,Summary,Details\nDark mode,Night owls,On phones too\n");
  await startCsv({ posts: { mediaId, fields: ["title", "details", null] } });
  await startCsv({ posts: { mediaId, fields: [null, "title", "details"] } });
  expect(await prisma.post.findMany({ where: { projectId: project.id }, orderBy: { number: "asc" }, select: { title: true, body: true } })).toEqual([
    { title: "Dark mode", body: "Night owls" },
    { title: "Night owls", body: "On phones too" },
  ]);
});

test("what a page marks on its posts isn't there when the same upload is read again", async () => {
  const posts = { mediaId: await upload("Title\nDark mode\n"), fields: ["title"] };
  const read = async () => (await IMPORT_SOURCES.CSV.connect("csv", { deadline: Date.now() + 60_000, state: { files: { posts } }, projectId: project.id }).read.posts!(null)).items;
  // As importing a page does (postsPage), on a post held for approval.
  (await read())[0]!.held = true;
  expect((await read())[0]!.held).toBeUndefined();
});

test("comments uploaded before the posts they name are here come on them when that upload is imported again", async () => {
  const comments = { mediaId: await upload("Post,Comment\nDark mode,Yes please\n"), fields: ["post", "text"] };
  expect((await startCsv({ comments })).counts.comments).toEqual({ imported: 0, leftOut: { "on posts left out": 1 } });
  await startCsv({ posts: { mediaId: await upload("Title\nDark mode\n"), fields: ["title"] } });
  await startCsv({ comments });
  expect(await commentsOn()).toEqual([{ title: "Dark mode", voteCount: 1, comments: [{ body: "Yes please" }] }]);
});

test("a file that can't be read any more fails the import for good, saying why", async () => {
  const mediaId = await upload("Email\ne2e-ann@example.com\n");
  // Replaced since the start checked it (as only storage could): its rows no longer fit its header.
  s3.objects.set(fileKey(mediaId), { body: Buffer.from("Email,Name\ne2e-ann@example.com\n"), contentType: "text/csv" });
  const started = await prisma.dataImport.create({
    data: { projectId: project.id, source: "CSV", startedById: owner.id, apiKey: sealValue(IMPORT_KEY, "csv"), parts: ["contacts"], step: "contacts", sourceState: { files: { people: { mediaId, fields: ["email", "name"] } } } },
  });
  await continueImport(started.id, { info: () => {}, warn: () => {} });
  await importsSettled();
  expect(await prisma.dataImport.findUniqueOrThrow({ where: { id: started.id }, select: { state: true, error: true, resumeAt: true } })).toEqual({
    state: "FAILED",
    error: "Row 2 has a different number of columns from the header (2). Start it again to go on: what came across already is skipped.",
    resumeAt: null,
  });
});

test("a file that can't be read, or a mapping that can't be used, is refused, saying why; nothing starts", async () => {
  const ragged = await upload("Title,Status\nA,open\nB\n");
  const good = await upload(POSTS);
  const start = (csv: object) => refusal(call(startImport, asOwner(), { source: "csv", key: "", parts: ["contacts", "feedback"], csv }));
  expect(await refusal(call(csvMapping, asOwner(), { mediaId: ragged, kind: "posts" }))).toEqual({
    status: 400,
    code: "bad_file",
    message: "The posts file: Row 3 has a different number of columns from the header (2).",
  });
  expect(await start({ posts: { mediaId: ragged, fields: ["title", "status"] } })).toMatchObject({ status: 400, code: "bad_file" });
  expect(await start({ posts: { mediaId: good, fields: ["details", "board", null, null, null, null, null, null] } })).toEqual({
    status: 400,
    code: "bad_mapping",
    message: "The posts file: Pick the column for “title”.",
  });
  expect(await start({ posts: { mediaId: await upload("Title,Details\nA,a\n,b\n"), fields: ["title", "details"] } })).toEqual({
    status: 400,
    code: "bad_file",
    message: "The posts file: Row 3 has no “title”.",
  });
  const longPlan = { people: { mediaId: await upload(`Email,Plan\ne2e-ann@example.com,${"x".repeat(201)}\n`), fields: ["email", "property"] } };
  expect(await refusal(call(startImport, asOwner(), { source: "csv", key: "", parts: ["contacts"], csv: longPlan }))).toEqual({
    status: 400,
    code: "bad_file",
    message: "The people file: Row 2: a property is over 200 characters.",
  });
  const twoPlans = { people: { mediaId: await upload("Email,Plan,Plan \ne2e-ann@example.com,pro,free\n"), fields: ["email", "property", "property"] } };
  expect(await refusal(call(startImport, asOwner(), { source: "csv", key: "", parts: ["contacts"], csv: twoPlans }))).toEqual({
    status: 400,
    code: "bad_mapping",
    message: "The people file: Two columns would be the property “Plan”: rename one, or leave it out.",
  });
  // Another project's upload, or one that isn't a CSV file, isn't there.
  const other = await createProject(owner);
  const theirs = await prisma.media.create({ data: { projectId: other.id, uploaderId: owner.id, size: 4, status: "READY", filename: "x.csv" } });
  expect(await refusal(call(csvMapping, asOwner(), { mediaId: theirs.id, kind: "posts" }))).toMatchObject({ status: 404 });
  expect(await refusal(call(csvMapping, asOwner(), { mediaId: await upload("a\n1\n", "notes.txt"), kind: "posts" }))).toMatchObject({ status: 404 });
  expect(await start({})).toMatchObject({ status: 400, code: "invalid_input", message: "Upload a CSV file" });
  expect(await start({ people: { mediaId: await upload(PEOPLE), fields: ["email", null, null, null] } })).toMatchObject({
    status: 400,
    code: "invalid_input",
    message: "Feedback needs a posts or comments file",
  });
  expect(await refusal(call(startImport, asOwner(), { source: "nolt", key: "nolt-key", parts: ["contacts"], csv: { posts: { mediaId: good, fields: [] } } }))).toMatchObject({
    status: 400,
    code: "invalid_input",
    message: "Nolt takes no CSV files",
  });
  expect(await prisma.dataImport.count({ where: { projectId: project.id } })).toBe(0);
});
