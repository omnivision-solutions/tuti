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
  // GitHub's answers, from the environment, through the script's own --jq, each only to its own request; "error" fails the call.
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/bash
case "$2" in
  "repos/o/r/actions/artifacts?name=tested-tree-checked-out") data=$ARTIFACTS;;
  repos/o/r/commits/merge/pulls) data=$PULLS;;
  repos/o/r/actions/runs/7) data=$RUN;;
  *) exit 1;;
esac
[ "$data" = error ] && exit 1
jq -r "$4" <<< "$data"
`,
  );
  writeFileSync(join(bin, "git"), `#!/bin/bash\n[ "$*" = 'rev-parse HEAD^{tree}' ] && echo checked-out\n`);
  for (const command of ["gh", "git"]) chmodSync(join(bin, command), 0o755);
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
  expect(written).toContain(`code=${does === "runs"}\n`);
  // The images build on every push.
  expect(written).toContain("docker=true\n");
});

test("a pull request's run records the tree it checked out, under the name main looks for, once every check main skips has passed", () => {
  const job = (name: string) => ci.match(new RegExp(`\\n {2}${name}:\\n[\\s\\S]*?(?=\\n\\n)`))![0];
  const tested = job("tested");
  expect(tested).toContain("git rev-parse 'HEAD^{tree}' > tree.txt");
  expect(tested).toContain('echo "tree=$(cat tree.txt)" >> "$GITHUB_OUTPUT"');
  expect(tested).toContain("name: tested-tree-${{ steps.tree.outputs.tree }}\n");
  // main skips each job that asks for `code`: this one waits for them all, the shards through their summary jobs.
  const skips = [...ci.matchAll(/\n {2}([\w-]+):\n(?:(?!\n {2}[\w-]+:\n)[\s\S])*?\n {4}if: \$\{\{ needs\.changes\.outputs\.code == 'true' \}\}\n/g)].map(([, name]) => name!.replace(/-shard$/, ""));
  expect(skips).toEqual(["lint", "typecheck", "test-db", "e2e", "build"]);
  const needs = tested.match(/needs: \[(.+)\]/)![1]!.split(", ");
  for (const skipped of skips) expect(needs).toContain(skipped);
});
