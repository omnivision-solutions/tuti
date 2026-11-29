import { type TeamRole, prisma } from "@tuti/db";
import { cache } from "react";

import { hashInvitationToken } from "@tuti/jobs";

/**
 * An invite link's state for its page: usable, or not, the same whether the token is unknown, used, revoked or expired
 * (and no project named), so the page says nothing about tokens that don't work or the projects they were for.
 */
export type InvitationState = { status: "unavailable" } | { status: "valid"; projectName: string; projectSlug: string; role: TeamRole; email: string | null };

/** Looks up an invite link for the accept page; once per request (the page and its metadata both ask). */
export const getInvitation = cache(async (token: string): Promise<InvitationState> => {
  const invitation = await prisma.invitation.findUnique({
    where: { tokenHash: hashInvitationToken(token) },
    select: {
      email: true,
      role: true,
      expiresAt: true,
      acceptedAt: true,
      revokedAt: true,
      project: { select: { name: true, slug: true } },
    },
  });
  if (!invitation || invitation.revokedAt || invitation.acceptedAt || invitation.expiresAt < new Date()) {
    return { status: "unavailable" };
  }
  return {
    status: "valid",
    projectName: invitation.project.name,
    projectSlug: invitation.project.slug,
    role: invitation.role,
    email: invitation.email,
  };
});

/**
 * Pending invites addressed to this account, for the dashboard. Only once its email
 * is verified (anyone can sign up with any address), and not for projects it's on.
 */
export async function pendingInvitationsFor(user: { id: string; email: string; emailVerified: boolean }) {
  if (!user.emailVerified) {
    return [];
  }
  return prisma.invitation.findMany({
    where: {
      email: user.email.toLowerCase(),
      acceptedAt: null,
      revokedAt: null,
      expiresAt: { gt: new Date() },
      // Not one an import made that the team hasn't sent yet.
      sentAt: { not: null },
      project: { team: { none: { userId: user.id } } },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, role: true, project: { select: { name: true } }, createdBy: { select: { name: true } } },
  });
}

/** Whether `userId` is on the team of the project an invite link is for (its page then offers to open it). */
export async function onTeam(userId: string, projectSlug: string): Promise<boolean> {
  return (await prisma.teamMember.count({ where: { userId, project: { slug: projectSlug } } })) > 0;
}
