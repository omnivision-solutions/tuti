import { randomBytes } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";

import { prisma } from "@tuti/db";
import { configFile } from "@tuti/testkit";
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, expect, onTestFinished, test, vi } from "vitest";

import DocsTabs from "@/app/portal/[project]/(site)/@docsTabs/help/[slug]/page";
import ArticlePage, { generateMetadata as articleMetadata } from "@/app/portal/[project]/(site)/help/[slug]/page";
import PortalLayout, { generateMetadata as layoutMetadata } from "@/app/portal/[project]/(site)/layout";
import { portalUrl } from "@/lib/hosts";
import { proxy } from "@/proxy";
import { call } from "@/test/call";
import { createProject, inGroupNamed, onPortalHost, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";
import { rendered } from "@/test/rendered";

import { forgetCustomDomain, forgetPortal, portalAddress } from "./custom-domains";
import { createApiReference } from "./operations/api-references";
import { createArticle, createCollection, createTab, publishArticle, publishChanges, unpublishArticle, updateArticle } from "./operations/docs";
import { updatePortal } from "./operations/portal";

/**
 * Articles' pages kept and sent again (kept-pages.ts), through proxy.ts. The server that proxy asks for a page to keep is
 * this file's: it runs the same proxy, and in place of Next.js's page answers `page`. As a browser gets one: e2e/kept-pages.spec.ts.
 */
let server: http.Server;
/** Off by default. */
const on = configFile({ portal: { keptPagesMb: 64 } });
let made = 0;
type Answer = { status?: number; headers?: Record<string, string>; html: string; unmarked?: boolean };
const plain = async (): Promise<Answer> => ({ html: `<h1>${(await prisma.article.findFirst({ where: { slug: "billing" }, orderBy: { createdAt: "desc" } }))?.title}</h1></html>` });
/** The page made for a request, `asked` what the proxy passes on to it. */
let page: (asked: Headers) => Promise<Answer> = plain;

beforeAll(async () => {
  server = http.createServer((incoming, response) => {
    void (async () => {
      made++;
      const answer = await proxy(new NextRequest(`http://${incoming.headers.host}${incoming.url}`, { headers: incoming.headers as Record<string, string> }));
      const { status = 200, headers, html, unmarked } = await page(answer.headers);
      const mark = answer.headers.get("x-tuti-kept-page");
      response.writeHead(answer.headers.has("x-middleware-rewrite") ? status : 404, { "content-type": "text/html; charset=utf-8", ...(mark && !unmarked && { "x-tuti-kept-page": mark }), ...headers });
      response.end(html);
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(() => void server.close());
beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("PORT", String((server.address() as AddressInfo).port));
  vi.stubEnv("TUTI_CONFIG", on);
  page = plain;
});

/** The SQL statements sent from here to the test's end, as they're sent. */
function watch() {
  const statements = new Set<string>();
  const query = pg.Client.prototype.query as (...args: unknown[]) => unknown;
  const watched = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const [asked] = args as [string | { text: string }];
    statements.add(typeof asked === "string" ? asked : asked.text);
    return query.apply(this, args);
  } as never);
  onTestFinished(() => watched.mockRestore());
  return statements;
}

/** A public portal with Billing, a published article. */
async function help() {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  // Written as is: an operation's jobs go on writing to it for a moment after (its hash).
  await prisma.article.create({ data: { projectId: project.id, slug: "billing", title: "Billing", body: "Pay by card.", publishedAt: new Date() } });
  const visit = (path = "/help/billing", { method = "GET", ...headers }: Record<string, string> = {}) => {
    const host = new URL(portalUrl(project.slug)).host;
    return proxy(new NextRequest(`http://${host}${path}`, { method, headers: { host, "sec-fetch-dest": "document", ...headers } }));
  };
  /** The page this request got from memory, or null: made as always. */
  const kept = async (path?: string, headers?: Record<string, string>) => {
    const response = await visit(path, headers);
    return response.headers.has("x-middleware-rewrite") || response.status !== 200 ? null : response.text();
  };
  /** Visits until the page comes from memory: the second time, or after the jobs of an operation before have written. */
  const keep = () => expect.poll(() => kept()).not.toBeNull();
  return { owner, project, as, visit, kept, keep };
}

// First here: once a page may be kept, this process listens for good.
test("off, as it is without a config file: pages are made as always, with nothing asked, made to keep or listened to", async () => {
  vi.stubEnv("TUTI_CONFIG", "");
  const { visit } = await help();
  const asked = watch();
  for (let i = 0; i < 3; i++) {
    expect((await visit()).headers.has("x-middleware-rewrite")).toBe(true);
  }
  expect(asked.size).toBeGreaterThan(0);
  expect([...asked].filter((sql) => /xmin|license/i.test(sql))).toEqual([]);
  expect(made).toBe(0);
  expect(channel("http.server.request.start").hasSubscribers).toBe(false);
});

test("a signed-out reader's article is sent from memory from its second reading on, and anew as soon as it changes or isn't theirs to read", async () => {
  const { as, visit, kept, keep } = await help();
  expect(await kept()).toBeNull();
  expect(await kept()).toBe("<h1>Billing</h1></html>");
  const again = await visit();
  expect(await again.text()).toBe("<h1>Billing</h1></html>");
  // Sent as the page is: framed by the app alone, the reader's id set where there's none, and kept by no shared cache then.
  expect(again.headers.get("content-security-policy")).toMatch(/^frame-ancestors /);
  expect(again.headers.getSetCookie()).toEqual([expect.stringMatching(/^tuti_reader=/)]);
  expect(again.headers.get("cache-control")).toBe("private");

  await call(updateArticle, as, { slug: "billing", title: "Paying" });
  await call(publishChanges, as, { slug: "billing" });
  expect(await kept()).toBeNull();
  await keep();
  expect(await kept()).toBe("<h1>Paying</h1></html>");

  await call(updatePortal, as, { access: "private" });
  expect((await visit()).headers.get("location")).toContain("/sign-in?next=");
  await call(updatePortal, as, { access: "public" });
  await keep();
  await call(unpublishArticle, as, { slug: "billing" });
  expect(await kept()).toBeNull();
  expect(await kept()).toBeNull();
});

test("many readers at once wait for one page being made, not one each", async () => {
  const { kept } = await help();
  await kept();
  const before = made;
  expect(new Set(await Promise.all(Array.from({ length: 10 }, () => kept())))).toEqual(new Set(["<h1>Billing</h1></html>"]));
  expect(made - before).toBe(1);
});

test("only a plain visit gets a kept page: anything else on the request, and it's made as always", async () => {
  const { project, visit, kept } = await help();
  await kept();
  expect(await kept()).not.toBeNull();
  const reader = "tuti_reader=00000000-0000-4000-8000-000000000001";
  expect(await kept("/help/billing", { cookie: `${reader}; tuti_language=de` })).not.toBeNull();
  const host = new URL(portalUrl(project.slug)).host;
  for (const [path, headers] of [
    ["/help/billing", { cookie: `${reader}; better-auth.session_token=x` }],
    ["/help/billing", { cookie: "tuti_preview_reader=x" }],
    ["/help/billing", { cookie: "tuti_widget_reader=x" }],
    ["/help/billing", { cookie: "_ga=GA1.1.1" }],
    ["/help/billing", { cookie: `${reader};better-auth.session_token=x` }],
    ["/help/billing", { authorization: "Bearer x" }],
    ["/help/billing", { "sec-fetch-dest": "iframe" }],
    ["/help/billing", { "sec-fetch-dest": "empty" }],
    ["/help/billing", { accept: "text/markdown" }],
    ["/help/billing", { method: "HEAD" }],
    ["/help/billing", { method: "POST" }],
    ["/help/billing", { host: host.toUpperCase() }],
    ["/help/billing", { "x-tuti-kept-page": "x", cookie: "a=b" }],
    ["/help/billing?preview=signed-out", {}],
    ["/help/billing?utm_source=x", {}],
    ["/help/bill%69ng", {}],
    ["/help/billing.md", {}],
    ["/help", {}],
  ] as [string, Record<string, string>][]) {
    await visit(path, headers);
    await visit(path, headers);
    expect(await kept(path, headers), `${path} ${JSON.stringify(headers)}`).toBeNull();
  }
  // Nothing they sent is in what others get.
  expect(await kept()).toBe("<h1>Billing</h1></html>");
});

test("a page that isn't whole, or that another server answered, is never kept", async () => {
  const { visit, kept } = await help();
  const answers: Record<string, Answer> = {
    "a 404": { status: 404, html: "x" },
    "one setting a cookie": { headers: { "set-cookie": "a=b" }, html: "x" },
    "another server's": { unmarked: true, html: "x" },
    "a file": { headers: { "content-type": "text/plain" }, html: "x" },
    "one with a part that failed": { html: '<template data-dgst="1"></template>' },
    "one with a part of its data that failed": { html: '<script>self.__next_f.push([1,"1a:E{\\"digest\\":\\"1\\"}"])</script>' },
  };
  for (const [name, answer] of Object.entries(answers)) {
    await prisma.article.updateMany({ data: { updatedAt: new Date() } });
    page = async () => answer;
    await kept();
    expect(await kept(), name).toBeNull();
    page = plain;
    expect((await visit()).status, name).toBe(200);
  }
});

test("when the database can't say whether a page changed, or the page can't be made to keep, it's made as always", async () => {
  const { kept, visit } = await help();
  await kept();
  expect(await kept()).not.toBeNull();
  const asked = vi.spyOn(prisma, "$queryRawUnsafe").mockRejectedValue(new Error("no connection"));
  expect(await kept()).toBeNull();
  expect((await visit()).status).toBe(200);
  asked.mockRestore();
  expect(await kept()).not.toBeNull();
  await prisma.article.updateMany({ data: { updatedAt: new Date() } });
  vi.stubEnv("PORT", "1");
  await kept();
  expect(await kept()).toBeNull();
  expect((await visit()).status).toBe(200);
});

test("what this server remembers for some seconds, from before a change made elsewhere, isn't in a page it keeps", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ portal: { keptPagesMb: 64 }, customDomains: { target: "customers.example.com" } }));
  const { project, kept, visit } = await help();
  await kept();
  expect(await kept()).not.toBeNull();
  // Another server changes the default language.
  page = async (asked) => ({ html: `In ${asked.get("x-middleware-request-x-tuti-language-default")}` });
  await prisma.project.update({ where: { id: project.id }, data: { language: "de" } });
  await kept();
  expect(await kept()).toBe("In de");
  // Another server verifies the portal's domain: here its old address is remembered, so this page is still answered here.
  await prisma.customDomain.create({ data: { projectId: project.id, hostname: "help.acme.example", verificationToken: "t", verifiedAt: new Date() } });
  expect((await visit()).status).toBe(200);
  // Made to keep, it's asked for anew: it's at the domain now.
  expect(await kept()).toBeNull();
  expect((await visit()).headers.get("location")).toContain("help.acme.example");
});

test("a page made to keep makes only its own portal's addresses be looked up again, not another's on its way", async () => {
  const [one, other] = [await help(), await help()];
  forgetCustomDomain("");
  const lookups = [portalAddress(one.project.slug), portalAddress(other.project.slug)];
  forgetPortal(one.project.slug, "");
  await Promise.all(lookups);
  const asked = watch();
  await portalAddress(other.project.slug);
  expect(asked.size).toBe(0);
  await portalAddress(one.project.slug);
  expect(asked.size).toBeGreaterThan(0);
});

test("a trial that ends, with nothing written, ends its pages too", async () => {
  const { project, kept } = await help();
  await prisma.project.update({ where: { id: project.id }, data: { trialEndsAt: new Date(Date.now() + 60_000) } });
  await kept();
  expect(await kept()).not.toBeNull();
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 90_000 });
  try {
    expect(await kept()).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("a slug that's a tab's too is the tab's page where the article isn't this reader's: never kept", async () => {
  const { kept, project } = await help();
  await prisma.docsTab.create({ data: { projectId: project.id, slug: "billing", name: "Billing" } });
  await kept();
  expect(await kept()).toBeNull();
});

test("pages take no more memory than the config file gives them, the least recently read going first", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ portal: { keptPagesMb: 1 } }));
  const { project, kept } = await help();
  // About 200 KB each once compressed: five fit in 1 MB, a sixth doesn't.
  page = async () => ({ html: randomBytes(200_000).toString("base64") });
  const articles = ["one", "two", "three", "four", "five", "six"];
  await prisma.article.createMany({ data: articles.map((slug) => ({ projectId: project.id, slug, title: slug, publishedAt: new Date() })) });
  for (const slug of articles) {
    await kept(`/help/${slug}`);
    await kept(`/help/${slug}`);
  }
  const before = made;
  expect(await kept("/help/six")).not.toBeNull();
  expect(await kept("/help/five")).not.toBeNull();
  expect(made).toBe(before);
  // Gone, so read as for the first time.
  expect(await kept("/help/one")).toBeNull();
});

/** SQL giving a project's column another value, by its type. */
const OTHER: Record<string, (column: string, name: string) => string> = {
  text: (column) => `coalesce(${column}, '') || 'x'`,
  boolean: (column) => `NOT ${column}`,
  integer: (column) => `coalesce(${column}, 0) + 1`,
  jsonb: () => `'[{"x": 1}]'`,
  "timestamp without time zone": () => `now() + interval '1 day'`,
  ARRAY: () => `'{FEEDBACK}'`,
  "USER-DEFINED": (column, name) => `(SELECT other FROM unnest(enum_range(NULL::"${name}")) other WHERE other <> ${column} LIMIT 1)`,
};

test("everything an article's page reads changes its version: a table or a project's setting a page starts to read must be in the check (CHECK)", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ portal: { keptPagesMb: 64 }, customDomains: { target: "customers.example.com" } }));
  // The only project here, so every row below is its.
  await prisma.project.deleteMany();
  const { owner, as, project, visit } = await help();
  await fill(project.id, owner.id, as);
  // The statements the page sends, as it's rendered for someone signed out.
  const statements = watch();
  // Client components are tried too (rendered), and React says they're no server's.
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  onPortalHost(project.slug);
  const pages: [string, string, string][] = [["billing", "en", ""], ["zahlung", "de", "/de"], ["locked", "en", ""], ["loose", "en", ""]];
  for (const [slug, language, prefix] of pages) {
    // Addresses are remembered for some seconds: read again, as for a page made to keep.
    forgetCustomDomain("");
    request.headers = { "x-tuti-language": language, "x-tuti-language-prefix": prefix, "x-tuti-language-default": "en" };
    const props = { params: Promise.resolve({ project: project.slug, slug }), searchParams: Promise.resolve({}) } as never;
    await layoutMetadata(props);
    await articleMetadata(props);
    const shown = await rendered(await PortalLayout({ children: await ArticlePage(props), docsTabs: await DocsTabs(props), params: Promise.resolve({ project: project.slug }) } as never));
    expect(inspect(shown, { depth: Infinity })).toContain({ billing: "Pay by card.", zahlung: "Mit Karte.", locked: "Members only", loose: "In no collection." }[slug]);
  }
  request.headers = {};
  const read = [...statements].filter((sql) => /^\s*(SELECT|WITH)\b/i.test(sql));
  // And the one a visit asks whether it changed with: what it answers now is asked for after each write below.
  statements.clear();
  await visit();
  const check = [...statements].find((sql) => sql.includes("xmin"))!;
  const version = async () => JSON.stringify(await prisma.$queryRawUnsafe(check, project.slug, "billing"));
  quiet.mockRestore();

  // The tables read, and the project's columns, under whatever name a statement gives the table.
  const tables = new Set<string>();
  const columns = new Set<string>();
  for (const sql of read) {
    for (const [, table, alias] of sql.matchAll(/\b(?:FROM|JOIN)\s+(?:"?public"?\.)?"?(\w+)"?(?:\s+AS\s+"(\w+)")?/gi)) {
      tables.add(table!);
      for (const [, name, column] of table === "project" ? sql.matchAll(/"(\w+)"(?=\."(\w+)")/g) : []) {
        if (name === table || name === alias) {
          columns.add(column!);
        }
      }
    }
  }
  expect([...tables]).toEqual(expect.arrayContaining(["article", "article_translation", "article_group", "api_reference", "collection", "custom_domain", "docs_tab", "media", "project"]));
  expect([...columns]).toEqual(expect.arrayContaining(["customCss", "headerLinks", "portalAccess", "trialEndsAt"]));

  const missed: string[] = [];
  let before = await version();
  expect(before).toContain("version");
  const written = async (what: string, sql: string) => {
    expect(await prisma.$executeRawUnsafe(sql), `rows of ${what}, which the pages read, in the test's help center: add one`).toBe(1);
    const after = await version();
    if (after === before) {
      missed.push(what);
    }
    before = after;
  };
  for (const table of [...tables].filter((table) => table !== "project")) {
    const [{ column } = { column: "" }] = await prisma.$queryRawUnsafe<{ column: string }[]>(
      `SELECT column_name AS column FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' LIMIT 1`,
      table,
    );
    // A row written with the value it has: the check goes by the write.
    await written(table, `UPDATE "${table}" SET "${column}" = "${column}" WHERE ctid = (SELECT ctid FROM "${table}" LIMIT 1)`);
  }
  const types = await prisma.$queryRawUnsafe<{ name: string; type: string; udt: string }[]>(`SELECT column_name AS name, data_type AS type, udt_name AS udt FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'project'`);
  // Not what says which project it is and whether it's public, nor ids of others' rows (their tables are above).
  for (const { name, type, udt } of types.filter(({ name }) => columns.has(name) && !["slug", "portalAccess"].includes(name) && !/id$/i.test(name))) {
    expect(OTHER[type], `another value for project.${name} (${type})`).toBeDefined();
    await written(`project.${name}`, `UPDATE project SET "${name}" = ${OTHER[type]!(`"${name}"`, udt)}`);
  }
  expect(missed, "read by an article's page, but not in the version it's kept at").toEqual([]);
});

/** Everything an article's page can show or go by, in this one project: a row in each table its pages read. */
async function fill(projectId: string, userId: string, as: Parameters<typeof call>[1]) {
  const group = await prisma.readerGroup.create({ data: { projectId, key: "vip", name: "VIPs", conditions: inGroupNamed("vip") } });
  const groups = { create: { groupId: group.id } };
  await call(createTab, as, { name: "Guides" });
  await call(createTab, as, { name: "Partners" });
  await call(createCollection, as, { name: "Basics", tab: "guides" });
  await call(createCollection, as, { name: "Members", tab: "partners" });
  await call(createApiReference, as, { name: "Reference", spec: 'openapi: 3.1.0\ninfo: { title: Acme, version: "1" }\npaths: { /posts: { get: { summary: List posts, responses: { "200": { description: Posts } } } } }', tab: "guides" });
  for (const [title, body] of [["Locked", "Members only: zebra."], ["Loose", "In no collection."]]) {
    await call(publishArticle, as, { slug: (await call(createArticle, as, { title: title === "Locked" ? "Members only" : title!, body: body! })).slug });
  }
  const at = (slug: string) => ({ projectId_slug: { projectId, slug } });
  const basics = await prisma.collection.findUniqueOrThrow({ where: at("basics") });
  const billing = await prisma.article.update({ where: at("billing"), data: { collectionId: basics.id } });
  await prisma.article.update({ where: at("members-only"), data: { slug: "locked", access: "GROUPS", noAccess: "LOCK", groups } });
  await prisma.collection.update({ where: at("members"), data: { access: "GROUPS", noAccess: "LOCK", groups } });
  await prisma.docsTab.update({ where: at("partners"), data: { access: "GROUPS", noAccess: "LOCK", groups } });
  // Not live, or the portal would be read there.
  await prisma.siteMount.create({ data: { projectId, origin: "https://acme.example", path: "/portal", verificationToken: "t" } });
  await prisma.customDomain.create({ data: { projectId, hostname: "help.acme.example", verificationToken: "t" } });
  await prisma.docsRedirect.create({ data: { projectId, slug: "old-billing", articleId: billing.id } });
  await prisma.projectLanguage.create({ data: { projectId, code: "de", live: true } });
  await prisma.articleTranslation.create({
    data: { projectId, articleId: billing.id, language: "de", slug: "zahlung", title: "Zahlung", description: "", body: "Mit Karte.", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Mit Karte." }] }] }, automatic: false, publishedAt: new Date() },
  });
  await prisma.articleOldSlug.create({ data: { projectId, articleId: billing.id, language: "de", slug: "alt" } });
  const logo = await prisma.media.create({ data: { projectId, uploaderId: userId, status: "READY", size: 1, width: 10, height: 10, attachedAt: new Date() } });
  await prisma.project.update({ where: { id: projectId }, data: { brandLogoId: logo.id } });
}
