import { htmlToContent } from "@tuti/content/html";
import { FAKE_USERJOT_KEY, startUserjotFake, type UserjotFake, userjotFixtures } from "@tuti/testkit";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { USERJOT_PAGE, userjot, userjotDocsLink, UserjotError, userjotHtml, userjotMarkdown, userjotSource } from "./userjot";

let fake: UserjotFake;
const waits: number[] = [];
const client = (key = FAKE_USERJOT_KEY, deadline = Infinity) => userjot(key, deadline, async (ms) => void waits.push(ms));

beforeAll(async () => {
  fake = await startUserjotFake();
});
afterAll(() => fake.close());
beforeEach(() => {
  vi.stubEnv("USERJOT_API_URL", fake.env.USERJOT_API_URL);
  Object.assign(fake, { fixtures: userjotFixtures(), pageSize: 100, onRequest: undefined });
  fake.requests.length = 0;
  waits.length = 0;
});

test("a token UserJot refuses is a refusal (401) and isn't tried again", async () => {
  const error = await client("uj_live_wrong")("workspace").catch((e: unknown) => e);
  expect(error).toBeInstanceOf(UserjotError);
  expect(error).toMatchObject({ status: 401, message: "Invalid API token" });
  expect(waits).toEqual([]);
});

test("rate limits and server errors are tried again, as Retry-After says or waiting longer each time; a wait past the page's time is left to the import", async () => {
  fake.failNext(429, 1, { "retry-after": "3" });
  await client()("workspace");
  expect(waits).toEqual([3000]);

  waits.length = 0;
  fake.failNext(500, 5);
  expect(await client()("workspace").catch((e: unknown) => e)).toMatchObject({ status: 500, message: "fake failure" });
  expect(waits).toEqual([500, 1000, 2000, 4000]);

  // Longer than the page has left: not waited here, but said on the error, so the import waits it out (waitBefore).
  waits.length = 0;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00.000Z") });
  fake.failNext(429, 1, { "retry-after": "30" });
  expect(await client(FAKE_USERJOT_KEY, Date.now() + 10_000)("workspace").catch((e: unknown) => e)).toMatchObject({ status: 429, retryAfterMs: 30_000 });
  expect(waits).toEqual([]);

  // Or as a date.
  waits.length = 0;
  fake.failNext(429, 1, { "retry-after": new Date(Date.now() + 5_000).toUTCString() });
  await client()("workspace");
  expect(waits).toEqual([5_000]);
});

const readers = () => userjotSource.connect(FAKE_USERJOT_KEY, { deadline: Infinity }).read;

test("users are customers by their external id, leads by an address alone; owners and admins are the team", async () => {
  const { items } = await readers().contacts!(null);
  expect(items.map((contact) => [contact.id, contact.type, contact.userId, contact.name])).toEqual([
    ["mem_mira", "customer", "app-user-42", "Mira Fenwick"],
    ["mem_tobias", "lead", null, "Tobias Quill"],
    ["mem_juno", "lead", null, "Juno"],
  ]);
  expect((await readers().admins!()).map((admin) => admin.email)).toEqual(["e2e-userjot-olive@example.com", "e2e-userjot-arlo@example.com"]);
});

/** Every page of companies, each page connecting again, as an import's do. */
async function companyPages() {
  const pages: [string, boolean, string[]][][] = [];
  for (let cursor: string | null = null, first = true; first || cursor; first = false) {
    const page = await readers().companies!(cursor);
    pages.push(page.items.map((company): [string, boolean, string[]] => [company.id, company.first, company.memberIds]));
    cursor = page.next;
  }
  return pages;
}

test("companies come a page of them at a time, each with a page of its members, then a page each for more members; each page of the list read once", async () => {
  fake.fixtures.companies.push({ id: "co_initech", external_id: null, name: "Initech", domain: null, logo_url: null, traits: {}, created_at: "2025-01-01T00:00:00.000Z" });
  fake.fixtures.companyMembers.co_initech = ["mem_juno"];
  fake.pageSize = 2;
  expect(await companyPages()).toEqual([
    [
      ["co_acme", true, ["mem_mira", "mem_tobias"]],
      ["co_globex", true, ["mem_juno"]],
    ],
    [["co_acme", false, ["mem_admin"]]],
    [["co_initech", true, ["mem_juno"]]],
  ]);
  expect(fake.requests.filter((request) => request.startsWith("GET /v1/companies?"))).toHaveLength(2);
});

test("a company deleted in UserJot before its further members are read: the members read so far are all", async () => {
  fake.pageSize = 2;
  const first = await readers().companies!(null);
  fake.fixtures.companies.splice(0, 1);
  const second = await readers().companies!(first.next);
  expect(second.items.map((company) => [company.id, company.first, company.memberIds])).toEqual([["co_acme", false, []]]);
  expect(second.next).toBeNull();
});

test("a company deleted in UserJot after the list was read and before its members are: it's left out, the others come", async () => {
  fake.onRequest = (request) => {
    if (request.startsWith("GET /v1/companies/co_acme/members")) {
      fake.fixtures.companies.splice(fake.fixtures.companies.findIndex((company) => company.id === "co_acme"), 1);
    }
  };
  const page = await readers().companies!(null);
  expect(page.items.map((company) => company.id)).toEqual(["co_globex"]);
  expect(page.next).toBeNull();
});

test("starting an import with every part makes 3 requests, within a Free workspace's 10 a minute", async () => {
  const connection = userjotSource.connect(FAKE_USERJOT_KEY, { deadline: Infinity });
  await connection.checkCredential();
  for (const check of Object.values(connection.checks)) {
    await check!();
  }
  await connection.read.language!();
  expect(fake.requests.sort()).toEqual([
    "GET /v1/activity?types=request.created&types=request.comment.created&limit=1",
    "GET /v1/help/articles?limit=1",
    "GET /v1/workspace",
  ]);
});

test("a part whose module the workspace turned off is refused at the start, from the workspace already read", async () => {
  for (const [part, module] of [["feedback", "feedback"], ["changelog", "changelog"], ["inbox", "conversations"]] as const) {
    fake.requests.length = 0;
    fake.fixtures.workspace.modules = { [module]: false };
    const connection = userjotSource.connect(FAKE_USERJOT_KEY, { deadline: Infinity });
    await connection.checkCredential();
    expect(await connection.checks[part]!().catch((e: unknown) => e)).toMatchObject({ status: 403 });
    expect(fake.requests).toEqual(["GET /v1/workspace"]);
  }
});

test("requests: statuses by Tuti's names, a private one its author's, merges both ways, Markdown and attachments as HTML; guests and anonymous people as guests", async () => {
  const { items } = await readers().posts!(null);
  expect(items.map((post) => [post.id, post.status.name, post.access, post.duplicateOf, post.hasDuplicates, post.author?.type, post.author?.guest])).toEqual([
    ["req_dark", "planned", null, null, true, "customer", undefined],
    ["req_crash", "in progress", { userIds: ["mem_tobias"] }, null, false, "lead", undefined],
    ["req_guest", "under review", null, null, false, "guest", true],
    ["req_dupe", "open", null, "req_dark", false, "lead", undefined],
  ]);
  expect(items[0]!.content).toMatch(/^<p>Night owls need <strong>it<\/strong>.<\/p>\s*<p><img src="http:\/\/127\.0\.0\.1:\d+\/files\/dark\.png"><\/p>$/);
  expect((await readers().boards!()).map((board) => [board.name, board.off])).toEqual([
    ["Features", false],
    ["Bugs", true],
  ]);
});

test("comments: a merged request's are read on the one it was merged into, replies with their parent, a pin moved by a merge not a pin", async () => {
  const { items } = await readers().comments!(null);
  expect(items.map((comment) => [comment.id, comment.postId, comment.parentId, comment.isPrivate, comment.pinned, comment.author?.type])).toEqual([
    ["cmt_dupe", "req_dark", null, false, false, "lead"],
    ["cmt_plan", "req_dark", null, false, true, "admin"],
    ["cmt_note", "req_dark", null, true, false, "admin"],
    ["cmt_reply", "req_dark", "cmt_plan", false, false, "customer"],
    ["cmt_anon", "req_guest", null, false, false, "guest"],
  ]);
  expect(fake.requests.some((request) => request.startsWith("GET /v1/requests/req_dupe/comments"))).toBe(false);
});

test("a request's comments past one page come a page each over further pages, each page reading its requests once", async () => {
  fake.pageSize = 2;
  const pages: string[][] = [];
  for (let cursor: string | null = null, first = true; first || cursor; first = false) {
    const before = fake.requests.length;
    const page = await readers().comments!(cursor);
    expect(fake.requests.slice(before).filter((request) => request.startsWith("GET /v1/requests?"))).toHaveLength(1);
    pages.push(page.items.map((comment) => comment.id));
    cursor = page.next;
  }
  expect(pages).toEqual([["cmt_plan", "cmt_note", "cmt_reply"], ["cmt_dupe"], [], ["cmt_anon"]]);
});

test("a request's further comments are found again by its id when the list moved since", async () => {
  fake.pageSize = 2;
  const first = await readers().comments!(null);
  // A request listed before it since: req_dark is now second.
  fake.fixtures.requests.unshift({ ...fake.fixtures.requests[0]!, id: "req_new", merged_into: null });
  const second = await readers().comments!(first.next);
  expect(second.items.map((comment) => comment.id)).toEqual(["cmt_dupe"]);
  expect(fake.requests.some((request) => request.startsWith("GET /v1/requests/req_new/comments"))).toBe(false);
});

test("a request deleted between two pages of comments moves nothing: the next request's comments still come", async () => {
  // One request a page.
  const pageOf = USERJOT_PAGE.commentRequests;
  USERJOT_PAGE.commentRequests = 1;
  const anon = fake.fixtures.comments.req_guest![0]!;
  fake.fixtures.comments.req_crash = [{ ...anon, id: "cmt_crash", request_id: "req_crash", replies: [] }];
  try {
    const first = await readers().comments!(null);
    expect(first.items.map((comment) => comment.id)).toEqual(["cmt_dupe", "cmt_plan", "cmt_note", "cmt_reply"]);
    // The request read first is deleted: every later one moves back a place.
    fake.fixtures.requests.splice(fake.fixtures.requests.findIndex((request) => request.id === "req_dark"), 1);
    const ids: string[] = [];
    for (let cursor = first.next; cursor; ) {
      const page = await readers().comments!(cursor);
      ids.push(...page.items.map((comment) => comment.id));
      cursor = page.next;
    }
    expect(ids).toEqual(["cmt_crash", "cmt_anon"]);
  } finally {
    USERJOT_PAGE.commentRequests = pageOf;
  }
});

test("a contact read by id: a user as a contact, a teammate, a guest or an id UserJot doesn't have as none", async () => {
  const read = readers();
  expect(await read.contact!("mem_mira")).toMatchObject({ id: "mem_mira", email: "e2e-userjot-mira@example.com", name: "Mira Fenwick" });
  expect(await read.contact!("mem_admin")).toBeNull();
  expect(await read.contact!("mem_guest")).toBeNull();
  expect(await read.contact!("mem_gone")).toBeNull();
});

test("a private request without an author is seen by nobody it names: it stays out, never public", async () => {
  fake.fixtures.requests[1]!.author = null;
  const { items } = await readers().posts!(null);
  expect(items[1]).toMatchObject({ id: "req_crash", access: { userIds: [""] } });
});

test("a changelog's video link alone in its paragraph becomes an embed; one in a code block stays as written", () => {
  const link = "[Video](https://www.youtube.com/watch?v=dQw4w9WgXcQ)";
  const html = userjotMarkdown(`Intro\n\n${link}\n\n\`\`\`md\n${link}\n\`\`\`\n\nSee ${link} here.`);
  expect(html.match(/<iframe /g)).toHaveLength(1);
  expect(html).toContain(`<code class="language-md">${link}`);
  expect(html).toContain('See <a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">Video</a> here.');
  // Indented four spaces: a code block too.
  expect(userjotMarkdown(`Code:\n\n    ${link}\n`)).toBe(`<p>Code:</p>\n<pre><code>${link}\n</code></pre>\n`);
});

test("an article's Markdown comes as HTML with its callouts as quotes, its accordions as details and its keys as code, nothing inside them lost; a heading's anchor left off", async () => {
  const html = userjotHtml(
    [
      "## Setting up {#setup}",
      "",
      "Press <kbd>Ctrl</kbd> + <kbd>K</kbd>.",
      "",
      "<Note>",
      "A **bold** note.",
      "",
      "- one",
      "- two",
      "</Note>",
      "",
      '<Accordion title="More <here>">',
      "Inside it.",
      "",
      "<Warning>Careful!</Warning>",
      "</Accordion>",
      "",
      "<Tip>A tip.</Tip>",
    ].join("\n"),
  );
  const content = await htmlToContent("article", html);
  if ("error" in content) {
    throw new Error(content.error);
  }
  expect(content.text).not.toContain("{#setup}");
  expect(content.doc.content?.map((node) => node.type)).toEqual(["heading", "paragraph", "blockquote", "details", "blockquote"]);
  expect(content.doc.content?.[1]?.content?.find((node) => node.text === "Ctrl")?.marks).toEqual([{ type: "code" }]);
  expect(JSON.stringify(content.doc.content?.[2])).toContain('"bulletList"');
  const details = JSON.stringify(content.doc.content?.[3]);
  for (const words of ["More <here>", "Inside it.", "Careful!"]) {
    expect(details).toContain(JSON.stringify(words).slice(1, -1));
  }
  expect(details).toContain('"blockquote"');
  expect(content.text).toContain("A tip.");
});

test("links to help pages are found by their slug: relative, or on the help center's own hosts (a translation's with its language); not another site's or another UserJot help center's", () => {
  const hosts = new Set(["acme.userjot.com", "help.acme.example"]);
  const link = (href: string) => {
    const url = new URL(href, "https://source.invalid");
    return userjotDocsLink(url.pathname, url, hosts);
  };
  expect(link("/articles/setup")).toEqual({ kind: "article", ref: "setup" });
  expect(link("https://acme.userjot.com/help/collections/basics/")).toEqual({ kind: "collection", ref: "basics" });
  expect(link("https://help.acme.example/help/articles/setup.md")).toEqual({ kind: "article", ref: "setup" });
  expect(link("https://help.acme.example/de/help/articles/einrichtung")).toEqual({ kind: "article", ref: "einrichtung", language: "de" });
  expect(link("https://support.other.example/help/articles/setup")).toBeNull();
  expect(link("https://feedback.userjot.com/help/articles/setup")).toBeNull();
  expect(link("/pricing")).toBeNull();
});

test("the help center's hosts are its workspace's address and its listed articles'", async () => {
  fake.fixtures.workspace.url = "https://help.acme.example";
  const { read } = userjotSource.connect(FAKE_USERJOT_KEY, { deadline: Infinity });
  await read.articles!(null);
  expect([...(await read.docsHosts!())].sort()).toEqual(["example.userjot.com", "help.acme.example"]);
  // Asked again for each article: the workspace is read once.
  await read.docsHosts!();
  expect(fake.requests.filter((request) => request.startsWith("GET /v1/workspace"))).toHaveLength(1);
});

test("a workspace read that failed is tried again on the next ask", async () => {
  const { read } = userjotSource.connect(FAKE_USERJOT_KEY, { deadline: Infinity });
  // A 404 isn't retried: the ask fails at once.
  fake.failNext(404);
  await expect(read.docsHosts!()).rejects.toThrow();
  expect([...(await read.docsHosts!())]).toContain("example.userjot.com");
});

test("an article unpublished between the list's read and its text's is read again, not taken for gone", async () => {
  const { read } = userjotSource.connect(FAKE_USERJOT_KEY, { deadline: Infinity });
  const [listed] = (await read.articles!(null)).items.filter((a) => a.id === "art_setup");
  Object.assign(fake.fixtures.articles.find((a) => a.id === "art_setup")!, { status: "unpublished", locales: [{ locale: "en", status: "unpublished", version: 1, published_version: null, published_at: null }] });
  await expect(read.article!(listed!)).rejects.toMatchObject({ status: 0 });
  // Deleted: gone.
  fake.fixtures.articles = fake.fixtures.articles.filter((a) => a.id !== "art_setup");
  expect(await read.article!(listed!)).toBeNull();
});

test("a block or a heading's anchor in a code example, fenced, indented or inline, stays as written", () => {
  const example = '<Note>Read this.</Note>\n## Title {#anchor}';
  const fenced = userjotHtml(`Write:\n\n\`\`\`md\n${example}\n\`\`\``);
  expect(fenced).toContain("&lt;Note&gt;Read this.&lt;/Note&gt;\n## Title {#anchor}");
  expect(fenced).not.toContain("<blockquote>");
  const indented = userjotHtml(`Write:\n\n${example.split("\n").map((line) => `    ${line}`).join("\n")}\n`);
  expect(indented).toContain("&lt;Note&gt;Read this.&lt;/Note&gt;\n## Title {#anchor}");
  expect(userjotHtml("Inline: `<Tip>a tip</Tip>`.")).toContain("<code>&lt;Tip&gt;a tip&lt;/Tip&gt;</code>");
});

test("an article whose text looks like the converter's own placeholders converts as written", () => {
  expect(userjotHtml("Blocks use `data-userjot-block=` inside.")).toContain("<code>data-userjot-block=</code>");
  expect(userjotHtml('<Note><div data-userjot-block="0"></div>Kept.</Note>')).toContain("Kept.");
});

test("the final check finds an article by the list, one in no default-language version too; one gone from it is gone", async () => {
  const [welcome] = fake.fixtures.articles;
  fake.fixtures.articles.push({ ...welcome, id: "art_fr_only", default_locale: "en", locale: "fr", original_locale: "fr", locales: [{ locale: "fr", status: "draft", version: 1, published_version: null, published_at: null }] });
  const { read } = userjotSource.connect(FAKE_USERJOT_KEY, { deadline: Infinity });
  expect(await read.articleExists!("art_fr_only")).toBe(true);
  expect(await read.articleExists!("art_trashed")).toBe(false);
});

test("a guest on a conversation is someone without a member, a lead by their identity, never a contact by their member", async () => {
  const [hello] = fake.fixtures.conversations;
  const guest = { id: "ident_gale", type: "customer", name: "Gale", email: "e2e-userjot-guest@example.com", avatar_url: null, member: { id: "mem_guest", external_id: null, type: "guest" } };
  hello!.participants = [guest];
  fake.fixtures.timeline.conv_hello = [
    { id: "tl_g", conversation_id: "conv_hello", sequence: 1, type: "message", visibility: "public", actor: guest, created_at: "2025-04-01T10:00:00.000Z", body: "Hi.", attachments: [], edited_at: null },
  ];
  const read = readers();
  const conversation = await read.conversation!("conv_hello");
  expect(conversation!.participants).toEqual([{ id: "identity:ident_gale", type: "customer" }]);
  expect(await read.contact!("identity:ident_gale")).toMatchObject({ type: "lead", email: "e2e-userjot-guest@example.com" });
  expect(await read.contact!("mem_guest")).toBeNull();
});

test("a conversation's timeline: a lapsed snooze is open, the automation's message the AI's, a teammate without a member by their identity, an internal message a note, other entries left out; someone who wrote without being on it is read as their member", async () => {
  const [hello] = fake.fixtures.conversations;
  hello!.snoozed_until = "2025-04-02T00:00:00.000Z";
  const timeline = fake.fixtures.timeline.conv_hello!;
  const at = "2025-04-01T11:00:00.000Z";
  const actor = (type: string, id: string, member: Record<string, unknown> | null) => ({ id, type, name: "Someone", email: null, avatar_url: null, member });
  timeline.push(
    { id: "tl_20", conversation_id: "conv_hello", type: "message", visibility: "public", actor: actor("system", "ident_system", null), created_at: at, body: "We'll be back soon.", attachments: [] },
    { id: "tl_21", conversation_id: "conv_hello", type: "message", visibility: "public", actor: actor("team", "ident_gone", null), created_at: at, body: "From a teammate since deleted.", attachments: [] },
    { id: "tl_22", conversation_id: "conv_hello", type: "message", visibility: "public", actor: actor("customer", "ident_tobias", { id: "mem_tobias", external_id: null, type: "user" }), created_at: at, body: "Me too.", attachments: [] },
    // An internal message is a note: never shown to the customer.
    { id: "tl_23", conversation_id: "conv_hello", type: "message", visibility: "internal", actor: actor("team", "ident_gone", null), created_at: at, body: "Between us.", attachments: [] },
  );
  const { read } = userjotSource.connect(FAKE_USERJOT_KEY, { deadline: Infinity });
  const conversation = await read.conversation!("conv_hello");
  expect(conversation).toMatchObject({ state: "open", spam: false, adminAssigneeId: "mem_admin", participants: [{ id: "mem_mira", type: "customer" }], source: { channel: "widget" } });
  expect(conversation!.conversationParts!.map((part) => [part.partType, part.author])).toEqual([
    ["user_msg", { id: "mem_mira", type: "customer", name: "Mira Fenwick", email: "e2e-userjot-mira@example.com" }],
    ["bot_msg", { type: "bot" }],
    ["admin_note", { id: "mem_owner", type: "admin", name: "Olive Owner", email: "e2e-userjot-olive@example.com" }],
    ["admin_msg", { id: "mem_admin", type: "admin", name: "Arlo Admin", email: "e2e-userjot-arlo@example.com" }],
    ["bot_msg", { type: "bot" }],
    ["admin_msg", { id: "ident_gone", type: "admin", name: "Someone", email: null }],
    ["user_msg", { id: "mem_tobias", type: "customer", name: "Someone", email: null }],
    ["admin_note", { id: "ident_gone", type: "admin", name: "Someone", email: null }],
  ]);
  expect(await read.contact!("mem_tobias")).toMatchObject({ id: "mem_tobias", type: "lead", name: "Tobias Quill", email: "e2e-userjot-tobias@example.com" });
  expect(fake.requests).toContain("GET /v1/members/mem_tobias");
  // Gone from UserJot: null.
  expect(await read.conversation!("conv_gone")).toBeNull();
});
