"use server";

import { Prisma, prisma, type TeamRole } from "@tuti/db";
import { emailConfigured, inviteEmail, sendEmail } from "@tuti/email";
import { DAILY_INVITE_LIMIT, generateInvitationToken, handOverPlaceholders, hashInvitationToken, invitationExpiry, lockProject, pendingInvitation, teamPlacesTaken, UNSENT_EXPIRY } from "@tuti/jobs";
import { effectivePlan, log, planDisplay, type PlanKey, teamLimit, upgradeFor } from "@tuti/shared";
import { refresh, revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { appUrl } from "@/lib/hosts";
import { canAssignRole, isAdminRole, ROLE_LABELS } from "@/lib/roles";

import { getMembership, teamRoleIn } from "./membership";
import { getAccountSession, getSession } from "./session";

type Result = { error?: string };

/** Accepts an invite from its link (email invites only for that address). */
export async function acceptInvitation(token: string): Promise<Result> {
  const session = await getAccountSession();
  if (!session) {
    return { error: "Sign in to accept this invite" };
  }
  const invitation = await prisma.invitation.findUnique({
    where: { tokenHash: hashInvitationToken(token) },
    select: invitationForJoining,
  });
  if (!invitation) {
    return { error: "This invite link isn't valid" };
  }
  if (invitation.email && invitation.email !== session.user.email.toLowerCase()) {
    return { error: `This invite is for ${invitation.email}. Sign in with that email to accept it.` };
  }
  // Accepting doesn't verify the address: whoever invited them has the link too (it's shown to copy), so it isn't proof of the inbox.
  return join(invitation, session.user.id);
}

/**
 * Invites addressed to the signed-in account, listed on the dashboard. Only for
 * verified addresses: otherwise anyone could sign up as the invitee and take them.
 */
async function myInvitation(invitationId: string) {
  const session = await getAccountSession();
  if (!session?.user.emailVerified) {
    return null;
  }
  // Not one that wasn't sent yet: it's for the team to review first.
  const invitation = await prisma.invitation.findFirst({
    where: { id: invitationId, email: session.user.email.toLowerCase(), sentAt: { not: null } },
    select: invitationForJoining,
  });
  return invitation ? { invitation, userId: session.user.id } : null;
}

/** Accepts an invite from the dashboard's pending invitations. */
export async function acceptInvitationById(invitationId: string): Promise<Result> {
  const mine = await myInvitation(invitationId);
  if (!mine) {
    return { error: "Invite not found" };
  }
  return join(mine.invitation, mine.userId);
}

/** "Decline" on the dashboard: the invite can't be used any more. */
export async function declineInvitation(invitationId: string): Promise<Result> {
  const mine = await myInvitation(invitationId);
  if (!mine) {
    return { error: "Invite not found" };
  }
  await prisma.invitation.updateMany({
    where: { id: mine.invitation.id, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  refresh();
  return {};
}

const invitationForJoining = {
  id: true,
  email: true,
  role: true,
  projectId: true,
  createdById: true,
  project: { select: { slug: true } },
} as const;

type InvitationForJoining = { id: string; email: string | null; role: TeamRole; projectId: string; createdById: string; project: { slug: string } };

/** Claims the invite (once) and adds the user to the team, then opens the project. */
async function join(invitation: InvitationForJoining, userId: string) {
  const existing = await prisma.teamMember.findUnique({
    where: { projectId_userId: { projectId: invitation.projectId, userId } },
    select: { id: true },
  });
  if (!existing) {
    try {
      await prisma.$transaction(async (tx) => {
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
      }, { timeout: 60_000 });
    } catch (error) {
      if (error instanceof InvitationUnavailableError) {
        return { error: "This invite has expired, was revoked, or was already used" };
      }
      if (error instanceof TeamFullError) {
        return { error: "This project's team is full on its plan. Ask one of its owners to upgrade it, then try again." };
      }
      // Became a member concurrently: fine.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
        throw error;
      }
    }
  }
  // The /app layout lists your projects; refresh it before navigating.
  revalidatePath("/app", "layout");
  redirect(`/app/${invitation.project.slug}`);
}

class InvitationUnavailableError extends Error {}
class TeamFullError extends Error {}
