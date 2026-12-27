import { Prisma, type TeamRole, prisma } from "@tuti/db";
import { aiPausedRead, lockProject, pendingInvitation } from "@tuti/jobs";
import { creditFeatures, effectivePlan, emailsSpendCredits, teamLimit, trialState } from "@tuti/shared";
import { z } from "zod";

import { oneTool } from "@/lib/import-parts";
import { canAssignRole, canManageTeamMember, isAdminRole } from "@/lib/roles";

import { logEvents } from "../conversation-events";
import { portalAddress } from "../custom-domains";
import { withLockRetries } from "../lock-retries";
import { teamRoleIn } from "../membership";
import { type Actor, defineOperation, OperationError } from "./define";
import { PRODUCTS } from "./products";

/**
 * Settings → Team (docs/plan.md): the team, roles, removing someone and leaving. Internal: the page's own reads
 * and saves, by a signed-in person (a key's creator doesn't manage the team through it).
 */

const ROLES = ["OWNER", "ADMIN", "MEMBER"] as const;

/** The person acting: refused for a key, which doesn't manage the team. */
export function person(actor: Actor, doing: string): string {
  if (actor.kind !== "user") {
    throw new OperationError(403, "people_only", `Only a signed-in teammate ${doing}`);
  }
  return actor.userId;
}

/** Internal: Settings' own role, for where Settings opens (General for owners and admins, Team for the rest). */
export const getSettingsRole = defineOperation({
  name: "settings.role",
  title: "Get your role",
  summary: "Settings: the caller's role on the project's team, for which page Settings opens on.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({ role: z.enum(ROLES) }),
  run: async ({ actor, projectId }) => {
    const role = await teamRoleIn(prisma, projectId, person(actor, "opens Settings"));
    if (!role) {
      throw new OperationError(403, "forbidden", "You're not on this project's team");
    }
    return { role };
  },
});

/**
 * Internal: every project page's frame (the project's layout): its name (the tab's title), the caller's role, the portal's
 * address (⌘K's New post), a free trial's days or its end, what's paused while the project has no credits, and the products
 * it has off (their pages, sidebar sections and Settings go: docs/plan.md, ST39).
 */
export const getProjectShell = defineOperation({
  name: "project.shell",
  title: "Get the project's frame",
  summary: "The project's name and portal address, the caller's role, its trial, what's paused without credits, and the products it has off.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({
    name: z.string(),
    role: z.enum(ROLES),
    portalUrl: z.string(),
    trial: z.object({ endsAt: z.string(), ended: z.boolean() }).nullable(),
    // What's paused ("AI answers, … are paused"), or null.
    paused: z.string().nullable(),
    productsOff: z.array(z.enum(PRODUCTS)),
  }),
  run: async ({ actor, projectId }) => {
    const [role, project] = await Promise.all([
      teamRoleIn(prisma, projectId, person(actor, "opens the project")),
      // The plan as stored (trialEndsAt selected: see @tuti/db).
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, name: true, plan: true, planStatus: true, trialEndsAt: true, productsOff: true } }),
    ]);
    if (!role) {
      throw new OperationError(403, "forbidden", "You're not on this project's team");
    }
    const trial = trialState(project);
    return {
      name: project.name,
      role,
      portalUrl: await portalAddress(project.slug),
      trial: trial && { endsAt: trial.endsAt.toISOString(), ended: trial.ended },
      // A read gives no free credits (aiPausedRead): a project not given them yet isn't paused.
      paused: (await aiPausedRead(projectId)) ? `${creditFeatures(emailsSpendCredits(project.plan))} are paused` : null,
      productsOff: project.productsOff,
    };
  },
});

/**
 * Internal: Settings → Team: the team (each member's name, email and picture: the team sees each other), the
 * caller's role and the roles they may give; for owners and admins, the invites still pending (sent, and an import's
 * unsent ones), the tool those came from and the plan's room.
 */
export const getTeamSettings = defineOperation({
  name: "settings.team",
  title: "Get the team",
  summary: "Settings → Team: the team, the caller's role, and for owners and admins the pending invites and the plan's room.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({
    me: z.object({ userId: z.string(), role: z.enum(ROLES) }),
    project: z.object({ name: z.string(), plan: z.string().nullable() }),
    members: z.array(z.object({ id: z.string(), role: z.enum(ROLES), userId: z.string(), user: z.object({ name: z.string(), email: z.string(), image: z.string().nullable() }) })),
    invitations: z.array(
      z.object({
        id: z.string(),
        email: z.string().nullable(),
        role: z.enum(ROLES),
        expiresAt: z.string(),
        sentAt: z.string().nullable(),
        createdAt: z.string(),
        createdBy: z.object({ name: z.string() }),
      }),
    ),
    tool: z.string().nullable(),
    limit: z.number().nullable(),
  }),
  run: async ({ actor, projectId }) => {
    const userId = person(actor, "opens Team");
    const [role, members, project] = await Promise.all([
      teamRoleIn(prisma, projectId, userId),
      prisma.teamMember.findMany({
        where: { projectId },
        orderBy: [{ createdAt: "asc" }],
        select: { id: true, role: true, userId: true, user: { select: { name: true, email: true, image: true } } },
      }),
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true, plan: true, trialEndsAt: true } }),
    ]);
    if (!role) {
      throw new OperationError(403, "forbidden", "You're not on this project's team");
    }
    const invitations = isAdminRole(role)
      ? await prisma.invitation.findMany({
          where: { projectId, ...pendingInvitation() },
          orderBy: { createdAt: "desc" },
          select: { id: true, email: true, role: true, expiresAt: true, sentAt: true, createdAt: true, createdBy: { select: { name: true } } },
        })
      : [];
    // The tool they came from, by the import's record of each pending one (docs/plan.md, Switching from Featurebase).
    const tool = oneTool(
      (await prisma.importedRecord.findMany({ where: { projectId, kind: "invite", localId: { in: invitations.map((invitation) => invitation.id) } }, select: { source: true } })).map(
        (record) => record.source,
      ),
    );
    // The plan in effect (a trial's while it lasts), as Invite counts the room.
    const plan = effectivePlan(project.plan, project.trialEndsAt);
    return { me: { userId, role }, project: { name: project.name, plan }, members, invitations, tool: tool ?? null, limit: teamLimit(plan) };
  },
});

/** A project must always keep at least one owner. Counted under the project's lock. */
async function isLastOwner(tx: Prisma.TransactionClient, projectId: string, role: TeamRole): Promise<boolean> {
  if (role !== "OWNER") {
    return false;
  }
  return (await tx.teamMember.count({ where: { projectId, role: "OWNER" } })) <= 1;
}

/**
 * Runs a change to the team under the project's lock, deciding it on roles read under it: two changes at once (two
 * owners stepping each other down) can't both pass on what each read before the other, and inviting and sending, which
 * check the sender's role under it, can't slip in between. Waits up to a minute, as the lock's other holders do (an
 * import's page, an invite being accepted); still waiting then, nothing changes. `before`: long work of the same
 * transaction that needn't hold the lock, done before taking it (every other save in the project waits for the lock).
 */
export async function underLock<T>(projectId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>, before?: (tx: Prisma.TransactionClient) => Promise<void>): Promise<T> {
  try {
    return await prisma.$transaction(async (tx) => {
      await before?.(tx);
      await lockProject(tx, projectId);
      return fn(tx);
    }, { timeout: 60_000 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2028") {
      throw new OperationError(409, "busy", "Something else is changing this project right now. Try again in a minute.");
    }
    throw error;
  }
}

/**
 * Invites `userId` sent that could still be accepted. Not an import's still unsent: they're the team's to review, and
 * whoever sends one becomes its sender. Not expired ones: nobody can use them, and Change role's toast counts the rest.
 */
const sentPending = (projectId: string, userId: string) =>
  ({ projectId, createdById: userId, acceptedAt: null, revokedAt: null, sentAt: { not: null }, expiresAt: { gt: new Date() } }) satisfies Prisma.InvitationWhereInput;

const memberNotFound = () => new OperationError(404, "not_found", "Team member not found");

/** The team member `memberId` in this project. */
async function teamMember(projectId: string, memberId: string) {
  const target = await prisma.teamMember.findFirst({ where: { id: memberId, projectId }, select: { id: true, userId: true } });
  if (!target) {
    throw memberNotFound();
  }
  return target;
}

/**
 * Internal: Team' role dropdown. The invites the member sent for roles they can't give any more go with it:
 * nobody joins on the strength of a role they've lost (`cancelledInvites`: how many, for the toast to say so).
 */
export const changeTeamRole = defineOperation({
  name: "team.changeRole",
  title: "Change a teammate's role",
  summary: "Change a team member's role (as far as the caller may), keeping an owner; the invites they sent for roles they lose go.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({ memberId: z.string().max(100), role: z.enum(ROLES) }),
  output: z.object({ cancelledInvites: z.number().optional() }),
  run: async ({ actor, projectId }, { memberId, role: newRole }) => {
    const actorId = person(actor, "changes roles");
    const target = await teamMember(projectId, memberId);
    const cantGive = ROLES.filter((r) => !canAssignRole(newRole, r));
    return underLock(projectId, async (tx) => {
      const me = await teamRoleIn(tx, projectId, actorId);
      const them = await teamRoleIn(tx, projectId, target.userId);
      if (!them) {
        throw memberNotFound();
      }
      if (!me || !canManageTeamMember(me, them) || !canAssignRole(me, newRole)) {
        throw new OperationError(403, "forbidden", "You don't have permission to make that change");
      }
      if (newRole !== "OWNER" && (await isLastOwner(tx, projectId, them))) {
        throw new OperationError(409, "last_owner", "A project needs at least one owner. Make someone else an owner first.");
      }
      await tx.teamMember.update({ where: { id: target.id }, data: { role: newRole } });
      const cancelled = await tx.invitation.updateMany({ where: { ...sentPending(projectId, target.userId), role: { in: cantGive } }, data: { revokedAt: new Date() } });
      return cancelled.count > 0 ? { cancelledInvites: cancelled.count } : {};
    });
  },
});

/**
 * Takes `userId` off the team, if `actorId` (them, leaving, or whoever removes them) still may; the conversations
 * assigned to them become unassigned, the posts they owned have no owner, and the API keys they created are revoked
 * (they'd stop working anyway, without a role; revoked, they come off Settings → MCP & API and stay dead if the person
 * is invited back), as are the invites they sent. `refused` says why it may not.
 */
async function removeFromTeam(
  projectId: string,
  userId: string,
  actorId: string,
  refused: { gone: OperationError; permission: OperationError; lastOwner: string },
  memberId?: string,
) {
  const check = async (tx: Prisma.TransactionClient) => {
    const me = await teamRoleIn(tx, projectId, actorId);
    const them = await teamRoleIn(tx, projectId, userId);
    // The membership asked about, still there under the lock (`memberId`): not one made since, by them leaving and
    // joining again while this waited.
    const still = memberId === undefined || (await tx.teamMember.count({ where: { id: memberId, projectId, userId } })) === 1;
    if (!me || !them || !still) {
      throw refused.gone;
    }
    if (actorId !== userId && !canManageTeamMember(me, them)) {
      throw refused.permission;
    }
    if (await isLastOwner(tx, projectId, them)) {
      throw new OperationError(409, "last_owner", refused.lastOwner);
    }
  };
  // Each one unassigned, in its Activity (W16), credited to whoever removed them (them, leaving), with why.
  // The ones this update changed: one reassigned meanwhile isn't, and gets no row.
  const unassign = async (tx: Prisma.TransactionClient) => {
    const assigned = await tx.conversation.updateManyAndReturn({ where: { projectId, assigneeId: userId }, data: { assigneeId: null, heldById: null }, select: { id: true } });
    await logEvents(tx, assigned.map(({ id }) => id), [{ kind: "assignee", actor: "teammate", actorId, details: { assigneeId: null, left: userId } }]);
  };
  const remove = async (tx: Prisma.TransactionClient) => {
    await check(tx);
    await tx.teamMember.delete({ where: { projectId_userId: { projectId, userId } } });
    // Those assigned to them since.
    await unassign(tx);
    await tx.post.updateMany({ where: { projectId, ownerId: userId }, data: { ownerId: null } });
    await tx.apiKey.updateMany({ where: { projectId, createdById: userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.invitation.updateMany({ where: sentPending(projectId, userId), data: { revokedAt: new Date() } });
  };
  // Unassigned before the project is locked, not under it: thousands take seconds, while every other save in the project
  // would wait. One transaction still, so a refusal or a crash leaves them assigned to someone on the team. What locks the
  // project first and then conversations already there can deadlock with it. Postgres aborts either, and each runs again:
  // deleting the project, removing its sample content, an import's page, and a placeholder's handover (joining by invite,
  // verifying the address later).
  await withLockRetries(() =>
    underLock(projectId, remove, async (tx) => {
      await check(tx);
      await unassign(tx);
    }),
  );
}

/** Internal: Team' Remove on a teammate's row. */
export const removeTeamMember = defineOperation({
  name: "team.remove",
  title: "Remove a teammate",
  summary: "Take a team member off the team (as far as the caller may), keeping an owner: their conversations are unassigned, their keys and invites revoked.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({ memberId: z.string().max(100) }),
  output: z.object({}),
  run: async ({ actor, projectId }, { memberId }) => {
    const actorId = person(actor, "removes teammates");
    const target = await teamMember(projectId, memberId);
    if (target.userId === actorId) {
      throw new OperationError(409, "self", "Use “Leave project” to remove yourself");
    }
    await removeFromTeam(
      projectId,
      target.userId,
      actorId,
      {
        gone: memberNotFound(),
        permission: new OperationError(403, "forbidden", "You don't have permission to remove this team member"),
        lastOwner: "A project needs at least one owner",
      },
      target.id,
    );
    return {};
  },
});

/** Internal: Team' Leave project, on your own row. */
export const leaveTeam = defineOperation({
  name: "team.leave",
  title: "Leave the project",
  summary: "Leave the project's team (not its only owner): your conversations are unassigned, your keys and invites revoked.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "team",
  input: z.object({}),
  output: z.object({}),
  run: async ({ actor, projectId }) => {
    const userId = person(actor, "leaves a project");
    const notOnTeam = () => new OperationError(403, "forbidden", "You're not on this project's team");
    await removeFromTeam(projectId, userId, userId, {
      gone: notOnTeam(),
      permission: notOnTeam(),
      lastOwner: "You're the only owner. Make someone else an owner before leaving.",
    });
    return {};
  },
});
