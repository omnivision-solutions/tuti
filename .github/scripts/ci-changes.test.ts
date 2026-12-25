import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, test } from "vitest";

const ci = readFileSync(new URL("../workflows/ci.yml", import.meta.url), "utf8");
// The changes job's script, as its step runs it.
const script = ci.match(/- id: diff\n[\s\S]*?\n {8}run: \|\n((?: {10}.*\n)+)/)![1]!.replace(/^ {10}/gm, "");

let bin = "";
beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), "ci-changes-"));
  // GitHub's answers, from the environment, through the script's own --jq; "error" fails the call.
  writeFileSync(join(bin, "gh"), `#!/bin/bash\ncase "$2" in *artifacts*) data=$ARTIFACTS;; */pulls) data=$PULLS;; *) data=$RUN;; esac\n[ "$data" = error ] && exit 1\njq -r "$4" <<< "$data"\n`);
  chmodSync(join(bin, "gh"), 0o755);
});
afterAll(() => rmSync(bin, { recursive: true, force: true }));

const artifact = (more = {}, run = {}) => ({ artifacts: [{ expired: false, workflow_run: { id: 7, head_repository_id: 1, repository_id: 1, ...run }, ...more }] });
const green = { id: 7, path: ".github/workflows/ci.yml", event: "pull_request", conclusion: "success", head_sha: "head" };
const merged = [{ merge_commit_sha: "merge", head: { sha: "head" } }];

test.each<[string, "skips" | "runs", object | "error", object | "error", object | "error"]>([
  ["the merged pull request's green run tested these files", "skips", artifact(), green, merged],
  ["no run tested them", "runs", { artifacts: [] }, green, merged],
  ["the artifact expired", "runs", artifact({ expired: true }), green, merged],
  ["a fork's run left it", "runs", artifact({}, { head_repository_id: 2 }), green, merged],
  ["another workflow left it", "runs", artifact(), { ...green, path: ".github/workflows/other.yml" }, merged],
  ["a push's run left it", "runs", artifact(), { ...green, event: "push" }, merged],
  ["its run failed", "runs", artifact(), { ...green, conclusion: "failure" }, merged],
  ["its run is still going", "runs", artifact(), { ...green, conclusion: null }, merged],
  ["another pull request's run left it", "runs", artifact(), { ...green, head_sha: "other" }, merged],
  ["the push merged no pull request", "runs", artifact(), green, []],
  ["GitHub doesn't list artifacts", "runs", "error", green, merged],
  ["GitHub doesn't give the run", "runs", artifact(), "error", merged],
  ["GitHub doesn't give the pull request", "runs", artifact(), green, "error"],
])("when %s, main %s the checks", (_, does, artifacts, run, pulls) => {
  const output = join(bin, "output");
  writeFileSync(output, "");
  const json = (answer: object | "error") => (answer === "error" ? answer : JSON.stringify(answer));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, EVENT: "push", REPO: "o/r", GITHUB_SHA: "merge", GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: "/dev/null", ARTIFACTS: json(artifacts), RUN: json(run), PULLS: json(pulls) };
  const { status, stderr } = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], { env, encoding: "utf8" });
  expect({ status, stderr: status ? stderr : "" }).toEqual({ status: 0, stderr: "" });
  const written = readFileSync(output, "utf8");
  for (const suite of ["code", "journeys", "database"]) expect(written).toContain(`${suite}=${does === "runs"}\n`);
  // The images build on every push.
  expect(written).toContain("docker=true\n");
});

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
