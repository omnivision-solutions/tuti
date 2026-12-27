import { prisma } from "@tuti/db";

import type { JobLogger } from "./index";

/** A table from this size on: with nothing larger, whatever Postgres expects of the tables, they're read in a few milliseconds. */
const LARGE_BYTES = 1_000_000;

/**
 * Has Postgres gather the statistics it lacks, once a large table lacks them. A move to a newer Postgres with pg_upgrade
 * drops them all (before version 18), and a table's come back only once 50 of its rows have changed: days on a quiet one,
 * never on some small ones. Until then searches and joins are planned blind and take seconds. Then every table that lacks
 * them, small ones too: one left unknown beside large ones that aren't is planned badly as well. When the server starts;
 * on any other start, and a new install's, it finds nothing to do.
 *
 * The smallest first, so a large one still lacks them until the end: a start cut short is finished by the next. Each
 * ANALYZE reads a sample, 30,000 pages at most however large the table, and holds up no reads or writes. SKIP_LOCKED: a
 * table another starting server (or autovacuum) is on is left to it. A role that doesn't own the tables gets a warning
 * from Postgres, not an error.
 */
export async function gatherMissingStatistics(log: JobLogger) {
  // Not an empty table, which never has any: its file is empty, or its rows are known to be gone (0; unknown is -1).
  const missing = await prisma.$queryRaw<{ table: string; bytes: number }[]>`
    SELECT c.oid::regclass::text AS "table", pg_relation_size(c.oid)::float8 AS bytes FROM pg_class c
    WHERE c.relkind = 'r' AND c.relnamespace = quote_ident(current_schema())::regnamespace
      AND pg_relation_size(c.oid) > 0 AND c.reltuples <> 0
      AND NOT EXISTS (SELECT 1 FROM pg_stats s WHERE s.schemaname = current_schema() AND s.tablename = c.relname)
    ORDER BY bytes`;
  if (!missing.some(({ bytes }) => bytes >= LARGE_BYTES)) {
    return;
  }
  log.info(`Postgres has no statistics for ${missing.length} tables (a new version, or a restore): gathering them`);
  for (const { table } of missing) {
    // The name as Postgres wrote it, quoted where it needs to be.
    await prisma.$executeRawUnsafe(`ANALYZE (SKIP_LOCKED) ${table}`);
  }
}
