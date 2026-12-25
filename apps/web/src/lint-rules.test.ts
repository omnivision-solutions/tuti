import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { expect, test } from "vitest";

/** One way in's lint rules (eslint-rules.mjs), run as `pnpm lint` runs them: errors, so nothing that breaks them lands (docs/plan.md, "One way in"). */

const web = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({ cwd: web });

/** The tuti/* problems for `code` as if it were the file at `path` (under apps/web): errors, every one. */
async function warnings(path: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath: `${web}${path}` });
  const tuti = result!.messages.filter((message) => message.ruleId?.startsWith("tuti/"));
  expect(tuti.map((message) => message.severity)).toEqual(tuti.map(() => 2));
  return tuti.map((message) => message.ruleId);
}

test('no server actions: no "use server", and no import of a "use server" module', { timeout: 60_000 }, async () => {
  expect(await warnings("src/server/example.ts", '"use server";\n\nexport async function save() {}\n')).toEqual(["tuti/no-server-actions"]);
  // A "use server" module of its own (the app's go as they move): imported from the file linted.
  const dir = mkdtempSync(join(tmpdir(), "lint-rules-"));
  try {
    writeFileSync(join(dir, "actions.ts"), '"use server";\n\nexport async function save() {}\n');
    const from = relative(dirname(`${web}src/server/example.ts`), join(dir, "actions"));
    expect(await warnings("src/server/example.ts", `import { save } from "${from}";\n\nvoid save;\n`)).toEqual(["tuti/no-server-actions"]);
  } finally {
    rmSync(dir, { recursive: true });
  }
  expect(await warnings("src/server/example.ts", 'import { runOperation } from "./operations/define";\n\nvoid runOperation;\n')).toEqual([]);
});

test("the boundary: pages, components and lib/ take only serverCaller, types and constants from the server, and no Prisma", { timeout: 60_000 }, async () => {
  const page = "src/app/app/(workspace)/[project]/example/page.tsx";
  expect(await warnings(page, 'import { serverCaller } from "@/server/trpc/server";\nimport { MAX_AI_NAME, type AiFirstSettings } from "@/server/operations/ai-first";\nimport type { Session } from "@/server/auth/auth";\n\nexport type S = [AiFirstSettings, Session, typeof MAX_AI_NAME, typeof serverCaller];\n')).toEqual([]);
  expect(await warnings(page, 'import { aiFirstSettings } from "@/server/operations/ai-first";\n\nvoid aiFirstSettings;\n')).toEqual(["tuti/server-boundary"]);
  expect(await warnings(page, 'import { runOperation } from "@/server/operations/define";\n\nvoid runOperation;\n')).toEqual(["tuti/server-boundary"]);
  expect(await warnings("src/components/example.tsx", 'import { getMembership } from "@/server/membership";\n\nvoid getMembership;\n')).toEqual(["tuti/server-boundary"]);
  expect(await warnings("src/lib/example.ts", 'import { prisma, type TeamRole } from "@tuti/db";\n\nexport type R = TeamRole;\nvoid prisma;\n')).toEqual(["tuti/server-boundary"]);
  // Exempt by name: REST serves operations, and tRPC's route the router; Better Auth's handler is built from server/auth;
  // proxy.ts's routing reads.
  expect(await warnings("src/app/api/v1/example/route.ts", 'import { authenticate } from "@/server/api-auth";\n\nvoid authenticate;\n')).toEqual([]);
  const trpc = "src/app/api/trpc/[trpc]/route.ts";
  expect(await warnings(trpc, 'import { requestContext } from "@/server/trpc/context";\nimport { appRouter } from "@/server/trpc/router";\n\nvoid requestContext;\nvoid appRouter;\n')).toEqual([]);
  expect(await warnings(trpc, 'import { prisma } from "@tuti/db";\n\nvoid prisma;\n')).toEqual(["tuti/server-boundary"]);
  expect(await warnings("src/app/api/auth/example/route.ts", 'import { auth } from "@/server/auth/auth";\n\nvoid auth;\n')).toEqual([]);
  expect(await warnings("src/proxy.ts", 'import { siteMount } from "@/server/custom-domains";\n\nvoid siteMount;\n')).toEqual([]);
  // The pages signed email links open read what their token names (docs/plan.md, "Routes that stay routes"), and only that.
  const unsubscribe = "src/app/portal/[project]/(site)/unsubscribe/page.tsx";
  expect(await warnings(unsubscribe, 'import { findOptOut } from "@/server/unsubscribe";\n\nvoid findOptOut;\n')).toEqual([]);
  expect(await warnings(unsubscribe, 'import { portalTranslator } from "@/server/portal-language";\n\nvoid portalTranslator;\n')).toEqual(["tuti/server-boundary"]);
  const resume = "src/app/app/(account-pages)/admin/email/resume/page.tsx";
  expect(await warnings(resume, 'import { prisma } from "@tuti/db";\nimport { portalAddress } from "@/server/custom-domains";\n\nvoid prisma;\nvoid portalAddress;\n')).toEqual([]);
  expect(await warnings(resume, 'import { getMembership } from "@/server/membership";\n\nvoid getMembership;\n')).toEqual(["tuti/server-boundary"]);
  const invite = "src/app/app/(account-pages)/auth/invite/[token]/page.tsx";
  expect(await warnings(invite, 'import { getInvitation } from "@/server/invitation-lookup";\nimport { getSession } from "@/server/session";\n\nvoid getInvitation;\nvoid getSession;\n')).toEqual([]);
  expect(await warnings(invite, 'import { prisma } from "@tuti/db";\n\nvoid prisma;\n')).toEqual(["tuti/server-boundary"]);
  const license = "src/app/app/(account-pages)/license/page.tsx";
  expect(await warnings(license, 'import { prisma } from "@tuti/db";\nimport { isCloudInstallation } from "@/server/license";\nimport { licensePrice } from "@/server/license-sales";\nimport { licensePrivateKey } from "@/server/license-server";\n\nvoid prisma;\nvoid isCloudInstallation;\nvoid licensePrice;\nvoid licensePrivateKey;\n')).toEqual([]);
  expect(await warnings(license, 'import { getAccountSession } from "@/server/session";\n\nvoid getAccountSession;\n')).toEqual(["tuti/server-boundary"]);
  const pitch = "src/app/app/(account-pages)/with-pitch.tsx";
  expect(await warnings(pitch, 'import { handoffProject } from "@/server/auth/portal-handoff";\n\nvoid handoffProject;\n')).toEqual([]);
  expect(await warnings(pitch, 'import { prisma } from "@tuti/db";\n\nvoid prisma;\n')).toEqual(["tuti/server-boundary"]);
  const reset = "src/app/app/(account-pages)/auth/reset-password/page.tsx";
  expect(await warnings(reset, 'import { pendingPasswordReset } from "@/server/sign-in-link-lookup";\n\nvoid pendingPasswordReset;\n')).toEqual([]);
  expect(await warnings(reset, 'import { getSession } from "@/server/session";\n\nvoid getSession;\n')).toEqual(["tuti/server-boundary"]);
  const handoff = "src/app/app/(account-pages)/auth/continue/page.tsx";
  expect(await warnings(handoff, 'import { getAccountSession } from "@/server/session";\nimport { portalAddress } from "@/server/custom-domains";\n\nvoid getAccountSession;\nvoid portalAddress;\n')).toEqual([]);
  expect(await warnings(handoff, 'import { prisma } from "@tuti/db";\n\nvoid prisma;\n')).toEqual(["tuti/server-boundary"]);
  // An exemption covers the imports it names, not the whole file.
  expect(await warnings("src/proxy.ts", 'import { getMembership } from "@/server/membership";\n\nvoid getMembership;\n')).toEqual(["tuti/server-boundary"]);
  // proxy.ts's gate decides with server/auth/portal-readers.ts, the context's function; the rest of portal-access isn't its.
  expect(await warnings("src/proxy.ts", 'import { portalVisitor } from "@/server/auth/portal-readers";\n\nvoid portalVisitor;\n')).toEqual([]);
  expect(await warnings("src/proxy.ts", 'import { currentReader } from "@/server/portal-access";\n\nvoid currentReader;\n')).toEqual(["tuti/server-boundary"]);
  // The server layer itself isn't checked.
  expect(await warnings("src/server/example.ts", 'import { prisma } from "@tuti/db";\n\nvoid prisma;\n')).toEqual([]);
});

test("an edited rule checks every file again: the key of `pnpm lint`'s cache has the hash of the rules' file", { timeout: 60_000 }, async () => {
  const hash = createHash("sha256").update(readFileSync(`${web}eslint-rules.mjs`)).digest("hex");
  const config = await eslint.calculateConfigForFile(`${web}src/proxy.ts`);
  // As ESLint writes a config into the key: a plugin without a name and version is only "tuti" there.
  expect(config.toJSON().plugins).toContain(`tuti:tuti@${hash.slice(0, 16)}`);
});
