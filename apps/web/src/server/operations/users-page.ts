import { prisma } from "@tuti/db";
import { projectEmailWaits } from "@tuti/jobs";
import { z } from "zod";

import { isAdminRole } from "@/lib/roles";

import { actingUserId, defineOperation } from "./define";
import { personPanel, personPanelOutput } from "./conversation-person";
import { propertiesInUse, propertyNames } from "./groups";
import { userAccounts } from "./users";

/**
 * Users (the app's page): what it shows besides its lists (users.list, companies.list, changelogSubscribers.list), and a
 * user's own page. The team's; internal.
 */

export const getUsersPage = defineOperation({
  name: "users.page",
  title: "Read the Users page",
  summary: "What the Users page shows beside its lists: its groups, Columns, the properties' formats, and why the changelog isn't emailed to everyone.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({
    /** Owners and admins: they have Columns, and Subscribers' Remove. */
    admin: z.boolean(),
    /** project.update's `propertyFormats`, as stored. */
    propertyFormats: z.unknown(),
    groups: z.array(z.object({ key: z.string(), name: z.string() })),
    /** The properties the table shows, in order: those Columns picked that some user still has. */
    columns: z.array(z.string()),
    /** Every property users have, for Columns (owners and admins only: none for anyone else). */
    properties: z.array(z.string()),
    /** Why Subscribers' emails don't all go: the project's email paused, or its portal private; null when they do. */
    notSending: z.string().nullable(),
  }),
  run: async ({ actor, projectId }) => {
    const [project, member, groups, paused] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { userColumns: true, propertyFormats: true, portalAccess: true } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
      prisma.readerGroup.findMany({ where: { projectId }, orderBy: [{ name: "asc" }, { key: "asc" }], select: { key: true, name: true } }),
      projectEmailWaits(projectId),
    ]);
    const admin = !!member && isAdminRole(member.role);
    const [columns, properties] = await Promise.all([propertiesInUse(projectId, project.userColumns), admin ? propertyNames(projectId) : []]);
    return {
      admin,
      propertyFormats: project.propertyFormats,
      groups,
      columns,
      properties,
      // Paused first: then nothing's sent at all, private or not.
      notSending: paused
        ? "Your project's email is paused, so nothing is sent until it's resumed."
        : project.portalAccess !== "PUBLIC"
          ? "Your portal is private, so its changelog is emailed only to subscribers who can read it."
          : null,
    };
  },
});

export const getUserPage = defineOperation({
  name: "users.person",
  title: "Read a user's page",
  summary: "One of the project's users, by their id in its app: who they are and their properties, beside all their posts, votes and conversations.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  // As the address has it, decoded: an id no user has finds nothing.
  input: z.object({ id: z.string().min(1) }),
  output: z.object({
    user: z.object({ name: z.string(), image: z.string().nullable(), email: z.string().nullable(), panel: personPanelOutput }).nullable(),
  }),
  run: async ({ projectId }, { id }) => {
    const identity = await prisma.ssoIdentity.findUnique({
      where: { projectId_externalId: { projectId, externalId: id } },
      select: { userId: true, email: true, user: { select: { name: true, image: true } } },
    });
    if (!identity) {
      return { user: null };
    }
    // Their app's address, as it asserted it; what they did with every account that is them, as Users counts it.
    const accounts = await userAccounts(projectId, identity);
    const panel = await personPanel(projectId, { userId: identity.userId, email: identity.email, emailVerified: true, accounts }, { all: true });
    return { user: { name: identity.user.name, image: identity.user.image, email: identity.email, panel } };
  },
});
