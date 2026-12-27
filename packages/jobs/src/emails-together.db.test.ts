import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { billingFile, configFile } from "@tuti/testkit";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { emailsTogether } from "./emails-together";

/** When a list's emails go beside each other, and when one after another; the lists themselves: apps/web/src/server/emails-together.db.test.ts. */

const ses = await startSesFake();
afterAll(() => ses.close());
// Its clock stands still but for what a test moves it by, and each test is minutes after the one before (it remembers seconds).
beforeAll(() => void vi.useFakeTimers({ toFake: ["performance"] }));
afterAll(() => void vi.useRealTimers());
const later = (ms: number) => vi.advanceTimersByTime(ms);
beforeEach(() => {
  later(5 * 60_000);
  // A mail server quick enough that its rate doesn't hold these up.
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 1000 } } }));
});
/** Waits for it on the real clock (vi.waitUntil moves the other one). */
async function until(done: () => boolean) {
  while (!done()) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
afterEach(() => void vi.unstubAllEnvs());

/** Emails that count how many go at once: each held until `until` do, or for a moment, long enough for others to start. */
function counted(until?: number) {
  let now = 0;
  let peak = 0;
  let go = () => {};
  const full = new Promise<void>((resolve) => (go = resolve));
  const email = async () => {
    peak = Math.max(peak, ++now);
    if (now === until) go();
    await (until ? full : new Promise((resolve) => setTimeout(resolve, 300)));
    now--;
  };
  return { email, peak: () => peak, going: () => now };
}

/** Sends a list of `count` of them, counted from when they're begun (what's read before one is sent included): the most there were at once. */
async function most(count: number, until?: number) {
  const { email, peak } = counted(until);
  await emailsTogether(Array.from({ length: count }), async (_, send) => {
    void send(async (gently) => {
      await email();
      await gently(async () => {});
    });
  });
  return peak();
}

const refusal = (command: string, responseCode?: number) => Object.assign(new Error("refused"), { command, responseCode });

test("while a changelog's emails go out, which have the server's rate, a list's go one after another; then eight at once", async () => {
  const project = await prisma.project.create({ data: { slug: `together-${randomUUID()}`, name: "Together" } });
  const { id: entryId } = await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "News" } });
  const { id: subscriberId } = await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: `e2e-${randomUUID()}@example.com` } });
  await prisma.changelogEmail.create({ data: { entryId, subscriberId, slotAt: new Date() } });
  expect(await most(3)).toBe(1);
  await prisma.changelogEmail.deleteMany({ where: { entryId } });
  later(2000);
  expect(await most(20, 8)).toBe(8);
});

test.each([
  ["through a provider's API", () => ses.env],
  ["where plans are sold, as a failed one's place in the month goes to the next", () => ({ BILLING_CONFIG: billingFile() })],
])("%s, one after another", async (_, env) => {
  Object.entries(env()).forEach(([name, value]) => vi.stubEnv(name, value));
  expect(await most(3)).toBe(1);
});

test("beside others they begin at the server's rate", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { smtp: { perSecond: 2 } } }));
  const { email, going } = counted(4);
  const list = emailsTogether([1, 2, 3, 4], async (_, send) => void send(email));
  await until(() => going() === 2);
  // Long enough for a third to begin, were it let.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(going()).toBe(2);
  later(1001);
  await list;
});

test("a list that breaks takes on nobody else, and ends only once those on their way have", async () => {
  const ended: number[] = [];
  let broke = () => {};
  const broken = new Promise<void>((resolve) => (broke = resolve));
  const list = emailsTogether([1, 2, 3, 4], async (n, send) => {
    if (n === 3) {
      broke();
      throw new Error("the post changed");
    }
    void send(async () => {
      await broken;
      ended.push(n);
    });
  });
  await expect(list).rejects.toThrow("the post changed");
  expect(ended).toEqual([1, 2]);
});

test("one refused for now beside others is asked again after them, once; one refused for its address or by a server going down, or whose fate isn't known, isn't", async () => {
  const errors: Record<string, Error> = {
    full: refusal("CONN", 421),
    address: refusal("RCPT TO", 451),
    mailbox: refusal("DATA", 450),
    down: refusal("DATA", 421),
    unknown: refusal("CONN"),
    never: refusal("DATA", 432),
  };
  const log: string[] = [];
  let begun = () => {};
  const all = new Promise<void>((resolve) => (begun = resolve));
  const failed: string[] = [];
  await emailsTogether(["slow", ...Object.keys(errors)], async (name, send) => {
    void send(async (gently) => {
      await gently(async () => {
        log.push(name);
        if (log.length === 7) begun();
        await all;
        if (name === "slow") {
          // Till the others were refused.
          await until(() => failed.length === 4);
          log.push("slow ended");
        } else if (name !== "full" || log.length === 7) {
          throw errors[name]!;
        }
      }).catch(() => void failed.push(name));
    });
  });
  expect(log).toEqual(["slow", "full", "address", "mailbox", "down", "unknown", "never", "slow ended", "full", "never"]);
  expect(failed).toEqual(["address", "mailbox", "down", "unknown", "never"]);
});

test("after a refusal the list has no more than half as many going at once", async () => {
  const first = counted(8);
  const rest = counted();
  await emailsTogether(Array.from({ length: 20 }, (_, i) => i), async (i, send) => {
    let asked = false;
    void send((gently) =>
      gently(async () => {
        if (i >= 8) {
          return rest.email();
        }
        if (asked) {
          return;
        }
        asked = true;
        await first.email();
        if (i === 7) {
          throw refusal("CONN", 421);
        }
      }),
    );
  });
  expect(first.peak()).toBe(8);
  expect(rest.peak()).toBeLessThanOrEqual(4);
});

test("one refused more than a minute after it started isn't asked again: another run may have it by the time it went", async () => {
  let asked = 0;
  const list = emailsTogether([1, 2], async (n, send) => {
    void send((gently) =>
      gently(async () => {
        asked++;
        await until(() => asked === 2);
        if (n === 2) {
          later(61_000);
          throw refusal("CONN", 421);
        }
      }),
    );
  });
  await expect(list).rejects.toThrow("refused");
  expect(asked).toBe(2);
});
