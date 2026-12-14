import type { Prisma } from "@tuti/db";
import { inGroup, storedRule } from "@tuti/shared/group-conditions";
import { storedProperties } from "@tuti/shared/user-properties";

/**
 * For an account of Tuti's own (signed up with a password, or emailing from its address: inbound.ts userWithAddress), the
 * project's user with its address once it's verified (the oldest, when several share it): the same person, their app's
 * id, properties, groups, companies and activity, as the Inbox list's companies match them (conversationCompanyRecords).
 * The team's accounts too, though that list and Users' counts (accountsOf) leave those out: on the card and in groups
 * it's only who they are. Never for an unverified address, which anyone can type. For the panel beside a conversation
 * (operations/conversation-person.ts) and groupsOf, so the two agree.
 */
export async function appUserOf(tx: Prisma.TransactionClient, projectId: string, userId: string) {
  const account = await tx.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true, deletedAt: true, ssoIdentity: { select: { id: true } } } });
  if (!account?.emailVerified || account.deletedAt || account.ssoIdentity) {
    return null;
  }
  return tx.ssoIdentity.findFirst({
    where: { projectId, email: { equals: account.email, mode: "insensitive" } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { userId: true, externalId: true, email: true, properties: true, createdAt: true, updatedAt: true },
  });
}

/**
 * The project's reader groups by key, with their names and whether a person is in each now: their properties against
 * each group's conditions, as the panel beside the conversation works them out (operations/users.ts, viewsOf). Only one
 * of the project's users has properties: a signed-out visitor, an address that isn't a user's and a portal account are
 * in no group. `address`: a proven address of theirs, whose user (by its email, as portal access goes) counts too, so a
 * second account with the same address is in that user's groups. A Tuti account writing from its own verified address
 * (or with none given) is in the groups of its app user only (appUserOf), as the panel shows them. For workflows'
 * conditions (server/inbox-path.ts) and spam rules' "User in group" (server/spam.ts).
 */
export async function groupsOf(tx: Prisma.TransactionClient, projectId: string, userId: string | null, address?: string | null) {
  const appUser = userId ? await appUserOf(tx, projectId, userId) : null;
  const or = [...(userId ? [{ userId }] : []), ...(address ? [{ email: address }] : [])];
  // Identities' addresses are kept lowercase, as spam.ts gives `address`.
  const identities =
    appUser && (!address || address === appUser.email)
      ? [appUser]
      : or.length
        ? await tx.ssoIdentity.findMany({ where: { projectId, OR: or }, select: { properties: true } })
        : [];
  const properties = identities.map((identity) => storedProperties(identity.properties));
  const groups = await tx.readerGroup.findMany({ where: { projectId }, select: { key: true, name: true, conditions: true, match: true } });
  return new Map(groups.map((group) => [group.key, { name: group.name, in: properties.some((stored) => inGroup(storedRule(group), stored)) }]));
}
