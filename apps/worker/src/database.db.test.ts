import { randomUUID } from "node:crypto";

import { billingFile } from "@tuti/testkit";
import { afterEach, expect, test, vi } from "vitest";

import tsup from "../tsup.config";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** The pool's connections: pg's own default, whatever the machine (packages/db leaves it as it is). */
const CONNECTIONS = 10;

test.each(["a transaction", "an email's charge, which has a wait of its own"])(
  "with every database connection in use for 15 seconds, %s in the built worker waits its turn for one rather than failing its job",
  async (what) => {
    // As the build sets it, on a client of its own: read when the client is made.
    vi.stubEnv("TUTI_TRANSACTION_WAIT_MS", (tsup as { env: Record<string, string> }).env.TUTI_TRANSACTION_WAIT_MS);
    vi.stubEnv("BILLING_CONFIG", billingFile());
    vi.resetModules();
    const { prisma } = await import("@tuti/db");
    const { claimProjectEmail } = await import("@tuti/jobs");
    const { id } = await prisma.project.create({ data: { name: "Acme", slug: `e2e-${randomUUID()}` } });

    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let running = 0;
    let free = false;
    let others: Promise<unknown>[] = [];
    const holdAll = () => {
      others = Array.from({ length: CONNECTIONS }, () => prisma.$transaction(() => (running++, released), { maxWait: 60_000, timeout: 60_000 }));
    };
    const until = async (done: () => boolean) => {
      while (!done()) await new Promise((resolve) => setImmediate(resolve));
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let waiting: Promise<unknown>;
    if (what === "a transaction") {
      holdAll();
      waiting = prisma.$transaction(async () => free);
    } else {
      // Its clock is read between its own reads and its transaction: the connections are taken just then.
      waiting = claimProjectEmail(id, () => {
        if (others.length === 0) holdAll();
        return new Date();
      }).then((claim) => claim !== null && free);
    }
    const settled = Promise.allSettled([waiting]);
    // Every other holds its connection (a timer each: how long it may), and this one's wait is the timer more.
    await until(() => running === CONNECTIONS && vi.getTimerCount() > CONNECTIONS);
    await vi.advanceTimersByTimeAsync(15_000);
    free = true;
    release();
    await Promise.all(others);
    expect(await settled).toEqual([{ status: "fulfilled", value: true }]);
    vi.useRealTimers();
    await prisma.$disconnect();
  },
);
