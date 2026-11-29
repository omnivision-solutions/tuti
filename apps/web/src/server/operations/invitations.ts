import { type Prisma, prisma, type TeamRole } from "@tuti/db";
import { emailConfigured, inviteEmail, sendEmail } from "@tuti/email";
import { DAILY_INVITE_LIMIT, generateInvitationToken, hashInvitationToken, invitationExpiry, lockProject, pendingInvitation, teamPlacesTaken, UNSENT_EXPIRY } from "@tuti/jobs";
import { effectivePlan, log, planDisplay, type PlanKey, teamLimit, upgradeFor } from "@tuti/shared";
import { z } from "zod";

import { appUrl } from "@/lib/hosts";
import { canAssignRole, isAdminRole, ROLE_LABELS } from "@/lib/roles";

import { teamRoleIn } from "../membership";
import { defineOperation, OperationError } from "./define";
import { person, underLock } from "./team";

/** Settings → Team & roles' invites (docs/plan.md). Internal: the page's own saves, by a signed-in person. */

const ROLES = ["OWNER", "ADMIN", "MEMBER"] as const;

/** Said when a project's plan has no room for another team member. */
const teamFull = (plan: PlanKey, limit: number) =>
  [`Projects on the ${planDisplay(plan).name} plan have up to ${limit} team members, invites included.`, upgradeFor(plan, teamLimit, " in Settings → Billing to invite more.")]
    .filter(Boolean)
    .join(" ");

const DAILY_LIMIT = `You can send up to ${DAILY_INVITE_LIMIT} invites a day. Try again tomorrow.`;

/**
 * Whether the last day's invites are used up (DAILY_INVITE_LIMIT), the project's or the sender's across all their
 * projects (projects are free to make): inviting emails any address, so it's capped. Links only copied (`emailed`
 * false) don't count. Takes the sender's lock, after the project's, so two of their invites at once (in different
 * projects too) can't both take the last place.
 */
async function dayIsFull(tx: Prisma.TransactionClient, projectId: string, senderId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(8, hashtext(${senderId}))`;
  const today = { sentAt: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) }, emailed: true };
  return (
    (await tx.invitation.count({ where: { projectId, ...today } })) >= DAILY_INVITE_LIMIT ||
    (await tx.invitation.count({ where: { createdById: senderId, ...today } })) >= DAILY_INVITE_LIMIT
  );
}

/** Emails an invite's link from `inviter` (replies reach them); false when the email couldn't be sent. */
async function emailInvite({ to, role, url, inviter, projectName }: { to: string; role: TeamRole; url: string; inviter: { name: string; email: string }; projectName: string }) {
  try {
    await sendEmail({ to, replyTo: inviter.email, ...inviteEmail({ inviterName: inviter.name, projectName, roleLabel: ROLE_LABELS[role], url }) });
    return true;
  } catch (error) {
    log.error("Sending the invite email failed", { error });
    return false;
  }
}

/** The person inviting, and the project, for the invite's email. */
const inviterAndProject = (userId: string, projectId: string) =>
  Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true } }),
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true } }),
  ]);

/**
 * Internal: Team & roles' Invite people: they get an email with a single-use link, which only an account with that
 * email can accept. The link is also returned (once) to copy, for installs without email. A new invite to the same
 * address replaces the pending one.
 */
export const createInvitation = defineOperation({
  name: "invitations.create",
  title: "Invite someone",
  summary: "Invite someone to the team by email (a role the caller may give), within the plan's room and the day's cap; the link comes back once.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({ email: z.string().trim().toLowerCase().max(320).pipe(z.email("Enter a valid email address")), role: z.enum(ROLES) }),
  output: z.object({ url: z.string(), emailSent: z.boolean() }),
  run: async ({ actor, projectId }, { email, role }) => {
    const userId = person(actor, "invites people");
    const myRole = await teamRoleIn(prisma, projectId, userId);
    if (!myRole || !canAssignRole(myRole, role)) {
      throw new OperationError(403, "forbidden", "You can't invite people with that role");
    }
    const onTeam = await prisma.teamMember.findFirst({ where: { projectId, user: { email: { equals: email, mode: "insensitive" } } }, select: { id: true } });
    if (onTeam) {
      throw new OperationError(409, "on_team", `${email} is already on the team`);
    }
    // Who invites and to what, read before the invite is made: a failure here leaves the pending one as it was.
    const [inviter, project] = await inviterAndProject(userId, projectId);
    // No email on this server: link-only, which neither is emailed nor counts toward the day's cap.
    const mailing = emailConfigured();
    const token = generateInvitationToken();
    const full = await prisma.$transaction(async (tx) => {
      // Room on the plan for members and invites still pending (a new invite to the same address replaces its own),
      // counted under the project's lock, so two invites at once can't both take the last place.
      const [projectRow] = await tx.$queryRaw<{ plan: PlanKey; trialEndsAt: Date | null }[]>`SELECT "planKey" AS plan, "trialEndsAt" FROM project WHERE id = ${projectId} FOR UPDATE`;
      const room = projectRow && { plan: effectivePlan(projectRow.plan, projectRow.trialEndsAt) };
      // Their role again, under that lock: taking someone off the team or changing their role takes it too, then revokes their invites.
      const me = await teamRoleIn(tx, projectId, userId);
      if (!me || !canAssignRole(me, role)) {
        return "role" as const;
      }
      // The day's cap too, under that lock: an import's invites being sent at the same moment can't both take its last place.
      if (mailing && (await dayIsFull(tx, projectId, userId))) {
        return "daily" as const;
      }
      const limit = room ? teamLimit(room.plan) : null;
      if (limit !== null && (await teamPlacesTaken(tx, projectId, email)) >= limit) {
        return { plan: room!.plan, limit };
      }
      // Replacing a pending invite revokes it, so it takes what revoking it would: an owner's owner invite is for owners to change.
      const pending = await tx.invitation.findMany({ where: { projectId, email, ...pendingInvitation() }, select: { role: true } });
      if (pending.some((invite) => !canAssignRole(me, invite.role))) {
        return "owners" as const;
      }
      await tx.invitation.updateMany({ where: { projectId, email, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.invitation.create({ data: { projectId, email, role, tokenHash: hashInvitationToken(token), createdById: userId, expiresAt: invitationExpiry(), emailed: mailing } });
      return null;
    });
    if (full === "daily") {
      throw new OperationError(429, "daily_limit", DAILY_LIMIT);
    }
    if (full === "role") {
      throw new OperationError(403, "forbidden", "You can't invite people with that role");
    }
    if (full === "owners") {
      throw new OperationError(403, "forbidden", `${email} has a pending owner invite. Only owners can change it.`);
    }
    if (full !== null) {
      throw new OperationError(402, "team_full", teamFull(full.plan, full.limit));
    }
    const url = `${appUrl().origin}/app/auth/invite/${token}`;
    return { url, emailSent: mailing && (await emailInvite({ to: email, role, url, inviter, projectName: project.name })) };
  },
});

/**
 * Sends invites an import made (docs/plan.md, Switching from Featurebase: not sent yet, `sentAt` null), `ids` or all of
 * them, within the day's cap, one at a time: each is claimed in a short transaction under the project's lock (the day's
 * cap counted there, so sends at once can't share its room; a new token, the sender as who invited them, a full week
 * from now), then emailed, then the next. So a restart partway leaves at most the one being emailed sent but not
 * emailed, the rest still waiting to be sent; one whose email fails goes back to not sent, and the run stops there (the
 * mail server's trouble would be the rest's too). Without email on the server, nothing is emailed: the links come back.
 * Some sent and then stopped (the cap, an email that failed): what was sent, with `error` saying why the rest wasn't.
 */
async function sendUnsent(userId: string, projectId: string, ids: string[] | null) {
  const role = await teamRoleIn(prisma, projectId, userId);
  if (!role || !isAdminRole(role)) {
    throw new OperationError(403, "forbidden", "Only project owners and admins can send invites");
  }
  // Only roles the sender may give (an import's are all members).
  const roles = ROLES.filter((r) => canAssignRole(role, r));
  const unsent = { projectId, sentAt: null, acceptedAt: null, revokedAt: null, email: { not: null }, role: { in: roles }, ...(ids && { id: { in: ids } }) } satisfies Prisma.InvitationWhereInput;
  // No email on this server (no SMTP_HOST): the links are for the sender to pass on, as with inviting ("for installs
  // without email"). Each is live once claimed, and shown this once.
  const mailing = emailConfigured();
  const [inviter, project] = await inviterAndProject(userId, projectId);
  const links: { email: string; url: string }[] = [];
  let sent = 0;
  let capped = false;
  let failed = false;
  for (;;) {
    const claim = await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      // Their role again, under the lock, each time: taken off the team or demoted partway, they send no more.
      const me = await teamRoleIn(tx, projectId, userId);
      if (!me || !isAdminRole(me)) {
        return "gone" as const;
      }
      // Links only (no email on this server) neither are emailed nor count toward the day's cap.
      if (mailing && (await dayIsFull(tx, projectId, userId))) {
        return "capped" as const;
      }
      const invitation = await tx.invitation.findFirst({ where: { ...unsent, role: { in: roles.filter((r) => canAssignRole(me, r)) } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, email: true, role: true } });
      if (!invitation) {
        return null;
      }
      const token = generateInvitationToken();
      const now = new Date();
      await tx.invitation.update({ where: { id: invitation.id }, data: { tokenHash: hashInvitationToken(token), sentAt: now, createdById: userId, expiresAt: invitationExpiry(now.getTime()), emailed: mailing } });
      return { ...invitation, email: invitation.email!, url: `${appUrl().origin}/app/auth/invite/${token}` };
    });
    if (claim === "gone") {
      throw new OperationError(403, "forbidden", "Only project owners and admins can send invites");
    }
    if (claim === "capped") {
      capped = true;
      break;
    }
    if (!claim) {
      break;
    }
    if (!mailing) {
      links.push({ email: claim.email, url: claim.url });
      continue;
    }
    if (await emailInvite({ to: claim.email, role: claim.role, url: claim.url, inviter, projectName: project.name })) {
      sent++;
      continue;
    }
    // Back to unsent, its expiry too: the release before (which doesn't know sentAt) must not take it as live.
    await prisma.invitation.updateMany({ where: { id: claim.id, acceptedAt: null }, data: { sentAt: null, expiresAt: UNSENT_EXPIRY } });
    failed = true;
    break;
  }
  const waiting = await prisma.invitation.count({ where: unsent });
  if (ids && sent + links.length === 0 && !failed) {
    throw capped && waiting > 0 ? new OperationError(429, "daily_limit", DAILY_LIMIT) : new OperationError(404, "not_found", "That invite was sent already, or removed");
  }
  const error = failed ? "Couldn't email an invite: try again in a moment." : capped && waiting > 0 ? DAILY_LIMIT : null;
  return { ...(error && { error }), sent, waiting, ...(!mailing && { links }) };
}

const sentOutput = z.object({
  error: z.string().optional(),
  sent: z.number(),
  waiting: z.number(),
  links: z.array(z.object({ email: z.string(), url: z.string() })).optional(),
});

/** Internal: Team & roles' Send on an invite an import made: emails it. */
export const sendInvitation = defineOperation({
  name: "invitations.send",
  title: "Send an imported invite",
  summary: "Email one of the invites an import made (or, without email, give its link), within the day's cap.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({ id: z.string().max(100) }),
  output: sentOutput,
  run: ({ actor, projectId }, { id }) => sendUnsent(person(actor, "sends invites"), projectId, [id]),
});

/** Internal: Team & roles' Send all: emails every invite an import made, up to the day's cap. */
export const sendAllInvitations = defineOperation({
  name: "invitations.sendAll",
  title: "Send all imported invites",
  summary: "Email every invite an import made (or, without email, give their links), up to the day's cap.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({}),
  output: sentOutput,
  run: ({ actor, projectId }) => sendUnsent(person(actor, "sends invites"), projectId, null),
});

/** Internal: Team & roles' Revoke on a pending invite. */
export const revokeInvitation = defineOperation({
  name: "invitations.revoke",
  title: "Revoke an invite",
  summary: "Revoke a pending invite (an owner invite only by an owner).",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({ id: z.string().max(100) }),
  output: z.object({}),
  run: async ({ actor, projectId }, { id }) => {
    const userId = person(actor, "revokes invites");
    // Under the project's lock, the caller's role and the invite read there: a demotion, or the invite accepted, just
    // before can't slip in between the check and the revoke.
    // underLock: it waits up to a minute for the lock, as the team's changes do, then says to try again.
    await underLock(projectId, async (tx) => {
      const role = await teamRoleIn(tx, projectId, userId);
      const pending = { id, projectId, acceptedAt: null, revokedAt: null };
      const invitation = await tx.invitation.findFirst({ where: pending, select: { role: true } });
      if (!invitation) {
        throw new OperationError(404, "not_found", "Invite not found");
      }
      if (!role || !isAdminRole(role)) {
        throw new OperationError(403, "forbidden", "You don't have permission to make that change");
      }
      if (!canAssignRole(role, invitation.role)) {
        throw new OperationError(403, "forbidden", "Only owners can revoke owner invites");
      }
      await tx.invitation.updateMany({ where: pending, data: { revokedAt: new Date() } });
    });
    return {};
  },
});
