import { readdirSync } from "node:fs";

import { defineConfig } from "tsup";

/** The newest database migration, which the built worker waits for (see src/migrations.ts). */
const latestMigration = readdirSync(new URL("../../packages/db/prisma/migrations", import.meta.url))
  .filter((name) => /^\d/.test(name))
  .sort()
  .at(-1)!;

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  clean: true,
  // Bundle workspace packages (they ship TypeScript source); keep npm deps external.
  noExternal: [/^@tuti\//],
  env: {
    TUTI_SCHEMA_MIGRATION: latestMigration,
    // Read by @tuti/db: a busy worker's jobs (WORKER_SLOTS) share 10 database connections, so a transaction waits its turn
    // for one, half of the 60 seconds most jobs have, rather than failing its job after Prisma's 2.
    TUTI_TRANSACTION_WAIT_MS: "30000",
  },
});
