import { prisma } from "@tuti/db";
import { saveCompany } from "@tuti/jobs";
import { z } from "zod";

import { MAX_PROPERTIES, MAX_PROPERTY_TEXT, propertyChangesInput, storedProperties } from "@tuti/shared/user-properties";

import { companyDomain as domain, companyExternalId as externalId, companyName as name } from "../company-claims";
import { withLockRetries } from "../lock-retries";
import { defineOperation, OperationError } from "./define";
import { MAX_USERS_PER_SYNC } from "./users";

/**
 * Companies as records (docs/plan.md, "Companies as records"): the API's way to set them (companies.upsert,
 * companies.setMembers) and read one (companies.get). SSO tokens and the widget's `identify` set them too
 * (server/auth/sso.ts), and users' text `company` property (packages/jobs/src/project-users.ts). companies.list
 * (users.ts) reads them once the project's text companies are brought across (CO1b), the text until then.
 */

const companyOutput = z
  .object({
    id: z.string().describe("Tuti's id for it (companies.get's and companies.setMembers' `company`)").meta({ examples: ["cm3k2x9a10000"] }),
    externalId: z.string().nullable().describe("Its id in your app; null for one only a name has set (your users' `company` property)").meta({ examples: ["acme"] }),
    name: z.string().describe("Its name").meta({ examples: ["Acme"] }),
    domain: z.string().nullable().describe("Its domain, or null").meta({ examples: ["acme.com"] }),
    properties: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
      .describe("What your app tells Tuti about it, by name, as users' properties: text, numbers, booleans or lists of text")
      .meta({ examples: [{ plan: "enterprise", mrr: 4800 }] }),
    users: z.number().int().describe("How many of your users are at it, whatever set them there").meta({ examples: [12] }),
    createdAt: z.string().describe("When it was added").meta({ examples: ["2026-11-02T09:30:00.000Z"] }),
    updatedAt: z.string().describe("When it last changed").meta({ examples: ["2026-11-02T09:30:00.000Z"] }),
  })
  .meta({ id: "Company", description: "A company your users are at" });

async function companyView(projectId: string, id: string) {
  const company = await prisma.company.findFirst({
    where: { id, projectId },
    select: { id: true, externalId: true, name: true, domain: true, properties: true, createdAt: true, updatedAt: true },
  });
  if (!company) {
    throw new OperationError(404, "not_found", "There's no such company");
  }
  // Each person once, though more than one source put them there; not one deleted (a release before CO1's users.delete
  // left their memberships).
  const [{ users }] = await prisma.$queryRaw<[{ users: number }]>`
    SELECT count(DISTINCT m."userId")::int AS users FROM company_member m JOIN "user" u ON u.id = m."userId"
    WHERE m."companyId" = ${id} AND u."deletedAt" IS NULL`;
  return { ...company, properties: storedProperties(company.properties), users };
}

const companyId = z.string().min(1).max(255).describe("Tuti's id for the company: the `id` companies.upsert returns");

export const getCompany = defineOperation({
  name: "companies.get",
  title: "Get a company",
  summary: "Get one of the project's companies by Tuti's id for it, with how many of your users are at it.",
  method: "GET",
  path: "/companies/{company}",
  scope: "read",
  access: "team",
  errors: [404],
  input: z.object({ company: companyId }),
  output: companyOutput.describe("The company"),
  run: ({ projectId }, input) => companyView(projectId, input.company),
});

export const upsertCompany = defineOperation({
  name: "companies.upsert",
  title: "Add or update a company",
  summary:
    "Add a company or change one: by `externalId`, its id in your app (a company only a name has set so far, your users' `company` property, gets the id: the same company, its people kept), else by `name`, compared lowercase. Only what's given changes.",
  method: "POST",
  path: "/companies",
  scope: "write",
  access: "admin",
  input: z.object({
    externalId: externalId.optional().describe("Its id in your app; without it, the company is found by `name`"),
    name: name.describe(`Its name, up to ${MAX_PROPERTY_TEXT} characters; by \`externalId\`, its new name`),
    domain: domain.nullable().optional().describe("Its domain, like acme.com; null removes it"),
    properties: propertyChangesInput
      .optional()
      .describe(`Sets the ones it names, keeping the rest, as users.sync's: strings, numbers, booleans or lists of strings, or null, which removes one; up to ${MAX_PROPERTIES}`),
  }),
  output: companyOutput.describe("The company, as it is now"),
  example: { externalId: "acme", name: "Acme", domain: "acme.com", properties: { plan: "enterprise", mrr: 4800 } },
  run: async ({ projectId }, input) => {
    // Again when Postgres aborts it for its locks: a sign-in taking companies over can deadlock with it (as syncUsers).
    const id = await withLockRetries(() =>
      prisma.$transaction(async (tx) => {
        const saved = await saveCompany(tx, projectId, { id: input.externalId, name: input.name, domain: input.domain, properties: input.properties });
        if (saved.dropped.length > 0) {
          throw new OperationError(400, "invalid_input", `The company would have more than ${MAX_PROPERTIES} properties`);
        }
        return saved.id;
      }),
    );
    return companyView(projectId, id);
  },
});

export const setCompanyMembers = defineOperation({
  name: "companies.setMembers",
  title: "Set a company's users",
  summary: `Set which of your users the API puts at a company, up to ${MAX_USERS_PER_SYNC}: those it put there before and not named now leave it. Those SSO tokens or the widget put there stay. The users named leave the company their \`company\` property alone put them at, as a sign-in naming their companies does.`,
  method: "POST",
  path: "/companies/{company}/members",
  scope: "write",
  access: "admin",
  errors: [404],
  input: z.object({
    company: companyId,
    users: z
      .array(z.string().min(1).max(255))
      .max(MAX_USERS_PER_SYNC, `Up to ${MAX_USERS_PER_SYNC} users at once`)
      .refine((users) => new Set(users).size === users.length, "Each user once")
      .describe("Their ids in your app (users.sync's `id`), each once; none removes every user the API put there"),
  }),
  output: companyOutput.describe("The company, as it is now"),
  example: { company: "cm3k2x9a10000", users: ["user-42", "user-43"] },
  run: async ({ projectId }, input) => {
    await withLockRetries(() =>
      prisma.$transaction(async (tx) => {
        // The users first, locked in the order syncs and deletes lock them (by id in the app): one being deleted isn't put
        // back, and a sync of the same people at once waits rather than deadlock on their memberships.
        const identities = await tx.$queryRaw<{ externalId: string; userId: string }[]>`
          SELECT "externalId", "userId" FROM sso_identity WHERE "projectId" = ${projectId} AND "externalId" = ANY(${input.users}::text[])
          ORDER BY "externalId" FOR UPDATE`;
        // Then the company, so two calls at once for it end with the later one's users; FOR NO KEY UPDATE, so someone joining
        // it meanwhile (a membership's key share) doesn't wait on this while this waits on their memberships: a deadlock.
        const [company] = await tx.$queryRaw<unknown[]>`SELECT id FROM company WHERE id = ${input.company} AND "projectId" = ${projectId} FOR NO KEY UPDATE`;
        if (!company) {
          throw new OperationError(404, "not_found", "There's no such company");
        }
        const missing = input.users.find((user) => !identities.some((identity) => identity.externalId === user));
        if (missing !== undefined) {
          throw new OperationError(404, "not_found", `There's no user “${missing}”`);
        }
        const userIds = identities.map((identity) => identity.userId);
        await tx.companyMember.deleteMany({ where: { companyId: input.company, source: "API", userId: { notIn: userIds } } });
        // This project's only, whoever else these accounts may be.
        await tx.companyMember.deleteMany({ where: { userId: { in: userIds }, source: "TEXT", company: { projectId } } });
        await tx.companyMember.createMany({ data: userIds.map((userId) => ({ companyId: input.company, userId, source: "API" as const })), skipDuplicates: true });
      }),
    );
    return companyView(projectId, input.company);
  },
});
