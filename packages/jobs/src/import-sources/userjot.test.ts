import { FAKE_USERJOT_KEY, startUserjotFake, type UserjotFake, userjotFixtures } from "@tuti/testkit";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { userjot, UserjotError, userjotMarkdown, userjotSource } from "./userjot";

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

test("each part's check reads its lists once: Contacts its users and its companies", async () => {
  const { checks } = userjotSource.connect(FAKE_USERJOT_KEY, { deadline: Infinity });
  await checks.team!();
  await checks.contacts!();
  expect(fake.requests.sort()).toEqual(["GET /v1/companies?limit=1", "GET /v1/members?type=admin&limit=1", "GET /v1/members?type=user&limit=1"]);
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
