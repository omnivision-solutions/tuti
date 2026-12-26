import { type Product, prisma } from "@tuti/db";
import { isValidElement, type ReactNode } from "react";
import { expect, onTestFinished, test, vi } from "vitest";

import WidgetPage from "@/app/portal/[project]/widget/page";
import { DocsSearchLog } from "@/components/docs-search-log";
import { WidgetDocs } from "@/components/widget-docs";
import { portalUrl } from "@/lib/hosts";
import { PAGE_LANGUAGE_HEADER } from "@/lib/language-addresses";
import { call } from "@/test/call";
import { actAs, asTheApp, createProject, inGroupNamed, onPortalHost, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";
import { rendered as tree } from "@/test/rendered";

import { WIDGET_READER_COOKIE } from "../auth/portal-readers";
import { widgetToken } from "../auth/widget-session";
import { requestContext } from "../trpc/context";
import { createCaller } from "../trpc/server";
import { searchesLogged } from "../docs-search";
import { createChangelogEntry, publishChangelogEntry } from "./changelog";
import { createArticle, publishArticle } from "./docs";
import { updateLanguages } from "./languages";
import { updateOfficeHours } from "./office-hours";

/** In what a locked article says, and nowhere else. */
const SECRET = "zebra";

/** A caller as a request to /api/trpc on the portal's address, signed out. */
const caller = async () => createCaller(await requestContext(new Headers({ host: request.host })));

/** The props of the first element of component `type` in a tree (components in it aren't run). */
function propsOf<P>(node: ReactNode, type: (props: P) => ReactNode): P | undefined {
  if (Array.isArray(node)) {
    return node.map((child) => propsOf(child, type)).find(Boolean);
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return undefined;
  }
  return node.type === type ? (node.props as P) : propsOf(node.props.children, type);
}

/** A project with Messages on (its team's faces), an update, an article for everyone and one for a group shown with a lock. */
async function widget() {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const teammate = await signUp("Teammate");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: teammate.id, role: "MEMBER" } });
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Dark mode is here", body: "Turn it on.", publishedAt: new Date(), announced: true } });
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const group = await prisma.readerGroup.create({ data: { projectId: project.id, key: "vip-group", name: "VIPs", conditions: inGroupNamed("vip-group") } });
  for (const [title, body] of [
    ["Getting started", "Start here, then set up sign-in."],
    ["Single sign-on", `The ${SECRET} setup for sign-in.`],
  ]) {
    const { slug } = await call(createArticle, as, { title, body });
    await call(publishArticle, as, { slug });
  }
  const locked = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: "single-sign-on" }, select: { id: true, publicId: true } });
  await prisma.article.update({ where: { id: locked.id }, data: { access: "GROUPS", noAccess: "LOCK", groups: { create: { groupId: group.id } } } });
  actAs(null);
  return { owner, teammate, project, group, locked };
}

test("the widget's reads (open to any reader at /api/trpc) give no one's id, no article's raw text or who may read it, nor anything a locked article says", async () => {
  const { owner, teammate, project, group, locked } = await widget();
  const reader = await caller();
  const p = project.slug;
  const reads = await Promise.all([
    reader.widget.frame({ project: p, tab: "messages" }),
    reader.widget.home({ project: p, docs: true }),
    reader.widget.whatsNew({ project: p }),
    reader.widget.docs({ project: p }),
    reader.widget.docs({ project: p, article: "getting-started" }),
    reader.widget.docs({ project: p, article: "single-sign-on" }),
    reader.widget.docs({ project: p, q: "sign-in" }),
  ]);
  const text = JSON.stringify(reads);
  // What they're for: the team's faces (an initial and a picture, never a name), the update, the article, the locked one by its title.
  expect((reads[0] as { team: { faces: unknown[] } }).team.faces).toContainEqual({ initial: "T", image: null });
  for (const name of ["Teammate", "Owner"]) {
    expect(text).not.toContain(name);
  }
  expect(text).toContain("Dark mode is here");
  expect(text).toContain("Start here");
  expect(text).toContain("Single sign-on");
  const entry = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id }, select: { id: true } });
  for (const id of [owner.id, teammate.id, project.id, group.id, group.key, locked.id, locked.publicId, entry.id]) {
    expect(text).not.toContain(id);
  }
  expect(text).not.toContain(SECRET);
});

/**
 * A page's tree with its server components run, as the server renders them: each async function component awaited, down
 * the tree (client components and plain helpers stay elements). What one of them throws, the caller sees.
 */
async function rendered(node: ReactNode): Promise<void> {
  if (Array.isArray(node)) {
    for (const child of node) {
      await rendered(child);
    }
    return;
  }
  if (!isValidElement<Record<string, unknown>>(node)) {
    return;
  }
  const { type, props } = node;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") {
    return rendered(await (type as (props: object) => Promise<ReactNode>)(props));
  }
  await rendered(props.children as ReactNode);
}

test("an open widget's Home leaves out what an off product would show: the latest update and what's new, the suggested articles", async () => {
  const { project } = await widget();
  // Read lately, so Home suggests it.
  const { id } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: "getting-started" }, select: { id: true } });
  await prisma.articleViewDay.create({ data: { articleId: id, day: new Date(), views: 5 } });
  const home = async () => (await caller()).widget.home({ project: project.slug, docs: true });
  const on = await home();
  expect(on.latest).toMatchObject({ title: "Dark mode is here" });
  expect(on.seen.fresh).toHaveLength(1);
  expect(on.suggested).toEqual([{ slug: "getting-started", title: "Getting started" }]);
  // Switched off (operations/products.ts), as What's new and the Help center refuse then.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["CHANGELOG", "HELP_CENTER"] } });
  expect(await home()).toMatchObject({ latest: null, seen: { fresh: [] }, suggested: [] });
});

test("an open widget has a Help center tab while an article is listed, whichever of the project's it is", async () => {
  const { project } = await widget();
  const docs = async () => (await (await caller()).widget.frame({ project: project.slug })).docs;
  expect(await docs()).toBe(true);
  // Read by its link alone.
  const listing = (slug: string, to: "EVERYWHERE" | "UNLISTED") => prisma.article.updateMany({ where: { projectId: project.id, slug }, data: { listing: to } });
  await listing("getting-started", "UNLISTED");
  expect(await docs()).toBe(true);
  await listing("single-sign-on", "UNLISTED");
  expect(await docs()).toBe(false);
  await listing("getting-started", "EVERYWHERE");
  expect(await docs()).toBe(true);
});

test("an article in the panel says when changes to it last went live (unless the team hides that) and whose face wrote it, while they're on the team and the panel has Messages", async () => {
  const { owner, project } = await widget();
  const article = (slug: string) => caller().then((reader) => reader.widget.docs({ project: project.slug, article: slug })).then(({ view }) => view);
  // Published, never changed since: no date, as on its portal page.
  expect(await article("getting-started")).toMatchObject({ kind: "article", article: { updatedAt: null, author: { initial: "O" } } });
  const revisedAt = new Date(Date.now() + 60_000);
  await prisma.article.updateMany({ where: { projectId: project.id }, data: { revisedAt } });
  expect(await article("getting-started")).toMatchObject({ article: { updatedAt: revisedAt.toISOString(), author: { initial: "O", image: null } } });
  // One shown with a lock: its title only, never who wrote it or when.
  const locked = await article("single-sign-on");
  expect(locked).toMatchObject({ kind: "locked" });
  expect(locked).not.toHaveProperty("article.author");
  expect(locked).not.toHaveProperty("article.updatedAt");
  await prisma.project.update({ where: { id: project.id }, data: { articleUpdatedDate: false } });
  expect(await article("getting-started")).toMatchObject({ article: { updatedAt: null } });
  // No Messages in the panel (off, or its product off): no team's faces, so no writer's face either; the date stays.
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: false } });
  expect(await article("getting-started")).toMatchObject({ kind: "article", article: { author: null } });
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true, productsOff: ["INBOX"] } });
  expect(await article("getting-started")).toMatchObject({ kind: "article", article: { author: null } });
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: [] } });
  expect(await article("getting-started")).toMatchObject({ article: { author: { initial: "O" } } });
  // Its writer gone from the team: no face.
  await prisma.teamMember.deleteMany({ where: { projectId: project.id, userId: owner.id } });
  expect(await article("getting-started")).toMatchObject({ article: { author: null } });
});

test("the widget's Help center lists each tab's most read articles, none in another tab's, and none once the team hides popular articles", async () => {
  const { project } = await widget();
  // Two tabs, the most read article in the second.
  const [guides, partners] = await Promise.all(
    ["guides", "partners"].map((slug) => prisma.docsTab.create({ data: { projectId: project.id, slug, name: slug } })),
  );
  for (const [slug, tab] of [
    ["getting-started", guides],
    ["single-sign-on", partners],
  ] as const) {
    const collection = await prisma.collection.create({ data: { projectId: project.id, tabId: tab.id, slug: `in-${slug}`, name: slug } });
    await prisma.article.updateMany({ where: { projectId: project.id, slug }, data: { collectionId: collection.id, access: "INHERIT", noAccess: "INHERIT" } });
  }
  const { id } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: "single-sign-on" }, select: { id: true } });
  await prisma.articleViewDay.create({ data: { articleId: id, day: new Date(), views: 5 } });
  const list = async () => {
    const { view } = await (await caller()).widget.docs({ project: project.slug });
    return view.kind === "list" ? { popular: view.popular, tabs: Object.fromEntries(view.docs.tabs.map((tab) => [tab.slug, tab.popular.map((a) => a.slug)])) } : null;
  };
  expect(await list()).toEqual({ popular: [], tabs: { guides: [], partners: ["single-sign-on"] } });
  // Settings › Help center: popular articles off.
  await prisma.project.update({ where: { id: project.id }, data: { docsPopular: false } });
  expect(await list()).toEqual({ popular: [], tabs: { guides: [], partners: [] } });
});

test("an off product goes from the panel: its tab, Home's way into it and its address (which opens Home), the others staying", async () => {
  const { project } = await widget();
  // The panel at `searchParams`, its server components rendered: its links and the components in it, as text.
  const open = async (searchParams: Record<string, string>) => {
    const found: string[] = [];
    const seenObjects = new WeakSet<object>();
    const page = await WidgetPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve(searchParams) } as never);
    JSON.stringify(await tree(page as ReactNode), (key, value: unknown) => {
      if (typeof value === "object" && value !== null) {
        // Props loop back to objects: each once.
        return seenObjects.has(value) ? undefined : (seenObjects.add(value), value);
      }
      if ((key === "href" || key === "component") && typeof value === "string") {
        found.push(value);
      }
      return value;
    });
    return found.join(" ");
  };
  const tabs: Record<Product, string> = { FEEDBACK: "feedback", HELP_CENTER: "docs", INBOX: "messages", CHANGELOG: "whats-new" };
  const off = async (...products: Product[]) => prisma.project.update({ where: { id: project.id }, data: { productsOff: products } });
  for (const [product, tab] of Object.entries(tabs) as [Product, string][]) {
    await off(product);
    // Its tab's address; the Help center's naming an article, as Tuti.open({ article }) does (it opens an unlisted one too).
    for (const page of [await open({}), await open({ tab, ...(tab === "docs" && { article: "getting-started" }) })]) {
      // Home (its greeting), never the off part.
      expect(page).toContain("WidgetGreeting");
      expect(page).not.toContain(`tab=${tab}`);
      for (const other of Object.values(tabs).filter((name) => name !== tab)) {
        expect(page).toContain(`tab=${other}`);
      }
    }
  }
  // The inbox on with Messages' tab hidden is Messages off (ST14: chat's one switch): not even at its address.
  await off();
  await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: ["messages"] } });
  const hidden = await open({ tab: "messages" });
  expect(hidden).toContain("WidgetGreeting");
  expect(hidden).not.toContain("tab=messages");
  await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: [] } });
  // Every product off: Home alone, with the team's greeting and quick links.
  await off("FEEDBACK", "HELP_CENTER", "INBOX", "CHANGELOG");
  const page = await open({ tab: "messages" });
  expect(page).toContain("WidgetGreeting");
  for (const tab of Object.values(tabs)) {
    expect(page).not.toContain(`tab=${tab}`);
  }
});

test("a malformed widget address is the panel's own answer, never a server error: an article no page could name, a search or update that can't be one", async () => {
  const { project } = await widget();
  // The panel at `searchParams`, its tab's server components rendered (WidgetDocs, WhatsNew, WhatsNewEntry and theirs).
  const open = async (searchParams: Record<string, string>) =>
    rendered((await WidgetPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve(searchParams) } as never)) as ReactNode);
  for (const article of ["x".repeat(201), "a\u0000b"]) {
    // The article page's "not found", as for any other.
    const docs = (await WidgetDocs({ projectSlug: project.slug, query: "", article })) as { props: { view: unknown } };
    expect(docs.props.view).toEqual({ kind: "missing" });
    await open({ tab: "docs", article });
  }
  await open({ tab: "docs", q: "a\u0000b" });
  for (const entry of ["0", "x", "99999999999", "1"]) {
    await open({ tab: "whats-new", entry });
  }
});

test("a search in the widget's Help center is counted from the browser (DocsSearchLog) with the results it shows; reading it writes nothing", async () => {
  const { project } = await widget();
  const searched = async (q: string) => propsOf((await WidgetDocs({ projectSlug: project.slug, query: q })) as ReactNode, DocsSearchLog);
  expect(await searched("sign-in")).toEqual({ project: project.slug, q: "sign-in", results: 1 });
  expect(await searched("quantum flux")).toEqual({ project: project.slug, q: "quantum flux", results: 0 });
  // Matching only an article locked for them: listed by its title, but a failed search in the team's insights, as before.
  expect(await searched("Single sign-on")).toEqual({ project: project.slug, q: "Single sign-on", results: 0 });
  // Any count still on its way has landed: reading wrote none.
  await searchesLogged();
  expect(await prisma.docsSearchDay.count({ where: { projectId: project.id } })).toBe(0);
});

test("at a language's address the panel's updates read in that language where they're translated: What's new, Home's latest and the update itself alike", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await call(updateLanguages, as, { languages: [{ code: "de", live: true, newPages: "manual" }] });
  const { number } = await call(createChangelogEntry, as, { title: "Dark mode is here", body: "Switch themes from your profile menu." });
  await call(publishChangelogEntry, as, { number });
  const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } });
  await prisma.changelogTranslation.create({
    data: { entryId, projectId: project.id, language: "de", automatic: false, title: "Dunkelmodus ist da", body: "Wechsle das Design im Profilmenü.", publishedAt: new Date() },
  });
  actAs(null);
  // The panel at /de/widget: its calls say the page's language (as the portal's pages' do).
  const german = createCaller(await requestContext(new Headers({ host: request.host, [PAGE_LANGUAGE_HEADER]: "de" })));
  const [list, home, entry] = await Promise.all([
    german.widget.whatsNew({ project: project.slug }),
    german.widget.home({ project: project.slug, docs: false }),
    german.changelog.portalEntry({ project: project.slug, slug: "dark-mode-is-here" }),
  ]);
  expect(list.entries[0]).toMatchObject({ title: "Dunkelmodus ist da", summary: "Wechsle das Design im Profilmenü.", lang: "de" });
  expect(home.latest).toMatchObject({ title: "Dunkelmodus ist da", lang: "de" });
  expect(entry.entry).toMatchObject({ title: "Dunkelmodus ist da" });
  // At the default language's address, the team's.
  const english = await caller();
  expect((await english.widget.whatsNew({ project: project.slug })).entries[0]).toMatchObject({ title: "Dark mode is here", lang: null });
});

test("the panel's frame works out the team's faces and reply time only where they show (Home and Messages), not on Feedback, What's new or the Help center", async () => {
  const { project } = await widget();
  const reader = await caller();
  const team = async (tab?: string) => (await reader.widget.frame({ project: project.slug, tab })).team;
  for (const tab of [undefined, "home", "messages", "not-a-tab"]) {
    expect((await team(tab)).faces.length, String(tab)).toBeGreaterThan(0);
  }
  for (const tab of ["feedback", "whats-new", "docs"]) {
    expect(await team(tab), tab).toEqual({ faces: [], replyMs: null, backAt: null });
  }  // An off product's tab opens Home: the team shows there.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["FEEDBACK", "CHANGELOG", "HELP_CENTER"] } });
  for (const tab of ["feedback", "whats-new", "docs"]) {
    expect((await team(tab)).faces.length, tab).toBeGreaterThan(0);
  }
});

test("the panel's page says it came without the widget's cookie only when it did: any cookie, expired or not, is one to sign out", async () => {
  const { project } = await widget();
  const main = async () =>
    propsOf(await WidgetPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) }), "main" as never) as Record<string, unknown>;
  expect(await main()).toHaveProperty("data-no-sign-in", "");
  for (const token of [widgetToken(project.id, (await signUp("Sam")).id), widgetToken(project.id, "gone", 0), "not-a-token"]) {
    request.cookie = `${WIDGET_READER_COOKIE}=${encodeURIComponent(token)}`;
    expect((await main())["data-no-sign-in"], token).toBeUndefined();
  }
});

test("the panel's frame counts the boards only on Feedback, the one tab that lists them", async () => {
  const { project } = await widget();
  const reader = await caller();
  const boards = async (tab?: string) => (await reader.widget.frame({ project: project.slug, tab })).boards;
  expect((await boards("feedback")).length).toBeGreaterThan(0);
  for (const tab of [undefined, "home", "messages", "whats-new", "docs"]) {
    expect(await boards(tab), String(tab)).toEqual([]);
  }
});

test("outside office hours the panel's frame says when the team is back, where it says the reply time; in them, and without hours, nothing", async () => {
  // Thursday 2026-12-03, noon UTC.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-03T12:00:00Z") });
  onTestFinished(() => void vi.useRealTimers());
  const { owner, project } = await widget();
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const backAt = async () => (await (await caller()).widget.frame({ project: project.slug, tab: "messages" })).team.backAt;
  expect(await backAt()).toBeNull();
  // Mondays only, 9:00 to 17:00 in New York: back Monday at 14:00 UTC.
  await call(updateOfficeHours, as, { hours: { timeZone: "America/New_York", days: { mon: [{ start: "09:00", end: "17:00" }] } } });
  expect(await backAt()).toBe("2026-12-07T14:00:00.000Z");
  // Thursdays 9:00 to 17:00 UTC: in.
  await call(updateOfficeHours, as, { hours: { timeZone: "UTC", days: { thu: [{ start: "09:00", end: "17:00" }] } } });
  expect(await backAt()).toBeNull();
});

test("each read returns what its output says in every shape it has (checked fails one that doesn't): signed in, with everything set up", async () => {
  const { owner, project } = await widget();
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  // The panel's own words, a tab with a collection in a collection, and an article there linking to another.
  await prisma.project.update({
    where: { id: project.id },
    data: { widgetAiFirst: true, widgetTitle: "Hi there", widgetGreeting: "Ask us anything", widgetLinks: [{ label: "Status", url: "https://status.example.com" }] },
  });
  const tab = await prisma.docsTab.create({ data: { projectId: project.id, slug: "guides", name: "Guides" } });
  const top = await prisma.collection.create({ data: { projectId: project.id, tabId: tab.id, slug: "basics", name: "Basics", description: "Where to start", icon: "book" } });
  await prisma.collection.create({ data: { projectId: project.id, parentId: top.id, slug: "billing", name: "Billing" } });
  const { slug } = await call(createArticle, as, {
    title: "Invoices",
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Getting started", marks: [{ type: "link", attrs: { href: `${portalUrl(project.slug)}/help/getting-started` } }] }] }],
    },
    collection: "billing",
  });
  await call(publishArticle, as, { slug });
  // An update with a cover and a tag, and someone signed in on the portal who voted for an idea now planned and has seen it.
  const cover = await prisma.media.create({ data: { projectId: project.id, uploaderId: owner.id, size: 10, status: "READY", width: 1200, height: 600 } });
  await prisma.changelogEntry.updateMany({ where: { projectId: project.id }, data: { coverId: cover.id, tags: ["NEW"] } });
  const sam = await signUp("Sam Rivera");
  const board = await prisma.board.findFirstOrThrow({ where: { projectId: project.id } });
  const idea = await prisma.post.create({
    data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: 1, title: "Dark mode", status: "PLANNED", votes: { create: { userId: sam.id, projectId: project.id } } },
  });
  await prisma.postEvent.create({ data: { postId: idea.id, from: "OPEN", to: "PLANNED" } });
  actAs(sam);
  expect(await asTheApp((caller) => caller.changelog.seen({ project: project.slug, at: new Date().toISOString() }))).not.toHaveProperty("error");
  const { number: reactedTo } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id }, orderBy: { publishedAt: "desc" } });
  expect(await asTheApp((caller) => caller.changelog.react({ project: project.slug, number: reactedTo, reaction: "tada", reacted: true }))).not.toHaveProperty("error");
  // Uploads and AI answers on (placeholders: nothing here reaches either).
  for (const name of ["MEDIA_S3_ENDPOINT", "MEDIA_S3_BUCKET", "MEDIA_S3_ACCESS_KEY_ID", "MEDIA_S3_SECRET_ACCESS_KEY"]) {
    vi.stubEnv(name, name === "MEDIA_S3_ENDPOINT" ? "http://127.0.0.1:9" : "placeholder");
  }
  vi.stubEnv("OPENAI_API_KEY", "sk-or-placeholder");
  const reader = createCaller(await requestContext(new Headers({ host: request.host, cookie: request.cookie })));
  const p = project.slug;
  const [frame, home, whatsNew, list, article] = await Promise.all([
    reader.widget.frame({ project: p, tab: "messages" }),
    reader.widget.home({ project: p, docs: true }),
    reader.widget.whatsNew({ project: p }),
    reader.widget.docs({ project: p }),
    reader.widget.docs({ project: p, article: slug }),
  ]);
  // Each shape is there to be checked.
  expect(frame).toMatchObject({ aiFirst: true, signedIn: true, reader: sam.id, assistant: { viewer: sam.id }, uploads: {}, settings: { links: [{ label: "Status" }], title: "Hi there" } });
  expect(home).toMatchObject({ portalReader: { name: "Sam", news: [{ title: "Dark mode", status: "PLANNED" }] }, seen: { seen: expect.any(String) } });
  expect(whatsNew.entries[0]).toMatchObject({ tags: ["NEW"], cover: { type: "doc" }, reactions: { tada: 1 }, reacted: ["tada"] });
  expect(whatsNew.reacter).toBe(true);
  expect(Object.keys(whatsNew.media ?? {})).not.toHaveLength(0);
  expect(list.view).toMatchObject({ kind: "list", docs: { tabs: [{ slug: "guides", collections: [{ slug: "basics", collections: [{ slug: "billing", articles: [{ slug }] }] }] }] } });
  // A collection opened in the panel keeps its tab: the way back to the one it's in goes there.
  const links: string[] = [];
  const seenObjects = new WeakSet<object>();
  JSON.stringify(await tree(await WidgetDocs({ projectSlug: p, query: "", collection: "billing" })), (key, value: unknown) => {
    if (typeof value === "object" && value !== null) {
      // Props loop back to objects: each once.
      return seenObjects.has(value) ? undefined : (seenObjects.add(value), value);
    }
    if (key === "href" && typeof value === "string") {
      links.push(value);
    }
    return value;
  });
  expect(links.filter((href) => href.includes("docsTab=guides")), links.join(" ")).not.toHaveLength(0);
  expect(article.view).toMatchObject({ kind: "article", article: { collection: { slug: "billing" } }, links: { articles: { "getting-started": { slug: "getting-started" } } } });
});
