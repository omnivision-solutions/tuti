import { Prisma, prisma, type TeamRole } from "@tuti/db";
import { handOverPlaceholders, hashInvitationToken } from "@tuti/jobs";
import { effectivePlan, type PlanKey, teamLimit } from "@tuti/shared";
import { z } from "zod";

import { canAssignRole } from "@/lib/roles";

import { pendingInvitationsFor } from "../invitation-lookup";
import { withLockRetries } from "../lock-retries";
import { type Actor, defineOperation, OperationError } from "./define";

/**
 * Joining a team (`access: "account"`, someone signed in to the app, in no project yet): accepting an invite from its
 * link, or one addressed to the account from the pending invites at the top of /app, and declining those.
 */

const invitationForJoining = {
  id: true,
  email: true,
  role: true,
  projectId: true,
  createdById: true,
  project: { select: { slug: true } },
} as const;

type InvitationForJoining = { id: string; email: string | null; role: TeamRole; projectId: string; createdById: string; project: { slug: string } };

class InvitationUnavailableError extends Error {}

/**
 * The one answer for an invite that can't be used, whatever the reason (unknown, used, revoked, not sent, expired, or
 * claimed meanwhile): as the invite link's page says it, so neither tells a token that was never issued from one that
 * was, nor whom it was for.
 */
const UNAVAILABLE = () => new OperationError(404, "not_found", "This invite link has expired, was already used, or isn't valid. Ask for a new one.");
class TeamFullError extends Error {}

/** Claims the invite (once) and adds the user to the team: the project's slug, to open it. */
async function join(invitation: InvitationForJoining, userId: string) {
  const existing = await prisma.teamMember.findUnique({
    where: { projectId_userId: { projectId: invitation.projectId, userId } },
    select: { id: true },
  });
  if (!existing) {
    try {
      // Run again if Postgres aborts it for its locks: a teammate being taken off holds their conversations, which the
      // placeholders handed over below may still hold too, as it waits for the project (team.remove).
      await withLockRetries(() => prisma.$transaction(
        async (tx) => {
          // The project's lock first, as inviting takes it before the invites, so the two can't deadlock:
          // room on the plan is counted under it, and two people joining at once can't both take the last place.
          const [projectRow] = await tx.$queryRaw<{ plan: PlanKey; trialEndsAt: Date | null }[]>`SELECT "planKey" AS plan, "trialEndsAt" FROM project WHERE id = ${invitation.projectId} FOR UPDATE`;
          const project = projectRow && { plan: effectivePlan(projectRow.plan, projectRow.trialEndsAt) };
          // Claim the invite atomically so it can only be used once.
          const claimed = await tx.invitation.updateMany({
            where: { id: invitation.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() }, sentAt: { not: null } },
            data: { acceptedAt: new Date(), acceptedById: userId },
          });
          // Whoever sent it must still be able to give that role: an invite is no way back in after they're removed or demoted.
          const inviter = await tx.teamMember.findUnique({ where: { projectId_userId: { projectId: invitation.projectId, userId: invitation.createdById } }, select: { role: true } });
          if (claimed.count !== 1 || !inviter || !canAssignRole(inviter.role, invitation.role)) {
            throw new InvitationUnavailableError();
          }
          const limit = project ? teamLimit(project.plan) : null;
          if (limit !== null && (await tx.teamMember.count({ where: { projectId: invitation.projectId } })) >= limit) {
            throw new TeamFullError();
          }
          await tx.teamMember.create({ data: { projectId: invitation.projectId, userId, role: invitation.role } });
          // Placeholders an import made for them (a teammate in the other tool) hand over to them: invited to their address,
          // or with their address verified.
          await handOverPlaceholders(tx, invitation.projectId, userId, Boolean(invitation.email));
          // Waits for an import page's save (the project lock) and moves what the placeholder wrote: as long as the other handover path.
        },
        { timeout: 60_000 },
      ));
    } catch (error) {
      if (error instanceof InvitationUnavailableError) {
        throw UNAVAILABLE();
      }
      if (error instanceof TeamFullError) {
        throw new OperationError(402, "team_full", "This project's team is full on its plan. Ask one of its owners to upgrade it, then try again.");
      }
      // Became a member concurrently (the team row's own unique key): fine. A unique violation anywhere else in the
      // transaction (handing over placeholders) rolled the membership back too: that's a failure, not a join.
      const joinedMeanwhile =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002" &&
        (await prisma.teamMember.count({ where: { projectId: invitation.projectId, userId } })) > 0;
      if (!joinedMeanwhile) {
        throw error;
      }
    }
  }
  return { project: invitation.project.slug };
}

const account = async (userId: string) => prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true, emailVerified: true } });

/**
 * An invite addressed to the account, from the pending ones: only for a verified address (otherwise anyone could sign
 * up as the invitee and take it), and not one that wasn't sent yet (for the team to review first).
 */
async function myInvitation(userId: string, invitationId: string) {
  const user = await account(userId);
  if (!user.emailVerified) {
    return null;
  }
  return prisma.invitation.findFirst({ where: { id: invitationId, email: user.email.toLowerCase(), sentAt: { not: null } }, select: invitationForJoining });
}

/** The account acting (the router lets only someone signed in to the app through: authorize's `account`). */
const accountOnly = (actor: Actor) => {
  if (actor.kind !== "user") {
    throw new OperationError(403, "people_only", "Only someone signed in to the app can do this");
  }
  return actor.userId;
};

/** Internal: the invites addressed to the account, at the top of every /app page (pendingInvitationsFor). */
export const listMyInvitations = defineOperation({
  name: "invitations.mine",
  title: "List your invites",
  summary: "Invites addressed to the signed-in account (its address verified), to projects it isn't on.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "account",
  input: z.object({}),
  output: z.object({
    invitations: z.array(z.object({ id: z.string(), role: z.enum(["OWNER", "ADMIN", "MEMBER"]), project: z.object({ name: z.string() }), createdBy: z.object({ name: z.string() }) })),
  }),
  run: async ({ actor }) => ({ invitations: await pendingInvitationsFor(await account(accountOnly(actor))) }),
});

/** Internal: "Accept invite" on an invite link's page (an invite with an address: only that address's account). */
export const acceptInvitation = defineOperation({
  name: "invitations.accept",
  title: "Accept an invite",
  summary: "Join the team an invite link is for: the project's slug, to open it.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "account",
  errors: [402, 404],
  input: z.object({ token: z.string().max(512) }),
  output: z.object({ project: z.string() }),
  run: async ({ actor }, { token }) => {
    const user = await account(accountOnly(actor));
    const found = await prisma.invitation.findUnique({
      where: { tokenHash: hashInvitationToken(token) },
      select: { ...invitationForJoining, acceptedAt: true, revokedAt: true, sentAt: true, expiresAt: true },
    });
    // One that can't be used reads as one that doesn't exist, before anything about whom it's for (UNAVAILABLE): used,
    // revoked, not sent, expired, or from someone who can no longer give its role (removed or demoted since). join checks
    // it all again in its transaction.
    const inviter =
      found && (await prisma.teamMember.findUnique({ where: { projectId_userId: { projectId: found.projectId, userId: found.createdById } }, select: { role: true } }));
    if (!found || found.acceptedAt || found.revokedAt || !found.sentAt || found.expiresAt <= new Date() || !inviter || !canAssignRole(inviter.role, found.role)) {
      throw UNAVAILABLE();
    }
    const invitation = found;
    if (invitation.email && invitation.email !== user.email.toLowerCase()) {
      throw new OperationError(403, "forbidden", `This invite is for ${invitation.email}. Sign in with that email to accept it.`);
    }
    // Accepting doesn't verify the address: whoever invited them has the link too (it's shown to copy), so it isn't proof of the inbox.
    return join(invitation, user.id);
  },
});

/** Internal: "Accept" on an invite addressed to the account (invitations.mine). */
export const acceptMyInvitation = defineOperation({
  name: "invitations.acceptMine",
  title: "Accept an invite to you",
  summary: "Join the team of an invite addressed to the signed-in account: the project's slug, to open it.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "account",
  errors: [402, 404],
  input: z.object({ id: z.string().max(100) }),
  output: z.object({ project: z.string() }),
  run: async ({ actor }, { id }) => {
    const userId = accountOnly(actor);
    const invitation = await myInvitation(userId, id);
    if (!invitation) {
      throw new OperationError(404, "not_found", "Invite not found");
    }
    return join(invitation, userId);
  },
});

/** Internal: "Decline" on an invite addressed to the account: it can't be used any more. */
export const declineMyInvitation = defineOperation({
  name: "invitations.decline",
  title: "Decline an invite to you",
  summary: "Decline an invite addressed to the signed-in account: it can't be used any more.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "account",
  errors: [404],
  input: z.object({ id: z.string().max(100) }),
  output: z.object({}),
  run: async ({ actor }, { id }) => {
    const invitation = await myInvitation(accountOnly(actor), id);
    if (!invitation) {
      throw new OperationError(404, "not_found", "Invite not found");
    }
    await prisma.invitation.updateMany({ where: { id: invitation.id, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
    return {};
  },
});
