-- Postgres refreshes a table's statistics once a tenth of it has changed. Every project on the server shares these tables,
-- so one that has just come in, or grown, isn't in them until all the projects together change that much, and where the
-- statistics list every other project (on a server with up to about a hundred) Postgres plans its pages for one row. Now
-- once 1% has changed: more refreshes, each a sample of the table.
--
-- Takes the lock a refresh itself takes (SHARE UPDATE EXCLUSIVE): reads and writes go on beside it, the previous release's
-- too. A table someone gave its own value keeps it, and so does a server set to refresh this soon or sooner.
DO $$
DECLARE
  shared regclass;
BEGIN
  IF current_setting('autovacuum_analyze_scale_factor')::float8 <= 0.01 THEN
    RETURN;
  END IF;
  FOR shared IN
    SELECT oid FROM pg_class
    WHERE relkind = 'r' AND relnamespace = quote_ident(current_schema())::regnamespace AND relname <> '_prisma_migrations'
      AND pg_has_role(relowner, 'USAGE')
      AND NOT EXISTS (SELECT 1 FROM pg_options_to_table(reloptions) WHERE option_name = 'autovacuum_analyze_scale_factor')
    ORDER BY relname
  LOOP
    EXECUTE format('ALTER TABLE %s SET (autovacuum_analyze_scale_factor = 0.01)', shared);
  END LOOP;
END $$;
