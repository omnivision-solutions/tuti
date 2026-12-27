import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";

// The test's database is a copy, and Postgres doesn't copy a database's settings: the migration runs again here.
const migration = readFileSync(new URL("../prisma/migrations/20261226100000_jit_off/migration.sql", import.meta.url), "utf8");
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
// Roles belong to the whole server, which other runs share.
const run = randomUUID();
const role = (name: string) => `e2e "${name}" ${run}`;
// The server's port may be open to the network (keptPostgres).
const password = randomUUID();
const names = ["app", "other", "limited", "chosen"];

beforeAll(async () => {
  await admin.connect();
  for (const name of names) await admin.query(`CREATE ROLE ${pg.escapeIdentifier(role(name))} LOGIN PASSWORD '${password}'`);
});
afterAll(async () => {
  for (const name of names) await admin.query(`DROP ROLE IF EXISTS ${pg.escapeIdentifier(role(name))}`);
  await admin.end();
});

/** What a new connection of the role answers to the last of the statements. */
async function connect(name: string, ...statements: string[]) {
  const url = new URL(process.env.DATABASE_URL!);
  const client = new pg.Client({ host: url.hostname, port: Number(url.port), database: url.pathname.slice(1), user: role(name), password });
  await client.connect();
  try {
    let result: pg.QueryResult | undefined;
    for (const statement of statements) result = await client.query(statement);
    return result!.rows[0];
  } finally {
    await client.end();
  }
}

test("the migration turns jit off for the app's own connections, needing no rights over the database", async () => {
  await connect("app", migration);
  expect(await connect("app", "SHOW jit")).toEqual({ jit: "off" });
  expect(await connect("other", "SHOW jit")).toEqual({ jit: "on" });
});

test("a role that may not change its settings, or a jit set on purpose, doesn't stop the migration and stays as it was", async () => {
  await admin.query(`GRANT ${pg.escapeIdentifier(role("other"))} TO ${pg.escapeIdentifier(role("limited"))}`);
  await connect("limited", `SET ROLE ${pg.escapeIdentifier(role("other"))}`, migration);
  expect(await connect("limited", "SHOW jit")).toEqual({ jit: "on" });

  await admin.query(`ALTER ROLE ${pg.escapeIdentifier(role("chosen"))} SET jit = on`);
  await connect("chosen", migration);
  expect(await connect("chosen", "SHOW jit")).toEqual({ jit: "on" });
});
