import { prisma } from "@tuti/db";
import { CHANGELOG_PAGE, importsSettled, portalAddress } from "@tuti/jobs";
import { FAKE_FERNDESK_FILES, FAKE_FERNDESK_KEY, type FerndeskFake, ferndeskFixtures, type S3Fake, startFerndeskFake, startS3Fake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { importSummary } from "@/lib/import-parts";
import { publishChangelogEntry, unpublishChangelogEntry } from "@/server/operations/changelog";
import { getImport, startImport } from "@/server/operations/imports";
import { syncUsersOperation } from "@/server/operations/users";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

/** Imports from Ferndesk (docs/plan.md, Import from Ferndesk): its help center, changelog, users, helpdesk and AI conversations, against its fake. */

let fake: FerndeskFake;
let s3: S3Fake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  [fake, s3] = await Promise.all([startFerndeskFake(), startS3Fake()]);
});
afterAll(() => Promise.all([fake.close(), s3.close()]));
const limits = { ...CHANGELOG_PAGE };
afterEach(() => {
  vi.unstubAllEnvs();
  Object.assign(CHANGELOG_PAGE, limits);
});
beforeEach(async () => {
  vi.stubEnv("FERNDESK_API_URL", fake.url);
  for (const [name, value] of Object.entries(s3.env)) {
    vi.stubEnv(name, value);
  }
  // The fake serves its files on this machine.
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
  Object.assign(fake, { fixtures: ferndeskFixtures(), pageSize: 100, requests: [], forbidden: new Set(), helpdesk: true });
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});

const asOwner = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const start = (parts: string[], key = FAKE_FERNDESK_KEY, options: { publishArticles?: boolean } = {}) => call(startImport, asOwner(), { source: "ferndesk", key, parts, ...options } as never);
/** Imports these parts, start to end; its view. */
async function importParts(parts: string[], options: { publishArticles?: boolean } = {}) {
  await start(parts, FAKE_FERNDESK_KEY, options);
  await importsSettled();
  return (await call(getImport, asOwner(), {})).import!;
}
const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: { status: number; code: string; message: string }) => ({ status: error.status, code: error.code, message: error.message }));
const collections = () =>
  prisma.collection.findMany({ where: { projectId: project.id }, orderBy: [{ parentId: { sort: "asc", nulls: "first" } }, { order: "asc" }], select: { name: true, slug: true, description: true, order: true, parent: { select: { name: true } } } });
const article = (title: string) =>
  prisma.article.findFirstOrThrow({
    where: { projectId: project.id, title },
    select: { slug: true, body: true, content: true, publishedAt: true, createdAt: true, collection: { select: { name: true } }, changes: { select: { body: true } }, _count: { select: { revisions: true } } },
  });
type Node = { type: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Node[]; text?: string };
const nodesOf = (node: Node): Node[] => [node, ...(node.content ?? []).flatMap(nodesOf)];
const linksIn = (doc: unknown) => nodesOf(doc as Node).flatMap((node) => (node.marks ?? []).filter((mark) => mark.type === "link").map((mark) => ({ text: node.text, href: mark.attrs?.href })));
const entries = () =>
  prisma.changelogEntry.findMany({ where: { projectId: project.id }, orderBy: { number: "asc" }, select: { title: true, body: true, tags: true, publishedAt: true, subscribersEmailedAt: true } });
const conversations = () =>
  prisma.conversation.findMany({
    where: { projectId: project.id },
    orderBy: { number: "asc" },
    select: { subject: true, status: true, user: { select: { name: true } }, messages: { orderBy: { createdAt: "asc" }, select: { author: true, body: true, importId: true } } },
  });

test("a start is refused, nothing made, for a key Ferndesk refuses or one that can't read a part", async () => {
  expect(await refusal(start(["docs"], "fdsk_wrong"))).toEqual({ status: 400, code: "bad_key", message: "Ferndesk didn't accept this API key. Check you copied all of it, or make a new one." });
  // A read-only key can't list drafts.
  fake.forbidden.add("/v1/articles");
  expect(await refusal(start(["docs"]))).toEqual({ status: 400, code: "cant_read", message: "This key can't read Help center in Ferndesk. Use a key that can, or leave Help center out." });
  fake.forbidden.clear();
  fake.forbidden.add("/v1/users");
  expect(await refusal(start(["contacts"]))).toEqual({ status: 400, code: "cant_read", message: "This key can't read Contacts in Ferndesk. Use a key that can, or leave Contacts out." });
  // A read-only key can't list a changelog's drafts.
  fake.forbidden.clear();
  fake.forbidden.add("/v1/changelogs/col_changelog/entries");
  expect(await refusal(start(["changelog"]))).toEqual({ status: 400, code: "cant_read", message: "This key can't read Changelog in Ferndesk. Use a key that can, or leave Changelog out." });
  // Ferndesk has no team or feedback.
  expect(await refusal(start(["feedback"]))).toMatchObject({ status: 400, code: "invalid_input" });
  // Only a source that can't say who may read each article is asked how its published ones come.
  expect(await refusal(call(startImport, asOwner(), { source: "featurebase", key: "sk_any", parts: ["docs"], publishArticles: true }))).toMatchObject({
    status: 400,
    code: "invalid_input",
    message: "Featurebase says who may read each article: its articles come as they were",
  });
  expect(await prisma.dataImport.count({ where: { projectId: project.id } })).toBe(0);
});

test("the help center comes across, asked to come as published: sections and collections in their tree, articles with their content, images and links, published or draft as they were; again, nothing twice", async () => {
  const emailed = mailbox.emails.length;
  // A few to a page, so every list is read past its first.
  fake.pageSize = 2;
  const done = await importParts(["docs"], { publishArticles: true });

  expect(done).toMatchObject({ state: "done", counts: { collections: { imported: 5, leftOut: {} }, articles: { imported: 4, leftOut: {} } } });
  expect(importSummary(done)).toBe("5 collections, 4 articles brought across; 4 old addresses redirected.");
  // Two sections: each a top-level collection, in their order; collections by name within.
  expect(await collections()).toEqual([
    { name: "Guides", slug: "guides", description: "", order: 0, parent: null },
    { name: "API", slug: "api", description: "", order: 1, parent: null },
    { name: "Billing", slug: "billing", description: "Plans and payments.", order: 0, parent: { name: "Guides" } },
    { name: "Getting started", slug: "getting-started", description: "", order: 1, parent: { name: "Guides" } },
    { name: "Invoices", slug: "invoices", description: "Finding and paying them.", order: 0, parent: { name: "Billing" } },
  ]);

  const portal = await portalAddress(project.slug);
  const welcome = await article("Welcome to Acme");
  expect(welcome).toMatchObject({
    slug: "welcome-to-acme",
    collection: { name: "Getting started" },
    createdAt: new Date("2024-03-01T09:00:00.000Z"),
    publishedAt: new Date("2024-03-02T09:00:00.000Z"),
    // Its stale draft (published past since) isn't its unpublished changes.
    changes: null,
    _count: { revisions: 1 },
  });
  expect(welcome.body).toContain("Acme keeps every invoice in one place.");
  // Links to another article (later in the list) and to a collection, by their public addresses, point at their new
  // pages; others stay as they are.
  expect(linksIn(welcome.content)).toEqual([
    { text: "Paying by card", href: `${portal}/help/paying-by-card` },
    { text: "Billing", href: `${portal}/help/billing` },
    { text: "our blog", href: "https://example.com/a-blog-post" },
  ]);
  const image = nodesOf(welcome.content as Node).find((node) => node.type === "image")!;
  expect(await prisma.media.findUniqueOrThrow({ where: { id: image.attrs!.mediaId as string }, select: { status: true, width: true } })).toEqual({ status: "READY", width: 96 });

  // Published with an open draft: the draft is its unpublished changes.
  expect(await article("Paying by card")).toMatchObject({
    collection: { name: "Invoices" },
    publishedAt: expect.any(Date),
    body: "Cards are charged on the 1st. See Welcome to Acme.",
    // With its image (its alt text in the plain text).
    changes: { body: "Cards are charged on the 1st. Amex is coming soon.\nAmex" },
    _count: { revisions: 2 },
  });
  expect(linksIn((await article("Paying by card")).content)).toEqual([{ text: "Welcome to Acme", href: `${portal}/help/welcome-to-acme` }]);
  // A draft stays one; one in no collection goes in its section's.
  expect(await article("Roadmap notes")).toMatchObject({ slug: "2027-roadmap-notes", publishedAt: null, body: "Not ready yet.", collection: { name: "Getting started" } });
  expect(await article("API keys")).toMatchObject({ publishedAt: expect.any(Date), collection: { name: "API" } });
  expect(mailbox.emails.length).toBe(emailed);

  // Again: nothing twice.
  const again = await importParts(["docs"], { publishArticles: true });
  expect(again).toMatchObject({ state: "done", counts: { collections: { imported: 0, leftOut: { "already brought across earlier": 5 } }, articles: { imported: 0, leftOut: { "already brought across earlier": 4 } } } });
  expect(await collections()).toHaveLength(5);
  expect(await prisma.article.count({ where: { projectId: project.id } })).toBe(4);
});

test("by default, articles published in Ferndesk come as drafts for the team to check and publish: Ferndesk doesn't say which were private", async () => {
  const done = await importParts(["docs"]);

  expect(await prisma.dataImport.findUniqueOrThrow({ where: { id: done.id }, select: { publishArticles: true } })).toEqual({ publishArticles: false });
  expect(done.counts).toMatchObject({ articles: { imported: 1, leftOut: {} }, heldDrafts: { imported: 3, leftOut: {} }, unpublishedChanges: { imported: 0, leftOut: { "(the article came as a draft of its published text)": 1 } } });
  expect(importSummary(done)).toBe(
    "5 collections, 1 article, 3 articles as drafts (published there; publish them once you've checked them) brought across; 4 old addresses redirected. Left out: 1 article's unpublished changes (the article came as a draft of its published text).",
  );
  expect(await prisma.article.count({ where: { projectId: project.id, publishedAt: { not: null } } })).toBe(0);
  // One open draft is counted: API keys' is the same as what's published.
  // Its content and links all the same. One with an open draft keeps what readers saw, so publishing it once checked puts that live.
  expect(await article("Welcome to Acme")).toMatchObject({ publishedAt: null, changes: null, body: expect.stringContaining("Acme keeps every invoice in one place.") });
  expect(await article("Paying by card")).toMatchObject({ publishedAt: null, changes: null, body: "Cards are charged on the 1st. See Welcome to Acme." });
  // Its draft's image isn't copied for nothing: only the published one's is in the project's media.
  expect(await prisma.media.count({ where: { projectId: project.id } })).toBe(1);
});

test("a help center of one section is its collections themselves", async () => {
  fake.fixtures.sections = fake.fixtures.sections.slice(0, 1);
  fake.fixtures.articles = fake.fixtures.articles.filter((a) => a.id !== "art_keys");
  await importParts(["docs"]);
  expect((await collections()).map((c) => [c.name, c.parent?.name ?? null])).toEqual([
    ["Billing", null],
    ["Getting started", null],
    ["Invoices", "Billing"],
  ]);
});

test("a help center whose other section is its changelog is its own section's collections, the changelog and its entries left out", async () => {
  fake.fixtures.sections = fake.fixtures.sections.filter((s) => s.id !== "sect_api");
  fake.fixtures.articles = fake.fixtures.articles.filter((a) => a.id !== "art_keys");
  const done = await importParts(["docs"], { publishArticles: true });
  expect(done.counts).toMatchObject({ collections: { imported: 3, leftOut: {} }, articles: { imported: 3, leftOut: {} } });
  // Every article read once to see which sections are only a changelog's, not again for each page.
  expect(fake.requests.filter((request) => /\/articles\?.*status=all/.test(request) && !request.includes("format=html") && !request.includes("page_size=1&"))).toHaveLength(1);
  // Nor what they're sorted by, its language or its teammates: the start's checks (all but the teammates'), then once each.
  const reads = (list: string) => fake.requests.filter((request) => request.split("?")[0] === `GET /v1/${list}`).length;
  expect(["sections", "collections", "changelogs", "articles/languages", "teammates"].map((list) => [list, reads(list)])).toEqual([
    ["sections", 2],
    ["collections", 2],
    ["changelogs", 2],
    ["articles/languages", 2],
    ["teammates", 1],
  ]);
  expect((await collections()).map((c) => [c.name, c.parent?.name ?? null])).toEqual([
    ["Billing", null],
    ["Getting started", null],
    ["Invoices", "Billing"],
  ]);
  expect((await prisma.article.findMany({ where: { projectId: project.id }, orderBy: { title: "asc" }, select: { title: true } })).map((a) => a.title)).toEqual(["Paying by card", "Roadmap notes", "Welcome to Acme"]);
  expect(await prisma.changelogEntry.count({ where: { projectId: project.id } })).toBe(0);
});

test("a section a changelog shares with an article in no collection stays the help center's", async () => {
  fake.fixtures.changelogs[0]!.sectionId = "sect_api";
  fake.fixtures.sections = fake.fixtures.sections.filter((s) => s.id !== "sect_changelog");
  await importParts(["changelog", "docs"], { publishArticles: true });
  expect((await collections()).filter((c) => !c.parent).map((c) => c.name)).toEqual(["Guides", "API"]);
  expect(await article("API keys")).toMatchObject({ collection: { name: "API" } });
  expect(await prisma.article.count({ where: { projectId: project.id } })).toBe(4);
  // Both parts need the changelogs: each one's check, then once for the two.
  expect(fake.requests.filter((request) => request.startsWith("GET /v1/changelogs?"))).toHaveLength(3);
});

test("a section a changelog shares with other collections stays the help center's, with them in it", async () => {
  fake.fixtures.changelogs[0]!.sectionId = "sect_guides";
  fake.fixtures.sections = fake.fixtures.sections.filter((s) => s.id !== "sect_changelog");
  await importParts(["docs"], { publishArticles: true });
  expect((await collections()).map((c) => [c.name, c.parent?.name ?? null])).toEqual([
    ["Guides", null],
    ["API", null],
    ["Billing", "Guides"],
    ["Getting started", "Guides"],
    ["Invoices", "Billing"],
  ]);
});

test("collections in no section are the default section's: one holding them beside a changelog stays, with them in it", async () => {
  fake.fixtures.changelogs[0]!.sectionId = "sect_guides";
  fake.fixtures.sections = fake.fixtures.sections.filter((s) => s.id !== "sect_changelog");
  for (const collection of fake.fixtures.collections) {
    collection.sectionId = null;
  }
  await importParts(["docs"], { publishArticles: true });
  expect((await collections()).map((c) => [c.name, c.parent?.name ?? null])).toEqual([
    ["Guides", null],
    ["API", null],
    ["Billing", "Guides"],
    ["Getting started", "Guides"],
    ["Invoices", "Billing"],
  ]);
});

test("a help center imported before its changelog section was left out keeps its section as the collection it made: what's new goes in there", async () => {
  // Guides and the changelog's own section: before, two sections, so Guides came as a collection, recorded as one.
  fake.fixtures.sections = fake.fixtures.sections.filter((s) => s.id !== "sect_api");
  fake.fixtures.articles = fake.fixtures.articles.filter((a) => a.id !== "art_keys");
  const guides = await prisma.collection.create({ data: { projectId: project.id, name: "Guides", slug: "guides" }, select: { id: true } });
  await prisma.importedRecord.create({ data: { projectId: project.id, source: "FERNDESK", kind: "collection", externalId: "sect_guides", localId: guides.id } });
  await importParts(["docs"], { publishArticles: true });

  // A collection added in Ferndesk since, and an import again.
  fake.fixtures.collections.unshift({ id: "col_security", sectionId: "sect_guides", parentCollectionId: null, title: "Security", subtitle: null, shortId: "sec01", createdAt: "2024-05-01T09:00:00.000Z", updatedAt: "2024-05-01T09:00:00.000Z" });
  const again = await importParts(["docs"], { publishArticles: true });
  expect(again.counts).toMatchObject({ collections: { imported: 1 } });
  expect((await collections()).map((c) => [c.name, c.parent?.name ?? null])).toEqual([
    ["Guides", null],
    ["Billing", "Guides"],
    ["Getting started", "Guides"],
    ["Security", "Guides"],
    ["Invoices", "Billing"],
  ]);
});

test("the changelog comes across: entries oldest first, a page at a time, published at their dates and drafts as drafts with their draft's text, tags as tags, images; nothing emailed; again, nothing twice", async () => {
  const emailed = mailbox.emails.length;
  // One to a list page and two to an import page, so both are read past their first.
  fake.pageSize = 1;
  CHANGELOG_PAGE.entries = 2;
  const done = await importParts(["changelog"], { publishArticles: true });
  expect(done).toMatchObject({ state: "done", counts: { changelogEntries: { imported: 3, leftOut: {} }, changelogImages: { imported: 1, leftOut: {} } } });
  expect(importSummary(done)).toBe("3 changelog entries, 1 image in the changelog brought across.");
  // The start's check, then each of the list's three pages once, not again for each page brought.
  expect(fake.requests.filter((request) => request.includes("/entries?"))).toHaveLength(4);
  expect(await entries()).toEqual([
    // Shown on the day before it went live: that day.
    { title: "Exports", body: "Exports take half the time.", tags: ["IMPROVED", "FIXED"], publishedAt: new Date("2024-04-02T00:00:00.000Z"), subscribersEmailedAt: null },
    { title: "Faster search", body: "Search results load twice as fast.\nSearch", tags: ["NEW"], publishedAt: new Date("2024-04-10T15:00:00.000Z"), subscribersEmailedAt: null },
    { title: "Single sign-on (beta)", body: "Coming soon.", tags: [], publishedAt: null, subscribersEmailedAt: null },
  ]);
  expect(await prisma.media.findMany({ where: { projectId: project.id }, select: { status: true, width: true } })).toEqual([{ status: "READY", width: 96 }]);
  // Nothing in the help center.
  expect(await prisma.article.count({ where: { projectId: project.id } })).toBe(0);
  expect(mailbox.emails.length).toBe(emailed);

  const again = await importParts(["changelog"], { publishArticles: true });
  expect(again.counts).toMatchObject({ changelogEntries: { imported: 0, leftOut: { "already brought across earlier": 3 } } });
  expect(await prisma.changelogEntry.count({ where: { projectId: project.id } })).toBe(3);
  expect(await prisma.media.count({ where: { projectId: project.id } })).toBe(1);
});

test("an entry whose text opens with a full-width image, described by its title or not at all, has it as its cover, out of the text: Ferndesk has no featured image; a small one stays", async () => {
  const html = (entry: string, img: string, text: string) => (fake.fixtures.entries.find((e) => e.id === entry)!.contentHtml = `<p>${img}</p><p>${text}</p>`);
  html("art_search", `<img src="${FAKE_FERNDESK_FILES}user-images/search.png" alt="Faster search">`, "Search results load twice as fast.");
  html("art_exports", `<img src="${FAKE_FERNDESK_FILES}user-images/exports.png">`, "Exports take half the time.");
  // An icon at a quarter of the width: it stays where it is.
  (fake.fixtures.entries.find((e) => e.id === "art_sso")!.draft as { contentHtml: string }).contentHtml = `<p><img src="${FAKE_FERNDESK_FILES}user-images/sso.png" alt="Lock" data-width="25"></p><p>Coming soon.</p>`;
  const done = await importParts(["changelog"], { publishArticles: true });
  expect(done.counts).toMatchObject({ changelogImages: { imported: 3, leftOut: {} } });
  const rows = await prisma.changelogEntry.findMany({ where: { projectId: project.id }, orderBy: { number: "asc" }, select: { title: true, body: true, content: true, cover: { select: { attachedAt: true } } } });
  expect(rows.map(({ title, body, cover }) => ({ title, body, cover: Boolean(cover?.attachedAt) }))).toEqual([
    { title: "Exports", body: "Exports take half the time.", cover: true },
    { title: "Faster search", body: "Search results load twice as fast.", cover: true },
    { title: "Single sign-on (beta)", body: "Lock\nComing soon.", cover: false },
  ]);
  expect(rows.slice(0, 2).map((row) => JSON.stringify(row.content).includes('"image"'))).toEqual([false, false]);
});

test("an opening image whose description says more than the entry's title stays in the text, so its words aren't lost: no cover", async () => {
  const search = fake.fixtures.entries.find((entry) => entry.id === "art_search")!;
  search.contentHtml = `<p><img src="${FAKE_FERNDESK_FILES}user-images/search.png" alt="Median search time fell by half"></p><p>Search results load twice as fast.</p>`;
  await importParts(["changelog"], { publishArticles: true });
  expect(await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, title: "Faster search" }, select: { body: true, coverId: true } })).toEqual({
    body: "Median search time fell by half\nSearch results load twice as fast.",
    coverId: null,
  });
});

test("by default, changelog entries published in Ferndesk come as drafts for the team to check and publish, with their dates: Ferndesk doesn't say who could read them", async () => {
  const done = await importParts(["changelog"]);
  expect(done.counts).toMatchObject({ changelogEntries: { imported: 1, leftOut: {} }, heldEntries: { imported: 2, leftOut: {} } });
  expect(importSummary(done)).toBe("1 changelog entry, 2 changelog entries as drafts (published there; publish them once you've checked them), 1 image in the changelog brought across.");
  expect(
    await prisma.changelogEntry.findMany({ where: { projectId: project.id }, orderBy: { number: "asc" }, select: { title: true, publishedAt: true, createdAt: true } }),
  ).toEqual([
    { title: "Exports", publishedAt: null, createdAt: new Date("2024-04-03T09:00:00.000Z") },
    { title: "Faster search", publishedAt: null, createdAt: new Date("2024-04-10T15:00:00.000Z") },
    { title: "Single sign-on (beta)", publishedAt: null, createdAt: new Date("2024-04-12T09:00:00.000Z") },
  ]);
});

test("publishing a changelog entry imported as a draft keeps its Ferndesk date and isn't announced, but is emailed as asked; published again later, it's like any other", async () => {
  await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: "e2e-ferndesk-reader@example.com", token: "t", confirmedAt: new Date() } });
  await importParts(["changelog"]);
  const published = await call(publishChangelogEntry, asOwner(), { number: 1, announce: true, emailSubscribers: true });
  expect(published).toMatchObject({ publishedAt: "2024-04-02T00:00:00.000Z", announced: false });
  expect(await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: 1 }, select: { importedPublishedAt: true } })).toEqual({ importedPublishedAt: null });
  expect((await mailbox.latestTo("e2e-ferndesk-reader@example.com")).subject).toContain("Exports");
  // Unpublished and published again: news now, announced as asked, and not emailed a second time.
  await call(unpublishChangelogEntry, asOwner(), { number: 1 });
  const again = await call(publishChangelogEntry, asOwner(), { number: 1, announce: true, emailSubscribers: true });
  expect(again).toMatchObject({ announced: true });
  expect(Date.parse(again.publishedAt!)).toBeGreaterThan(Date.parse("2025-01-01"));
  expect(mailbox.emails.filter((email) => email.to.includes("e2e-ferndesk-reader@example.com"))).toHaveLength(1);
});

test("an imported draft published by a release that didn't know its date, then unpublished, is published again as news", async () => {
  await importParts(["changelog"]);
  // The previous release's publish, during a deploy: today's date, the imported one left.
  await prisma.changelogEntry.updateMany({ where: { projectId: project.id, number: 1 }, data: { publishedAt: new Date() } });
  await call(unpublishChangelogEntry, asOwner(), { number: 1 });
  const again = await call(publishChangelogEntry, asOwner(), { number: 1, announce: true });
  expect(again).toMatchObject({ announced: true });
  expect(Date.parse(again.publishedAt!)).toBeGreaterThan(Date.parse("2025-01-01"));
});

test("one who never verified their address in Ferndesk isn't matched to the user here who has it: anyone can type any address", async () => {
  await call(syncUsersOperation, asOwner(), { users: [{ id: "app-tobias", name: "The real Tobias", email: "e2e-ferndesk-tobias@example.com" }] });
  fake.helpdesk = false;
  await importParts(["contacts", "inbox"]);
  expect(await prisma.ssoIdentity.findMany({ where: { projectId: project.id }, orderBy: { externalId: "asc" }, select: { externalId: true, user: { select: { name: true } } } })).toEqual([
    { externalId: "app-tobias", user: { name: "The real Tobias" } },
    { externalId: "ferndesk:hcusr_mira", user: { name: "Mira Fenwick" } },
    { externalId: "ferndesk:hcusr_tobias", user: { name: "Tobias Quill" } },
  ]);
  // Mira's verified address is hers: her conversation is with her user.
  expect((await conversations())[0]).toMatchObject({ user: { name: "Mira Fenwick" } });
});

test("users come across as Contacts, and the AI assistant's conversations as closed ones in the Inbox, by their person or a visitor; again, nothing twice", async () => {
  // A workspace that hasn't turned the helpdesk on: only the AI assistant's.
  fake.helpdesk = false;
  const emailed = mailbox.emails.length;
  const done = await importParts(["contacts", "inbox"]);

  expect(done).toMatchObject({ state: "done", counts: { contacts: { imported: 2 }, conversations: { imported: 2, leftOut: {} } } });
  expect(await prisma.ssoIdentity.findMany({ where: { projectId: project.id }, orderBy: { email: "asc" }, select: { externalId: true, email: true, properties: true, user: { select: { name: true } } } })).toEqual([
    { externalId: "ferndesk:hcusr_mira", email: "e2e-ferndesk-mira@example.com", properties: { plan: "pro" }, user: { name: "Mira Fenwick" } },
    { externalId: "ferndesk:hcusr_tobias", email: "e2e-ferndesk-tobias@example.com", properties: {}, user: { name: "Tobias Quill" } },
  ]);
  const [mira, visitor] = await conversations();
  expect(mira).toMatchObject({
    // Their own first words, not Ferndesk's summary for the team ("Asked how to export to CSV."): they see the subject.
    subject: "Can I export my data to CSV?",
    status: "CLOSED",
    user: { name: "Mira Fenwick" },
    messages: [
      { author: "USER", body: "Can I export my data to CSV?", importId: done.id },
      { author: "AI", body: expect.stringMatching(/^Yes: Settings → Export\.\n+It takes a minute\.$/), importId: done.id },
    ],
  });
  // Text, not markup.
  expect(visitor).toMatchObject({ subject: "Do you have an <API>?", status: "CLOSED", user: null, messages: [{ author: "USER", body: "Do you have an <API>?" }, { author: "AI" }] });
  expect(mailbox.emails.length).toBe(emailed);

  // Mira asked again later: another import adds only that turn and the answer.
  const later = fake.fixtures.conversations[0]!;
  later.updatedAt = new Date().toISOString();
  (later.transcript as unknown[]).push({ role: "user", text: "And to Excel?" }, { role: "assistant", text: "Open the CSV in Excel." });
  const again = await importParts(["contacts", "inbox"]);
  expect(again.counts).toMatchObject({ conversations: { imported: 0, leftOut: { "already brought across earlier": 2 } }, messages: { imported: 2 } });
  expect(await prisma.conversation.count({ where: { projectId: project.id } })).toBe(2);
  expect((await conversations())[0]!.messages.map((m) => m.body)).toEqual(["Can I export my data to CSV?", expect.stringContaining("Yes: Settings"), "And to Excel?", "Open the CSV in Excel."]);
  expect(await prisma.ssoIdentity.count({ where: { projectId: project.id } })).toBe(2);
});

test("the helpdesk's conversations come across first, with their messages, notes and files, each by who wrote it; then the AI assistant's; spam and replies never sent stay out; again, only what's new", async () => {
  const emailed = mailbox.emails.length;
  const done = await importParts(["contacts", "inbox"]);

  expect(done).toMatchObject({ state: "done", counts: { conversations: { imported: 5, leftOut: {} }, attachments: { imported: 1, leftOut: { "that couldn't be fetched": 1 } } } });
  // Rosa came with her conversation, beside the help center's users (she never signed in to it), with her address.
  expect(done.counts.contacts).toMatchObject({ imported: 3 });
  expect(await prisma.ssoIdentity.findFirst({ where: { projectId: project.id, externalId: "ferndesk:cust_rosa" }, select: { email: true, properties: true } })).toEqual({ email: "e2e-ferndesk-rosa@example.com", properties: { plan: "team" } });
  const all = await prisma.conversation.findMany({
    where: { projectId: project.id },
    orderBy: { number: "asc" },
    select: {
      subject: true,
      status: true,
      snoozedUntil: true,
      user: { select: { name: true } },
      heldBy: { select: { name: true } },
      messages: {
        orderBy: { createdAt: "asc" },
        select: { author: true, note: true, channel: true, body: true, authorUser: { select: { name: true } }, attachments: { select: { filename: true, contentType: true } }, attachmentsDropped: true },
      },
    },
  });
  expect(all.map((c) => c.subject)).toEqual(["Invoice for October", "Can I get a refund?", "Is there a dark mode?", "Can I export my data to CSV?", "Do you have an <API>?"]);
  const [invoice, handoff, chat] = all;
  expect(invoice).toMatchObject({
    // Rosa wrote last: it waits for the team. Ines isn't on the team here: her placeholder holds it.
    status: "OPEN",
    user: { name: "Rosa Lind" },
    heldBy: { name: "Ines Hart" },
    messages: [
      { author: "USER", note: false, channel: "EMAIL", body: "Could you resend October's invoice? The total looks off.", authorUser: { name: "Rosa Lind" }, attachments: [{ filename: "invoice-october.png", contentType: "image/png" }] },
      { author: "TEAM", note: true, body: "Asked billing to check the total.", authorUser: { name: "Ines Hart" }, attachments: [] },
      { author: "TEAM", note: false, channel: "EMAIL", body: "Here it is, with the total fixed.", authorUser: { name: "Ines Hart" } },
      { author: "USER", body: "Thanks! And September's?" },
      // Only a file Ferndesk gave no address for: counted as left out, the message kept (Rosa still waits for an answer).
      { author: "USER", body: "", attachments: [], attachmentsDropped: 1 },
    ],
  });
  // Handed over by the AI agent, whose note for the team is the AI's; snoozed there, snoozed here till then.
  expect(handoff).toMatchObject({
    snoozedUntil: new Date("2099-01-05T09:00:00.000Z"),
    messages: [
      { author: "USER", channel: "WIDGET", body: "Can I get a refund?" },
      { author: "AI", note: true, body: "Refunds need a teammate: the docs don't cover them.", authorUser: null },
      { author: "TEAM", note: false, body: "Yes: it's on its way.", authorUser: { name: "Ines Hart" } },
    ],
  });
  // An anonymous visitor's chat the AI agent answered: its replies that never reached them (cancelled, failed) and the system's event aren't messages.
  expect(chat).toMatchObject({ status: "CLOSED", user: null, messages: [{ author: "USER", channel: "WIDGET", body: "Is there a dark mode?" }, { author: "AI", body: "Yes: Settings → Appearance." }] });
  expect(await prisma.conversation.count({ where: { projectId: project.id, subject: "Cheap watches" } })).toBe(0);
  expect(mailbox.emails.length).toBe(emailed);

  // Rosa wrote again: another import adds only that.
  const ticket = fake.fixtures.tickets[0]!;
  ticket.last_message_at = ticket.updated_at = new Date().toISOString();
  (ticket.messages as unknown[]).push({ ...(ticket.messages as Record<string, unknown>[])[3], id: "msg_invoice_5", body_text: "Found it, never mind.", created_at: new Date().toISOString() });
  const again = await importParts(["contacts", "inbox"]);
  expect(again.counts).toMatchObject({ conversations: { imported: 0, leftOut: { "already brought across earlier": 5 } }, messages: { imported: 1 } });
  expect((await prisma.conversationMessage.findMany({ where: { conversation: { projectId: project.id, subject: "Invoice for October" } }, orderBy: { createdAt: "asc" }, select: { body: true } })).at(-1)).toEqual({ body: "Found it, never mind." });
  expect(await prisma.conversation.count({ where: { projectId: project.id } })).toBe(5);
});

test("the helpdesk's conversations and their messages a page at a time, then the AI assistant's: nothing lost between pages", async () => {
  fake.pageSize = 1;
  const done = await importParts(["contacts", "inbox"]);
  expect(done).toMatchObject({ state: "done", counts: { conversations: { imported: 5 } } });
  const invoice = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id, subject: "Invoice for October" }, select: { _count: { select: { messages: true } } } });
  expect(invoice._count.messages).toBe(5);
  expect(fake.requests.filter((r) => r.startsWith("GET /v1/conversations/conv_hd_invoice/messages")).length).toBeGreaterThanOrEqual(5);
});

test("Rosa, who wrote to the helpdesk, isn't matched to the user here with her address: anyone can type any address into a chat", async () => {
  // The project's own user with her address, as the app says who its users are.
  await call(syncUsersOperation, asOwner(), { users: [{ id: "app-rosa", name: "Rosa Here", email: "e2e-ferndesk-rosa@example.com" }] });
  await importParts(["contacts", "inbox"]);
  const invoice = await prisma.conversation.findFirstOrThrow({ where: { projectId: project.id, subject: "Invoice for October" }, select: { user: { select: { name: true } } } });
  expect(invoice.user).toEqual({ name: "Rosa Lind" });
  expect(await prisma.ssoIdentity.findMany({ where: { projectId: project.id, email: "e2e-ferndesk-rosa@example.com" }, orderBy: { externalId: "asc" }, select: { externalId: true, user: { select: { name: true } } } })).toEqual([
    { externalId: "app-rosa", user: { name: "Rosa Here" } },
    { externalId: "ferndesk:cust_rosa", user: { name: "Rosa Lind" } },
  ]);
});

test("a key that can't read the helpdesk can't start the Inbox: its conversations would be left out", async () => {
  fake.forbidden.add("/v1/conversations");
  expect(await refusal(start(["contacts", "inbox"]))).toEqual({ status: 400, code: "cant_read", message: "This key can't read Inbox in Ferndesk. Use a key that can, or leave Inbox out." });
});

test("a key that can't read the helpdesk (no Read inbox) still brings the help center, which looks for its authors among the teammates", async () => {
  fake.forbidden.add("/v1/teammates").add("/v1/conversations");
  expect(await importParts(["docs"], { publishArticles: true })).toMatchObject({ state: "done", counts: { articles: { imported: 4 } } });
});

test("the helpdesk's teammates come as invitations to send, those removed there left out; again, nothing twice; without the helpdesk, no team", async () => {
  const done = await importParts(["team"]);
  expect(done).toMatchObject({ state: "done", counts: { invitations: { imported: 1, leftOut: { "for people no longer on the team there": 1 } } } });
  expect(await prisma.invitation.findMany({ where: { projectId: project.id }, select: { email: true, role: true, sentAt: true } })).toEqual([{ email: "e2e-ferndesk-ines@example.com", role: "MEMBER", sentAt: null }]);
  expect(await importParts(["team"])).toMatchObject({ counts: { invitations: { imported: 0, leftOut: { "already brought across earlier": 1, "for people no longer on the team there": 1 } } } });

  fake.helpdesk = false;
  expect(await importParts(["team"])).toMatchObject({ state: "done", counts: {} });
  expect(await prisma.invitation.count({ where: { projectId: project.id } })).toBe(1);
});

test("a key that can't read the helpdesk's teammates can't start the Team part", async () => {
  fake.forbidden.add("/v1/teammates");
  expect(await refusal(start(["team"]))).toEqual({ status: 400, code: "cant_read", message: "This key can't read Team in Ferndesk. Use a key that can, or leave Team out." });
});
