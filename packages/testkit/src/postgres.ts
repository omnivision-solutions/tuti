import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { PostgreSqlContainer } from "@testcontainers/postgresql";

const dbPackage = fileURLToPath(new URL("../../db", import.meta.url));

// Nothing here outlives its container, so nothing waits on the disk: every commit and every test file's database copy
// otherwise does, and on CI's runners that wait is what pushes a test past its 5 s.
const postgres = (maxConnections: number) =>
  new PostgreSqlContainer("pgvector/pgvector:pg17").withCommand(
    ["fsync=off", "synchronous_commit=off", "full_page_writes=off", "max_wal_size=256MB", `max_connections=${maxConnections}`].reduce(
      (command, setting) => [...command, "-c", setting],
      ["postgres"],
    ),
  );

/** Applies Tuti's migrations to the database at `url`. */
export function migrate(url: string) {
  execFileSync("node_modules/.bin/prisma", ["migrate", "deploy"], {
    cwd: dbPackage,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });
}

/**
 * A throwaway Postgres (with pgvector) in Docker, with Tuti's migrations applied
 * to `database`. Returns its superuser URL for that database, and `stop`.
 */
export async function startMigratedPostgres(database: string) {
  // Connections for each of the journeys' servers: the default 100 runs out.
  const container = await postgres(500).withDatabase(database).start();
  const url = container.getConnectionUri();
  migrate(url);
  return { url, stop: () => container.stop() };
}

/**
 * This machine's own password for the kept Postgres: it stays up, and Docker publishes its port on every network the machine is on. The same for
 * every run, or no run would find the last one's container.
 */
function keptPassword() {
  const folder = join(homedir(), ".cache", "tuti");
  const file = join(folder, "test-postgres-password");
  mkdirSync(folder, { recursive: true });
  // Written whole, then linked into place: of two first runs at once, the second takes the first's.
  const mine = `${file}.${process.pid}`;
  writeFileSync(mine, randomBytes(24).toString("hex"), { mode: 0o600 });
  try {
    linkSync(mine, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    rmSync(mine);
  }
  return readFileSync(file, "utf8");
}

/**
 * The database tests' Postgres (with pgvector) in Docker, left running for the next run, which finds it by its settings: starting one
 * takes longer than most test files. Every checkout on this machine shares it. Its data is in memory, so a stopped
 * one starts again empty. Returns its superuser URL. To start over, or to clear one an earlier version of its settings left:
 * `docker rm -f $(docker ps -aq --filter label=tuti=test-postgres)`.
 */
export async function keptPostgres() {
  // Connections for a test worker per CPU, each with its pool of 10, in several runs at once.
  // ponytail: two first runs at the same moment start two; both work, and later runs settle on one.
  const container = await postgres(2000)
    .withDatabase("postgres")
    .withPassword(keptPassword())
    .withTmpFs({ "/var/lib/postgresql/data": "rw" })
    .withSharedMemorySize(256 * 1024 * 1024)
    .withLabels({ tuti: "test-postgres" })
    // Checked for as long as it stays up; the default is four times a second.
    .withHealthCheck({ test: ["CMD-SHELL", "pg_isready --host localhost --username test --dbname postgres"], interval: 2_000, timeout: 5_000, retries: 60 })
    .withReuse()
    .start();
  return container.getConnectionUri();
}
