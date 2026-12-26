import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, inject } from "vitest";

// Runs before each database test file: a fresh copy of the migrated template.
const url = new URL(inject("adminDatabaseUrl"));
const name = `${inject("databasePrefix")}${randomUUID().replaceAll("-", "")}`;
const admin = new pg.Client({ connectionString: url.href });
await admin.connect();
await admin.query(`CREATE DATABASE ${name} TEMPLATE ${inject("templateDatabase")}`);
await admin.end();
url.pathname = `/${name}`;

process.env.DATABASE_URL = url.href;
process.env.JOBS_DRIVER = "inline";
process.env.APP_URL = "http://tuti.localhost:3100";
// Sign-in suggestions read only a fake app on this machine, never a real one (sign-in-hosts.ts).
process.env.SCREENSHOTS_ALLOW_LOCALHOST = "true";
process.env.PORTAL_URL_TEMPLATE = "http://{project}.localhost:3100";
process.env.BETTER_AUTH_SECRET = "test-secret-at-least-32-characters-long";

// The databases are in memory, so each goes with its file rather than when the run ends. One still in use (by a client the file left
// open) is left for the run's end (vitest.db-global.ts): cutting its connection could fail the file. Runs after every other afterAll, Prisma's
// disconnect (apps/web/src/test/setup.ts) among them: Vitest runs them last to first.
afterAll(async () => {
  const admin = new pg.Client({ connectionString: inject("adminDatabaseUrl") });
  await admin.connect();
  // Asked first: Postgres would wait 5 seconds for the last connection to close before refusing.
  const { rowCount } = await admin.query("SELECT FROM pg_stat_activity WHERE datname = $1", [name]);
  if (!rowCount) await admin.query(`DROP DATABASE ${name}`).catch(() => {});
  await admin.end();
});
