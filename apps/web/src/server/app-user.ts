import { prisma } from "@tuti/db";
import { storedProperties } from "@tuti/shared/user-properties";

import { formatProperty, propertyHeadings, storedPropertyFormats } from "@/lib/property-formats";

/**
 * For an account of Tuti's own (signed up with a password, or emailing from its address: inbound.ts userWithAddress), the
 * project's user with its address once it's verified (the oldest, when several share it): the same person, their app's
 * id, properties, companies and activity, as the Inbox list's companies and Users count them (conversationCompanyRecords,
 * accountsOf), a teammate's own account too. Never for an unverified address, which anyone can type. Its groups on the
 * card are every such user's, as workflows, spam rules and the portal count them (groupsOf).
 */
export async function appUserOf(projectId: string, userId: string) {
  const account = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true, deletedAt: true, ssoIdentity: { select: { id: true } } } });
  if (!account?.emailVerified || account.deletedAt || account.ssoIdentity) {
    return null;
  }
  // Whatever the capitals (an older instance overlapping a deploy may write some, portal-access.ts), as groupsOf
  // matches it; but not by Prisma's insensitive equals alone, which is ILIKE, where an address's "_" or "%" matches anything.
  const address = account.email.toLowerCase();
  const identities = await prisma.ssoIdentity.findMany({
    where: { projectId, email: { equals: address, mode: "insensitive" } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { userId: true, externalId: true, email: true, properties: true, createdAt: true, updatedAt: true },
  });
  return identities.find((identity) => identity.email?.toLowerCase() === address) ?? null;
}

/**
 * What the team's app says about the conversation's person, for an answer or a draft about their case: their app user's properties,
 * labelled and formatted as the Inbox's person panel shows them. Only for someone Tuti knows is them (the conversation's
 * user: signed in through the app, or emailing from an address whose domain proved it, inbound.ts), never for a writer
 * who only has the address of one (the panel's "Not signed in"). Null when there's nothing.
 */
export async function customerOf(projectId: string, userId: string | null): Promise<Record<string, string> | null> {
  if (!userId) {
    return null;
  }
  const [user, project] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { ssoIdentity: { select: { projectId: true, properties: true } } } }),
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { propertyFormats: true } }),
  ]);
  const identity = user?.ssoIdentity?.projectId === projectId ? user.ssoIdentity : await appUserOf(projectId, userId);
  const properties = Object.entries(storedProperties(identity?.properties ?? {}));
  if (properties.length === 0) {
    return null;
  }
  const formats = storedPropertyFormats(project.propertyFormats);
  const headings = propertyHeadings(formats, properties.map(([key]) => key));
  return Object.fromEntries(properties.map(([key, value]) => [headings.get(key)!, formatProperty(formats, key, value)]));
}
