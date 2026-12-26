import { createHash, randomUUID } from "node:crypto";

import { Prisma, prisma } from "@tuti/db";

import { mergeProperties, type PropertyChanges, type PropertyValue, storedProperties } from "@tuti/shared/user-properties";

import { companiesNamed, type CompanyDetails, type CompanySource, setCompaniesOf, setTextCompanies, textCompanyName } from "./companies";
import { withLockRetries } from "./lock-retries";

/**
 * A project's users: the people its app tells Tuti about, by SSO sign-ins (and the widget's), `author`
 * on API calls, and users.sync. Each is an SsoIdentity (their id in the app, their email and properties)
 * with a User of their own, matched by that id, never by email: a project controls everything it
 * sends, so trusting email would let it act as any Tuti user.
 */

/** What's said about one of them; only what's given changes. `properties` sets the ones it names and removes (null) others. */
export type UserDetails = {
  externalId: string;
  name?: string;
  image?: string | null;
  email?: string | null;
  properties?: PropertyChanges;
  /**
   * The companies they're at, as SSO's token or the widget's `identify` names them: replacing those that source set and
   * their text-sourced one. Without it, a `company` in `properties` sets their text-sourced membership.
   */
  companies?: { source: Exclude<CompanySource, "API">; companies: CompanyDetails[] };
};

/** The `groups` property as a list (a list's items, or the one value), none when it's not set. */
const groupsOf = (value: PropertyValue | undefined): string[] => (value === undefined ? [] : Array.isArray(value) ? value : [String(value)]);

/** Someone given more than 50 properties, refused with `strict` (the API's 400). */
export class TooManyProperties extends Error {
  constructor(externalId: string) {
    super(`“${externalId}” would have more than 50 properties`);
  }
}

/** The name of someone their app gave none: their address's first part, or "Anonymous" without one. */
const madeUpName = (email: string | null | undefined) => email?.split("@")[0] ?? "Anonymous";

/** A guest's name till they type one (apps/web server/guests.ts; an import's guests the source names none). */
export const GUEST_NAME = "Guest";

/** User.email must be unique, so a project's users get a stable placeholder (`sso-…`; `imported-…` for an import's placeholder people); the email it gives them lives on SsoIdentity. */
export function placeholderEmail(projectId: string, externalId: string, prefix = "sso"): string {
  const hash = createHash("sha256").update(`${projectId}:${externalId}`).digest("hex").slice(0, 32);
  return `${prefix}-${hash}@users.tuti.invalid`;
}

export const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/**
 * Creates or changes the project's users (each `externalId` once), in one transaction: their Users
 * are made on first sight, and only the details given change. Properties past 50 are left out, or
 * with `strict` (the API) refused. Returns each one's User id, and how many were new.
 */
export async function syncUsers(projectId: string, users: UserDetails[], { strict = false } = {}) {
  // Again when Postgres aborts it for its locks: taking a company over locks it fully (its id is in a unique index), which
  // someone joining it waits on, so a sign-in or sync naming companies in another order can deadlock with it.
  const run = () => withLockRetries(() => prisma.$transaction((tx) => syncUsersIn(tx, projectId, users, { strict }), { timeout: 60_000 }));
  try {
    return await run();
  } catch (error) {
    // Lost a race with a concurrent first sight of someone: they exist now, so these details go on
    // them like any later ones.
    if (!isUniqueViolation(error)) {
      throw error;
    }
    return run();
  }
}

/** syncUsers in a transaction of the caller's (an import's page): one that loses a race to a first sight fails, to be run again. */
export async function syncUsersIn(tx: Prisma.TransactionClient, projectId: string, users: UserDetails[], { strict = false } = {}) {
  const externalIds = users.map((user) => user.externalId);
  // Locked (in one order, so two syncs can't deadlock), so changes at once (a sign-in, an API call) both land.
  const rows = await tx.$queryRaw<{ id: string; userId: string; externalId: string; email: string | null; properties: unknown }[]>`
    SELECT id, "userId", "externalId", email, attributes AS properties FROM sso_identity
    WHERE "projectId" = ${projectId} AND "externalId" = ANY(${externalIds}::text[])
    ORDER BY "externalId" FOR UPDATE`;
  const existing = new Map(rows.map((row) => [row.externalId, row]));
  const userIds = new Map<string, string>();
  const created: Prisma.SsoIdentityCreateManyInput[] = [];
  const accounts: Prisma.UserCreateManyInput[] = [];
  // Those here before, written together below: what changes of their User, and of their identity.
  const people: Parameters<typeof updatePeople>[1] = [];
  const identities: Parameters<typeof updateIdentities>[1] = [];
  // Whose companies change, set once their users exist.
  const companies: { user: UserDetails; text: PropertyValue | undefined }[] = [];
  // In one order too, so two syncs adding the same new users can't deadlock on their inserts.
  for (const user of [...users].sort((a, b) => (a.externalId < b.externalId ? -1 : a.externalId > b.externalId ? 1 : 0))) {
    // Lowercase, so a reader signing in by email finds them (portal-access.ts readerOf).
    const email = user.email === null ? null : user.email?.toLowerCase();
    const row = existing.get(user.externalId);
    const { properties, dropped } = mergeProperties(storedProperties(row?.properties ?? {}), user.properties ?? {});
    if (strict && dropped.length > 0) {
      throw new TooManyProperties(user.externalId);
    }
    // Never kept, for someone new or known: Prisma drops a key of this name from JSON it writes (createMany below), raw SQL doesn't.
    delete properties["__proto__"];
    // Their `groups` property in its old column too, for instances from before it (see SsoIdentity.legacyGroups).
    const legacyGroups = user.properties && "groups" in user.properties ? groupsOf(properties.groups) : undefined;
    if (user.companies || (user.properties && "company" in user.properties)) {
      companies.push({ user, text: properties.company });
    }
    if (row) {
      userIds.set(user.externalId, row.userId);
      // A new address, and still no name given: one made up from the old address is made up from the new one
      // (never taken for a name they gave, as the widget's greeting would: widget-home.ts portalReaderHome).
      // In any case (an SSO token's address keeps its own: server/auth/sso.ts). A name their app gave that is just
      // the old address's first part can't be told from one made up, and follows too, as the greeting reads it.
      const follows = user.name === undefined && email !== undefined && email !== row.email;
      if (user.name !== undefined || user.image !== undefined || follows) {
        people.push({ id: row.userId, name: user.name, image: user.image, ...(follows && { oldMadeUp: madeUpName(row.email), madeUp: madeUpName(email) }) });
      }
      if (email !== undefined || user.properties !== undefined) {
        identities.push({
          id: row.id,
          email: email === undefined ? row.email : email,
          properties: JSON.stringify(properties),
          legacyGroups: legacyGroups ? JSON.stringify(legacyGroups) : null,
        });
      }
      continue;
    }
    const userId = randomUUID();
    userIds.set(user.externalId, userId);
    accounts.push({
      id: userId,
      name: user.name ?? madeUpName(email),
      image: user.image ?? null,
      email: placeholderEmail(projectId, user.externalId),
    });
    created.push({ projectId, externalId: user.externalId, userId, email: email ?? null, properties, legacyGroups });
  }
  await updatePeople(tx, people);
  await updateIdentities(tx, identities);
  await tx.user.createMany({ data: accounts });
  await tx.ssoIdentity.createMany({ data: created });
  // The text ones all first, in one order (companiesNamed), so two syncs making the same new ones can't deadlock.
  const texts = companies.filter(({ user }) => !user.companies).map(({ text }) => textCompanyName(text));
  const named = await companiesNamed(tx, projectId, texts.filter((name) => name !== null));
  await setTextCompanies(
    tx,
    projectId,
    companies
      .filter(({ user }) => !user.companies)
      .map(({ user, text }) => ({ userId: userIds.get(user.externalId)!, companyId: named.get(textCompanyName(text)?.toLowerCase() ?? "") ?? null })),
  );
  for (const { user } of companies) {
    if (user.companies) {
      await setCompaniesOf(tx, projectId, userIds.get(user.externalId)!, user.companies.source, user.companies.companies);
    }
  }
  return { userIds, created: created.length };
}

/**
 * Sets these Users' names and pictures (each what's given), or the name made up from their new address where theirs is the
 * one made up from the old. In one statement, however many: a call with 1,000 people waits for one answer, not 1,000.
 */
async function updatePeople(tx: Prisma.TransactionClient, people: { id: string; name?: string; image?: string | null; oldMadeUp?: string; madeUp?: string }[]) {
  if (people.length === 0) {
    return;
  }
  // lower() = lower(), not ILIKE, where an address's "_" or "%" matches anything.
  await tx.$executeRaw`
    UPDATE "user" u SET
      name = COALESCE(w.name, CASE WHEN lower(u.name) = lower(w."oldMadeUp") THEN w."madeUp" END, u.name),
      image = CASE WHEN w."setsImage" THEN w.image ELSE u.image END,
      "updatedAt" = CASE WHEN w.name IS NOT NULL OR w."setsImage" THEN ${new Date()}::timestamp ELSE u."updatedAt" END
    FROM unnest(
      ${people.map((one) => one.id)}::text[], ${people.map((one) => one.name ?? null)}::text[], ${people.map((one) => one.image !== undefined)}::boolean[],
      ${people.map((one) => one.image ?? null)}::text[], ${people.map((one) => one.oldMadeUp ?? null)}::text[], ${people.map((one) => one.madeUp ?? null)}::text[]
    ) AS w(id, name, "setsImage", image, "oldMadeUp", "madeUp")
    WHERE u.id = w.id AND (w.name IS NOT NULL OR w."setsImage" OR lower(u.name) = lower(w."oldMadeUp"))`;
}

/** Sets these identities' addresses, properties and (given) legacy groups, both as JSON, in one statement (as updatePeople). */
async function updateIdentities(tx: Prisma.TransactionClient, identities: { id: string; email: string | null; properties: string; legacyGroups: string | null }[]) {
  if (identities.length === 0) {
    return;
  }
  await tx.$executeRaw`
    UPDATE sso_identity s SET
      email = w.email, attributes = w.properties::jsonb, "updatedAt" = ${new Date()}::timestamp,
      groups = CASE WHEN w.groups IS NULL THEN s.groups ELSE ARRAY(SELECT jsonb_array_elements_text(w.groups::jsonb)) END
    FROM unnest(
      ${identities.map((one) => one.id)}::text[], ${identities.map((one) => one.email)}::text[],
      ${identities.map((one) => one.properties)}::text[], ${identities.map((one) => one.legacyGroups)}::text[]
    ) AS w(id, email, properties, groups)
    WHERE s.id = w.id`;
}

/** The User for someone from a project's app (see syncUsers), created on first sight. Used by SSO sign-ins and by API calls made on someone's behalf. */
export async function upsertProjectUser(projectId: string, externalId: string, details: Omit<UserDetails, "externalId">): Promise<string> {
  return (await syncUsers(projectId, [{ ...details, externalId }])).userIds.get(externalId)!;
}
