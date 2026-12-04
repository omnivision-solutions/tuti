import { prisma } from "@tuti/db";
import { CHANGELOG_PAGE, importsSettled, portalAddress } from "@tuti/jobs";
import { billingFile, FAKE_USERJOT_KEY, type S3Fake, startS3Fake, startUserjotFake, type UserjotFake, userjotFixtures } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { setCompanyMembers, upsertCompany } from "@/server/operations/companies";
import { getImport, startImport } from "@/server/operations/imports";
import { deleteUser, syncUsersOperation } from "@/server/operations/users";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

/** Imports from UserJot (docs/plan.md, Import from UserJot, U1, U3 and U4), against the UserJot and S3 fakes. */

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
  expect(linksIn(welcome.content)).toEqual([`${portal}/docs/setup`]);
  // Unlisted and kept from search engines; its accordion as details, its link to a collection on the help center's address pointed here.
  const setup = byTitle("Setup");
  expect(setup).toMatchObject({ listing: "UNLISTED", noindex: true, publishedAt: expect.any(Date), collection: { name: "Advanced" } });
  expect(nodesOf(setup.content as Node).map((node) => node.type)).toContain("details");
  expect(setup.body).toContain("Have your API key.");
  expect(linksIn(setup.content)).toEqual([`${portal}/docs/getting-started`]);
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
  expect(linksIn(content.content)).toEqual([`${portal}/de/docs/willkommen`, other]);
  const welcome = await prisma.articleTranslation.findFirstOrThrow({ where: { projectId: project.id, language: "de", slug: "willkommen" }, select: { content: true } });
  const setupHere = (await helpArticles()).find((a) => a.title === "Setup")!;
  expect(linksIn(welcome.content)).toEqual([`${portal}/de/help/articles/einrichtung`, `${portal}/docs/${setupHere.slug}`]);
  expect(await prisma.importedRedirect.findFirst({ where: { projectId: project.id, from: "/de/help/articles/einrichtung" }, select: { to: true } })).toEqual({ to: `/de/docs/${german.slug}` });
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
  expect(linksIn(welcome.content)).toEqual([`${portal}/docs/${setupHere.slug}`, `${portal}/de/help/articles/fehlt?x=1#teil`]);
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
