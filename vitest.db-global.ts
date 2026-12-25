import { createHash, randomBytes } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { runName, runPrefix, unusedDatabases } from "@tuti/testkit/kept-databases";
import { keptPostgres, migrate } from "@tuti/testkit/postgres";
import pg from "pg";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** Superuser URL of the test Postgres, connected to its "postgres" database. */
    adminDatabaseUrl: string;
    /** The migrated database each test file copies. */
    templateDatabase: string;
    /** What this run's databases' names start with. */
    databasePrefix: string;
  }
}

/** The migrations' content: checkouts with the same ones share a template, and a changed one gets its own. */
function migrationsHash() {
  const root = fileURLToPath(new URL("./packages/db/prisma/migrations/", import.meta.url));
  const hash = createHash("sha256");
  for (const file of globSync("**/*.{sql,toml}", { cwd: root }).sort()) {
    hash.update(`${file}\0`).update(readFileSync(root + file)).update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/**
 * Finds or starts the database tests' Postgres and its template database, migrated once for each set of migrations.
 * Each test file then gets its own copy (see vitest.db-setup.ts), so files run in parallel without sharing data, and
 * so do runs. A file's database goes when the file or the run ends; a killed run's go when the next one starts.
 */
export default async function setup(project: TestProject) {
  const url = new URL(await keptPostgres());
  const template = `tuti_${migrationsHash()}`;
  const run = randomBytes(6).toString("hex");
  // Open until the run ends: its name tells other runs that this one, and its template, are in use.
  const admin = new pg.Client({ connectionString: url.href, application_name: runName(template, run) });
  await admin.connect();
  const names = async (query: string) => (await admin.query<{ name: string }>(query)).rows.map((row) => row.name);
  const databases = () => names("SELECT datname AS name FROM pg_database ORDER BY oid DESC");
  const drop = async (unused: string[]) => {
    for (const name of unused) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  };

  try {
    // One run at a time: two would both migrate the template, or drop the same database.
    await admin.query("SELECT pg_advisory_lock(1)");
    const existing = await databases();
    await drop(unusedDatabases(existing, await names("SELECT application_name AS name FROM pg_stat_activity")));
    if (!existing.includes(template)) {
      const building = `building_${template}`;
      await admin.query(`CREATE DATABASE ${building}`);
      const target = new URL(url);
      target.pathname = `/${building}`;
      migrate(target.href);
      // Edited since the name was made from them: under that name, every checkout with the earlier ones would copy the wrong schema.
      if (template !== `tuti_${migrationsHash()}`) throw new Error("The migrations changed while the test database was being made. Run the tests again.");
      // Renamed only once migrated, so a run killed halfway leaves no half-migrated template.
      await admin.query(`ALTER DATABASE ${building} RENAME TO ${template}`);
    }
    await admin.query("SELECT pg_advisory_unlock(1)");
  } catch (error) {
    // Said here, its text alone: Vitest crashes formatting a setup error's stack, and shows that crash instead.
    console.error((error as Error).message);
    await admin.end();
    throw error;
  }

  project.provide("adminDatabaseUrl", url.href);
  project.provide("templateDatabase", template);
  project.provide("databasePrefix", runPrefix(run));
  return async () => {
    await drop((await databases()).filter((name) => name.startsWith(runPrefix(run))));
    await admin.end();
  };
}
