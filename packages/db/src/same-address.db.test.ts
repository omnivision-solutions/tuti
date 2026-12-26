import { randomUUID } from "node:crypto";

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, expect, test } from "vitest";

import { prisma, PrismaClient, sameAddress } from "./index";

// What decides whose groups, properties and opt-outs are someone's: sameAddress, on both tables it looks in.
let projectId: string;
beforeAll(async () => {
  const [project, other] = await Promise.all(["Acme", "Other"].map((name) => prisma.project.create({ data: { slug: `e2e-${randomUUID()}`, name } })));
  projectId = project!.id;
  for (const [id, email, of] of [
    ["under_score", "e2e-a_b@example.com", project!.id],
    ["percent", "e2e-%@example.com", project!.id],
    ["backslash", "e2e-a\\_b@example.com", project!.id],
    // As an instance from before addresses were kept lowercase wrote it.
    ["capitals", "E2E-Kim@Example.com", project!.id],
    ["letter", "e2e-axb@example.com", project!.id],
    ["plain_i", "e2e-ivan@example.com", project!.id],
    ["none", null, project!.id],
    ["elsewhere", "e2e-a_b@example.com", other!.id],
  ] as const) {
    const user = await prisma.user.create({ data: { id: randomUUID(), name: id, email: email && of === projectId ? email : `${id}@sso.invalid` } });
    await prisma.ssoIdentity.create({ data: { projectId: of, externalId: id, userId: user.id, email } });
  }
});

test.each([
  ["e2e-a_b@example.com", ["under_score"]],
  ["E2E-A_B@EXAMPLE.COM", ["under_score"]],
  ["e2e-%@example.com", ["percent"]],
  ["e2e-a\\_b@example.com", ["backslash"]],
  ["e2e-kim@example.com", ["capitals"]],
  ["e2e-_xb@example.com", []],
  // Postgres's lower() makes a plain "i" of "İ": another address.
  ["e2e-\u0130van@example.com", []],
  ["%", []],
  ["", []],
])("%s is only the address itself, whatever the capitals", async (address, expected) => {
  const identities = await prisma.ssoIdentity.findMany({ where: { projectId, email: sameAddress(address) }, select: { externalId: true } });
  expect(identities.map((identity) => identity.externalId)).toEqual(expected);
  const accounts = await prisma.user.findMany({ where: { email: sameAddress(address) }, select: { name: true } });
  expect(accounts.map((account) => account.name)).toEqual(expected);
});

const logged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }), log: [{ emit: "event", level: "query" }] });
afterAll(() => logged.$disconnect());

test("an index can serve an account's lookup as Prisma writes it, without reading every account", async () => {
  const written = new Promise<{ query: string; params: string }>((resolve) => logged.$on("query", resolve));
  await logged.user.findMany({ where: { email: sameAddress("e2e-kim@example.com") } });
  const { query, params } = await written;
  // On a handful of rows Postgres would read the table whatever the indexes: told not to.
  const [, plan] = await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL enable_seqscan = off`,
    prisma.$queryRawUnsafe(`EXPLAIN ${query}`, ...(JSON.parse(params) as unknown[])),
  ]);
  expect(JSON.stringify(plan)).toMatch(/user_lower_email_idx.*Index Cond: \(lower\(email\)/);
});
