import { afterEach, expect, test, vi } from "vitest";

import { prisma } from "./index";

afterEach(() => {
  vi.useRealTimers();
});

test("a connection is still there after a quiet minute, the time between jobs", async () => {
  const backend = async () => (await prisma.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
  // The test setup opened a connection on the real clock. The next query starts a new pool, with only its own.
  await prisma.$disconnect();
  // Only what the pool closes idle connections with: the queries themselves wait on the socket, not on a timer.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const first = await backend();
  // Without the pool's timer on the fake clock, moving it would prove nothing.
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(60_000);
  expect(await backend()).toBe(first);
});
