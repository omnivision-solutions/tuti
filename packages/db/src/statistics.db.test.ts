import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

import { prisma } from "./index";

/**
 * How soon Postgres refreshes each table's statistics: once 1% of it changed, not Postgres's own 10%, which leaves a new or
 * growing project beside a bigger one out of them for long, its pages planned for one row (many times slower).
 */

const factors = async () =>
  Object.fromEntries(
    (
      await prisma.$queryRaw<{ table: string; factor: string | null }[]>`
        SELECT relname::text AS "table", (SELECT option_value FROM pg_options_to_table(reloptions) WHERE option_name = 'autovacuum_analyze_scale_factor') AS factor
        FROM pg_class WHERE relkind = 'r' AND relnamespace = quote_ident(current_schema())::regnamespace AND relname <> '_prisma_migrations'`
    ).map((row) => [row.table, row.factor]),
  );

test("every table's statistics are refreshed once 1% of it changed: a migration that adds a table sets it there too", async () => {
  const all = await factors();
  expect(all.vote).toBe("0.01");
  // Listed here? Add to the migration that creates it: ALTER TABLE "<table>" SET (autovacuum_analyze_scale_factor = 0.01);
  expect(Object.keys(all).filter((table) => all[table] !== "0.01")).toEqual([]);
});

test("the migration that set it leaves a table with a value of its own alone", async () => {
  const sql = readFileSync(new URL("../prisma/migrations/20261227090000_statistics_after_one_percent/migration.sql", import.meta.url), "utf8");
  await prisma.$executeRaw`ALTER TABLE vote SET (autovacuum_analyze_scale_factor = 0.05)`;
  await prisma.$executeRaw`ALTER TABLE post RESET (autovacuum_analyze_scale_factor)`;

  await prisma.$executeRawUnsafe(sql);

  expect(await factors()).toMatchObject({ vote: "0.05", post: "0.01" });
  await prisma.$executeRaw`ALTER TABLE vote SET (autovacuum_analyze_scale_factor = 0.01)`;
});
