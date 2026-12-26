import { expect, test, vi } from "vitest";

import tsup from "../tsup.config";

/** Prisma's own wait for a connection, after which a transaction fails (P2028). */
const PRISMAS_WAIT_MS = 2_000;

test("with every database connection in use, the built worker's transaction waits its turn for one rather than failing its job", async () => {
  // As the build sets it, on a client of its own: read when the client is made.
  vi.stubEnv("TUTI_TRANSACTION_WAIT_MS", (tsup as { env: Record<string, string> }).env.TUTI_TRANSACTION_WAIT_MS);
  vi.resetModules();
  const { prisma } = await import("@tuti/db");
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  // The pool's 10 connections, each held by a transaction.
  const holding = Array.from({ length: 10 }, () => new Promise<void>((held) => void prisma.$transaction(async () => (held(), released), { timeout: 60_000 })));
  await Promise.all(holding);
  const waiting = prisma.$transaction(async (tx) => tx.$queryRaw`SELECT 1 AS one`);
  setTimeout(release, PRISMAS_WAIT_MS + 500);
  await expect(waiting).resolves.toEqual([{ one: 1 }]);
  await prisma.$disconnect();
});
