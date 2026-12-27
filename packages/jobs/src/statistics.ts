import { prisma } from "@tuti/db";

import type { JobLogger } from "./index";

/** A table from this size on: a smaller one is read whole in a few milliseconds, whatever Postgres expects of it. */
const LARGE_BYTES = 1_000_000;

/**
 * Has Postgres gather the statistics it lacks on large tables, the largest first. A move to a newer Postgres with
 * pg_upgrade drops them all (before version 18), and a table's come back only once 50 of its rows have changed, days on a
 * quiet one; until then searches and joins are planned blind and take seconds. When the server starts; on any other start
 * it finds nothing to do. Each ANALYZE reads a sample, 30,000 pages at most however large the table, and holds up no reads
 * or writes. SKIP_LOCKED: a table another starting server (or autovacuum) is on is left to it. A role that doesn't own
 * the tables gets a warning from Postgres, not an error.
 */
export async function gatherMissingStatistics(log: JobLogger) {
  const missing = await prisma.$queryRaw<{ table: string }[]>`
    SELECT c.oid::regclass::text AS "table" FROM pg_class c
    WHERE c.relkind = 'r' AND c.relnamespace = quote_ident(current_schema())::regnamespace AND pg_relation_size(c.oid) >= ${LARGE_BYTES}
      AND c.reltuples <> 0 -- known to be empty (its rows deleted, its file still large): it never has any. Unknown is -1.
      AND NOT EXISTS (SELECT 1 FROM pg_stats s WHERE s.schemaname = current_schema() AND s.tablename = c.relname)
    ORDER BY pg_relation_size(c.oid) DESC`;
  if (missing.length === 0) {
    return;
  }
  log.info(`Postgres has no statistics for ${missing.length} large tables (a new version, or a restore): gathering them`);
  for (const { table } of missing) {
    // The name as Postgres wrote it, quoted where it needs to be.
    await prisma.$executeRawUnsafe(`ANALYZE (SKIP_LOCKED) ${table}`);
  }
}
