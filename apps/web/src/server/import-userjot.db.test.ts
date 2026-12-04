import { prisma } from "@tuti/db";
import { CHANGELOG_PAGE, importsSettled } from "@tuti/jobs";
import { FAKE_USERJOT_KEY, type S3Fake, startS3Fake, startUserjotFake, type UserjotFake, userjotFixtures } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { setCompanyMembers, upsertCompany } from "@/server/operations/companies";
import { getImport, startImport } from "@/server/operations/imports";
import { deleteUser, syncUsersOperation } from "@/server/operations/users";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

/** Imports from UserJot (docs/plan.md, Import from UserJot, U1 and U3), against the UserJot and S3 fakes. */

let fake: UserjotFake;
let s3: S3Fake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  [fake, s3] = await Promise.all([startUserjotFake(), startS3Fake()]);
});
afterAll(() => Promise.all([fake.close(), s3.close()]));
const limits = { ...CHANGELOG_PAGE };
afterEach(() => {
  Object.assign(CHANGELOG_PAGE, limits);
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
  expect(await refusal(start(["contacts", "feedback"]))).toMatchObject({ status: 400, code: "invalid_input", message: "UserJot has no Feedback to bring" });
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
  const done = await importParts(["changelog"]);
  expect(done).toMatchObject({ state: "done", error: null, counts: { changelogEntries: { imported: 3, leftOut: {} }, changelogImages: { imported: 2, leftOut: {} } } });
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
  CHANGELOG_PAGE.entries = 1;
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
