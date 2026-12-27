import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { billingFile, configFile } from "@tuti/testkit";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { emailsTogether } from "./emails-together";

/** Which of the lists' emails go beside each other, and which wait; the lists themselves: apps/web/src/server/emails-together.db.test.ts. */

const ses = await startSesFake();
afterAll(() => ses.close());
// The clock and its timers stand still but for what a test moves them by, so what hasn't begun once nothing is left to run won't.
beforeAll(() => void vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] }));
afterAll(() => void vi.useRealTimers());
/** Moves the clock, and lets everything that can run then run. */
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Waits for what a database read holds up, the clock standing still: moved while one's on its way, its driver would give up on it. */
async function until(done: () => boolean) {
  while (!done()) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}
/** A list of nobody: it only has the queue read whether a changelog's emails are going out, which it then knows for a second. */
const readAnnouncing = () => emailsTogether([0], async () => {});

beforeEach(async () => {
  // A mail server quick enough that its rate doesn't hold these up.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 1000 } } }));
  // What the test before left behind (a refusal's minute, say) is over.
  await later(5 * 60_000);
  await readAnnouncing();
});
/** The test's lists, and what ends their emails that are on their way. */
const lists: Promise<unknown>[] = [];
const ends = new Map<string, (error?: Error) => void>();
afterEach(async () => {
  // After a failed test, what it left on its way would keep the next ones waiting.
  let left = true;
  void Promise.all(lists.splice(0)).then(() => (left = false));
  await until(() => (ends.forEach((end) => end()), !left));
  ends.clear();
  vi.unstubAllEnvs();
});

/** Emails that end when told to: `asked` has each time one was, in order; `end` ends its latest, with an error if given one. */
function mail() {
  const asked: string[] = [];
  const email = (name: string) => () =>
    new Promise<void>((resolve, reject) => {
      asked.push(name);
      ends.set(name, (error) => (error ? reject(error) : resolve()));
    });
  return {
    asked,
    /** A list of them, and how it ended. */
    list: (...names: string[]) => {
      const done = emailsTogether(names, async (name, send) => void send((gently) => gently(email(name))));
      const ended = done.then(
        () => "sent",
        (error: Error) => error.message,
      );
      lists.push(ended);
      return ended;
    },
    end: async (name: string, error?: Error) => {
      ends.get(name)!(error);
      await later(0);
    },
  };
}

const refusal = (command: string, responseCode?: number) => Object.assign(new Error("refused"), { command, responseCode });
const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

test("eight go at once, whichever lists they're of, and one ending lets the next begin, lists taking turns; a list with none going begins at once", async () => {
  const { asked, list, end } = mail();
  const voters = list(...numbers(1, 12));
  await later(0);
  expect(asked).toEqual(numbers(1, 8));
  // A customer's replies: the first isn't held, and the next is behind the one voter whose turn is next, not behind the rest.
  const replies = list("a", "b");
  await later(0);
  expect(asked.slice(8)).toEqual(["a"]);
  for (const name of numbers(1, 4)) {
    await end(name);
  }
  expect(asked.slice(8)).toEqual(["a", "9", "b", "10"]);
  for (const name of [...numbers(5, 10), "a", "b"]) {
    await end(name);
  }
  await end("11");
  await end("12");
  expect(await Promise.all([voters, replies])).toEqual(["sent", "sent"]);
});

test("beside others they begin at the server's rate, less the share left for other mail; one after another as quickly as they end", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 3 } } }));
  // Past the second of the turn before each test.
  await later(1000);
  const { asked, list, end } = mail();
  const done = list(...numbers(1, 6));
  await later(0);
  expect(asked).toEqual(["1", "2"]);
  await later(999);
  expect(asked).toEqual(["1", "2"]);
  await later(1);
  await until(() => asked.length >= 4);
  await later(0);
  expect(asked).toEqual(["1", "2", "3", "4"]);
  // Another list's first, and this one's next once it has none left going, needn't wait for the second to pass.
  const other = list("a");
  await later(0);
  expect(asked.slice(4)).toEqual(["a"]);
  for (const name of numbers(1, 6)) {
    await end(name);
  }
  await end("a");
  expect(await Promise.all([done, other])).toEqual(["sent", "sent"]);
});

test("while a changelog's emails go out, which have the server's rate, each list has one going, as it always had; then more again", async () => {
  const project = await prisma.project.create({ data: { slug: `together-${randomUUID()}`, name: "Together" } });
  const { id: entryId } = await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "News" } });
  const { id: subscriberId } = await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: `e2e-${randomUUID()}@example.com` } });
  // Ahead of the real clock, which the queue reads it by.
  await prisma.changelogEmail.create({ data: { entryId, subscriberId, slotAt: new Date(Date.now() + 60_000) } });
  await later(2000);
  await readAnnouncing();
  const { asked, list, end } = mail();
  const done = [list("1", "2", "3", "4"), list("a", "b")];
  await later(0);
  expect(asked).toEqual(["1", "a"]);
  await end("1");
  expect(asked).toEqual(["1", "a", "2"]);
  await prisma.changelogEmail.deleteMany({ where: { entryId } });
  await later(10_000);
  await until(() => asked.length === 6);
  expect(asked.slice(3).sort()).toEqual(["3", "4", "b"]);
  for (const name of ["a", "b", "2", "3", "4"]) {
    await end(name);
  }
  expect(await Promise.all(done)).toEqual(["sent", "sent"]);
});

test.each([
  ["through a provider's API", () => ses.env],
  ["where plans are sold, as a failed one's place in the month goes to the next", () => ({ BILLING_CONFIG: billingFile() })],
])("%s, a list goes one after another, and none is asked again", async (_, env) => {
  Object.entries(env()).forEach(([name, value]) => vi.stubEnv(name, value));
  const { asked, list, end } = mail();
  const done = list("1", "2");
  await later(0);
  expect(asked).toEqual(["1"]);
  await end("1", refusal("CONN", 421));
  expect(await done).toBe("refused");
  expect(asked).toEqual(["1"]);
});

test("one refused for now is asked again with nothing beside it, whichever list the others are of, and once; they go one at a time for a minute", async () => {
  const { asked, list, end } = mail();
  const post = list("1", "refused", "3");
  await later(0);
  await end("refused", refusal("CONN", 421));
  // Another list, with none of its own going: it waits like the rest.
  const other = list("a", "b");
  await later(0);
  await end("1");
  expect(asked).toEqual(["1", "refused", "3"]);
  await end("3");
  expect(asked).toEqual(["1", "refused", "3", "refused"]);
  // Refused by itself too: it fails, and only it.
  await end("refused", refusal("CONN", 421));
  expect(asked.slice(4)).toEqual(["a"]);
  await end("a");
  // Nothing was beside this one: its refusal isn't for that.
  await end("b", refusal("CONN", 421));
  expect(asked.slice(4)).toEqual(["a", "b"]);
  expect(await Promise.all([post, other])).toEqual(["refused", "refused"]);

  const after = list("4", "5");
  await later(0);
  expect(asked.slice(6)).toEqual(["4"]);
  await later(60_000);
  expect(asked.slice(6)).toEqual(["4", "5"]);
  await end("4");
  await end("5");
  expect(await after).toBe("sent");
});

test.each([
  ["for its address", refusal("RCPT TO", 451)],
  ["as its mailbox isn't there", refusal("DATA", 450)],
  ["for good", refusal("DATA", 554)],
  ["by a server going down", refusal("DATA", 421)],
  ["without an answer, so its fate isn't known", refusal("CONN")],
])("one refused %s isn't asked again, and the others go on", async (_, error) => {
  const { asked, list, end } = mail();
  const done = list("1", "refused", "3");
  await later(0);
  await end("refused", error);
  await end("1");
  await end("3");
  expect(await done).toBe("refused");
  expect(asked).toEqual(["1", "refused", "3"]);
});

test("one whose turn comes more than a minute after it began isn't asked again: another run may have it by then", async () => {
  const { asked, list, end } = mail();
  const done = list("stuck", "refused");
  await later(0);
  await end("refused", refusal("CONN", 421));
  await later(60_000);
  await end("stuck");
  expect(await done).toBe("refused");
  expect(asked).toEqual(["stuck", "refused"]);
});

test("a list that breaks takes on nobody else, ends only once those on their way have, and gives its turn back", async () => {
  const { asked, list, end } = mail();
  let go = () => {};
  const held = new Promise<void>((resolve) => (go = resolve));
  const ended: number[] = [];
  const broken = emailsTogether([1, 2, 3, 4], async (n, send) => {
    if (n === 3) {
      throw new Error("the post changed");
    }
    void send(() => held.then(() => void ended.push(n)));
  }).catch((error: Error) => [error.message, ...ended]);
  await later(0);
  go();
  expect(await broken).toEqual(["the post changed", 1, 2]);
  const others = list(...numbers(1, 8));
  await later(0);
  expect(asked).toHaveLength(8);
  for (const name of numbers(1, 8)) {
    await end(name);
  }
  expect(await others).toBe("sent");
});
