import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";

const script = fileURLToPath(new URL("../../scripts/image-evidence.sh", import.meta.url));
const revision = "a".repeat(40);
const imageId = "sha256:" + "b".repeat(64);
const types = ["apk", "npm", "golang"];
const directories: string[] = [];
afterEach(() => directories.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// Only Docker is external. Feed the real script Syft's package references and Grype's exit status.
const docker = `#!/bin/sh
case "$*" in
  "image inspect "*".Id"*) echo "$IMAGE_ID" ;;
  "image inspect "*) echo "$LABEL" ;;
  "image save "*) echo archive ;;
  "run "*anchore/syft:*) echo "$INVENTORY" ;;
  "run "*anchore/grype:*) exit "$SCAN_STATUS" ;;
  *) exit 99 ;;
esac
`;

function run({ label = revision, packages = types, scan }: { label?: string; packages?: string[]; scan?: number } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "image evidence-"));
  directories.push(cwd);
  writeFileSync(join(cwd, "docker"), docker, { mode: 0o755 });
  const inventory = JSON.stringify({
    packages: packages.map((type) => ({ externalRefs: [{ referenceType: "purl", referenceLocator: `pkg:${type}/example@1` }] })),
  });
  const args = [script, "app:latest", revision, "record"];
  if (scan !== undefined) args.push("--scan");
  const result = spawnSync("bash", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: cwd + ":" + process.env.PATH, IMAGE_ID: imageId, LABEL: label, INVENTORY: inventory, SCAN_STATUS: String(scan ?? 99) },
  });
  const out = join(cwd, "record");
  const record = join(out, "image.json");
  return { ...result, out, record, inventory };
}

test.each(["", "b".repeat(40), revision + "-dirty"])("rejects revision '%s' before creating a record directory", (label) => {
  const result = run({ label });
  expect(result.status, result.stderr).toBe(1);
  expect(existsSync(result.out)).toBe(false);
});

test.each(types)("rejects an inventory missing the exact %s package type", (missing) => {
  const result = run({ packages: types.map((type) => (type === missing ? type + "-other" : type)) });
  expect(result.status, result.stderr).toBe(1);
  expect(existsSync(result.record)).toBe(false);
});

test("an unscanned image records its identity and inventory checksum without claiming a pass", () => {
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(readFileSync(result.record, "utf8"))).toMatchObject({
    imageId,
    revision,
    sbom: { sha256: createHash("sha256").update(result.inventory + "\n").digest("hex") },
    scan: { result: "not-run" },
  });
});

test.each([[0, "passed"], [2, "failed"]] as const)("records and returns scanner status %i", (scan, outcome) => {
  const result = run({ scan });
  expect(result.status, result.stderr).toBe(scan);
  expect(JSON.parse(readFileSync(result.record, "utf8")).scan).toMatchObject({ result: outcome, exitCode: scan });
});
