import { randomUUID } from "node:crypto";

import { Prisma, prisma } from "@tuti/db";

import { mergeProperties, type PropertyChanges, storedProperties } from "@tuti/shared/user-properties";

import { withLockRetries } from "./lock-retries";

/**
 * Companies as records (docs/plan.md, "Companies as records"): a project's companies and who's at them. Every writer
 * (SSO tokens, the widget's `identify`, the API, users' text `company` property) finds companies here, so they agree.
 */

/** Up to this many companies a person's SSO token names; the rest are left out. */
export const MAX_COMPANIES_PER_PERSON = 20;

/** A company as a writer gives it: by its id in the project's app when there is one, else by its name. */
export type CompanyDetails = { id?: string; name: string; domain?: string | null; properties?: PropertyChanges };

/** The writers that set a person's companies as records; each replaces its own memberships and the person's TEXT ones. */
export type CompanySource = "SSO" | "IDENTIFY" | "API";

/**
 * The project's company with this name, compared lowercase: one with an external id first, then the oldest. None: one
 * is made without an external id, ON CONFLICT on the index keeping those names unique, so two writes at once make one.
 * ponytail: a company with an external id and this name made between the lookup and the insert isn't seen, and an
 * id-less one is made beside it; the next write by name still finds the one with the id first.
 */
export async function companyNamed(tx: Prisma.TransactionClient, projectId: string, name: string): Promise<string> {
  const [found] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM company WHERE "projectId" = ${projectId} AND lower(name) = lower(${name})
    ORDER BY ("externalId" IS NULL), "createdAt", id LIMIT 1`;
  if (found) {
    return found.id;
  }
  const [made] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO company (id, "projectId", name, "updatedAt") VALUES (${randomUUID()}, ${projectId}, ${name}, now())
    ON CONFLICT ("projectId", lower(name)) WHERE "externalId" IS NULL DO UPDATE SET name = company.name
    RETURNING id`;
  return made!.id;
}

/**
 * The project's company with this external id. None yet: it takes over the project's company of the same name without
 * one (the oldest), setting its id only while it has none, in one conditional update, so of two upserts at once one
 * takes it and the other (finding it taken) makes its own; else it's made, ON CONFLICT on the id, so two upserts with
 * the same id (one having just taken the named company over, or made it) end with that one.
 */
export async function companyWithId(tx: Prisma.TransactionClient, projectId: string, externalId: string, name: string): Promise<string> {
  // One at a time per external id, until the transaction ends: two upserts of one id naming different id-less companies
  // would otherwise each take one over, the second failing on the id's unique index.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`company:${projectId}:${externalId}`}, 0))`;
  const [found] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM company WHERE "projectId" = ${projectId} AND "externalId" = ${externalId}`;
  if (found) {
    return found.id;
  }
  const [taken] = await tx.$queryRaw<{ id: string }[]>`
    UPDATE company SET "externalId" = ${externalId}, "updatedAt" = now()
    WHERE id = (
      SELECT id FROM company WHERE "projectId" = ${projectId} AND "externalId" IS NULL AND lower(name) = lower(${name})
      ORDER BY "createdAt", id LIMIT 1
    ) AND "externalId" IS NULL
    RETURNING id`;
  if (taken) {
    return taken.id;
  }
  const [made] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO company (id, "projectId", "externalId", name, "updatedAt") VALUES (${randomUUID()}, ${projectId}, ${externalId}, ${name}, now())
    ON CONFLICT ("projectId", "externalId") DO UPDATE SET "externalId" = company."externalId"
    RETURNING id`;
  return made!.id;
}

/** The company a writer names, found or made: by its external id, else by its name. */
const companyOf = (tx: Prisma.TransactionClient, projectId: string, details: CompanyDetails) =>
  details.id === undefined ? companyNamed(tx, projectId, details.name) : companyWithId(tx, projectId, details.id, details.name);

/**
 * Sets what's given on the company: the name (by id only: a name match keeps the name it has), the domain, and properties
 * as users' are merged (those past 50 `dropped`, left unsaved).
 */
async function updateCompany(tx: Prisma.TransactionClient, id: string, details: CompanyDetails): Promise<string[]> {
  if (details.id === undefined && details.domain === undefined && details.properties === undefined) {
    return [];
  }
  // FOR NO KEY UPDATE: two merges wait for each other, while someone joining it (a membership's key share) never waits.
  const [row] = await tx.$queryRaw<{ properties: unknown }[]>`SELECT properties FROM company WHERE id = ${id} FOR NO KEY UPDATE`;
  const { properties, dropped } = mergeProperties(storedProperties(row!.properties), details.properties ?? {});
  await tx.company.update({
    where: { id },
    data: { ...(details.id !== undefined && { name: details.name }), domain: details.domain, ...(details.properties && { properties }) },
  });
  return dropped;
}

/** Finds or makes the company (by external id, else by name) and sets what's given (updateCompany). */
export async function saveCompany(tx: Prisma.TransactionClient, projectId: string, details: CompanyDetails): Promise<{ id: string; dropped: string[] }> {
  const id = await companyOf(tx, projectId, details);
  return { id, dropped: await updateCompany(tx, id, details) };
}

/** A company's domain as writers keep it (lowercase, like acme.com). */
export const COMPANY_DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/**
 * Puts these users at the company as `source` (the API's companies.setMembers, an import), keeping its other members:
 * each leaves the company their text `company` property alone put them at, as a sign-in naming their companies does.
 */
export async function addCompanyMembers(tx: Prisma.TransactionClient, projectId: string, companyId: string, userIds: string[], source: CompanySource) {
  // This project's only, whoever else these accounts may be.
  await tx.companyMember.deleteMany({ where: { userId: { in: userIds }, source: "TEXT", company: { projectId } } });
  await tx.companyMember.createMany({ data: userIds.map((userId) => ({ companyId, userId, source })), skipDuplicates: true });
}

/** Writing several in one order (two writers at once then lock them alike, never deadlocking). */
const byKey = <T>(key: (item: T) => string) => (a: T, b: T) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);

/**
 * Replaces the person's memberships `source` set, and their TEXT ones, with these companies: found or made first (by how
 * the token names them), then each updated in the order of Tuti's ids for them, which two tokens naming one company
 * differently (its id, its name) still agree on.
 */
export async function setCompaniesOf(tx: Prisma.TransactionClient, projectId: string, userId: string, source: CompanySource, companies: CompanyDetails[]) {
  const found: { id: string; details: CompanyDetails }[] = [];
  for (const details of [...companies].sort(byKey((company) => (company.id === undefined ? `name:${company.name.toLowerCase()}` : `id:${company.id}`)))) {
    found.push({ id: await companyOf(tx, projectId, details), details });
  }
  for (const { id, details } of found.sort(byKey((company) => company.id))) {
    await updateCompany(tx, id, details);
  }
  // This project's only: an account may be someone in another project too.
  await tx.companyMember.deleteMany({ where: { userId, source: { in: [source, "TEXT"] }, company: { projectId } } });
  await tx.companyMember.createMany({ data: [...new Set(found.map((company) => company.id))].map((companyId) => ({ companyId, userId, source })) });
}

/** The company name a text `company` property gives: the text, trimmed; none from anything else. */
export const textCompanyName = (text: unknown) => (typeof text === "string" && text.trim()) || null;

/**
 * The companies these names (text `company` properties) match, found or made as companyNamed does, all at once: made in
 * one order (by lowercase name), so two writes at once making the same new ones never deadlock on the index keeping
 * their names unique. By lowercase name.
 */
export async function companiesNamed(tx: Prisma.TransactionClient, projectId: string, names: string[]): Promise<Map<string, string>> {
  if (names.length === 0) {
    return new Map();
  }
  // The first spelling of each, as one at a time would make it.
  const byKey = new Map([...names].reverse().map((name) => [name.toLowerCase(), name]));
  const keys = [...byKey.keys()].sort();
  const found = await tx.$queryRaw<{ key: string; id: string }[]>`
    SELECT DISTINCT ON (w.key) w.key, c.id FROM unnest(${keys}::text[], ${keys.map((key) => byKey.get(key)!)}::text[]) AS w(key, name)
    JOIN company c ON c."projectId" = ${projectId} AND lower(c.name) = lower(w.name)
    ORDER BY w.key, (c."externalId" IS NULL), c."createdAt", c.id`;
  const ids = new Map(found.map(({ key, id }) => [key, id]));
  const missing = keys.filter((key) => !ids.has(key));
  if (missing.length > 0) {
    // One row for names only Postgres lowers alike: ON CONFLICT refuses a second change to a row.
    const made = await tx.$queryRaw<{ key: string; id: string }[]>`
      WITH wanted AS (
        SELECT key, id, name, lower(name) AS lowered, at
        FROM unnest(${missing}::text[], ${missing.map(() => randomUUID())}::text[], ${missing.map((key) => byKey.get(key)!)}::text[]) WITH ORDINALITY AS w(key, id, name, at)
      ), made AS (
        INSERT INTO company (id, "projectId", name, "updatedAt")
        SELECT id, ${projectId}, name, now() FROM (SELECT DISTINCT ON (lowered) * FROM wanted ORDER BY lowered, at) w ORDER BY at
        ON CONFLICT ("projectId", lower(name)) WHERE "externalId" IS NULL DO UPDATE SET name = company.name
        RETURNING id, lower(name) AS lowered
      )
      SELECT w.key, made.id FROM wanted w JOIN made USING (lowered)`;
    made.forEach(({ key, id }) => ids.set(key, id));
  }
  return ids;
}

/** People's companies from their text `company` properties (a source of its own): each replaces their TEXT one (someone `made` just now has none); null, none. */
export async function setTextCompanies(tx: Prisma.TransactionClient, projectId: string, people: { userId: string; companyId: string | null; made: boolean }[]) {
  const before = people.flatMap(({ userId, made }) => (made ? [] : [userId]));
  if (before.length > 0) {
    await tx.companyMember.deleteMany({ where: { userId: { in: before }, source: "TEXT", company: { projectId } } });
  }
  await tx.companyMember.createMany({ data: people.flatMap(({ userId, companyId }) => (companyId ? [{ companyId, userId, source: "TEXT" as const }] : [])) });
}

/** People a batch of moveTextCompanies takes at once, each batch its own transaction, so a big project holds no long locks. */
const MOVE_BATCH = 500;

/**
 * Brings a project's text companies across (CO1b): each person's TEXT membership set from their `company` text now
 * (replaced, or removed without one), leaving be those movesNone names, checked in the statement that writes. Each batch locks its people (by their id in the app, as syncs lock them), so a sync or
 * sign-in changing them waits. Run again, it changes nothing. Then marks the project moved: companies.list reads records.
 */
export async function moveProjectTextCompanies(projectId: string, batch = MOVE_BATCH) {
  let [after, changed] = ["", 0];
  for (;;) {
    // Again when Postgres aborts it for its locks (as syncUsers): a batch run twice comes out the same.
    const moved = await withLockRetries(() => prisma.$transaction((tx) => moveBatch(tx, projectId, after, batch), { timeout: 60_000 }));
    changed += moved.changed;
    if (moved.rows.length < batch) {
      break;
    }
    after = moved.rows.at(-1)!.externalId;
  }
  await prisma.project.update({ where: { id: projectId }, data: { textCompaniesMovedAt: new Date() } });
  return changed;
}

/**
 * Whom the move leaves be, as SQL over a person's user id and text company name: anyone SSO, `identify` or the API set
 * companies for, and anyone whose TEXT membership is already at a company of that name or at one with an external id
 * (its name is the API's or the token's now: renamed, it still holds the people its text brought).
 */
const movesNone = (userId: Prisma.Sql, name: Prisma.Sql, projectId: string) => Prisma.sql`EXISTS (
  SELECT 1 FROM company_member m JOIN company c ON c.id = m."companyId"
  WHERE m."userId" = ${userId} AND c."projectId" = ${projectId}
    AND (m.source <> 'TEXT' OR c."externalId" IS NOT NULL OR lower(btrim(c.name)) = lower(${name}))
)`;

/** One batch of moveProjectTextCompanies: the project's next people after `after` (their id in the app). */
async function moveBatch(tx: Prisma.TransactionClient, projectId: string, after: string, batch: number) {
  const rows = await tx.$queryRaw<{ userId: string; externalId: string; text: unknown }[]>`
    SELECT "userId", "externalId", attributes -> 'company' AS text FROM sso_identity
    WHERE "projectId" = ${projectId} AND "externalId" > ${after} ORDER BY "externalId" LIMIT ${batch} FOR UPDATE`;
  const names = rows.map((row) => textCompanyName(row.text));
  // Those left be named first (their people locked, it holds), so no company is made for them alone.
  const kept = new Set(
    (
      await tx.$queryRaw<{ userId: string }[]>`
        SELECT w."userId" FROM unnest(${rows.map((row) => row.userId)}::text[], ${names}::text[]) AS w("userId", name)
        WHERE ${movesNone(Prisma.sql`w."userId"`, Prisma.sql`w.name`, projectId)}`
    ).map((row) => row.userId),
  );
  const moving = rows.map((row, i) => ({ userId: row.userId, name: names[i]! })).filter((row) => !kept.has(row.userId));
  const named = await companiesNamed(tx, projectId, moving.flatMap((row) => (row.name === null ? [] : [row.name])));
  const companyIds = moving.map((row) => (row.name === null ? null : named.get(row.name.toLowerCase())!));
  // Checked again where it writes.
  const [{ changed }] = await tx.$queryRaw<[{ changed: number }]>`
    WITH wanted AS (
      SELECT * FROM unnest(${moving.map((row) => row.userId)}::text[], ${companyIds}::text[], ${moving.map((row) => row.name)}::text[]) AS w("userId", "companyId", name)
      WHERE NOT ${movesNone(Prisma.sql`w."userId"`, Prisma.sql`w.name`, projectId)}
    ),
    gone AS (
      DELETE FROM company_member m USING company c, wanted w
      WHERE c.id = m."companyId" AND c."projectId" = ${projectId} AND m."userId" = w."userId" AND m.source = 'TEXT'
        AND m."companyId" IS DISTINCT FROM w."companyId"
      RETURNING 1
    ),
    added AS (
      INSERT INTO company_member ("companyId", "userId", source)
      SELECT "companyId", "userId", 'TEXT' FROM wanted WHERE "companyId" IS NOT NULL
      ON CONFLICT DO NOTHING RETURNING 1
    )
    SELECT ((SELECT count(*) FROM gone) + (SELECT count(*) FROM added))::int AS changed`;
  return { rows, changed };
}

/** A run of moveTextCompanies still going in this process, which another call (the inline timer's next) joins. */
let moving: Promise<{ projects: number; changed: number }> | null = null;

/**
 * The job (move-text-companies): moves every project not moved yet (moveProjectTextCompanies), one at a time, those
 * with the fewest people first, so a huge one holds up no other. A call while a run is going joins it (on Hatchet, the
 * task's concurrency keeps to one run).
 * ponytail: a project starts again from its first person on each run until it's marked; keep a cursor per project if
 * one ever takes past the task's hour (millions of people).
 */
export function moveTextCompanies(): Promise<{ projects: number; changed: number }> {
  moving ??= (async () => {
    const due = await prisma.$queryRaw<{ id: string }[]>`
      SELECT p.id FROM project p WHERE p."textCompaniesMovedAt" IS NULL
      ORDER BY (SELECT count(*) FROM sso_identity s WHERE s."projectId" = p.id), p.id`;
    let changed = 0;
    for (const { id } of due) {
      changed += await moveProjectTextCompanies(id);
    }
    return { projects: due.length, changed };
  })().finally(() => (moving = null));
  return moving;
}
