import type { Prisma } from "@tuti/db";
import { inGroup, storedRule } from "@tuti/shared/group-conditions";
import { storedProperties } from "@tuti/shared/user-properties";

/**
 * The project's reader groups by key, with their names and whether a person is in each now: their properties against
 * each group's conditions, as the panel beside the conversation works them out (operations/users.ts, viewsOf). Only one
 * of the project's users has properties: a signed-out visitor, an address that isn't a user's and a portal account are
 * in no group. For workflows' conditions (server/inbox-path.ts) and spam rules' "User in group" (server/spam.ts).
 */
export async function groupsOf(tx: Prisma.TransactionClient, projectId: string, userId: string | null) {
  const identity = userId ? await tx.ssoIdentity.findFirst({ where: { userId, projectId }, select: { properties: true } }) : null;
  const properties = identity && storedProperties(identity.properties);
  const groups = await tx.readerGroup.findMany({ where: { projectId }, select: { key: true, name: true, conditions: true, match: true } });
  return new Map(groups.map((group) => [group.key, { name: group.name, in: !!properties && inGroup(storedRule(group), properties) }]));
}
