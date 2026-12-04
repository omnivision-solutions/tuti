import { fileKey } from "@tuti/content/media";
import { prisma } from "@tuti/db";
import { continueImport, IMPORT_KEY, importsSettled } from "@tuti/jobs";
import { sealValue } from "@tuti/shared/signed";
import { type ModelFake, type S3Fake, startModelFake, startS3Fake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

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
  const id = await upload("Subject,Body,Upvoted by,Row\nA,a,x@example.com,1\nB,b,,2\nC,c,,3\nFourth row,d,,4\n");
  const options = ["id", "title", "details", "board", "status", "createdAt", "authorEmail", "voters", "tags", "none"];
  const choice = (field: string) => ({ ...Object.fromEntries(options.map((option) => [option, 0.01])), [field]: 0.9 });
  model.decide({ column_1: choice("title"), column_2: choice("details"), column_3: choice("voters"), column_4: { ...choice("title"), title: 0.5 } });
  expect(await call(csvMapping, asOwner(), { mediaId: id, kind: "posts" })).toEqual({
    columns: [
      { name: "Subject", field: "title", values: ["A", "B", "C"] },
      { name: "Body", field: "details", values: ["a", "b", "c"] },
      { name: "Upvoted by", field: "voters", values: ["x@example.com", "", ""] },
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

test("posts with an id column: comments find them by id or by title, in the same import or a later one", async () => {
  const posts = { mediaId: await upload("ID,Title\n17,Dark mode\n18,CSV export\n"), fields: ["id", "title"] };
  const comments = (text: string) => ({ mediaId: "", fields: ["post", "text"], text });
  const start = async (files: object) => {
    await call(startImport, asOwner(), { source: "csv", key: "", parts: ["contacts", "feedback"], csv: files });
    await importsSettled();
  };
  const first = comments("Post,Comment\nDark mode,By title\n17,By id\n");
  await start({ posts, comments: { mediaId: await upload(first.text), fields: first.fields } });
  // A comments file alone, later: by the posts the first import brought.
  const later = comments("Post,Comment\n18,Later by id\ncsv  EXPORT,Later by title\n");
  await start({ comments: { mediaId: await upload(later.text), fields: later.fields } });
  const bodies = await prisma.post.findMany({ where: { projectId: project.id }, orderBy: { number: "asc" }, select: { title: true, comments: { orderBy: { body: "asc" }, select: { body: true } } } });
  expect(bodies).toEqual([
    { title: "Dark mode", comments: [{ body: "By id" }, { body: "By title" }] },
    { title: "CSV export", comments: [{ body: "Later by id" }, { body: "Later by title" }] },
  ]);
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
