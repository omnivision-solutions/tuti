import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";

const script = fileURLToPath(new URL("./apply-dependency-update.sh", import.meta.url));
const git = (root: string, ...args: string[]) => execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "ignore"] });

// The checkout every test starts from, committed once: each git call is a process, and on a busy CI runner each
// one costs up to a second, so a test makes only the ones its change needs.
let template: string;
let directory: string;
beforeAll(() => {
  template = mkdtempSync(join(tmpdir(), "dependency-update-template-"));
  for (const initial of ["package.json", "AGENTS.md", ".github/workflows/ci.yml"]) {
    mkdirSync(dirname(join(template, initial)), { recursive: true });
    writeFileSync(join(template, initial), "before\n");
  }
  git(template, "init", "-q");
  git(template, "add", ".");
  // No maintenance after it: git runs it in the background, and its lock file coming and going in .git/objects fails a copy of the directory.
  git(template, "-c", "maintenance.auto=false", "-c", "user.name=Test", "-c", "user.email=e2e-dependencies@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "fixture");
});
afterAll(() => rmSync(template, { recursive: true, force: true }));
afterEach(() => rmSync(directory, { recursive: true, force: true }));

// The agent's checkout, changed one way, and the patch it hands to the publishing job, applied to a fresh checkout.
function patchFor(path: string, operation: "modify" | "add" | "delete" | "rename" | "symlink") {
  directory = mkdtempSync(join(tmpdir(), "dependency-update-"));
  const agent = join(directory, "agent");
  cpSync(template, agent, { recursive: true });
  const changed = join(agent, path);
  mkdirSync(dirname(changed), { recursive: true });
  if (operation === "delete") unlinkSync(changed);
  else if (operation === "rename") renameSync(changed, join(agent, "renamed.yml"));
  else if (operation === "symlink") symlinkSync("package.json", changed);
  else writeFileSync(changed, "after\n");
  git(agent, "add", "-N", ".");
  const patch = git(agent, "diff", "--binary", "HEAD");
  const root = join(directory, "repo");
  cpSync(template, root, { recursive: true });
  git(root, "update-index", "-q", "--refresh"); // the copy's files are new to its index
  const temp = join(directory, "temp");
  mkdirSync(temp);
  writeFileSync(join(temp, "update.patch"), patch);
  const result = spawnSync("bash", [script, join(temp, "update.patch")], { cwd: root, env: { ...process.env, RUNNER_TEMP: temp } });
  return { root, file: join(root, path), patch, result };
}

test.each([
  ["package.json", "modify"],
  ["apps/web/src/new file.ts", "add"],
] as const)("applies a dependency change: %s (%s)", (path, operation) => {
  const { root, file, patch, result } = patchFor(path, operation);
  expect(result.status, result.stderr.toString()).toBe(0);
  expect(readFileSync(file, "utf8")).toBe("after\n");
  expect(git(root, "diff", "--cached", "--binary")).toEqual(patch);
});

test.each([
  [".github/workflows/ci.yml", "modify"],
  [".github/workflows/ci.yml", "rename"],
  ["AGENTS.md", "delete"],
  ["apps/web/CLAUDE.md", "add"],
  [".claude/skills/pr-watch/SKILL.md", "add"],
  [".claude/settings.json", "add"],
  [".agents", "symlink"],
  [".coderabbit.yaml", "add"],
  ["greptile.json", "add"],
  ["apps/web/greptile.json", "add"],
  [".greptile/rules.md", "add"],
  ["kodus-config.yml", "add"],
  ["apps/web/kodus-config.yml", "add"],
  [".kody/rules/workflows.md", "add"],
  [".cursorrules", "add"],
  ["apps/web/.cursor/rules/deps.mdc", "add"],
  ["GEMINI.md", "add"],
  [".npmrc", "add"],
  [".env.production", "add"],
  ["apps/web/.env.example", "add"],
] as const)("refuses a patch that changes %s (%s), leaving the checkout as it was", (path, operation) => {
  const { root, result } = patchFor(path, operation);
  expect(result.status).not.toBe(0);
  expect(result.stdout.toString()).toContain("off limits");
  expect(git(root, "status", "--porcelain").toString()).toBe("");
});
