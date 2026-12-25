import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

const ci = readFileSync(new URL("../workflows/ci.yml", import.meta.url), "utf8");
const pattern = (name: string) => new RegExp(ci.match(new RegExp(`^ +${name}: '(.+)'$`, "m"))![1]!);

// What a pull request changing only this file runs (the changes job in ci.yml).
test.each([
  ["apps/mobile/src/app/index.tsx", "neither"],
  ["apps/marketing/src/app/page.tsx", "neither"],
  [".claude/skills/pr-watch/pr-digest.mjs", "neither"],
  ["apps/web/src/server/posts.test.ts", "neither"],
  ["apps/web/src/server/posts.db.test.ts", "database"],
  ["e2e/inbox.spec.ts", "journeys"],
  ["e2e/inbox.test.ts", "journeys"],
  ["apps/web/src/test/helpers.ts", "both"],
  ["packages/ui/src/button.tsx", "both"],
  ["packages/db/prisma/schema.prisma", "both"],
  ["packages/testkit/src/postgres.ts", "both"],
  ["pnpm-lock.yaml", "both"],
  ["vitest.config.mts", "both"],
  [".github/workflows/ci.yml", "both"],
])("a pull request changing only %s runs: %s", (file, runs) => {
  const journeys = !pattern("NO_JOURNEYS").test(file);
  const database = !pattern("NO_DATABASE").test(file);
  expect(journeys ? (database ? "both" : "journeys") : database ? "database" : "neither").toBe(runs);
});
