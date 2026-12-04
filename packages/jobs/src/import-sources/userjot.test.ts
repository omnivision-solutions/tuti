import { FAKE_USERJOT_KEY, startUserjotFake, type UserjotFake, userjotFixtures } from "@tuti/testkit";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { userjot, UserjotError, userjotSource } from "./userjot";

let fake: UserjotFake;
const waits: number[] = [];
const client = (key = FAKE_USERJOT_KEY, deadline = Infinity) => userjot(key, deadline, async (ms) => void waits.push(ms));

beforeAll(async () => {
  fake = await startUserjotFake();
});
afterAll(() => fake.close());
beforeEach(() => {
  vi.stubEnv("USERJOT_API_URL", fake.env.USERJOT_API_URL);
  Object.assign(fake, { fixtures: userjotFixtures(), pageSize: 100 });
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

test("companies come one a page with a page of their members, every company and member once, across both lists' pages", async () => {
  fake.pageSize = 1;
  const read = readers();
  const pages: [string, boolean, string[]][] = [];
  for (let cursor: string | null = null, first = true; first || cursor; first = false) {
    const page = await read.companies!(cursor);
    pages.push(...page.items.map((company): [string, boolean, string[]] => [company.name, company.first, company.memberIds]));
    cursor = page.next;
  }
  expect(pages).toEqual([
    ["Acme", true, ["mem_mira"]],
    ["Acme", false, ["mem_tobias"]],
    ["Acme", false, ["mem_admin"]],
    ["Globex", true, ["mem_juno"]],
  ]);
});

test("a company deleted in UserJot between pages: the one in its place is next, from its first members", async () => {
  fake.fixtures.companies.push({ id: "co_initech", external_id: null, name: "Initech", domain: null, logo_url: null, traits: {}, created_at: "2025-01-01T00:00:00.000Z" });
  fake.fixtures.companyMembers.co_initech = ["mem_juno"];
  fake.pageSize = 3;
  // Each page connects again, as an import's do.
  const first = await readers().companies!(null);
  expect(first.items.map((company) => company.name)).toEqual(["Acme"]);
  fake.fixtures.companies.splice(1, 1);
  const second = await readers().companies!(first.next);
  expect(second.items.map((company) => [company.name, company.first, company.memberIds])).toEqual([["Initech", true, ["mem_juno"]]]);
  expect(second.next).toBeNull();
});

test("each part's check reads its lists once: Contacts its users and its companies", async () => {
  const { checks } = userjotSource.connect(FAKE_USERJOT_KEY, { deadline: Infinity });
  await checks.team!();
  await checks.contacts!();
  expect(fake.requests.sort()).toEqual(["GET /v1/companies?limit=1", "GET /v1/members?type=admin&limit=1", "GET /v1/members?type=user&limit=1"]);
});
