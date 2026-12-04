import { Prisma, prisma } from "@tuti/db";

import { storedProperties } from "@tuti/shared/user-properties";

import { companyKey, companyMembers } from "./operations/users";

type Row = {
  id: string;
  userId: string | null;
  email: string | null;
  emailVerified: boolean;
  user: { email: string; emailVerified: boolean; ssoIdentity: { properties: unknown } | null } | null;
};

export type InboxCompany = { name: string; domain: string | null };

/**
 * The companies each conversation's person is at, by conversation id: one of the project's users, theirs; anyone else
 * (signed in another way, or only an address) with a verified address one of them has, that user's (the oldest's, when
 * several share it), as Users counts them; never for the team's own accounts. Once the project's text companies are
 * brought across (CO1b's `textCompaniesMovedAt`), from the records: each company once by its name trimmed and lowercase,
 * named as the oldest such company names itself, with the oldest such company's domain that has one (companies.list's companyMembers), in the order they joined, never a deleted
 * user's. Until then, Users' `company` property, when it's text. Identities' addresses are kept lowercase.
 */
export async function conversationCompanyRecords(projectId: string, rows: Row[]): Promise<Map<string, InboxCompany[]>> {
  const [members, project] = await Promise.all([
    prisma.teamMember.findMany({ where: { projectId }, select: { userId: true } }),
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { textCompaniesMovedAt: true } }),
  ]);
  const team = new Set(members.map((m) => m.userId));
  const addressOf = (row: Row) =>
    row.user?.ssoIdentity || (row.userId && team.has(row.userId))
      ? undefined
      : row.user
        ? row.user.emailVerified
          ? row.user.email.toLowerCase()
          : undefined
        : row.emailVerified
          ? (row.email ?? undefined)
          : undefined;
  const addresses = rows.flatMap((row) => addressOf(row) ?? []);
  const byAddress = new Map<string, { userId: string; company: unknown }>();
  const identities = addresses.length
    ? await prisma.ssoIdentity.findMany({
        where: { projectId, email: { in: addresses } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { email: true, userId: true, properties: true },
      })
    : [];
  for (const identity of identities) {
    if (!byAddress.has(identity.email!)) {
      byAddress.set(identity.email!, { userId: identity.userId, company: storedProperties(identity.properties).company });
    }
  }
  const companies = new Map<string, InboxCompany[]>();
  if (project.textCompaniesMovedAt) {
    // The project's user each row is: their own account, or the one with their verified address.
    const userOf = new Map(rows.flatMap((row) => {
      const userId = row.user?.ssoIdentity ? row.userId : byAddress.get(addressOf(row) ?? "")?.userId;
      return userId ? [[row.id, userId] as const] : [];
    }));
    const userIds = [...new Set(userOf.values())];
    // Grouped, named and given a domain as companies.list does (companyMembers), for these people only; in the order
    // each joined them (their first membership of that name).
    const records = userIds.length
      ? await prisma.$queryRaw<{ userId: string; name: string; domain: string | null }[]>`
          SELECT s."userId", cm.name, cm.domain
          FROM (${companyMembers(projectId, true, Prisma.sql`SELECT id FROM sso_identity WHERE "projectId" = ${projectId} AND "userId" = ANY(${userIds}::text[])`)}) cm
            JOIN sso_identity s ON s.id = cm.identity
            CROSS JOIN LATERAL (
              SELECT min(m."createdAt") AS joined FROM company_member m JOIN company c ON c.id = m."companyId"
              WHERE m."userId" = s."userId" AND c."projectId" = ${projectId} AND ${companyKey(Prisma.sql`c.name`)} = ${companyKey(Prisma.sql`cm.name`)}
            ) j
          ORDER BY s."userId", j.joined, cm.name`
      : [];
    const byUser = Map.groupBy(records, (r) => r.userId);
    for (const [id, userId] of userOf) {
      const theirs = byUser.get(userId);
      if (theirs) {
        companies.set(id, theirs.map(({ name, domain }) => ({ name, domain })));
      }
    }
    return companies;
  }
  for (const row of rows) {
    const company = row.user?.ssoIdentity ? storedProperties(row.user.ssoIdentity.properties).company : byAddress.get(addressOf(row) ?? "")?.company;
    if (typeof company === "string" && company.trim()) {
      companies.set(row.id, [{ name: company, domain: null }]);
    }
  }
  return companies;
}

/** The Inbox list's company of each conversation's person (conversationCompanyRecords' names, comma-separated), by conversation id. */
export async function conversationCompanies(projectId: string, rows: Row[]): Promise<Map<string, string>> {
  const records = await conversationCompanyRecords(projectId, rows);
  return new Map([...records].map(([id, companies]) => [id, companies.map((c) => c.name).join(", ")]));
}
