import { prisma } from "@tuti/db";

import { storedProperties } from "@tuti/shared/user-properties";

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
 * named as the oldest such company names itself (as companies.list does), in the order they joined, never a deleted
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
    const records = userIds.length
      ? // Only these people's companies, each named by one lookup on the index of names (lowercase): its writers keep
        // names trimmed (companyName, textCompanyName), so the cost follows the page, not the project's companies.
        await prisma.$queryRaw<{ userId: string; name: string; domain: string | null }[]>`
          WITH theirs AS (
            SELECT m."userId", m."createdAt" AS joined, c.id, c.name, c.domain, c."createdAt", lower(btrim(c.name)) AS key
            FROM company_member m JOIN company c ON c.id = m."companyId"
              JOIN "user" u ON u.id = m."userId" AND u."deletedAt" IS NULL
            WHERE c."projectId" = ${projectId} AND m."userId" = ANY(${userIds}::text[])
          )
          SELECT t."userId", n.name, (array_agg(t.domain ORDER BY t."createdAt", t.id) FILTER (WHERE t.domain IS NOT NULL))[1] AS domain
          FROM theirs t CROSS JOIN LATERAL (
            SELECT coalesce(
              (SELECT name FROM company WHERE "projectId" = ${projectId} AND lower(name) = t.key ORDER BY "createdAt", id LIMIT 1),
              btrim(t.name)
            ) AS name
          ) n
          GROUP BY t."userId", n.name
          ORDER BY t."userId", min(t.joined), n.name`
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
