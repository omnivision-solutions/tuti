/** How many sets of migrations keep their migrated database. */
const TEMPLATES_KEPT = 10;

/** The name a run's own connection goes by while it runs, and what its databases' names start with. */
export const runName = (template: string, run: string) => `${template} ${run}`;
export const runPrefix = (run: string) => `test_${run}_`;

/**
 * Which of the kept Postgres's databases to drop: test files' whose run is gone (killed before it could drop them), templates past the
 * newest ones that no run is using, and half-migrated ones (called while holding the lock they're built under, so whoever was building is gone). Every checkout on the machine shares it, so another run's are never among them.
 * `databases` newest first; `connections`, every connection's name, read after them: a run connects before it makes a database.
 */
export function unusedDatabases(databases: string[], connections: string[]) {
  const runs = connections.map((name) => name.split(" "));
  return [
    ...databases.filter((name) => name.startsWith("building_")),
    ...databases.filter((name) => name.startsWith("test_") && !runs.some(([, run]) => run && name.startsWith(runPrefix(run)))),
    ...databases
      .filter((name) => name.startsWith("tuti_"))
      .slice(TEMPLATES_KEPT)
      .filter((name) => !runs.some(([template]) => template === name)),
  ];
}
