import { expect, test } from "vitest";

import { runName, runPrefix, unusedDatabases } from "./kept-databases";

test("a killed run's databases go; a running one's stay, and so does anything that isn't a test's", () => {
  const databases = [`${runPrefix("live")}a`, `${runPrefix("dead")}b`, `${runPrefix("dead")}c`, "postgres", "building_tuti_new"];
  expect(unusedDatabases(databases, ["", "psql", runName("tuti_1", "live")])).toEqual([`${runPrefix("dead")}b`, `${runPrefix("dead")}c`]);
});

test("the ten newest templates stay, and an older one a run is using", () => {
  const templates = Array.from({ length: 13 }, (_, i) => `tuti_${i}`);
  expect(unusedDatabases(templates, [runName("tuti_11", "live")])).toEqual(["tuti_10", "tuti_12"]);
});
