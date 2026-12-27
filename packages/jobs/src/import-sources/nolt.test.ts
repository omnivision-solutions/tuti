import { FAKE_NOLT_KEY, type NoltFake, noltFixtures, startNoltFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { keeper } from "./keep";
import { nolt, NOLT_PAGE, NoltError, noltSource, resetNoltPace } from "./nolt";

let fake: NoltFake;
const waits: number[] = [];
const client = (key = FAKE_NOLT_KEY) => nolt(key, Infinity, async (ms) => void waits.push(ms));
const board = (key?: string) => client(key)("NoltBoard", "query NoltBoard { board { id name } }");

beforeAll(async () => {
  fake = await startNoltFake();
});
afterAll(() => fake.close());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetNoltPace();
  NOLT_PAGE.commentRequests = 30;
});
beforeEach(() => {
  fake.gone.clear();
  Object.assign(fake, { fixtures: noltFixtures(), pageSize: 50, onRequest: undefined });
  vi.stubEnv("NOLT_API_URL", fake.env.NOLT_API_URL);
  vi.stubEnv("NOLT_REQUEST_INTERVAL_MS", "0");
  fake.requests.length = 0;
  waits.length = 0;
});

test("requests are a second apart by default, under Nolt's 60 a minute", async () => {
  vi.stubEnv("NOLT_REQUEST_INTERVAL_MS", undefined);
  // A clock that stands still: the pause is the whole second.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  await board();
  await board();
  expect(waits).toEqual([1000]);
});

test("a key Nolt doesn't know is a refusal (401), though Nolt answers it with a 500, and isn't tried again", async () => {
  const error = await board("wrong").catch((e: unknown) => e);
  expect(error).toBeInstanceOf(NoltError);
  expect(error).toMatchObject({ status: 401 });
  expect(waits).toEqual([]);
});

test("a rate limit is waited out (Retry-After), then tried again", async () => {
  fake.failNext(429, 1, { "Retry-After": "2" });
  expect(await board()).toEqual({ board: { id: "nb1", name: "Acme Feedback" } });
  expect(waits).toEqual([2000]);
  expect(fake.requests).toHaveLength(2);
});

test("a comments page reads only so many posts' further comments, and the next goes on from the post it stopped at", async () => {
  fake.pageSize = 1;
  NOLT_PAGE.commentRequests = 1;
  const { read } = noltSource.connect(FAKE_NOLT_KEY, { deadline: Infinity });
  const first = await read.comments!(null);
  // Dark mode (oldest): its comments past the first chunk took the page's one request; CSV export has more too, so it waits.
  expect(first.items.map((comment) => comment.id)).toEqual(["nc2", "nc3"]);
  expect(first.next).toBe("2024-02-01T10:00:00.000Z|np2");
  const second = await read.comments!(first.next);
  expect(second.items.map((comment) => comment.id)).toEqual(["nc6", "nc7"]);
  // The rest have no comments past their first chunk: no more requests, so the page reaches the end.
  expect(second.next).toBeNull();
});

test("looking up several unknown people reads Nolt's users once", async () => {
  const { read } = noltSource.connect(FAKE_NOLT_KEY, { deadline: Infinity });
  await read.contact!("unknown-1");
  await read.contact!("unknown-2");
  expect(fake.requests.filter((request) => request.startsWith("NoltUsers"))).toHaveLength(1);
});

test("someone who joins Nolt after a run read its users is still found on a later page of it", async () => {
  const keep = keeper();
  const page = () => noltSource.connect(FAKE_NOLT_KEY, { deadline: Infinity, keep }).read;
  expect(await page().contact!("sso:app-new")).toBeNull();
  fake.fixtures.users.push({ ssoId: "app-new", name: "New Here", email: "e2e-nolt-new@example.com", image: null });
  expect(await page().contact!("sso:app-new")).toMatchObject({ name: "New Here" });
  // Someone there from the start needs no more reads: the first page's, and the one that found who joined.
  expect(await page().contact!("sso:app-mira")).toMatchObject({ name: "Mira Fenwick" });
  expect(fake.requests.filter((request) => request.startsWith("NoltUsers"))).toHaveLength(2);
});

/** Waits of half a minute or more pass at once, moving the test's clock, which stands still otherwise. */
function skipLongWaits() {
  vi.useFakeTimers({ toFake: ["Date"] });
  const real = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => {
    if (ms < 30_000) {
      return real(run, ms);
    }
    vi.setSystemTime(Date.now() + ms);
    return real(run, 0);
  }) as typeof setTimeout);
}

/** How each list of posts was asked for, with votes or without; `refuse`: how long Nolt asks to be left (null: it answers). */
function listsAsked(refuse: (votes: boolean) => string | null) {
  const asked: ("votes" | "plain")[] = [];
  fake.onRequest = (query) => {
    if (query.startsWith("query NoltPosts")) {
      const votes = query.includes("votes(");
      asked.push(votes ? "votes" : "plain");
      const after = refuse(votes);
      if (after) {
        fake.failNext(429, 1, { "Retry-After": after });
      }
    }
  };
  return asked;
}

test("a brief rate limit on the list asked for votes is waited out, and the votes still come with it", async () => {
  skipLongWaits();
  // Three pages of posts.
  fake.pageSize = 2;
  let limited = true;
  const asked = listsAsked(() => (limited ? ((limited = false), "45") : null));
  const { read } = noltSource.connect(FAKE_NOLT_KEY, { deadline: Infinity });
  await read.posts!(null);
  expect(asked).toEqual(["votes", "votes", "votes", "votes"]);
  // CSV export's came with the list: it's only asked for by itself once, to compare.
  expect((await read.voters!("np2", null))?.items.map((voter) => voter.name)).toEqual(["Tobias Quill", "Olive Owner"]);
  expect(fake.requests.filter((request) => request.startsWith("NoltVotes"))).toEqual(['NoltVotes {"id":"np2","cursor":null}']);
});

test.each([
  ["0.001", ["votes", "votes", "plain", "plain", "plain"]],
  ["30", ["votes", "votes", "plain", "plain", "plain"]],
  // Longer than the votes may cost: not waited for.
  ["60", ["votes", "plain", "plain", "plain"]],
])("a rate limit on nothing but the votes (Retry-After %s) leaves the page time for the list without them", async (after, expected) => {
  skipLongWaits();
  fake.pageSize = 2;
  const asked = listsAsked((votes) => (votes ? after : null));
  await noltSource.connect(FAKE_NOLT_KEY, { deadline: Date.now() + 180_000 }).read.posts!(null);
  expect(asked).toEqual(expected);
});

test.each(["30", "60"])("a rate limit on everything for nearly two minutes (Retry-After %s) is waited out in one page, as without votes", async (after) => {
  skipLongWaits();
  const over = Date.now() + 115_000;
  listsAsked(() => (Date.now() < over ? after : null));
  const { items } = await noltSource.connect(FAKE_NOLT_KEY, { deadline: Date.now() + 180_000 }).read.posts!(null);
  expect(items).toHaveLength(6);
});

test("rate limits on some of the list's pages don't add up: past a minute, the rest is asked for without votes", async () => {
  skipLongWaits();
  fake.pageSize = 1;
  // Each page's votes are refused once, then given.
  let refused = false;
  const asked = listsAsked((votes) => ((refused = votes && !refused), refused ? "35" : null));
  await noltSource.connect(FAKE_NOLT_KEY, { deadline: Date.now() + 180_000 }).read.posts!(null);
  expect(asked).toEqual(["votes", "votes", "votes", "plain", "plain", "plain", "plain", "plain"]);
});

test("a page of votes begun before asks for them post by post, and never for the list", async () => {
  const { read } = noltSource.connect(FAKE_NOLT_KEY, { deadline: Infinity, again: true });
  expect((await read.voters!("np2", null))?.items).toHaveLength(2);
  expect(fake.requests).toEqual(['NoltVotes {"id":"np2","cursor":null}']);
});

test("a list that shows no votes on its first page is read for them no further, nor for the comments after", async () => {
  // Its newest posts have none.
  fake.pageSize = 2;
  const asked = listsAsked(() => null);
  const { read } = noltSource.connect(FAKE_NOLT_KEY, { deadline: Infinity });
  await read.voters!("np2", null);
  await read.comments!(null);
  expect(asked).toEqual(["votes", "plain", "plain", "plain"]);
});

test("the list's wait for its turn, among other Nolt imports' requests, isn't Nolt being slow to give votes", async () => {
  skipLongWaits();
  fake.pageSize = 2;
  const others: Promise<unknown>[] = [];
  const votesToo: boolean[] = [];
  fake.onRequest = (query) => {
    if (query.startsWith("query NoltPosts")) {
      votesToo.push(query.includes("votes("));
      // Others take the next 45 turns, a second each.
      vi.stubEnv("NOLT_REQUEST_INTERVAL_MS", "1000");
      others.push(...Array.from({ length: 45 }, () => board()));
      vi.stubEnv("NOLT_REQUEST_INTERVAL_MS", "0");
    }
  };
  await noltSource.connect(FAKE_NOLT_KEY, { deadline: Infinity }).read.posts!(null);
  await Promise.all(others);
  expect(votesToo).toEqual([true, true, true]);
});

test("a post deleted in Nolt between comments pages moves nothing: the next starts where the last stopped", async () => {
  fake.pageSize = 1;
  NOLT_PAGE.commentRequests = 1;
  // Each a run's, which reads the list again.
  const readers = () => noltSource.connect(FAKE_NOLT_KEY, { deadline: Infinity }).read;
  const first = await readers().comments!(null);
  // Dark mode, done, is deleted: the next page still starts at CSV export, not one post past it.
  fake.fixtures.posts.splice(0, 1);
  expect((await readers().comments!(first.next)).items.map((comment) => comment.id)).toEqual(["nc6", "nc7"]);
});

test("a post deleted while its further comments are read keeps what was read and fails nothing", async () => {
  fake.pageSize = 1;
  fake.gone.add("np1");
  const { read } = noltSource.connect(FAKE_NOLT_KEY, { deadline: Infinity });
  // Dark mode's first chunk was its own text: nothing more of it, the rest as ever.
  expect((await read.comments!(null)).items.map((comment) => comment.id)).toEqual(["nc6", "nc7"]);
});
