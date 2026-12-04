import { prisma } from "@tuti/db";

import type { Actor } from "./operations/define";
import { arrivalOf, spamVerdict } from "./spam";
import { judgeWriting } from "./spam-models";

/**
 * The hold for approval (docs/plan.md, Guest posting and voting, "Moderation"): whether a new post or comment is held
 * (`heldAt`), decided once as it's written. Nothing holds an existing one later, so whatever reads a published one (a
 * reply's emails claiming it, say) never has to look again.
 *
 * Never the team's: a teammate, wherever they write from, or an API key (the team's own act, as for the spam filter).
 * Anyone else's is held by the project's setting (guests', or everyone's outside the team; comments only with "comments
 * too"), and whatever the setting, when the Inbox's spam filter judges it spam: its rules, then its model where the team
 * gave it guidance (server/spam.ts, spam-models.ts).
 */
export async function holdsNew(
  context: { actor: Actor; projectId: string },
  userId: string,
  writing: { kind: "post" | "comment"; subject: string; text: string },
): Promise<boolean> {
  const { actor, projectId } = context;
  if (actor.kind === "apiKey") {
    return false;
  }
  const [project, member, user] = await Promise.all([
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { moderation: true, moderateComments: true } }),
    prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { id: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { name: true, guestProjectId: true } }),
  ]);
  if (member) {
    return false;
  }
  const guest = user?.guestProjectId === projectId;
  const held = project.moderation === "EVERYONE_OUTSIDE_TEAM" || (project.moderation === "GUESTS" && guest);
  if (held && (writing.kind === "post" || project.moderateComments)) {
    return true;
  }
  // A guest is nobody the filter knows: no address, never trusted. Someone signed in is who their account says.
  const name = user?.name ?? null;
  const arrival = guest ? { projectId, userId: null, proven: false, address: null, name } : await arrivalOf(prisma, projectId, userId);
  const verdict = await spamVerdict(prisma, { ...arrival, subject: writing.subject, text: writing.text });
  if (verdict.spam) {
    return true;
  }
  return !!verdict.askModels && (await judgeWriting(projectId, { name, subject: writing.subject, text: writing.text }));
}
