import { prisma } from "@tuti/db";
import { expect, test, vi } from "vitest";

import { gatherMissingStatistics } from "./index";

const columns = async (table: string) => (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stats WHERE tablename = ${table}`)[0]!.n;

test("a large table without statistics, as pg_upgrade leaves it, has them after a start; the next start gathers nothing", async () => {
  // Left to this, not to autovacuum, which would come by within the minute.
  await prisma.$executeRaw`ALTER TABLE "user" SET (autovacuum_enabled = off)`;
  await prisma.$executeRaw`
    INSERT INTO "user" (id, name, email, "updatedAt")
    SELECT 'u' || i, repeat('A long name ', 20), 'e2e-' || i || '@example.com', now() FROM generate_series(1, 5000) i`;
  expect(await columns("user")).toBe(0);
  const log = { info: vi.fn(), warn: vi.fn() };

  await gatherMissingStatistics(log);
  expect(await columns("user")).toBeGreaterThan(0);
  expect(log.info).toHaveBeenCalledTimes(1);

  await gatherMissingStatistics(log);
  expect(log.info).toHaveBeenCalledTimes(1);
});
