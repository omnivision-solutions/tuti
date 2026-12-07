import { type NoAccess, prisma, type ReadAccess } from "@tuti/db";
import type { ApiDoc } from "@tuti/shared/api-reference";
import { beforeEach, describe, expect, test } from "vitest";

import DocsOperationPage, { generateMetadata } from "@/app/portal/[project]/(site)/help/[slug]/[operation]/page";
import DocsPageTabs from "@/app/portal/[project]/(site)/@docsTabs/help/[slug]/page";
import DocsSlugPage, { generateMetadata as slugMetadata } from "@/app/portal/[project]/(site)/help/[slug]/page";
import DocsHome, { generateMetadata as homeMetadata } from "@/app/portal/[project]/(site)/help/page";
import { GET as operationMd } from "@/app/portal/[project]/(site)/help/[slug]/[operation]/md/route";
import { GET as llmsFull } from "@/app/portal/[project]/(site)/llms-full.txt/route";
import { GET as llms } from "@/app/portal/[project]/(site)/llms.txt/route";
import { GET as shareImage } from "@/app/portal/[project]/(site)/og/[[...path]]/route";
import { GET as sitemap } from "@/app/portal/[project]/(site)/sitemap.xml/route";
import { WidgetDocs } from "@/components/widget-docs";
import { call } from "@/test/call";
import { rendered } from "@/test/rendered";
import { actAs, createProject, onPortal, onPortalHost, signUp, type TestUser } from "@/test/helpers";

import { apiReferencePage, firstLine, markdownDoc } from "./api-reference-queries";
import { createApiReference, updateApiReference } from "./operations/api-references";
import { articleTabs, docsContents } from "./docs-queries";
import { createArticle, createCollection, createTab, publishArticle } from "./operations/docs";

/**
 * The portal's page for an API reference's operation: only what's on the help center has one, for
 * whoever may read the reference's tab, as an article in that tab.
 */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

/** In the operations' descriptions and fields and nowhere else: whatever has it shows what an operation says. */
const SECRET = "zebra";

const SPEC = `
openapi: 3.1.0
info: { title: Acme API, version: "1" }
servers: [{ url: /v1 }]
components:
  securitySchemes:
    key: { type: http, scheme: bearer }
security: [{ key: [] }]
paths:
  /posts/{number}:
    get:
      tags: [Posts]
      summary: Get a post
      description: "Reads a **${SECRET}** post.\\n\\n<script>alert('pwned')</script><img src=x onerror=alert(1)>"
      parameters:
        - { name: number, in: path, required: true, description: The ${SECRET} number, schema: { type: integer, minimum: 1 } }
        - { name: expand, in: query, schema: { type: string, enum: [author, votes], default: author } }
      responses:
        "200":
          description: The post
          content:
            application/json:
              schema: { type: object, properties: { title: { type: string }, author: { type: object, properties: { name: { type: string } } } } }
              example: { title: "Dark ${SECRET} mode" }
        "404": { description: No such post }
  /posts:
    post:
      tags: [Posts]
      summary: Create a post
      description: Adds a post to a board. It starts in the board's first status.
      security: [{}, { key: [] }]
      requestBody:
        required: true
        content:
          application/json:
            schema: { type: object, required: [title], properties: { title: { type: string, description: What the ${SECRET} asks } } }
      responses: { "201": { description: Created } }
  /admin/purge:
    delete:
      tags: [Admin]
      summary: Purge
      security: []
      responses: { "204": { description: Gone } }
`;

/** Its own reference ("Tags"): a way of signing the reference can't describe, and a body and a response that aren't objects. */
const TAGS = `
openapi: 3.1.0
info: { title: Tags API, version: "1" }
components:
  securitySchemes:
    key: { type: http, scheme: bearer }
    mtls: { type: mutualTLS }
paths:
  /tags:
    put:
      tags: [Posts]
      summary: Set the tags
      security: [{ key: [], mtls: [] }]
      requestBody:
        content:
          application/json:
            schema: { type: array, description: Every ${SECRET} tag, maxItems: 5, default: [bug], items: { type: string, enum: [bug, idea], maxLength: 20 } }
      responses:
        "200":
          description: "How it **went**, see [limits](https://acme.example/limits)"
          content:
            text/plain:
              schema: { type: string, description: The ${SECRET} outcome, enum: [saved, unchanged], default: saved }
              example: saved
        "202":
          description: Taken
          content: { application/json: { schema: { type: string }, example: accepted } }
        "206":
          description: A line each
          content: { application/x-ndjson: { schema: { type: string }, example: '{"id":1}' } }
        "204": { description: "Nothing **changed**" }
    get:
      tags: [Posts]
      summary: List the tags
      security: [{ key: [], mtls: [] }, { key: [] }]
      parameters:
        - { name: kinds, in: query, schema: { type: array, items: { type: string, description: A ${SECRET} kind, enum: [open, done], minLength: 2 } } }
      responses:
        "200":
          description: The tags
          content:
            application/json:
              schema: { type: object, description: One ${SECRET} page of them, default: { total: 0 }, properties: { total: { type: integer } } }
`;
const addTags = () => call(createApiReference, as(), { name: "Tags", spec: TAGS, tab: "api" });

const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });

/** Two tabs, Guides (first, with an article) and API, with the reference in API. */
beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  onPortalHost(project.slug);
  await call(createTab, as(), { name: "Guides" });
  await call(createTab, as(), { name: "API" });
  await call(createCollection, as(), { name: "Basics", tab: "guides" });
  const { slug } = await call(createArticle, as(), { title: "Getting started", body: "Hello.", collection: "basics" });
  await call(publishArticle, as(), { slug });
  await call(createApiReference, as(), { name: "Reference", spec: SPEC, tab: "api" });
  actAs(null);
});

const setTab = (access: ReadAccess, noAccess: NoAccess = "INHERIT") =>
  prisma.docsTab.update({ where: { projectId_slug: { projectId: project.id, slug: "api" } }, data: { access, noAccess } });

const params = (operation: string, slug = "reference") => ({ params: Promise.resolve({ project: project.slug, slug, operation }) }) as never;

/** All an operation's page sends this reader, and its metadata, as one string. */
const pageText = async (operation: string, slug?: string) =>
  asText([await rendered(await DocsOperationPage(params(operation, slug))), await generateMetadata(params(operation, slug))]);

/** All /help/<slug> sends this reader (a reference's page, a tab's, an article's), its tabs' row and its metadata, as one string. */
async function slugText(slug: string) {
  const props = { params: Promise.resolve({ project: project.slug, slug }) } as never;
  return asText([await rendered(await DocsSlugPage(props)), await rendered(await DocsPageTabs(props)), await slugMetadata(props)]);
}

/**
 * As one string, each object once: props can share, or loop back to, objects. Without Copy page's `markdown`: the spec's
 * text as written, a string for the clipboard (the .md's tests read it), never rendered.
 */
function asText(value: unknown) {
  const seen = new WeakSet();
  return JSON.stringify(value, (key, value: unknown) => {
    if (key === "markdown") {
      return undefined;
    }
    if (typeof value === "object" && value !== null) {
      if (seen.has(value)) {
        return undefined;
      }
      seen.add(value);
    }
    return value;
  });
}

/** The status of an operation's link card. */
const card = async (operation: string) =>
  (await shareImage(new Request("http://x"), { params: Promise.resolve({ project: project.slug, path: ["docs", "reference", operation] }) })).status;

/** Whether the page is "not found". */
const missing = async (operation: string, slug?: string) =>
  ((await DocsOperationPage(params(operation, slug)).then(
    () => null,
    (error: { digest?: string }) => error.digest,
  )) ?? "").startsWith("NEXT_HTTP_ERROR_FALLBACK;404");

describe("an operation's page", () => {
  test("shows a published reference's operation to everyone: its method and path, parameters, examples and its tab's tree", async () => {
    const page = await apiReferencePage(project.slug, "reference");
    expect(page).toMatchObject({ kind: "reference", tab: "api", restricted: false, reference: { name: "Reference", treeStyle: "FOLDERS" } });
    expect(page?.operations.map((o) => o.slug)).toEqual(["get-a-post", "create-a-post", "purge"]);
    const text = await pageText("get-a-post");
    // Its group over the title, in the accent.
    expect(text).toContain('"className":"-mb-1 truncate text-sm font-medium text-primary","children":"Posts"');
    // Its description opens with Markdown a cut would break: no lead, all of it under the request.
    expect(text).not.toContain('"id":"article_summary"');
    // One of plain words: its first sentence the lead under the title, the rest under the request.
    const create = await pageText("create-a-post");
    expect(create).toContain('"id":"article_summary","className":"text-lg leading-7 break-words text-reading","children":"Adds a post to a board."');
    expect(create).toContain("It starts in the board's first status.");
    for (const shown of ["Get a post", "/posts/", "{number}", "Path parameters", "Query parameters", "expand", "at least 1", "Bearer token", "No such post", "curl ", "import requests", `Dark ${SECRET} mode`, "Create a post", "Admin"]) {
      expect(text).toContain(shown);
    }
    // A server without a host: the placeholder's, until the team says where the API is.
    expect(text).toContain("https://api.example.com/v1/posts/1");
    expect(await generateMetadata(params("get-a-post"))).toMatchObject({
      title: "Get a post · Reference",
      alternates: { canonical: expect.stringMatching(/\/help\/reference\/get-a-post$/) },
    });
    expect((await generateMetadata(params("get-a-post"))).robots).toBeUndefined();
    expect(await card("get-a-post")).toBe(200);
    expect(await card("no-such-operation")).toBe(404);
  });

  test("renders the spec's Markdown as content, never as markup", async () => {
    const text = await pageText("get-a-post");
    expect(text).toContain(`{"component":"strong","props":{"children":"${SECRET}"}}`);
    for (const markup of ["dangerouslySetInnerHTML", "pwned", "onerror", "<script"]) {
      expect(text).not.toContain(markup);
    }
    // A plain sentence is a paragraph as it is.
    expect(await markdownDoc("Plain words, 3-200 characters.")).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Plain words, 3-200 characters." }] }] });
    expect(JSON.stringify(await markdownDoc("- one\n- two"))).toContain("bulletList");
    // A wrapped line is its paragraph going on, as Markdown has it; an address goes to the parser, and is a link.
    expect(await markdownDoc("Wrapped by\nthe spec.\n\nNext.")).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Wrapped by the spec." }] },
        { type: "paragraph", content: [{ type: "text", text: "Next." }] },
      ],
    });
    expect(JSON.stringify(await markdownDoc("See https://acme.example/docs for more."))).toContain('"href":"https://acme.example/docs"');
    // So do an email address, and two spaces at a line's end: a line break.
    expect(JSON.stringify(await markdownDoc("Write to help@acme.example for more."))).toContain('"href":"mailto:help@acme.example"');
    expect(JSON.stringify(await markdownDoc("First line  \nsecond line"))).toContain('"type":"hardBreak"');
    // A placeholder written as a tag is shown as it's written; HTML's own tags still work.
    expect(await firstLine("The end of its address, /help/<slug>, on <date>.")).toBe("The end of its address, /help/<slug>, on <date>.");
    expect(JSON.stringify(await markdownDoc("A <b>bold</b> <post id>"))).toContain('{"type":"text","marks":[{"type":"bold"}],"text":"bold"},{"type":"text","text":" <post id>"}');
  });

  test("says how it's signed: the scheme, and that unsigned works too when the spec says so", async () => {
    const signed = await pageText("get-a-post");
    expect(signed).toContain('"Bearer token"');
    expect(signed).not.toContain(", or none");
    const optional = await pageText("create-a-post");
    expect(optional).toContain('"Bearer token"');
    expect(optional).toContain(", or none");
    // Not required, beside unsigned (its body's field is).
    expect(optional.match(/"children":"required"/g)).toHaveLength(1);
    // A way that needs a scheme the reference can't describe isn't named by the rest of it: the token alone isn't enough.
    await addTags();
    const partly = await pageText("set-the-tags", "tags");
    expect(partly).toContain("/tags");
    expect(partly).not.toContain("Authorization");
    expect(partly).not.toContain("Bearer token");
    // Another way that's all known is still shown, alone.
    const either = await pageText("list-the-tags", "tags");
    expect(either).toContain('"Bearer token"');
    expect(either).not.toContain('" or "');
    // The same for a doc that names a scheme the reference doesn't have (the reader drops such a way; a doc from elsewhere may not).
    const row = await prisma.apiReference.findFirstOrThrow({ where: { projectId: project.id, slug: "tags" }, select: { id: true, doc: true } });
    const doc = row.doc as unknown as ApiDoc;
    doc.operations.find((o) => o.slug === "list-the-tags")!.auth = [["key", "ghost"]];
    await prisma.apiReference.update({ where: { id: row.id }, data: { doc: doc as never } });
    const half = await pageText("list-the-tags", "tags");
    expect(half).toContain("/tags");
    expect(half).not.toContain("Bearer token");
    // (The request example still sends the key: it's one of what the way needs.)
    expect(half).not.toContain('"children":"Authorization"');
    // Beside a way left out, the shown one isn't "required" (the operation has no required field: any chip is the token's).
    doc.operations.find((o) => o.slug === "list-the-tags")!.auth = [["key", "ghost"], ["key"]];
    await prisma.apiReference.update({ where: { id: row.id }, data: { doc: doc as never } });
    const beside = await pageText("list-the-tags", "tags");
    expect(beside).toContain('"Bearer token"');
    expect(beside).not.toContain('"children":"required"');
    // None listed: it needs none, or one the reference doesn't show, so the page says nothing either way.
    const unlisted = await pageText("purge");
    expect(unlisted).toContain("/admin/purge");
    expect(unlisted).not.toContain("Authorization");
  });

  test("names each scheme's key with where it's sent, and the scheme's own description", async () => {
    // A bearer token goes in a header.
    expect(await pageText("get-a-post")).toContain('"children":"header"');
    await call(createApiReference, as(), {
      name: "Keys",
      tab: "api",
      spec: `
openapi: 3.1.0
info: { title: Keys, version: "1" }
components:
  securitySchemes:
    key: { type: apiKey, in: query, name: api_key, description: From your settings }
security: [{ key: [] }]
paths:
  /ping: { get: { summary: Ping, responses: { "200": { description: ok } } } }
`,
    });
    const text = await pageText("ping", "keys");
    for (const shown of ['"children":"api_key"', '"children":"query"', "From your settings"]) {
      expect(text).toContain(shown);
    }
    expect(text).not.toContain('"children":"header"');
  });

  test("sends examples to the team's base address when the spec's server has no host", async () => {
    await call(updateApiReference, as(), { slug: "reference", baseUrl: "https://acme.test" });
    const text = await pageText("get-a-post");
    expect(text).toContain("https://acme.test/v1/posts/1");
    expect(text).not.toContain("api.example.com");
  });

  test("is a 404 for a hidden operation, one in a hidden group, an unknown slug and an unpublished reference", async () => {
    await call(updateApiReference, as(), { slug: "reference", hide: ["POST /posts"], hideGroups: ["Admin"] });
    expect((await apiReferencePage(project.slug, "reference"))?.operations.map((o) => o.slug)).toEqual(["get-a-post"]);
    expect(await missing("create-a-post")).toBe(true);
    expect(await missing("purge")).toBe(true);
    expect(await missing("no-such-operation")).toBe(true);
    expect(await missing("get-a-post", "no-such-reference")).toBe(true);
    expect(await missing("get-a-post")).toBe(false);
    // What's hidden isn't in the tree either.
    const text = await pageText("get-a-post");
    expect(text).not.toContain("Create a post");
    expect(text).not.toContain("Purge");
    // The team too: the portal shows what readers get.
    actAs(owner);
    expect(await missing("create-a-post")).toBe(true);
    await call(updateApiReference, as(), { slug: "reference", published: false });
    expect(await apiReferencePage(project.slug, "reference")).toBeNull();
    expect(await missing("get-a-post")).toBe(true);
  });

  test("a reference with every operation hidden is a 404", async () => {
    await call(updateApiReference, as(), { slug: "reference", hideGroups: ["Posts", "Admin"] });
    expect(await apiReferencePage(project.slug, "reference")).toBeNull();
  });
});

describe("a body or response that isn't an object", () => {
  test("shows what its own schema says: an array's item type, limits and allowed values, a plain value's description, default and allowed values", async () => {
    await addTags();
    const text = await pageText("set-the-tags", "tags");
    // The body: an array of strings, each one of two.
    for (const shown of ["application/json · array of string", '"children":"at most 5 items"', `Every ${SECRET} tag`, '"Default:"', '[\\"bug\\"]', "Each item: ", "at most 20 characters", '"Each item one of"', '\\"idea\\"']) {
      expect(text).toContain(shown);
    }
    // A field that's such an array says the same of its items, and an object says what it is over its fields.
    const list = await pageText("list-the-tags", "tags");
    for (const shown of ['"children":"kinds"', "array of string", "Each item: ", "at least 2 characters", `A ${SECRET} kind`, '"Each item one of"', '\\"done\\"', `One ${SECRET} page of them`, '{\\"total\\":0}', '"children":"total"']) {
      expect(list).toContain(shown);
    }
    // The response: a plain string, one of two.
    for (const shown of ['"children":"text/plain"', '"children":"string"', `The ${SECRET} outcome`, '"One of"', '\\"saved\\"', '\\"unchanged\\"']) {
      expect(text).toContain(shown);
    }
  });
});

describe("a field's chips", () => {
  test("its type, enum<…> for set values, and its limits a chip each, a pattern whole even with a comma in it", async () => {
    await call(createApiReference, as(), {
      name: "Places",
      spec: `
openapi: 3.1.0
info: { title: Places API, version: "1" }
paths:
  /places:
    get:
      summary: Find places
      parameters:
        - { name: city, in: query, schema: { type: string, maxLength: 40, pattern: "^[A-Z][a-z]+, [A-Z]{2}$", readOnly: true } }
      responses: { "204": { description: Done } }
`,
      tab: "api",
    });
    const text = await pageText("find-places", "places");
    for (const chip of ["at most 40 characters", "matches ^[A-Z][a-z]+, [A-Z]{2}$", "read-only"]) {
      expect(text).toContain(`"children":"${chip}"`);
    }
    expect(text).not.toContain('"children":"[A-Z]{2}$"');
    // A field with set values is an enum of its type.
    expect(await pageText("get-a-post")).toContain('"children":"enum<string>"');
  });
});

describe("a response", () => {
  test("has its description's Markdown rendered: words alone in a row that opens, the link once it's open; and its example as its content type sends it", async () => {
    await addTags();
    const text = await pageText("set-the-tags", "tags");
    expect(text).not.toContain("**");
    // A row that opens: no link inside its toggle, the whole description under it.
    expect(text).toContain('"children":"How it went, see limits"');
    expect(text).toContain('"href":"https://acme.example/limits"');
    // One that doesn't: rendered where it is.
    expect(text).toContain('{"component":"strong","props":{"children":"changed"}}');
    // A string is text under text/plain, and JSON (in its quotes) under application/json.
    expect(text).toContain('"code":"saved"');
    expect(text).toContain('"code":"\\"accepted\\""');
    // Lines of JSON are text, each as it's sent.
    expect(text).toContain('"code":"{\\"id\\":1}"');
  });
});

describe("the tree", () => {
  test("lists the groups in the team's order", async () => {
    await call(updateApiReference, as(), { slug: "reference", groupOrder: ["Admin", "Posts"] });
    expect((await apiReferencePage(project.slug, "reference"))?.operations.map((o) => o.slug)).toEqual(["purge", "get-a-post", "create-a-post"]);
    const text = await pageText("get-a-post");
    expect(text.indexOf('"children":"Admin"')).toBeGreaterThan(-1);
    expect(text.indexOf('"children":"Admin"')).toBeLessThan(text.indexOf('"children":"Posts"'));
  });

  test("sits as the team set it: groups as folders, as headings, or the reference as one entry; the tab's other references are a link each", async () => {
    await call(createApiReference, as(), { name: "Webhooks", spec: SPEC, tab: "api" });
    await call(createApiReference, as(), { name: "Draft API", spec: SPEC, tab: "api" });
    await call(updateApiReference, as(), { slug: "draft-api", published: false });
    await call(createApiReference, as(), { name: "Elsewhere", spec: SPEC, tab: "guides" });
    const folder = '"component":"details","props":{"open":true,"className":"group/collection","children":[{"component":"summary"';
    const heading = '"role":"group","aria-label":"Posts"';
    const folders = await pageText("get-a-post");
    // Each style starts the reference's part with its own page.
    expect(folders).toContain('"href":"/help/reference","className"');
    expect(folders).toContain('"children":"Overview"');
    expect(folders).toContain(folder);
    expect(folders).not.toContain(heading);
    // The tab's other published reference by name, at its own address; no draft, and none of another tab's.
    expect(folders).toContain('"href":"/help/webhooks","title":"Webhooks"');
    expect(folders).not.toContain("Draft API");
    expect(folders).not.toContain("Elsewhere");
    await call(updateApiReference, as(), { slug: "reference", treeStyle: "headings" });
    const headings = await pageText("get-a-post");
    expect(headings).toContain('"children":"Overview"');
    expect(headings).toContain(heading);
    expect(headings).not.toContain(folder);
    expect(headings).toContain('"href":"/help/reference/purge"');
    await call(updateApiReference, as(), { slug: "reference", treeStyle: "entry" });
    const entry = await pageText("get-a-post");
    expect(entry).toContain('"children":"Overview"');
    // One folder, the reference's, open on its own pages, with the groups as headings in it.
    expect(entry).toContain(`${folder},"props":{"className":"flex cursor-pointer list-none items-center justify-between gap-2 py-1.5 font-medium [&::-webkit-details-marker]:hidden","children":[{"component":"span","props":{"className":"min-w-0 break-words","children":"Reference"}}`);
    expect(entry).toContain(heading);
  });

  test("has its tab's collections, and none of another tab's when its own has nothing else to read", async () => {
    // API has the reference alone: no collection of Guides' beside it.
    expect(await pageText("get-a-post")).not.toContain("Basics");
    await call(createCollection, as(), { name: "Concepts", tab: "api" });
    const { slug } = await call(createArticle, as(), { title: "Keys", body: "Hello.", collection: "concepts" });
    await call(publishArticle, as(), { slug });
    const text = await pageText("get-a-post");
    expect(text).toContain("Concepts");
    expect(text).not.toContain("Basics");
    // In no tab: the first tab's.
    await prisma.apiReference.updateMany({ where: { projectId: project.id }, data: { tabId: null } });
    const loose = await pageText("get-a-post");
    expect(loose).toContain("Basics");
    expect(loose).not.toContain("Concepts");
  });
});

describe("a GraphQL reference", () => {
  test("its page: the field's arguments, the type it returns, and the query to send in the examples", async () => {
    await call(createApiReference, as(), {
      name: "Graph",
      spec: `type Query {\n  "A ${SECRET} by its id."\n  post(id: ID!): Post\n}\ntype Post {\n  id: ID!\n  title: String\n  status: Status!\n}\nenum Status {\n  OPEN\n  DONE\n}\n`,
      tab: "api",
    });
    const page = await apiReferencePage(project.slug, "graph");
    expect(page).toMatchObject({ kind: "reference", doc: { format: "graphql" }, operations: [{ slug: "post", kind: "query" }] });
    const text = await pageText("post", "graph");
    const metadata = await generateMetadata(params("post", "graph"));
    expect(metadata).toMatchObject({ title: "post · Graph" });
    for (const shown of [`A ${SECRET} by its id.`, "Arguments", '"children":"id"', "ID!", "query", "curl ", "post(id: $id)", "post(id): Post", '"aria-label":"Returns"']) {
      expect(text).toContain(shown);
    }
    // An enum is named by its own type, never enum<…>.
    expect(text).toContain('"children":"Status!"');
    expect(text).not.toContain("enum<");
    // Its kind beside its name in the tree and in the method box, in the help center's fixed hue for reading (A13).
    expect(text).toContain("[--method:var(--color-status-planned)]");
    // No signing line and no status rows: those are OpenAPI's.
    for (const absent of ['"aria-label":"Responses"', "Authorization"]) {
      expect(text).not.toContain(absent);
    }
  });
});

describe("in a tab for some readers only", () => {
  test("it's a 404 for a visitor the tab isn't for, and read by those it's for and the team", async () => {
    await setTab("SIGNED_IN");
    expect(await apiReferencePage(project.slug, "reference")).toBeNull();
    expect(await missing("get-a-post")).toBe(true);
    expect(await generateMetadata(params("get-a-post"))).toEqual({});
    expect(await card("get-a-post")).toBe(404);
    actAs(await signUp("Reader"));
    expect(await apiReferencePage(project.slug, "reference")).toMatchObject({ kind: "reference", restricted: true });
    expect(await pageText("get-a-post")).toContain(SECRET);
    // Not for search engines: not everyone may read it.
    expect(await generateMetadata(params("get-a-post"))).toMatchObject({ robots: { index: false } });
    // For a group nobody is in: the team's only.
    await setTab("GROUPS");
    expect(await missing("get-a-post")).toBe(true);
    actAs(owner);
    expect(await pageText("get-a-post")).toContain(SECRET);
  });

  test("a tab that shows what's in it with a lock: the operation's title and what to do, nothing it says", async () => {
    await setTab("SIGNED_IN", "LOCK");
    expect(await apiReferencePage(project.slug, "reference")).toEqual({
      kind: "locked",
      reference: { slug: "reference", name: "Reference" },
      tab: "api",
      words: { translated: [], language: undefined, team: undefined },
      operations: [
        { slug: "get-a-post", title: "Get a post" },
        { slug: "create-a-post", title: "Create a post" },
        { slug: "purge", title: "Purge" },
      ],
      signedIn: false,
    });
    const text = await pageText("get-a-post");
    expect(text).toContain("Get a post");
    expect(text).toContain("Sign in to read this.");
    for (const kept of [SECRET, "/posts", "curl", "Create a post", "Bearer"]) {
      expect(text).not.toContain(kept);
    }
    expect(await generateMetadata(params("get-a-post"))).toMatchObject({ title: "Get a post · Reference", robots: { index: false } });
    expect(await missing("no-such-operation")).toBe(true);
    // Signed in, and still not for them (a group nobody is in).
    await setTab("GROUPS", "LOCK");
    actAs(await signUp("Stranger"));
    const stranger = await pageText("get-a-post");
    expect(stranger).toContain("You don't have access to this.");
    expect(stranger).not.toContain(SECRET);
  });

  test("a reference in no tab is under the first, as an article in no collection is", async () => {
    await prisma.apiReference.updateMany({ where: { projectId: project.id }, data: { tabId: null } });
    expect(await apiReferencePage(project.slug, "reference")).toMatchObject({ kind: "reference", tab: null });
    await prisma.docsTab.update({ where: { projectId_slug: { projectId: project.id, slug: "guides" } }, data: { access: "SIGNED_IN" } });
    expect(await apiReferencePage(project.slug, "reference")).toBeNull();
  });
});

/** The status of /help/<slug>'s link card. */
const referenceCard = async (slug = "reference") =>
  (await shareImage(new Request("http://x"), { params: Promise.resolve({ project: project.slug, path: ["docs", slug] }) })).status;

describe("a reference's page", () => {
  /** Whether /help/<slug> is "not found" for this reader. */
  const slugMissing = async (slug: string) =>
    ((await DocsSlugPage({ params: Promise.resolve({ project: project.slug, slug }) } as never).then(
      () => null,
      (error: { digest?: string }) => error.digest,
    )) ?? "").startsWith("NEXT_HTTP_ERROR_FALLBACK;404");

  test("shows its name, version and description, where requests go, how they're signed, and a card per group linking its operations", async () => {
    const text = await slugText("reference");
    for (const shown of [
      '"children":"Reference"',
      "Version 1 · OpenAPI",
      "Where requests go",
      // A server without a host: the examples' placeholder, said to be one.
      "https://api.example.com/v1",
      "A placeholder: the spec doesn",
      "How requests are signed",
      '"Bearer token in the "',
      '"children":["Authorization"]',
      "Endpoints",
      '"children":"Posts"',
      '"children":"Admin"',
      '"href":"/help/reference/get-a-post"',
      '"href":"/help/reference/purge"',
      // Its tab's row, with this tab active.
      '"name":"API","active":true',
    ]) {
      expect(text).toContain(shown);
    }
    // Only titles and methods: nothing an operation says.
    expect(text).not.toContain(SECRET);
    expect(await slugMetadata({ params: Promise.resolve({ project: project.slug, slug: "reference" }) } as never)).toMatchObject({
      title: "Reference",
      alternates: { canonical: expect.stringMatching(/\/help\/reference$/) },
    });
    expect(await referenceCard()).toBe(200);
    // On the team's base address, and no longer a placeholder.
    await call(updateApiReference, as(), { slug: "reference", baseUrl: "https://acme.test" });
    const based = await slugText("reference");
    expect(based).toContain("https://acme.test/v1");
    expect(based).not.toContain("api.example.com");
    expect(based).not.toContain("A placeholder");
  });

  test("lists a server's variables, each scheme's description, and a card's first few operations with how many more", async () => {
    await call(createApiReference, as(), {
      name: "Regions",
      tab: "api",
      spec: `
openapi: 3.1.0
info: { title: Regions, version: "2", description: "Everything **regional**." }
servers: [{ url: "https://{region}.acme.test/v1", description: Production, variables: { region: { default: us, enum: [us, eu], description: Where your data lives } } }]
tags: [{ name: Sites, description: "Places you run.\\n\\nMore about them." }]
components:
  securitySchemes:
    key: { type: apiKey, in: header, name: X-Key, description: From your settings }
    unused: { type: http, scheme: basic }
security: [{ key: [] }]
paths:
  /a: { get: { tags: [Sites], summary: One, responses: { "200": { description: ok } } } }
  /b: { get: { tags: [Sites], summary: Two, responses: { "200": { description: ok } } } }
  /c: { get: { tags: [Sites], summary: Three, responses: { "200": { description: ok } } } }
  /d: { get: { tags: [Sites], summary: Four, responses: { "200": { description: ok } } } }
  /e: { get: { tags: [Sites], summary: Five, responses: { "200": { description: ok } } } }
`,
    });
    const text = await slugText("regions");
    for (const shown of ["https://{region}.acme.test/v1", "Production", '"children":"{region}"', '"children":"us"', '\\"eu\\"', "Where your data lives", "X-Key", "From your settings", '"regional"', "Places you run.", '"+ 2 more"', '"/help/regions/three"']) {
      expect(text).toContain(shown);
    }
    // A card's description is its first line; the rest is on the group's pages.
    expect(text).not.toContain("More about them.");
    // A scheme no operation on the help center uses isn't listed.
    expect(text).not.toContain("Basic authentication");
    expect(text).not.toContain("A placeholder");
  });

  test("with no server for the whole spec, lists the operations' own, not the placeholder", async () => {
    await call(createApiReference, as(), {
      name: "Paths",
      tab: "api",
      spec: `
openapi: 3.1.0
info: { title: Paths, version: "1" }
paths:
  /a: { servers: [{ url: "https://api.acme.test" }], get: { summary: One, responses: { "200": { description: ok } } } }
  /b: { servers: [{ url: "https://api.acme.test" }], get: { summary: Two, responses: { "200": { description: ok } } } }
`,
    });
    const text = await slugText("paths");
    expect(text).toContain('"children":"https://api.acme.test"');
    expect(text.match(/"children":"https:\/\/api\.acme\.test"/g)).toHaveLength(1);
    expect(text).not.toContain("api.example.com");
    expect(text).not.toContain("A placeholder");
    // An operation without one goes to the base, or the placeholder: listed too.
    await call(createApiReference, as(), {
      name: "Mixed",
      tab: "api",
      spec: `
openapi: 3.1.0
info: { title: Mixed, version: "1" }
paths:
  /uploads: { servers: [{ url: "https://upload.acme.test" }], post: { summary: Upload, responses: { "200": { description: ok } } } }
  /posts: { get: { summary: Posts, responses: { "200": { description: ok } } } }
`,
    });
    const mixed = await slugText("mixed");
    expect(mixed).toContain('"children":"https://upload.acme.test"');
    expect(mixed).toContain('"children":"https://api.example.com"');
    expect(mixed).toContain("A placeholder");
    await call(updateApiReference, as(), { slug: "mixed", baseUrl: "https://api.acme.test" });
    expect(await slugText("mixed")).toContain('"children":"https://api.acme.test"');
    // Beside the spec's servers too.
    await call(createApiReference, as(), {
      name: "Both",
      tab: "api",
      spec: `
openapi: 3.1.0
info: { title: Both, version: "1" }
servers: [{ url: "https://api.acme.test" }]
paths:
  /uploads: { servers: [{ url: "https://upload.acme.test" }], post: { summary: Upload, responses: { "200": { description: ok } } } }
  /posts: { get: { summary: Posts, responses: { "200": { description: ok } } } }
`,
    });
    const both = await slugText("both");
    expect(both).toContain('"children":"https://api.acme.test"');
    expect(both).toContain('"children":"https://upload.acme.test"');
    expect(both).not.toContain("A placeholder");
  });

  test("a group with every operation hidden has no card, and signing no shown operation uses isn't listed", async () => {
    await call(updateApiReference, as(), { slug: "reference", hide: ["GET /posts/{}", "POST /posts"] });
    const text = await slugText("reference");
    expect(text).toContain('"children":"Admin"');
    expect(text).not.toContain('"children":"Posts"');
    expect(text).not.toContain("Get a post");
    expect(text).not.toContain("How requests are signed");
  });

  test("is a 404 unpublished, with every operation hidden, and for a visitor its tab isn't for", async () => {
    expect(await slugMissing("reference")).toBe(false);
    expect(await slugMissing("no-such-reference")).toBe(true);
    await setTab("SIGNED_IN");
    expect(await slugMissing("reference")).toBe(true);
    expect(await referenceCard()).toBe(404);
    actAs(await signUp("Reader"));
    expect(await slugText("reference")).toContain("Where requests go");
    // Not for search engines: not everyone may read it.
    expect(await slugMetadata({ params: Promise.resolve({ project: project.slug, slug: "reference" }) } as never)).toMatchObject({ robots: { index: false } });
    actAs(null);
    await setTab("INHERIT");
    await call(updateApiReference, as(), { slug: "reference", hideGroups: ["Posts", "Admin"] });
    expect(await slugMissing("reference")).toBe(true);
    await call(updateApiReference, as(), { slug: "reference", hideGroups: [], published: false });
    expect(await slugMissing("reference")).toBe(true);
    // The team too: the portal shows what readers get.
    actAs(owner);
    expect(await slugMissing("reference")).toBe(true);
  });

  test("in a tab that shows what's in it with a lock: its name and what to do, nothing it says", async () => {
    await setTab("SIGNED_IN", "LOCK");
    const text = await slugText("reference");
    expect(text).toContain('"children":"Reference"');
    expect(text).toContain("Sign in to read this.");
    for (const kept of ["Get a post", "/v1", "Bearer", "Posts"]) {
      expect(text).not.toContain(kept);
    }
    expect(await slugMetadata({ params: Promise.resolve({ project: project.slug, slug: "reference" }) } as never)).toMatchObject({ title: "Reference", robots: { index: false } });
  });
});

describe("a tab holding a reference", () => {
  test("is in the tabs' row with nothing else in it, and its address shows the reference", async () => {
    // API holds the reference alone.
    expect((await docsContents(project.slug)).tabs.map((tab) => [tab.slug, tab.references.map((r) => r.slug)])).toEqual([
      ["guides", []],
      ["api", ["reference"]],
    ]);
    const tab = await slugText("api");
    expect(tab).toContain("Where requests go");
    expect(tab).toContain('"href":"/help/reference/get-a-post"');
    expect(tab).toContain('"name":"API","active":true');
    expect(await slugMetadata({ params: Promise.resolve({ project: project.slug, slug: "api" }) } as never)).toMatchObject({
      title: "Reference",
      alternates: { canonical: expect.stringMatching(/\/help\/api$/) },
    });
    expect(await referenceCard("api")).toBe(200);
    // With something else in it, its overview.
    await call(createApiReference, as(), { name: "Webhooks", spec: SPEC, tab: "api" });
    const two = await slugText("api");
    expect(two).not.toContain("Where requests go");
    // A card for each: the tab's overview is the way to them.
    expect(two).toContain('"href":"/help/reference"');
    expect(two).toContain('"href":"/help/webhooks"');
    expect(two).toContain('"aria-label":"API references"');
    expect(two).not.toContain("Nothing here yet");
    // A tab of references for some readers only: not in the row for those it isn't for, locked when it says so.
    await setTab("SIGNED_IN");
    expect((await docsContents(project.slug)).tabs.map((t) => t.slug)).toEqual(["guides"]);
    await setTab("SIGNED_IN", "LOCK");
    expect((await docsContents(project.slug)).tabs).toMatchObject([{ slug: "guides" }, { slug: "api", locked: true, references: [] }]);
  });

  test("the first tab holding one reference alone: /help shows it, not the next tab; with two, its overview with a card each", async () => {
    const guides = await prisma.docsTab.findFirstOrThrow({ where: { projectId: project.id, slug: "guides" } });
    await prisma.article.deleteMany({ where: { projectId: project.id } });
    await prisma.collection.deleteMany({ where: { projectId: project.id } });
    await prisma.apiReference.updateMany({ where: { projectId: project.id }, data: { tabId: guides.id } });
    await call(createCollection, as(), { name: "Concepts", tab: "api" });
    const { slug } = await call(createArticle, as(), { title: "Keys", body: "Hello.", collection: "concepts" });
    await call(publishArticle, as(), { slug });
    const props = { params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never;
    const home = asText(await rendered(await DocsHome(props)));
    expect(home).toContain("Where requests go");
    expect(home).not.toContain("Concepts");
    await call(createApiReference, as(), { name: "Webhooks", spec: SPEC, tab: "guides" });
    const two = asText(await rendered(await DocsHome(props)));
    expect(two).not.toContain("Where requests go");
    expect(two).toContain('"href":"/help/reference"');
    expect(two).toContain('"href":"/help/webhooks"');
  });

  test("llms.txt without tabs lists the references under a heading of their own", async () => {
    await prisma.docsTab.deleteMany({ where: { projectId: project.id } });
    const portal = `http://${project.slug}.localhost:3100`;
    const text = await (await llms(new Request("http://x"), { params: Promise.resolve({ project: project.slug }) })).text();
    expect(text).toContain(`## API references\n\n- [Reference](${portal}/help/reference)\n  - [Get a post](${portal}/help/reference/get-a-post.md)`);
  });

  test("the docs without tabs holding one reference alone: /help shows it", async () => {
    await prisma.docsTab.deleteMany({ where: { projectId: project.id } });
    await prisma.article.deleteMany({ where: { projectId: project.id } });
    await prisma.collection.deleteMany({ where: { projectId: project.id } });
    const props = { params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never;
    const home = asText([await rendered(await DocsHome(props)), await homeMetadata(props)]);
    expect(home).toContain("Where requests go");
    expect(home).toContain('"title":"Reference"');
  });

  test("the widget's tabs are those with articles: not one of references alone, readable or locked", async () => {
    expect(articleTabs(await docsContents(project.slug)).map((tab) => tab.slug)).toEqual(["guides"]);
    await setTab("SIGNED_IN", "LOCK");
    expect((await docsContents(project.slug)).tabs).toMatchObject([{ slug: "guides" }, { slug: "api", locked: true, onlyReferences: true }]);
    expect(articleTabs(await docsContents(project.slug)).map((tab) => tab.slug)).toEqual(["guides"]);
    // A locked one with articles in it stays, locked.
    await call(createCollection, as(), { name: "Concepts", tab: "api" });
    const { slug } = await call(createArticle, as(), { title: "Keys", body: "Hello.", collection: "concepts" });
    await call(publishArticle, as(), { slug });
    expect(articleTabs(await docsContents(project.slug))).toMatchObject([{ slug: "guides" }, { slug: "api", locked: true }]);
    expect(articleTabs(await docsContents(project.slug))[1]).not.toHaveProperty("onlyReferences");
  });

  test("a reference in no tab and one in the first tab: each one's pages list the other in the tree", async () => {
    await prisma.apiReference.updateMany({ where: { projectId: project.id }, data: { tabId: null } });
    await call(createApiReference, as(), { name: "Webhooks", spec: SPEC, tab: "guides" });
    expect((await docsContents(project.slug)).tabs[0]!.references.map((r) => r.slug)).toEqual(["reference", "webhooks"]);
    // Both on the reference in no tab's own page and on an operation's.
    expect(await slugText("reference")).toContain('"href":"/help/webhooks","title":"Webhooks"');
    expect(await pageText("get-a-post")).toContain('"href":"/help/webhooks","title":"Webhooks"');
    // And the other way round.
    expect(await slugText("webhooks")).toContain('"href":"/help/reference","title":"Reference"');
    expect(await pageText("get-a-post", "webhooks")).toContain('"href":"/help/reference","title":"Reference"');
  });

  test("llms.txt lists each tab's references under its heading, and the sitemap their pages; neither a tab for some readers only", async () => {
    await call(createApiReference, as(), {
      name: "Regions",
      tab: "api",
      spec: `
openapi: 3.1.0
info: { title: Regions, version: "1", description: "Everything **regional**.\\n\\nMore about them." }
paths:
  /a: { get: { summary: One, responses: { "200": { description: ok } } } }
`,
    });
    const route = { params: Promise.resolve({ project: project.slug }) };
    const portal = `http://${project.slug}.localhost:3100`;
    const text = await (await llms(new Request("http://x"), route)).text();
    expect(text).toContain(`## [API](${portal}/help/api)\n\n- [Reference](${portal}/help/reference)\n`);
    expect(text).toContain(`- [Regions](${portal}/help/regions): Everything regional.\n  - [One](${portal}/help/regions/one.md): GET /a\n`);
    expect(text).not.toContain("More about them");
    const xml = await (await sitemap(new Request("http://x"), route)).text();
    for (const path of ["/help/api", "/help/reference", "/help/regions"]) {
      expect(xml).toContain(`<loc>${portal}${path}</loc>`);
    }
    // A tab, and /help for the first's, date from their references' last change too.
    const later = new Date("2030-01-01T00:00:00.000Z");
    await prisma.apiReference.update({ where: { projectId_slug: { projectId: project.id, slug: "regions" } }, data: { updatedAt: later } });
    await call(createApiReference, as(), { name: "Webhooks", spec: SPEC, tab: "guides" });
    await prisma.apiReference.update({ where: { projectId_slug: { projectId: project.id, slug: "webhooks" } }, data: { updatedAt: later } });
    const dated = await (await sitemap(new Request("http://x"), route)).text();
    for (const path of ["/help", "/help/api", "/help/regions", "/help/webhooks"]) {
      expect(dated).toContain(`<loc>${portal}${path}</loc><lastmod>${later.toISOString()}</lastmod>`);
    }
    expect(dated).not.toContain(`<loc>${portal}/help/reference</loc><lastmod>${later.toISOString()}</lastmod>`);
    await setTab("SIGNED_IN");
    expect(await (await llms(new Request("http://x"), route)).text()).not.toContain("/help/reference");
    const hidden = await (await sitemap(new Request("http://x"), route)).text();
    for (const path of ["/help/api", "/help/reference", "/help/regions"]) {
      expect(hidden).not.toContain(`<loc>${portal}${path}</loc>`);
    }
  });

  test("the widget's panel leaves out a tab of references alone, readable or locked, and opens on the tab with articles", async () => {
    const panel = async (docsTab?: string) => asText(await rendered(await WidgetDocs({ projectSlug: project.slug, query: "", docsTab })));
    for (const lock of [false, true]) {
      if (lock) {
        await setTab("SIGNED_IN", "LOCK");
      }
      for (const docsTab of [undefined, "api"]) {
        const text = await panel(docsTab);
        // One tab left: no pills, and the API tab's address shows Guides'.
        expect(text).not.toContain('"label":"Help center tabs"');
        expect(text).not.toContain("docsTab=api");
        expect(text).toContain("Basics");
      }
    }
  });

  test("an article's tree lists its tab's references, each a link to its page", async () => {
    await call(createApiReference, as(), { name: "Webhooks", spec: SPEC, tab: "guides" });
    const article = await slugText("getting-started");
    expect(article).toContain('"href":"/help/webhooks"');
    // Another tab's isn't in it.
    expect(article).not.toContain('"href":"/help/reference"');
    // An article's row has the tab of references in it.
    expect(article).toContain('"name":"API"');
  });
});

describe("reach (A14)", () => {
  const route = () => ({ params: Promise.resolve({ project: project.slug }) });
  const portal = () => `http://${project.slug}.localhost:3100`;
  const markdown = (operation: string) => operationMd(new Request("http://x"), { params: Promise.resolve({ project: project.slug, slug: "reference", operation }) });

  test("an operation's .md: its Markdown for whoever may read its page; a 404 hidden, unpublished, or in a tab they can't read", async () => {
    const response = await markdown("get-a-post");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, max-age=300");
    expect(response.headers.get("link")).toBe(`<${portal()}/help/reference/get-a-post>; rel="canonical"`);
    const text = await response.text();
    for (const shown of ["# Get a post\n", "`GET /posts/{number}`", "## Path parameters", "| `number` | integer · at least 1 | Yes |", "## Responses", "### 404", "curl '", `Dark ${SECRET} mode`]) {
      expect(text).toContain(shown);
    }
    // The page's Copy page has the same Markdown, and its menu the .md.
    expect(await pageText("get-a-post")).toContain(`"markdownUrl":"${portal()}/help/reference/get-a-post.md"`);
    expect((await markdown("no-such-operation")).status).toBe(404);
    await call(updateApiReference, as(), { slug: "reference", hide: ["POST /posts"] });
    expect((await markdown("create-a-post")).status).toBe(404);
    await setTab("SIGNED_IN", "LOCK");
    expect((await markdown("get-a-post")).status).toBe(404);
    actAs(await signUp("Reader"));
    const restricted = await markdown("get-a-post");
    expect(restricted.status).toBe(200);
    expect(restricted.headers.get("cache-control")).toBe("private, no-store");
    await setTab("GROUPS");
    expect((await markdown("get-a-post")).status).toBe(404);
    actAs(owner);
    await call(updateApiReference, as(), { slug: "reference", published: false });
    expect((await markdown("get-a-post")).status).toBe(404);
  });

  test("a private portal's operation .md is its readers' only, and for them alone", async () => {
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    const [reader, stranger] = [await signUp("Rae Reader"), await signUp("Sam Stranger")];
    await prisma.portalReader.create({ data: { projectId: project.id, email: reader.email } });
    await prisma.user.updateMany({ where: { id: { in: [reader.id, stranger.id] } }, data: { emailVerified: true } });
    const as = async (who: TestUser) => {
      actAs(who);
      await onPortal(who, project);
      const asked = new Request("http://x", { headers: { host: `${project.slug}.localhost:3100`, cookie: who.cookie } });
      return operationMd(asked, { params: Promise.resolve({ project: project.slug, slug: "reference", operation: "get-a-post" }) });
    };
    const [refused, served] = [await as(stranger), await as(reader)];
    expect([refused.status, refused.headers.get("cache-control")]).toEqual([404, "private, no-store"]);
    expect([served.status, served.headers.get("cache-control")]).toEqual([200, "private, no-store"]);
  });

  test("llms.txt lists each operation under its reference, linking its .md; llms-full.txt has its Markdown; the sitemap its page, dated by its spec's last change", async () => {
    await call(updateApiReference, as(), { slug: "reference", hide: ["POST /posts"] });
    const changed = new Date("2030-02-01T00:00:00.000Z");
    await prisma.apiReference.update({ where: { projectId_slug: { projectId: project.id, slug: "reference" } }, data: { changedAt: changed } });
    const text = await (await llms(new Request("http://x"), route())).text();
    expect(text).toContain(`- [Reference](${portal()}/help/reference)\n  - [Get a post](${portal()}/help/reference/get-a-post.md): GET /posts/{number}. Reads a ${SECRET} post.\n`);
    expect(text).toContain(`  - [Purge](${portal()}/help/reference/purge.md): DELETE /admin/purge\n`);
    expect(text).not.toContain("create-a-post");
    const full = await (await llmsFull(new Request("http://x"), route())).text();
    expect(full).toContain(`# Get a post\nSource: ${portal()}/help/reference/get-a-post\n`);
    expect(full).not.toContain("# Create a post");
    const xml = await (await sitemap(new Request("http://x"), route())).text();
    expect(xml).toContain(`<loc>${portal()}/help/reference/get-a-post</loc><lastmod>${changed.toISOString()}</lastmod>`);
    expect(xml).not.toContain("/help/reference/create-a-post");
    // A tab for some readers only: none of it.
    await setTab("SIGNED_IN");
    expect(await (await llms(new Request("http://x"), route())).text()).not.toContain("get-a-post");
    expect(await (await llmsFull(new Request("http://x"), route())).text()).not.toContain("Get a post");
    expect(await (await sitemap(new Request("http://x"), route())).text()).not.toContain("get-a-post");
  });
});
