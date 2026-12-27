import { prisma } from "@tuti/db";
import { CHANGELOG_PAGE, FEEDBACK_PAGE, IMPORT_RUN, importsSettled, portalAddress } from "@tuti/jobs";
import { randomUUID } from "node:crypto";
import { billingFile, FAKE_USERJOT_KEY, type S3Fake, startS3Fake, startUserjotFake, type UserjotFake, userjotFixtures } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { importSummary } from "@/lib/import-parts";
import { setCompanyMembers, upsertCompany } from "@/server/operations/companies";
import { getFeedbackList } from "@/server/operations/feedback-list";
import { mergePost, updatePost } from "@/server/operations/manage";
import { setVote } from "@/server/operations/more";
import { listPosts } from "@/server/operations/read";
import { getImport, startImport } from "@/server/operations/imports";
import { deleteUser, syncUsersOperation } from "@/server/operations/users";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

/** Imports from UserJot (docs/plan.md, Import from UserJot, U1–U4), against the UserJot and S3 fakes. */

let fake: UserjotFake;
let s3: S3Fake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  [fake, s3] = await Promise.all([startUserjotFake(), startS3Fake()]);
});
afterAll(() => Promise.all([fake.close(), s3.close()]));
const limits = { changelog: { ...CHANGELOG_PAGE }, feedback: { ...FEEDBACK_PAGE }, run: { ...IMPORT_RUN } };
afterEach(() => {
  Object.assign(CHANGELOG_PAGE, limits.changelog);
  Object.assign(FEEDBACK_PAGE, limits.feedback);
  Object.assign(IMPORT_RUN, limits.run);
  vi.useRealTimers();
  fake.onRequest = undefined;
  vi.restoreAllMocks();
});
beforeEach(async () => {
  for (const [name, value] of Object.entries({ ...fake.env, ...s3.env, WEBHOOK_ALLOW_PRIVATE_URLS: "true" })) {
    vi.stubEnv(name, value);
  }
  // Two to a page, so every list (and a company's members) takes several.
  Object.assign(fake, { fixtures: userjotFixtures(), pageSize: 2 });
  owner = await signUp("Pat Owner");
  project = await createProject(owner);
  actAs(owner);
});

const asOwner = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const start = (parts: string[], key = FAKE_USERJOT_KEY) => call(startImport, asOwner(), { source: "userjot", key, parts: parts as never });
async function importParts(parts: string[]) {
  await start(parts);
  await importsSettled();
  return (await call(getImport, asOwner(), {})).import!;
}
const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: { status: number; code: string; message: string }) => ({ status: error.status, code: error.code, message: error.message }));

const usersOf = () =>
  prisma.ssoIdentity.findMany({
    where: { projectId: project.id },
    orderBy: { externalId: "asc" },
    select: { externalId: true, email: true, properties: true, user: { select: { name: true, image: true } } },
  });
const companiesOf = () =>
  prisma.company.findMany({
    where: { projectId: project.id },
    orderBy: { name: "asc" },
    select: { externalId: true, name: true, domain: true, properties: true, members: { orderBy: { user: { name: "asc" } }, select: { source: true, user: { select: { name: true } } } } },
  });

test("a token UserJot refuses is refused, nothing started", async () => {
  expect(await refusal(start(["contacts"], "uj_live_wrong"))).toMatchObject({ status: 400, code: "bad_key" });
  expect(await prisma.dataImport.count({ where: { projectId: project.id } })).toBe(0);
});

test("team: owners and admins as unsent invitations", async () => {
  const done = await importParts(["team"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { invitations: { imported: 2, leftOut: {} } } });
  expect(await prisma.invitation.findMany({ where: { projectId: project.id }, orderBy: { email: "asc" }, select: { email: true, role: true, sentAt: true } })).toEqual([
    { email: "e2e-userjot-arlo@example.com", role: "MEMBER", sentAt: null },
    { email: "e2e-userjot-olive@example.com", role: "MEMBER", sentAt: null },
  ]);
});

test("contacts: users, a customer by their external id, else by their address as a lead; traits as properties; companies with their members; importing twice adds nothing", async () => {
  const done = await importParts(["contacts"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { contacts: { imported: 3, leftOut: {} }, companies: { imported: 2, leftOut: {} } } });
  const users = await usersOf();
  expect(users).toEqual([
    // Their id in the team's app, so its SSO finds them; traits as properties (a null one left out).
    {
      externalId: "app-user-42",
      email: "e2e-userjot-mira@example.com",
      properties: expect.objectContaining({ plan: "pro", monthlySpend: 120, isTrialing: false, seats: 5 }),
      user: { name: "Mira Fenwick", image: expect.stringMatching(/\/files\/mira\.png$/) },
    },
    { externalId: "userjot:mem_juno", email: null, properties: expect.anything(), user: { name: "Juno", image: null } },
    { externalId: "userjot:mem_tobias", email: "e2e-userjot-tobias@example.com", properties: expect.not.objectContaining({ plan: expect.anything() }), user: { name: "Tobias Quill", image: null } },
  ]);
  // Without an external id their address is unproven: a lead's, never matched to anyone by it.
  expect(await prisma.importedRecord.findMany({ where: { projectId: project.id, kind: "lead" }, orderBy: { externalId: "asc" }, select: { externalId: true } })).toEqual([
    { externalId: "mem_juno" },
    { externalId: "mem_tobias" },
  ]);
  const companies = [
    {
      externalId: "acme",
      name: "Acme",
      domain: "acme.example",
      properties: { plan: "enterprise", monthlySpend: 4800, industry: "Software", companySize: 120 },
      // The teammate at it isn't a contact, so isn't brought; its members are the API's, as companies.setMembers puts them.
      members: [
        { source: "API", user: { name: "Mira Fenwick" } },
        { source: "API", user: { name: "Tobias Quill" } },
      ],
    },
    { externalId: null, name: "Globex", domain: null, properties: {}, members: [{ source: "API", user: { name: "Juno" } }] },
  ];
  expect(await companiesOf()).toEqual(companies);

  const again = await importParts(["contacts"]);
  expect(again.counts).toEqual({ contacts: { imported: 0, leftOut: { "already brought across earlier": 3 } }, companies: { imported: 0, leftOut: { "already brought across earlier": 2 } } });
  expect(await usersOf()).toEqual(users);
  expect(await companiesOf()).toEqual(companies);
});

test("a user without an external id whose address someone here has stays a person of their own: an address in UserJot proves nothing", async () => {
  await call(syncUsersOperation, asOwner(), { users: [{ id: "app-tobias", name: "The real Tobias", email: "e2e-userjot-tobias@example.com" }] });
  await importParts(["contacts"]);
  expect((await usersOf()).filter((user) => user.email === "e2e-userjot-tobias@example.com").map((user) => [user.externalId, user.user.name])).toEqual([
    ["app-tobias", "The real Tobias"],
    ["userjot:mem_tobias", "Tobias Quill"],
  ]);
});

test("importing again leaves the companies it brought as the team changed them, and makes one deleted here since again", async () => {
  await importParts(["contacts"]);
  await call(upsertCompany, asOwner(), { externalId: "acme", name: "Acme Inc", properties: { plan: "custom" } });
  // Deleted here (no operation deletes a company yet).
  await prisma.company.deleteMany({ where: { projectId: project.id, name: "Globex" } });

  const again = await importParts(["contacts"]);
  expect(again.counts.companies).toEqual({ imported: 1, leftOut: { "already brought across earlier": 1 } });
  expect((await companiesOf()).map((company) => [company.name, company.properties, company.members.length])).toEqual([
    ["Acme Inc", { plan: "custom", monthlySpend: 4800, industry: "Software", companySize: 120 }, 2],
    ["Globex", {}, 1],
  ]);
});

test("importing again leaves a company's members as the team set them: one removed stays removed, a text company set since stays", async () => {
  await importParts(["contacts"]);
  const acme = await prisma.company.findFirstOrThrow({ where: { projectId: project.id, externalId: "acme" } });
  await call(setCompanyMembers, asOwner(), { company: acme.id, users: ["app-user-42"] });
  const mira = await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId: project.id, externalId: "app-user-42" } });
  const initech = await prisma.company.create({ data: { projectId: project.id, name: "Initech" } });
  await prisma.companyMember.create({ data: { companyId: initech.id, userId: mira.userId, source: "TEXT" } });

  await importParts(["contacts"]);
  expect((await companiesOf()).map((company) => [company.name, company.members.map((member) => [member.user.name, member.source])])).toEqual([
    ["Acme", [["Mira Fenwick", "API"]]],
    ["Globex", [["Juno", "API"]]],
    ["Initech", [["Mira Fenwick", "TEXT"]]],
  ]);
});

test("a user deleted here and imported again is back at their company", async () => {
  await importParts(["contacts"]);
  await call(deleteUser, asOwner(), { user: "userjot:mem_tobias" });

  await importParts(["contacts"]);
  expect((await companiesOf()).find((company) => company.name === "Acme")!.members.map((member) => member.user.name).sort()).toEqual(["Mira Fenwick", "Tobias Quill"]);
});

test("a company without a name is left out, counted once however many pages of members it has; a domain that isn't one is left off", async () => {
  fake.fixtures.companies.push(
    { id: "co_blank", external_id: null, name: " ", domain: null, logo_url: null, traits: {}, created_at: "2025-01-01T00:00:00.000Z" },
    { id: "co_odd", external_id: "odd", name: "Odd Co", domain: "https://odd.example/", logo_url: null, traits: {}, created_at: "2025-01-01T00:00:00.000Z" },
  );
  fake.fixtures.companyMembers.co_blank = ["mem_mira", "mem_tobias", "mem_juno"];
  const done = await importParts(["contacts"]);
  expect(done.counts.companies).toEqual({ imported: 3, leftOut: { "without a name": 1 } });
  expect((await companiesOf()).map((company) => [company.name, company.domain])).toEqual([
    ["Acme", "acme.example"],
    ["Globex", null],
    ["Odd Co", null],
  ]);
});

/** Posts Feedback brought from UserJot's requests (by their ids there), as it records them. */
async function importedPosts(posts: { request: string; title: string; status: "PLANNED" | "COMPLETED" }[]) {
  for (const [index, post] of posts.entries()) {
    const made = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: index + 1, title: post.title, status: post.status } });
    await prisma.importedRecord.create({ data: { projectId: project.id, source: "USERJOT", kind: "post", externalId: post.request, localId: made.id } });
  }
}
const entriesOf = async () => {
  const entries = await prisma.changelogEntry.findMany({
    where: { projectId: project.id },
    orderBy: { number: "asc" },
    select: { title: true, body: true, content: true, tags: true, publishedAt: true, coverId: true, subscribersEmailedAt: true, createdById: true, posts: { select: { post: { select: { title: true } } } } },
  });
  const names = new Map((await prisma.user.findMany({ where: { id: { in: entries.map((entry) => entry.createdById!) } }, select: { id: true, name: true } })).map((user) => [user.id, user.name]));
  return entries.map(({ createdById, content, ...entry }) => ({ ...entry, by: names.get(createdById!), videos: ((content as { content?: { type: string; attrs?: unknown }[] } | null)?.content ?? []).filter((node) => node.type === "video").map((node) => node.attrs) }));
};

test("changelog: entries oldest first, published at their dates, scheduled ones and drafts as drafts, covers, videos, tags, their first author and the posts they shipped; nothing emailed; importing twice adds nothing", async () => {
  const emailed = mailbox.emails.length;
  // The admin is on the team here (by their verified address); the owner and a former admin aren't.
  const arlo = await signUp("Arlo Here", "e2e-userjot-arlo@example.com");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: arlo.id, role: "MEMBER" } });
  await importedPosts([
    { request: "req_dark", title: "Dark mode", status: "PLANNED" },
    { request: "req_crash", title: "Crash on login", status: "PLANNED" },
  ]);
  CHANGELOG_PAGE.entries = 1;
  fake.requests.length = 0;
  const done = await importParts(["changelog"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { changelogEntries: { imported: 3, leftOut: {} }, changelogImages: { imported: 2, leftOut: {} } } });
  // Each of the list's two pages once, not again for each entry's.
  expect(fake.requests.filter((request) => request.includes("/changelogs?"))).toHaveLength(2);
  const entries = await entriesOf();
  expect(entries).toEqual([
    // A draft, by someone who's left: their placeholder.
    { title: "Login fix", body: "Logging in works again.", tags: ["FIXED"], publishedAt: null, coverId: null, subscribersEmailedAt: null, by: "Fern Former", videos: [], posts: [{ post: { title: "Crash on login" } }] },
    // Published: "Shipped in" only posts already completed.
    { title: "Dark mode is here", body: "Easy on the eyes.\nDark mode", tags: ["NEW"], publishedAt: new Date("2025-03-01T09:00:00.000Z"), coverId: null, subscribersEmailedAt: null, by: "Olive Owner", videos: [], posts: [] },
    // Scheduled: a draft, its first author the teammate they are here.
    {
      title: "Faster sync",
      body: expect.stringContaining("Sync is twice as fast."),
      tags: ["IMPROVED"],
      publishedAt: null,
      coverId: expect.any(String),
      subscribersEmailedAt: null,
      by: "Arlo Here",
      videos: [{ provider: "youtube", id: "dQw4w9WgXcQ" }],
      posts: [{ post: { title: "Dark mode" } }],
    },
  ]);
  expect(mailbox.emails.length).toBe(emailed);

  const again = await importParts(["changelog"]);
  expect(again.counts).toEqual({ changelogEntries: { imported: 0, leftOut: { "already brought across earlier": 3 } } });
  expect(await entriesOf()).toEqual(entries);
});

test("changelog: an entry deleted in UserJot after its page was brought skips none of the later ones", async () => {
  // Each page a run of its own, which reads the list again.
  CHANGELOG_PAGE.entries = 1;
  IMPORT_RUN.ms = 0;
  // The oldest, gone from UserJot as soon as its page has read it.
  fake.onRequest = (request) => {
    if (request.startsWith("GET /v1/changelogs/cl_draft/requests")) {
      fake.fixtures.changelogs = fake.fixtures.changelogs.filter((entry) => entry.id !== "cl_draft");
    }
  };
  const done = await importParts(["changelog"]);
  expect(done.counts.changelogEntries).toEqual({ imported: 3, leftOut: {} });
  expect((await entriesOf()).map((entry) => entry.title)).toEqual(["Login fix", "Dark mode is here", "Faster sync"]);
});

// Feedback (U2)

const postsOf = () =>
  prisma.post.findMany({
    where: { projectId: project.id },
    orderBy: { number: "asc" },
    select: {
      number: true,
      title: true,
      body: true,
      status: true,
      visibility: true,
      voteCount: true,
      commentCount: true,
      heldAt: true,
      board: { select: { name: true, off: true } },
      author: { select: { name: true } },
      duplicateOf: { select: { title: true } },
      pinnedComment: { select: { body: true } },
      taggings: { select: { tag: { select: { name: true } } } },
      votes: { orderBy: { createdAt: "asc" }, select: { createdAt: true, user: { select: { name: true } } } },
    },
  });
const commentsOf = () =>
  prisma.comment.findMany({
    where: { projectId: project.id },
    orderBy: { createdAt: "asc" },
    select: { body: true, heldAt: true, post: { select: { title: true } }, author: { select: { name: true } }, parent: { select: { body: true } } },
  });
const held = async () => (await postsOf()).filter((post) => post.heldAt).map((post) => post.title);
const heldComments = async () => (await commentsOf()).filter((comment) => comment.heldAt).map((comment) => comment.body);
/** What someone outside the team sees on the portal. */
async function onPortal() {
  const outsider = await signUp(`e2e-${randomUUID()}@example.com`);
  return (await call(listPosts, { actor: { kind: "user", userId: outsider.id }, projectId: project.id }, { sort: "new" })).posts.map((post) => post.title).sort();
}
const awaitingApproval = async () => (await call(getFeedbackList, asOwner(), { held: true })).posts.map((post) => post.title).sort();
/** The clock, frozen, moved on by `ms`. */
function later(ms: number) {
  vi.setSystemTime(Date.now() + ms);
  return new Date(Date.now() - 1000).toISOString();
}

test("feedback: boards (a private one turned off), posts oldest first with their statuses, tags and images, votes, comments with their replies and pin, notes, a merged one as its duplicate, guests' as guests'; importing twice adds nothing", async () => {
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null });
  expect(importSummary(done)).toBe("3 contacts, 2 companies, 2 boards, 4 posts, 6 votes, 4 comments, 1 note, 1 image brought across.");
  expect(done.counts).toMatchObject({ boards: { imported: 2 }, posts: { imported: 4, leftOut: {} }, votes: { imported: 6, leftOut: {} }, comments: { imported: 4, leftOut: {} }, notes: { imported: 1 }, images: { imported: 1 } });
  const posts = await postsOf();
  expect(posts.map((post) => ({ ...post, votes: undefined, body: undefined }))).toEqual([
    {
      number: 1,
      title: "Dark mode",
      status: "PLANNED",
      visibility: "PUBLIC",
      // Its own, Night theme's moved by the merge (counted once), and a guest's.
      voteCount: 4,
      commentCount: 3,
      heldAt: null,
      board: { name: "Features", off: false },
      author: { name: "Mira Fenwick" },
      duplicateOf: null,
      // Its pinned comment; the one pinned on Night theme before the merge isn't.
      pinnedComment: { body: "Planned for June." },
      taggings: [{ tag: { name: "Mobile" } }],
    },
    {
      number: 2,
      title: "Crash on login",
      status: "IN_PROGRESS",
      visibility: "PRIVATE",
      voteCount: 1,
      commentCount: 0,
      heldAt: null,
      board: { name: "Bugs", off: true },
      author: { name: "Tobias Quill" },
      duplicateOf: null,
      pinnedComment: null,
      taggings: [],
    },
    {
      number: 3,
      title: "Guest idea",
      status: "UNDER_REVIEW",
      visibility: "PUBLIC",
      voteCount: 1,
      commentCount: 1,
      heldAt: null,
      board: { name: "Features", off: false },
      author: { name: "Gale" },
      duplicateOf: null,
      pinnedComment: null,
      taggings: [],
    },
    // Merged: its votes and comments are Dark mode's, as Tuti's merge leaves them.
    { number: 4, title: "Night theme", status: "OPEN", visibility: "PUBLIC", voteCount: 0, commentCount: 0, heldAt: null, board: { name: "Features", off: false }, author: { name: "Juno" }, duplicateOf: { title: "Dark mode" }, pinnedComment: null, taggings: [] },
  ]);
  expect(posts[0]!.body).toBe("Night owls need it.");
  // Dated when they were cast.
  expect(posts[0]!.votes.map((vote) => [vote.user.name, vote.createdAt.toISOString()])).toEqual([
    ["Mira Fenwick", "2025-02-01T10:00:00.000Z"],
    ["Juno", "2025-02-04T10:00:00.000Z"],
    ["Tobias Quill", "2025-02-05T10:00:00.000Z"],
    ["Gale", "2025-02-08T10:00:00.000Z"],
  ]);
  const comments = await commentsOf();
  expect(comments).toEqual([
    { body: "Same here.", heldAt: null, post: { title: "Dark mode" }, author: { name: "Juno" }, parent: null },
    { body: "Planned for June.", heldAt: null, post: { title: "Dark mode" }, author: { name: "Arlo Admin" }, parent: null },
    { body: "Thanks!", heldAt: null, post: { title: "Dark mode" }, author: { name: "Mira Fenwick" }, parent: { body: "Planned for June." } },
    // Someone who left no name: a guest's.
    { body: "Me too.", heldAt: null, post: { title: "Guest idea" }, author: { name: "Guest" }, parent: null },
  ]);
  expect(await prisma.postNote.findMany({ where: { post: { projectId: project.id } }, select: { body: true, author: { select: { name: true } } } })).toEqual([{ body: "Big customer asked too.", author: { name: "Olive Owner" } }]);
  // Guests and anonymous people as Tuti's guests, their typed address never their account's.
  const guests = await prisma.user.findMany({ where: { guestProjectId: project.id }, orderBy: { guestKey: "asc" }, select: { name: true, guestKey: true, guestEmail: true, email: true } });
  expect(guests).toEqual([
    { name: "Guest", guestKey: "import:userjot:mem_anon", guestEmail: null, email: expect.stringMatching(/^guest-.*@users\.tuti\.invalid$/) },
    { name: "Gale", guestKey: "import:userjot:mem_guest", guestEmail: "e2e-userjot-guest@example.com", email: expect.stringMatching(/^guest-.*@users\.tuti\.invalid$/) },
  ]);
  // The private board's posts aren't on the portal.
  expect(await onPortal()).toEqual(["Dark mode", "Guest idea"]);

  const again = await importParts(["contacts", "feedback"]);
  expect(again).toMatchObject({ state: "done", error: null, counts: { posts: { imported: 0 }, comments: { imported: 0 }, votes: { imported: 0 } } });
  expect(await postsOf()).toEqual(posts);
  expect(await commentsOf()).toEqual(comments);
  expect(await prisma.user.count({ where: { guestProjectId: project.id } })).toBe(2);
});

test("nothing is emailed to a guest's typed address when their post is completed", async () => {
  await importParts(["contacts", "feedback"]);
  const voter = await signUp(`e2e-${randomUUID()}@example.com`);
  await call(setVote, { actor: { kind: "user", userId: voter.id }, projectId: project.id }, { number: 3, voted: true });
  await call(updatePost, asOwner(), { number: 3, status: "completed" });
  expect(mailbox.emails.filter((email) => email.to.includes(voter.email))).not.toEqual([]);
  expect(mailbox.emails.filter((email) => email.to.includes("e2e-userjot-guest@example.com"))).toEqual([]);
});

test("held for approval: a request or comment missing from the activity list comes held, off the portal and awaiting approval; the team's and a request another was merged into never are", async () => {
  // The oldest one (Dark mode, which Night theme was merged into), a team member's comment and a reply missing too.
  fake.fixtures.held = ["req_dark", "req_guest", "req_dupe", "cmt_reply", "cmt_plan"];
  fake.fixtures.requests.push({ ...fake.fixtures.requests[2]!, id: "req_team", title: "The team's own", author: fake.fixtures.members[1], created_at: "2025-02-10T10:00:00.000Z" });
  fake.fixtures.held.push("req_team");
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null });
  expect(await held()).toEqual(["Guest idea"]);
  expect(await heldComments()).toEqual(["Thanks!"]);
  expect(await onPortal()).toEqual(["Dark mode", "The team's own"]);
  expect(await awaitingApproval()).toEqual(["Guest idea"]);
  // Nothing counts a held comment.
  expect((await postsOf())[0]).toMatchObject({ title: "Dark mode", commentCount: 2 });
});

test("a pinned comment waiting for approval comes held, and isn't pinned", async () => {
  const mira = fake.fixtures.members.find((member) => member.id === "mem_mira")!;
  fake.fixtures.comments.req_guest!.push({ ...fake.fixtures.comments.req_guest![0]!, id: "cmt_pin", body: "Pinned but waiting.", author: mira, pinned: true, created_at: "2025-02-09T11:00:00.000Z" });
  fake.fixtures.held = ["cmt_pin"];
  await importParts(["contacts", "feedback"]);
  expect(await heldComments()).toEqual(["Pinned but waiting."]);
  expect((await postsOf()).find((post) => post.title === "Guest idea")).toMatchObject({ pinnedComment: null, commentCount: 1 });
});

test("a request merged into a newer one comes as its duplicate once the original comes, a page later, its vote counted once there", async () => {
  FEEDBACK_PAGE.posts = 1;
  const dupe = fake.fixtures.requests.find((request) => request.id === "req_dupe")!;
  fake.fixtures.requests = [{ ...dupe, created_at: "2025-01-15T10:00:00.000Z" }, ...fake.fixtures.requests.filter((request) => request !== dupe)];
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { votes: { imported: 6, leftOut: {} } } });
  const posts = await postsOf();
  expect(posts.find((post) => post.title === "Night theme")).toMatchObject({ duplicateOf: { title: "Dark mode" }, voteCount: 0, votes: [] });
  expect(posts.find((post) => post.title === "Dark mode")!.votes.map((vote) => vote.user.name)).toEqual(["Mira Fenwick", "Juno", "Tobias Quill", "Gale"]);
});

/**
 * A merged request whose original comes in a later import: linked then, unless the import didn't make it (`before`: it
 * came unmerged), its original is held, or someone here voted or commented on it meanwhile (`meanwhile`).
 */
async function linkedLater({ before = false, heldOriginal = false, originalFirst = heldOriginal, meanwhile }: { before?: boolean; heldOriginal?: boolean; originalFirst?: boolean; meanwhile?: () => Promise<unknown> }) {
  const dupe = fake.fixtures.requests.find((request) => request.id === "req_dupe")!;
  const dark = fake.fixtures.requests.find((request) => request.id === "req_dark")!;
  const merged = dupe.merged_into;
  // Its comment and Tobias's vote were made on it before the merge: none here, so only what the case sets stops the link.
  delete fake.fixtures.comments.req_dupe;
  fake.fixtures.votes.req_dupe = fake.fixtures.votes.req_dupe!.filter((vote) => vote.id !== "vote_5");
  fake.fixtures.requests = fake.fixtures.requests.filter((request) => (originalFirst ? request !== dupe : before || request !== dark));
  if (before) {
    dupe.merged_into = null;
  }
  if (heldOriginal) {
    Object.assign(dark, { merged_request_count: 0 });
    fake.fixtures.held = ["req_dark"];
  }
  await importParts(["contacts", "feedback"]);
  await meanwhile?.();
  Object.assign(dupe, { merged_into: merged });
  fake.fixtures.requests = [...fake.fixtures.requests.filter((request) => request !== dupe && request !== dark), dark, dupe];
  await importParts(["contacts", "feedback"]);
  return (await postsOf()).find((post) => post.title === "Night theme")!.duplicateOf;
}
const nightTheme = async () => (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, title: "Night theme" }, select: { id: true, number: true } }));

test("a merged request whose original comes in a later import is linked then", async () => {
  expect(await linkedLater({})).toEqual({ title: "Dark mode" });
});

test("a request brought before, merged in UserJot since, stays as the team has it", async () => {
  expect(await linkedLater({ before: true })).toBeNull();
});

test("a request merged into one held here isn't linked: the team approves it first", async () => {
  expect(await linkedLater({ heldOriginal: true })).toBeNull();
});

test("a request merged into one the team merged into another here isn't linked", async () => {
  const meanwhile = () => call(mergePost, asOwner(), { number: 1, into: 3 });
  expect(await linkedLater({ originalFirst: true, meanwhile })).toBeNull();
});

test("a merged request someone voted on here meanwhile isn't linked: their vote isn't lost", async () => {
  const meanwhile = async () => {
    const reader = await signUp(`e2e-${randomUUID()}@example.com`);
    await call(setVote, { actor: { kind: "user", userId: reader.id }, projectId: project.id }, { number: (await nightTheme()).number, voted: true });
  };
  expect(await linkedLater({ meanwhile })).toBeNull();
});

test("a merged request with a comment or note here meanwhile isn't linked", async () => {
  const comment = async () => prisma.comment.create({ data: { projectId: project.id, postId: (await nightTheme()).id, authorId: owner.id, body: "Ours" } });
  expect(await linkedLater({ meanwhile: comment })).toBeNull();
  project = await createProject(owner);
  Object.assign(fake, { fixtures: userjotFixtures() });
  const note = async () => prisma.postNote.create({ data: { postId: (await nightTheme()).id, authorId: owner.id, body: "Ours" } });
  expect(await linkedLater({ meanwhile: note })).toBeNull();
});

test("held for approval: every request when the activity list is empty and reaches back; an old one published when it starts later", async () => {
  fake.fixtures.held = fake.fixtures.requests.map((request) => String(request.id));
  fake.fixtures.activityFrom = "2025-02-02T12:00:00.000Z";
  await importParts(["contacts", "feedback"]);
  // Older than the list reaches: taken as approved. Merged ones aren't held either.
  expect(await held()).toEqual(["Guest idea"]);

  project = await createProject(owner);
  fake.fixtures.activityFrom = null;
  fake.fixtures.requests = fake.fixtures.requests.map((request) => ({ ...request, merged_into: null, merged_request_count: 0 }));
  await importParts(["contacts", "feedback"]);
  expect(await held()).toEqual(["Dark mode", "Crash on login", "Guest idea", "Night theme"]);
});

test("held for approval: an activity list longer than one page's read still finishes, with the right ones held", async () => {
  fake.fixtures.held = ["req_guest"];
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00.000Z") });
  // Each read of the first list takes a page's whole time (3 minutes and more).
  fake.onRequest = (request) => {
    if (request.startsWith("GET /v1/activity") && (request.includes("cursor=") || request.includes("since=2025-02-01"))) {
      later(4 * 60_000);
    }
  };
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null });
  expect(fake.requests.filter((request) => request.startsWith("GET /v1/activity") && request.includes("cursor=")).length).toBeGreaterThan(2);
  expect(await held()).toEqual(["Guest idea"]);
});

test("held for approval: a request and a comment made after the list was read, and a request approved during the import, come published", async () => {
  fake.fixtures.held = ["req_guest"];
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00.000Z") });
  let posts = false;
  let comments = false;
  fake.onRequest = (request) => {
    // Made, and approved, between the list's last read and their page's fetch.
    if (!posts && request.startsWith("GET /v1/requests?sort=oldest&include_merged=true&limit=100")) {
      posts = true;
      const now = later(60_000);
      fake.fixtures.requests.push({ ...fake.fixtures.requests[0]!, id: "req_new", title: "Made meanwhile", merged_request_count: 0, created_at: now, tags: [], attachments: [] });
      // Held when the list was read, approved since.
      fake.fixtures.held = [];
      fake.fixtures.approvedAt.req_guest = now;
    }
    if (!comments && request.startsWith("GET /v1/requests/req_dark/comments")) {
      comments = true;
      const now = later(60_000);
      fake.fixtures.comments.req_dark!.push({ ...fake.fixtures.comments.req_dark![0]!, id: "cmt_new", body: "Said meanwhile", pinned: false, replies: [], created_at: now });
    }
  };
  const done = await importParts(["contacts", "feedback"]);
  expect(done).toMatchObject({ state: "done", error: null });
  expect((await postsOf()).map((post) => post.title)).toContain("Made meanwhile");
  expect((await commentsOf()).map((comment) => comment.body)).toContain("Said meanwhile");
  expect(await held()).toEqual([]);
  expect(await heldComments()).toEqual([]);
});

test("held for approval: a read of the list cut short brings nothing on that page, till it's read to the end", async () => {
  fake.fixtures.held = ["req_guest"];
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00.000Z") });
  let fetched = false;
  fake.onRequest = (request) => {
    if (!fetched && request.startsWith("GET /v1/requests?sort=oldest&include_merged=true&limit=100")) {
      fetched = true;
      // Three approved since the last read: two pages of the list, the second refused (UserJot's rate limit).
      const now = later(60_000);
      Object.assign(fake.fixtures.approvedAt, { req_dark: now, req_crash: now, req_dupe: now });
    }
    if (fetched && request.startsWith("GET /v1/activity") && request.includes("cursor=")) {
      fake.failNext(429, 1, { "retry-after": "120" });
    }
  };
  const waiting = await importParts(["contacts", "feedback"]);
  expect(waiting).toMatchObject({ state: "running", step: "posts" });
  expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(0);

  fake.onRequest = undefined;
  await prisma.dataImport.updateMany({ where: { projectId: project.id }, data: { resumeAt: new Date(Date.now() - 1000) } });
  await call(getImport, asOwner(), {});
  await importsSettled();
  expect((await call(getImport, asOwner(), {})).import).toMatchObject({ state: "done" });
  expect(await held()).toEqual(["Guest idea"]);
});

test("a part turned off in the UserJot workspace is refused at the start, saying to turn it on there", async () => {
  fake.fixtures.workspace.modules = { conversations: false };
  expect(await refusal(start(["contacts", "inbox"]))).toEqual({
    status: 400,
    code: "cant_read",
    message: "Inbox is turned off in your UserJot workspace. Turn it on in UserJot, or leave Inbox out.",
  });
  expect(await prisma.dataImport.count({ where: { projectId: project.id } })).toBe(0);
});

test("Feedback's check reads the activity list: a token that can't is refused before anything comes", async () => {
  fake.onRequest = (request) => {
    if (request.startsWith("GET /v1/activity?types=request.created&types=request.comment.created&limit=1")) {
      fake.failNext(403);
    }
  };
  expect(await refusal(start(["contacts", "feedback"]))).toMatchObject({ status: 400, code: "cant_read" });
  expect(await prisma.dataImport.count({ where: { projectId: project.id } })).toBe(0);
});

const helpArticles = () =>
  prisma.article.findMany({
    where: { projectId: project.id },
    orderBy: { title: "asc" },
    select: {
      title: true,
      slug: true,
      description: true,
      keywords: true,
      noindex: true,
      listing: true,
      access: true,
      noAccess: true,
      body: true,
      content: true,
      publishedAt: true,
      collection: { select: { name: true } },
      changes: { select: { body: true } },
      translations: { orderBy: { language: "asc" }, select: { language: true, title: true, slug: true, description: true, body: true, publishedAt: true, draft: true } },
    },
  });
type Node = { type: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Node[]; text?: string };
const nodesOf = (node: Node): Node[] => [node, ...(node.content ?? []).flatMap(nodesOf)];
const linksIn = (doc: unknown) => nodesOf(doc as Node).flatMap((node) => (node.marks ?? []).filter((mark) => mark.type === "link").map((mark) => mark.attrs?.href));

test("help center: collections nested, with their names in German; articles as they were, with their blocks, image, keywords, unpublished changes, German version and links; unlisted, noindex and team-only kept; importing twice adds nothing", async () => {
  const done = await importParts(["docs"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { collections: { imported: 2, leftOut: {} }, articles: { imported: 4, leftOut: {} }, translations: { imported: 2 } } });

  const collections = await prisma.collection.findMany({ where: { projectId: project.id }, orderBy: { name: "asc" }, select: { name: true, slug: true, description: true, icon: true, translations: true, parent: { select: { name: true } } } });
  expect(collections).toEqual([
    // An emoji isn't an icon Tuti has: left out.
    { name: "Advanced", slug: "advanced", description: "", icon: null, translations: {}, parent: { name: "Getting started" } },
    {
      name: "Getting started",
      slug: "getting-started",
      description: "The basics.",
      icon: "rocket",
      translations: { de: { name: "Erste Schritte", description: "Die Grundlagen.", auto: false, source: expect.any(String) } },
      parent: null,
    },
  ]);

  const portal = await portalAddress(project.slug);
  const articles = await helpArticles();
  const byTitle = (title: string) => articles.find((a) => a.title === title)!;
  expect(articles.map((a) => a.title)).toEqual(["Coming soon", "Internal runbook", "Setup", "Welcome"]);
  // Published with what readers see; its draft (a later version) as its unpublished changes; its German version published
  // too, its French one a draft there, so a draft translation.
  const welcome = byTitle("Welcome");
  expect(welcome).toMatchObject({
    slug: "welcome",
    description: "Where to begin.",
    keywords: ["intro", "first steps"],
    noindex: false,
    listing: "EVERYWHERE",
    access: "INHERIT",
    publishedAt: expect.any(Date),
    collection: { name: "Getting started" },
    changes: { body: "Start here, now with more." },
    translations: [
      { language: "de", title: "Willkommen", slug: "willkommen", description: "Wo man anfängt.", body: "Fang hier an.", publishedAt: expect.any(Date), draft: null },
      { language: "fr", title: "", slug: "bienvenue", description: "Where to begin.", body: "", publishedAt: null, draft: expect.objectContaining({ title: "Bienvenue" }) },
    ],
  });
  const welcomeNodes = nodesOf(welcome.content as Node);
  // The note, in a quote, its words kept; the image a copy in the project's media.
  expect(JSON.stringify(welcomeNodes.find((node) => node.type === "blockquote"))).toContain("Read ");
  expect(welcomeNodes.find((node) => node.type === "image")?.attrs?.mediaId).toEqual(expect.any(String));
  expect(linksIn(welcome.content)).toEqual([`${portal}/help/setup`]);
  // Unlisted and kept from search engines; its accordion as details, its link to a collection on the help center's address pointed here.
  const setup = byTitle("Setup");
  expect(setup).toMatchObject({ listing: "UNLISTED", noindex: true, publishedAt: expect.any(Date), collection: { name: "Advanced" } });
  expect(nodesOf(setup.content as Node).map((node) => node.type)).toContain("details");
  expect(setup.body).toContain("Have your API key.");
  expect(linksIn(setup.content)).toEqual([`${portal}/help/getting-started`]);
  // For the team: published, readable by no reader group, hidden from everyone else.
  expect(byTitle("Internal runbook")).toMatchObject({ publishedAt: expect.any(Date), access: "GROUPS", noAccess: "HIDE" });
  expect(byTitle("Coming soon")).toMatchObject({ publishedAt: null, body: "Not ready." });

  const again = await importParts(["docs"]);
  expect(again.counts).toMatchObject({ collections: { imported: 0, leftOut: { "already brought across earlier": 2 } }, articles: { imported: 0, leftOut: { "already brought across earlier": 4 } } });
  expect(await helpArticles()).toEqual(articles);
  expect(await prisma.collection.count({ where: { projectId: project.id } })).toBe(2);
});

test("a team-only article on a plan without reader groups comes as a draft, as one only some people could see", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const done = await importParts(["docs"]);
  expect(done.counts).toMatchObject({ privateDrafts: { imported: 1 } });
  expect((await helpArticles()).find((a) => a.title === "Internal runbook")).toMatchObject({ publishedAt: null, access: "INHERIT" });
});

test("a German version's link to another German article comes to that version here, one saved on a later page through its old address's redirect; another site's page of the same slug stays as written", async () => {
  // Setup's German version, on a later page than Welcome's; a plan with every language (an earlier test's stays stubbed).
  vi.stubEnv("BILLING_CONFIG", undefined);
  fake.pageSize = 1;
  const setup = fake.fixtures.articles.find((a) => a.id === "art_setup")!;
  setup.locales = [...(setup.locales as object[]), { locale: "de", status: "published", version: 1, published_version: 1, published_at: setup.created_at }];
  const other = "https://support.other.example/help/articles/welcome";
  fake.fixtures.articleTexts["art_setup:de:published"] = {
    title: "Einrichtung",
    slug: "einrichtung",
    body: `Zuerst [willkommen](https://example.userjot.com/de/help/articles/willkommen), oder [anderswo](${other}).`,
    url: "https://example.userjot.com/de/help/articles/einrichtung",
  };
  // Welcome's German version, saved first, links forward to Setup's.
  // …and to Setup in the help center's own language (en here), which is the article itself.
  fake.fixtures.articleTexts["art_welcome:de:published"]!.body = "Dann [Einrichtung](https://example.userjot.com/de/help/articles/einrichtung), [Setup](https://example.userjot.com/en/help/articles/setup).";
  await importParts(["docs"]);
  const portal = await portalAddress(project.slug);
  const german = (await helpArticles()).find((a) => a.title === "Setup")!.translations.find((t) => t.language === "de")!;
  const content = await prisma.articleTranslation.findFirstOrThrow({ where: { language: "de", slug: german.slug }, select: { content: true } });
  expect(linksIn(content.content)).toEqual([`${portal}/de/help/willkommen`, other]);
  const welcome = await prisma.articleTranslation.findFirstOrThrow({ where: { projectId: project.id, language: "de", slug: "willkommen" }, select: { content: true } });
  const setupHere = (await helpArticles()).find((a) => a.title === "Setup")!;
  expect(linksIn(welcome.content)).toEqual([`${portal}/de/help/articles/einrichtung`, `${portal}/help/${setupHere.slug}`]);
  expect(await prisma.importedRedirect.findFirst({ where: { projectId: project.id, from: "/de/help/articles/einrichtung" }, select: { to: true } })).toEqual({ to: `/de/help/${german.slug}` });
});

test("a link to a later article's draft German version of the same slug goes to that article; one to a version not here keeps its query and anchor", async () => {
  vi.stubEnv("BILLING_CONFIG", undefined);
  fake.pageSize = 1;
  const setup = fake.fixtures.articles.find((a) => a.id === "art_setup")!;
  setup.locales = [...(setup.locales as object[]), { locale: "de", status: "draft", version: 1, published_version: null, published_at: null }];
  fake.fixtures.articleTexts["art_setup:de:draft"] = { title: "Einrichtung", slug: "setup", body: "Zuerst." };
  fake.fixtures.articleTexts["art_welcome:de:published"]!.body =
    "Dann [Einrichtung](https://example.userjot.com/de/help/articles/setup), [fehlt](https://example.userjot.com/de/help/articles/fehlt?x=1#teil).";
  await importParts(["docs"]);
  const portal = await portalAddress(project.slug);
  const setupHere = (await helpArticles()).find((a) => a.title === "Setup")!;
  const welcome = await prisma.articleTranslation.findFirstOrThrow({ where: { projectId: project.id, language: "de", slug: "willkommen" }, select: { content: true } });
  expect(linksIn(welcome.content)).toEqual([`${portal}/help/${setupHere.slug}`, `${portal}/de/help/articles/fehlt?x=1#teil`]);
});

test("two versions in one language here (es, es-MX) with one slug: the first comes, and the import finishes", async () => {
  vi.stubEnv("BILLING_CONFIG", undefined);
  const setup = fake.fixtures.articles.find((a) => a.id === "art_setup")!;
  const live = { status: "published", version: 1, published_version: 1, published_at: setup.created_at };
  setup.locales = [...(setup.locales as object[]), { locale: "es", ...live }, { locale: "es-MX", ...live }];
  fake.fixtures.articleTexts["art_setup:es:published"] = { title: "Configuración", slug: "configuracion", body: "Primero." };
  fake.fixtures.articleTexts["art_setup:es-MX:published"] = { title: "Configuración MX", slug: "configuracion", body: "Primero, MX." };
  const done = await importParts(["docs"]);
  expect(done).toMatchObject({ state: "done", error: null });
  const spanish = (await helpArticles()).find((a) => a.title === "Setup")!.translations.filter((t) => t.language === "es");
  expect(spanish).toMatchObject([{ title: "Configuración", slug: "configuracion" }]);
});

const conversationsOf = () =>
  prisma.conversation.findMany({
    where: { projectId: project.id },
    orderBy: { number: "asc" },
    select: {
      subject: true,
      status: true,
      origin: true,
      snoozedUntil: true,
      email: true,
      user: { select: { name: true, ssoIdentity: { select: { email: true } } } },
      assignee: { select: { name: true } },
      heldBy: { select: { name: true } },
      messages: {
        orderBy: { createdAt: "asc" },
        select: { author: true, note: true, channel: true, body: true, authorUser: { select: { name: true } }, attachments: { select: { filename: true, contentType: true } }, attachmentsDropped: true },
      },
    },
  });

test("inbox: conversations with their messages, notes and files, the AI agent's as the AI's, status, snooze and assignee; spam left out; nothing emailed; importing twice adds nothing", async () => {
  const emailed = mailbox.emails.length;
  // The admin is on the team here (by their verified address); the owner isn't.
  // (One database a file: the changelog's test may have signed them up.)
  const arlo = (await prisma.user.findUnique({ where: { email: "e2e-userjot-arlo@example.com" } })) ?? (await signUp("Arlo Here", "e2e-userjot-arlo@example.com"));
  await prisma.teamMember.create({ data: { projectId: project.id, userId: arlo.id, role: "MEMBER" } });
  const done = await importParts(["contacts", "inbox"]);
  expect(done).toMatchObject({
    state: "done",
    error: null,
    counts: {
      // Sam, who wrote by email without a member there, came with their conversation.
      contacts: { imported: 4 },
      conversations: { imported: 3, leftOut: { "marked as spam": 1 } },
      // The expired one couldn't be copied.
      attachments: { imported: 1, leftOut: { "that couldn't be fetched": 1 } },
    },
  });
  const conversations = await conversationsOf();
  expect(conversations).toEqual([
    {
      subject: "Exporting",
      // The team replied last.
      status: "WAITING",
      origin: "WIDGET",
      snoozedUntil: new Date("2099-01-01T09:00:00.000Z"),
      email: null,
      user: { name: "Mira Fenwick", ssoIdentity: { email: "e2e-userjot-mira@example.com" } },
      assignee: { name: "Arlo Here" },
      heldBy: null,
      // The handoff and the assignment aren't messages.
      messages: [
        { author: "USER", note: false, channel: "WIDGET", body: "Can I export?", authorUser: { name: "Mira Fenwick" }, attachments: [{ filename: "screenshot.png", contentType: "image/png" }], attachmentsDropped: 0 },
        { author: "AI", note: false, channel: "WIDGET", body: "Yes: Settings → Export.", authorUser: null, attachments: [], attachmentsDropped: 0 },
        { author: "TEAM", note: true, channel: "WIDGET", body: "Mira is on the Pro plan.", authorUser: { name: "Olive Owner" }, attachments: [], attachmentsDropped: 0 },
        { author: "TEAM", note: false, channel: "WIDGET", body: "It's under Settings → Export, as CSV.", authorUser: { name: "Arlo Here" }, attachments: [], attachmentsDropped: 0 },
      ],
    },
    {
      subject: "Invoice",
      status: "CLOSED",
      origin: "EMAIL",
      snoozedUntil: null,
      email: null,
      user: { name: "Sam Sender", ssoIdentity: { email: "e2e-userjot-sam@example.com" } },
      assignee: null,
      heldBy: null,
      messages: [
        { author: "USER", note: false, channel: "EMAIL", body: "Could you resend my invoice?", authorUser: { name: "Sam Sender" }, attachments: [], attachmentsDropped: 1 },
        { author: "TEAM", note: false, channel: "EMAIL", body: "Here it is.", authorUser: { name: "Olive Owner" }, attachments: [], attachmentsDropped: 0 },
      ],
    },
    {
      subject: "Your trial",
      status: "CLOSED",
      origin: "EMAIL",
      snoozedUntil: null,
      email: null,
      user: { name: "Tobias Quill", ssoIdentity: { email: "e2e-userjot-tobias@example.com" } },
      assignee: null,
      heldBy: null,
      messages: [{ author: "TEAM", note: false, channel: "EMAIL", body: "How is your trial going?", authorUser: { name: "Olive Owner" }, attachments: [], attachmentsDropped: 0 }],
    },
  ]);
  // Sam's address proves nothing: a lead, never matched to anyone by it.
  expect(await prisma.importedRecord.count({ where: { projectId: project.id, kind: "lead", externalId: "identity:ident_sam sender" } })).toBe(1);
  expect(mailbox.emails.length).toBe(emailed);

  const again = await importParts(["contacts", "inbox"]);
  expect(again.counts.conversations).toEqual({ imported: 0, leftOut: { "already brought across earlier": 3, "marked as spam": 1 } });
  expect(again.counts.messages).toBeUndefined();
  expect(await conversationsOf()).toEqual(conversations);
});

test("inbox: a conversation with more than 500 messages comes whole, none said to be missing (UserJot's timeline has them all)", async () => {
  fake.pageSize = 100;
  const [hello] = fake.fixtures.conversations;
  // Its first message well after it began, as Featurebase's cut-off conversations look.
  fake.fixtures.timeline.conv_hello = Array.from({ length: 520 }, (_, i) => ({
    id: `tl_long_${i}`,
    conversation_id: "conv_hello",
    sequence: i,
    visibility: "public",
    actor: fake.fixtures.timeline.conv_hello![0]!.actor,
    created_at: new Date(Date.parse(String(hello!.created_at)) + 120_000 + i * 1000).toISOString(),
    type: "message",
    body: `Message ${i}`,
    attachments: [],
    edited_at: null,
  }));
  const done = await importParts(["contacts", "inbox"]);
  expect(done.counts.conversations).toEqual({ imported: 3, leftOut: { "marked as spam": 1 } });
  expect(await prisma.conversationMessage.count({ where: { conversation: { projectId: project.id, subject: "Exporting" } } })).toBe(520);
});

test("inbox: a conversation marked as spam after it was listed is left out when it's read, counted as spam", async () => {
  fake.onRequest = (request) => {
    if (request.startsWith("GET /v1/conversations/conv_email")) {
      fake.fixtures.conversations.find((c) => c.id === "conv_email")!.status = "spam";
    }
  };
  const done = await importParts(["contacts", "inbox"]);
  expect(done.counts.conversations).toEqual({ imported: 2, leftOut: { "marked as spam": 2 } });
  expect((await conversationsOf()).map((c) => c.subject)).toEqual(["Exporting", "Your trial"]);
});

test("inbox: one marked as spam when it's read is counted once, however often its page is read again", async () => {
  // The page's reading runs out of time after Invoice, so the page (all four on one) is read again from its start.
  fake.pageSize = 100;
  const now = Date.now.bind(Date);
  let ahead = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now() + ahead);
  // Spam when it's read, not yet when it's listed, each time.
  const hello = fake.fixtures.conversations.find((c) => c.id === "conv_hello")!;
  fake.onRequest = (request) => {
    hello.status = request.startsWith("GET /v1/conversations/conv_hello") ? "spam" : "open";
    if (request.startsWith("GET /v1/conversations/conv_email/timeline")) {
      ahead = 95_000;
    }
  };
  const done = await importParts(["contacts", "inbox"]);
  expect(done.counts.conversations).toEqual({ imported: 2, leftOut: { "marked as spam": 2 } });
});

test("inbox: one assigned to a teammate UserJot no longer has is held by the placeholder their replies are under, named as there", async () => {
  const hello = fake.fixtures.conversations.find((c) => c.id === "conv_hello")!;
  const dana = { id: "ident_dana", type: "team", name: "Dana Gone", email: null, avatar_url: null, member: null };
  hello.assignee = dana;
  fake.fixtures.timeline.conv_hello!.push({ id: "tl_dana", conversation_id: "conv_hello", sequence: 99, type: "message", visibility: "public", actor: dana, created_at: "2025-04-01T12:00:00.000Z", body: "On it.", attachments: [], edited_at: null });
  await importParts(["contacts", "inbox"]);
  const conversation = await prisma.conversation.findFirstOrThrow({
    where: { projectId: project.id, subject: "Exporting" },
    select: { assigneeId: true, heldBy: { select: { id: true, name: true } }, messages: { where: { body: { contains: "On it." } }, select: { authorId: true } } },
  });
  expect(conversation).toMatchObject({ assigneeId: null, heldBy: { name: "Dana Gone" } });
  expect(conversation.messages[0]!.authorId).toBe(conversation.heldBy!.id);
});

test("inbox: one assigned to a teammate UserJot no longer has who never wrote in it is held by a placeholder named as there, for their address", async () => {
  fake.fixtures.conversations.find((c) => c.id === "conv_hello")!.assignee = { id: "ident_dana", type: "team", name: "Dana Gone", email: "e2e-userjot-dana@example.com", avatar_url: null, member: null };
  await importParts(["contacts", "inbox"]);
  const conversation = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id, subject: "Exporting" }, select: { heldBy: { select: { name: true, placeholderFor: true } } } });
  expect(conversation.heldBy).toEqual({ name: "Dana Gone", placeholderFor: "e2e-userjot-dana@example.com" });
});

test("inbox: one brought before and listed as spam since is left as it was, counted as already here", async () => {
  await importParts(["contacts", "inbox"]);
  fake.fixtures.conversations.find((c) => c.id === "conv_hello")!.status = "spam";
  const again = await importParts(["contacts", "inbox"]);
  expect(again.counts.conversations).toEqual({ imported: 0, leftOut: { "already brought across earlier": 3, "marked as spam": 1 } });
});

test("inbox: one brought before and marked as spam since is left as it was, counted as already here", async () => {
  await importParts(["contacts", "inbox"]);
  const hello = fake.fixtures.conversations.find((c) => c.id === "conv_hello")!;
  hello.updated_at = new Date().toISOString();
  fake.onRequest = (request) => {
    if (request.startsWith("GET /v1/conversations/conv_hello")) {
      hello.status = "spam";
    }
  };
  const again = await importParts(["contacts", "inbox"]);
  expect(again.counts.conversations).toEqual({ imported: 0, leftOut: { "already brought across earlier": 3, "marked as spam": 1 } });
});
