import type { Prisma } from "@tuti/db";
import { inGroup, storedRule } from "@tuti/shared/group-conditions";
import { storedProperties } from "@tuti/shared/user-properties";

/**
 * The project's reader groups by key, with their names and whether a person is in each now: their properties against
 * each group's conditions, as the panel beside the conversation works them out (operations/users.ts, viewsOf). Only one
 * of the project's users has properties: a signed-out visitor, an address that isn't a user's and a portal account are
 * in no group. `address`: a proven address of theirs, whose user (by its email, as portal access goes) counts too, so a
 * second account with the same address is in that user's groups. Without one, a Tuti account's own verified address is
 * (as the panel matches it: conversation-person.ts appUserOf). For workflows' conditions (server/inbox-path.ts) and
 * spam rules' "User in group" (server/spam.ts).
 */
export async function groupsOf(tx: Prisma.TransactionClient, projectId: string, userId: string | null, address?: string | null) {
  if (userId && !address) {
    const account = await tx.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true, deletedAt: true } });
    address = account?.emailVerified && !account.deletedAt ? account.email : null;
  }
  // Whatever the capitals (an older instance overlapping a deploy may write some, portal-access.ts), but not by Prisma's
  // insensitive equals alone, which is ILIKE, where an address's "_" or "%" matches anything.
  const lower = address?.toLowerCase();
  const or = [...(userId ? [{ userId }] : []), ...(lower ? [{ email: { equals: lower, mode: "insensitive" as const } }] : [])];
  const identities = or.length
    ? (await tx.ssoIdentity.findMany({ where: { projectId, OR: or }, select: { userId: true, email: true, properties: true } })).filter(
        (identity) => identity.userId === userId || identity.email?.toLowerCase() === lower,
      )
    : [];
  const properties = identities.map((identity) => storedProperties(identity.properties));
  const groups = await tx.readerGroup.findMany({ where: { projectId }, select: { key: true, name: true, conditions: true, match: true } });
  return new Map(groups.map((group) => [group.key, { name: group.name, in: properties.some((stored) => inGroup(storedRule(group), stored)) }]));
}
