import { execFile, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";

const script = fileURLToPath(new URL("./claude-hub.sh", import.meta.url));

const directories: string[] = [];
afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })));

const run = (args: string[], env: Record<string, string> = {}) => {
  const { PATH, HOME } = process.env;
  return spawnSync("bash", [script, ...args], { env: { PATH, HOME, ...env }, encoding: "utf8" });
};
const names = (url: string) => run(["names"], { CLIPROXY_URL: url }).stdout.split("\n").filter(Boolean);

const file = (text: string) => {
  const directory = mkdtempSync(join(tmpdir(), "claude-hub-"));
  directories.push(directory);
  const path = join(directory, "out");
  writeFileSync(path, text);
  return path;
};
const secrets = {
  CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat-example",
  CLIPROXY_API_KEY: "sk-cpa-ci-example",
  CLIPROXY_URL: "https://hub-host.example-net.ts.net:8317",
};
const check = (paths: string[], env: Record<string, string> = secrets) => run(["check", ...paths], env).status;

test("a full name gives the host and its network's name", () => {
  expect(names(secrets.CLIPROXY_URL)).toEqual(["hub-host.example-net.ts.net", "example-net.ts.net"]);
  expect(names("https://user@hub-host.example-net.ts.net/v1")).toEqual(["hub-host.example-net.ts.net", "example-net.ts.net"]);
});

test("every hub's names, from a list of hubs", () => {
  expect(names("https://hub-1.example-net.ts.net:8317 https://hub-2.example-net.ts.net:8317")).toEqual([
    "hub-1.example-net.ts.net",
    "example-net.ts.net",
    "hub-2.example-net.ts.net",
    "example-net.ts.net",
  ]);
});

test("pick gives the first hub that answers, and nothing when none does", async () => {
  const answering = createServer((request, response) => {
    const key = request.headers.authorization === "Bearer sk-cpa-ci-example";
    request.resume().on("end", () => response.writeHead(key ? 200 : 401).end());
  });
  // A blip: every other request fails, starting with the first.
  let requests = 0;
  const flaky = createServer((request, response) => {
    request.resume().on("end", () => response.writeHead(requests++ % 2 ? 200 : 503).end());
  });
  const down = createServer();
  for (const server of [answering, flaky, down]) await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = (server: typeof answering) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const downUrl = address(down);
  await new Promise<void>((resolve) => down.close(() => resolve())); // a port nothing listens on
  const pick = (CLIPROXY_URL: string, CLIPROXY_API_KEY = "sk-cpa-ci-example") =>
    new Promise<string>((resolve) => {
      const { PATH, HOME } = process.env;
      execFile("bash", [script, "pick"], { env: { PATH, HOME, CLIPROXY_URL, CLIPROXY_API_KEY, CLAUDE_MODEL: "m" } }, (_, stdout) =>
        resolve(stdout.trim()),
      );
    });
  try {
    expect(await pick(`${downUrl} ${address(answering)}`)).toBe("2");
    expect(await pick(address(answering))).toBe("1");
    expect(await pick(`${downUrl} ${address(answering)}`, "wrong")).toBe("");
    // The first round moves on past a blip; the second comes back to it.
    expect(await pick(address(flaky))).toBe("1");
    expect(await pick(`${address(flaky)} ${downUrl}`)).toBe("1");
  } finally {
    answering.close();
    flaky.close();
  }
});

test("url gives hub N's address, one per line or space-separated, and fails past the last", () => {
  const hubs = { CLIPROXY_URL: "https://hub-1.example-net.ts.net\nhttps://hub-2.example-net.ts.net" };
  expect(run(["url", "2"], hubs).stdout.trim()).toBe("https://hub-2.example-net.ts.net");
  for (const n of ["3", "0", "x"]) expect(run(["url", n], hubs).status, n).not.toBe(0);
});

test("a short name gives nothing: it would match ordinary words", () => {
  expect(names("http://hub:8317")).toEqual([]);
  expect(names("")).toEqual([]);
});

test("an IP address gives the whole address, never a part of it", () => {
  expect(names("http://100.101.5.7:8317")).toEqual(["100.101.5.7"]);
  expect(names("http://[fd7a:115c:a1e0::1]:8317")).toEqual(["fd7a:115c:a1e0::1"]);
});

test("clean text passes", () => {
  expect(check([file("Bumped next; see the GitHub hub docs.")])).toBe(0);
});

test("a credential or the hub's address, in any case, fails", () => {
  for (const leak of ["sk-ant-oat-example", "SK-CPA-CI-EXAMPLE", "HUB-HOST.example-net.ts.net", "example-net.TS.NET"]) {
    expect(check([file("clean"), file(`text ${leak} text`)]), leak).toBe(1);
  }
  const ipv6 = { ...secrets, CLIPROXY_URL: "http://[fd7a:115c:a1e0::1]:8317" };
  expect(check([file("at FD7A:115C:A1E0::1")], ipv6)).toBe(1);
});

test("a missing file fails", () => {
  expect(check([join(tmpdir(), "claude-hub-missing")])).toBe(1);
});

test("an empty value doesn't match everything, and no values at all passes", () => {
  expect(check([file("anything")], { CLIPROXY_API_KEY: "sk-cpa-ci-example" })).toBe(0);
  expect(check([file("anything")], {})).toBe(0);
});

test("check needs a file", () => {
  expect(run(["check"], secrets).status).not.toBe(0);
});
