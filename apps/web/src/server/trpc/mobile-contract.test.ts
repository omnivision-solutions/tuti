import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, vi } from "vitest";
import { z } from "zod";

// Loading the operations loads the app's auth, which reads its addresses: placeholders (unit tests have none).
vi.hoisted(() => {
  process.env.APP_URL = "http://tuti.localhost:3100";
  process.env.PORTAL_URL_TEMPLATE = "http://{project}.localhost:3100";
  process.env.BETTER_AUTH_SECRET = "test-secret-at-least-32-characters-long";
});

import { allOperations } from "../operations";

const mobile = fileURLToPath(new URL("../../../../mobile/src/", import.meta.url));
// How the app calls the router: `trpc.<group>.<name>.query(…)` or `.mutate(…)` (apps/mobile/src/lib/trpc.ts), called there or handed on.
const CALL = /\btrpc\s*\??\.\s*(\w+)\s*\??\.\s*(\w+)\s*\??\.\s*(?:query|mutate)\b/g;
// Every `.query` or `.mutate`: one CALL doesn't also match (an alias, a computed name) is a call this test can't pin.
const ANY_CALL = /\.\s*(?:query|mutate)\b/g;

const RULE = [
  "An operation the mobile app calls changed. Released builds keep calling the server they were built against, so its method (a query or a mutation) and access (whether it takes a project, and who may call it) stay, an input only gains optional fields, an output only gains fields, and an operation leaves this file only once no released build calls it (delete its entry by hand: updating keeps it).",
  "A change within that rule: update the pinned file (pnpm vitest run --project unit apps/web/src/server/trpc/mobile-contract.test.ts -u).",
  "One outside it: say in its PR why no released build breaks.",
].join("\n");

// Through the router only: sign-in (/api/auth) and the live stream (/api/live) keep their own tests (docs/plan.md, H3).
test("the operations the mobile app calls keep the methods, inputs and outputs released builds were built against", async () => {
  const called = new Set<string>();
  const unread: string[] = [];
  for (const file of globSync("**/*.{ts,tsx}", { cwd: mobile, exclude: ["**/*.test.ts", "**/*.test.tsx"] })) {
    const source = readFileSync(join(mobile, file), "utf8");
    const calls = [...source.matchAll(CALL)];
    for (const [, group, name] of calls) called.add(`${group}.${name}`);
    if ((source.match(ANY_CALL) ?? []).length !== calls.length) unread.push(file);
  }
  expect(unread, "a call to the router this test can't read: write it as trpc.<group>.<name>.query(…) or .mutate(…), so it's pinned").toEqual([]);

  // With those pinned already: the app's source dropping a call doesn't drop it from released builds. Its entry leaves
  // the file by hand, once none calls it.
  const before = Object.keys(JSON.parse(readFileSync(new URL("./mobile-contract.json", import.meta.url), "utf8")) as object);
  const pinned = Object.fromEntries(
    [...new Set([...before, ...called])].sort().map((name) => {
      const operation = allOperations.find((candidate) => candidate.name === name);
      if (!operation) throw new Error(`The app calls ${name}, or a released build did, and the router doesn't have it`);
      return [name, { method: operation.method, access: operation.access, input: z.toJSONSchema(operation.input, { io: "input", unrepresentable: "any" }), output: z.toJSONSchema(operation.output, { io: "output", unrepresentable: "any" }) }];
    }),
  );
  await expect(`${JSON.stringify(pinned, null, 2)}\n`).toMatchFileSnapshot("./mobile-contract.json", RULE);
});
