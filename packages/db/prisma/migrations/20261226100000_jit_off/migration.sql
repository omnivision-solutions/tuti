-- Postgres compiles (JIT) each statement it guesses to be expensive, which on a large project takes longer than running it.
-- Off for the app's role in this database alone, from its next connection on. A server, database or role that already sets
-- jit keeps its value, and a role that may not change its own settings (one that switches to another as it connects) goes
-- on without. To undo: ALTER ROLE <role> IN DATABASE <database> RESET jit;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_settings WHERE name = 'jit' AND source = 'default') THEN
    EXECUTE format('ALTER ROLE %I IN DATABASE %I SET jit = off', session_user, current_database());
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'jit stays on: %', SQLERRM;
END
$$;
