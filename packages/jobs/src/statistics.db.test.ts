import { prisma } from "@tuti/db";
import { expect, test, vi } from "vitest";

import { gatherMissingStatistics } from "./index";

const columns = async (table: string) => (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stats WHERE tablename = ${table}`)[0]!.n;

test("once a large table lacks statistics, as pg_upgrade leaves it, a start gathers every table's; the next start, and a new install's, gathers nothing", async () => {
  const log = { info: vi.fn(), warn: vi.fn() };
  // A new install, a few rows here and there. Left to this, not to autovacuum, which would come by within the minute.
  await prisma.$executeRaw`ALTER TABLE email_tenant SET (autovacuum_enabled = off)`;
  await prisma.$executeRaw`INSERT INTO email_tenant (provider, name) VALUES ('ses', 'a'), ('ses', 'b')`;
  await gatherMissingStatistics(log);
  expect(await columns("email_tenant")).toBe(0);
  expect(log.info).not.toHaveBeenCalled();

  await prisma.$executeRaw`ALTER TABLE "user" SET (autovacuum_enabled = off)`;
  await prisma.$executeRaw`
    INSERT INTO "user" (id, name, email, "updatedAt")
    SELECT 'u' || i, repeat('A long name ', 20), 'e2e-' || i || '@example.com', now() FROM generate_series(1, 5000) i`;
  // Emptied, its file still large: it never has statistics, and isn't gathered again at each start for that.
  await prisma.$executeRaw`ALTER TABLE verification SET (autovacuum_enabled = off)`;
  await prisma.$executeRaw`
    INSERT INTO verification (id, identifier, value, "expiresAt", "updatedAt")
    SELECT 'v' || i, 'v' || i, repeat('A long value ', 20), now(), now() FROM generate_series(1, 5000) i`;
  await prisma.$executeRaw`DELETE FROM verification`;
  expect(await columns("user")).toBe(0);

  await gatherMissingStatistics(log);
  expect(await columns("user")).toBeGreaterThan(0);
  // Small, but joined to the large ones: unknown beside them, it's what Postgres would plan badly.
  expect(await columns("email_tenant")).toBeGreaterThan(0);
  expect(log.info).toHaveBeenCalledTimes(1);

  await gatherMissingStatistics(log);
  expect(log.info).toHaveBeenCalledTimes(1);
});
