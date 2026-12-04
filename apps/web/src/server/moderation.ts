import { prisma } from "@tuti/db";
import { log } from "@tuti/shared";
import { after } from "next/server";

import { findPost } from "./operations/read";
import type { Actor } from "./operations/define";
import { publishHeldComment, publishHeldPost } from "./operations/manage";
import { spamVerdict } from "./spam";
import { judgeWriting, SPAM_HOLD_MS } from "./spam-models";

/**
 * The hold for approval (docs/plan.md, Guest posting and voting, "Moderation"): whether a new post or comment is held
 * (`heldAt`), decided as it's written. Nothing holds a published one later, so whatever reads a published one (a reply's
 * emails claiming it, say) never has to look again.
 *
 * Never the team's: a teammate, wherever they write from, or an API key (the team's own act, as for the spam filter).
 * Anyone else's is held by the project's setting (guests', or everyone's outside the team; comments only with "comments
 * too"). A guest's goes through the Inbox's spam filter too, whatever the setting (server/spam.ts): held where its rules
 * say spam; where only its model can tell, held while the model is asked once the request has answered (`ask`,
 * `spamCheckDueAt`), then published unless it's spam.
 */
export type Hold = "publish" | "hold" | "ask";

export async function holdsNew(
  context: { actor: Actor; projectId: string; writesAs?: string },
  userId: string,
  writing: { kind: "post" | "comment"; subject: string; text: string },
): Promise<Hold> {
  const { actor, projectId } = context;
  // A key, or a teammate writing on someone's behalf (Slack's "Send to Tuti"): the team's own choice.
  if (actor.kind === "apiKey" || context.writesAs) {
    return "publish";
  }
  const [project, member, user] = await Promise.all([
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { moderation: true, moderateComments: true } }),
    prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { id: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { name: true, guestProjectId: true } }),
  ]);
  if (member) {
    return "publish";
  }
  const guest = user?.guestProjectId === projectId;
  const held = project.moderation === "EVERYONE_OUTSIDE_TEAM" || (project.moderation === "GUESTS" && guest);
  if (held && (writing.kind === "post" || project.moderateComments)) {
    return "hold";
  }
  if (!guest) {
    return "publish";
  }
  // A guest is nobody the filter knows: no address, never trusted.
  const verdict = await spamVerdict(prisma, { projectId, userId: null, proven: false, address: null, name: user?.name ?? null, subject: writing.subject, text: writing.text });
  return verdict.spam ? "hold" : verdict.askModels ? "ask" : "publish";
}

/** When one held for the model is published anyway, judged or not (the inbox-due job's minute, as a conversation's hold). */
export const spamCheckDue = () => new Date(Date.now() + SPAM_HOLD_MS);

type Kind = "post" | "comment";

/**
 * Settles one held for the model, once: spam stays held (for the team to approve or reject); anything else, a model
 * that failed included, is published as new. Only while it's still due: approved, rejected or settled meanwhile, this
 * changes nothing. Returns whether this one settled it.
 */
async function settle(kind: Kind, id: string, spam: boolean): Promise<boolean> {
  const due = { spamCheckDueAt: { not: null } };
  if (kind === "post") {
    if (spam) {
      return (await prisma.post.updateMany({ where: { id, ...due }, data: { spamCheckDueAt: null } })).count > 0;
    }
    const post = await prisma.post.findUnique({ where: { id }, select: { projectId: true } });
    return !!post && publishHeldPost(post.projectId, id, due);
  }
  if (spam) {
    return (await prisma.comment.updateMany({ where: { id, ...due }, data: { spamCheckDueAt: null } })).count > 0;
  }
  const comment = await prisma.comment.findUnique({ where: { id }, select: { projectId: true, post: { select: { number: true } } } });
  return !!comment && publishHeldComment(comment.projectId, await findPost(comment.projectId, comment.post.number), id, due);
}

/** Asks the model about one held for it, if it's still due, and settles it by the answer. Never throws. */
export async function runWritingCheck(kind: Kind, id: string): Promise<boolean> {
  try {
    const select = { projectId: true, spamCheckDueAt: true, body: true, author: { select: { name: true } } } as const;
    const row =
      kind === "post"
        ? await prisma.post.findUnique({ where: { id }, select: { ...select, title: true } })
        : await prisma.comment.findUnique({ where: { id }, select }).then((comment) => comment && { ...comment, title: "" });
    if (!row?.spamCheckDueAt) {
      return false;
    }
    const spam = await judgeWriting(row.projectId, { name: row.author.name, subject: row.title, text: row.body });
    return await settle(kind, id, spam);
  } catch (error) {
    // Left due: the inbox-due job publishes it.
    log.error("Checking a held post or comment for spam failed", { kind, id, error });
    return false;
  }
}

/** Asks the model once the request that wrote it has answered (`after`). Outside a request, the inbox-due job publishes it when due. */
export function writingCheckAfter(kind: Kind, id: string) {
  try {
    after(() => runWritingCheck(kind, id));
  } catch {
    // Not in a request: `spamCheckDueAt` has it.
  }
}

/**
 * The inbox-due job's minute (POST /api/inbox/due): posts and comments still held for the model when due (a model slow or
 * down, a deploy, a crash) are published, asking nothing: it fails open, as a conversation's hold does. Returns how many.
 */
export async function runDueWriting(now = new Date()): Promise<number> {
  const due = { spamCheckDueAt: { lte: now } };
  const [posts, comments] = await Promise.all([
    prisma.post.findMany({ where: due, orderBy: { spamCheckDueAt: "asc" }, take: 100, select: { id: true } }),
    prisma.comment.findMany({ where: due, orderBy: { spamCheckDueAt: "asc" }, take: 100, select: { id: true } }),
  ]);
  let settled = 0;
  for (const [kind, rows] of [["post", posts], ["comment", comments]] as const) {
    for (const { id } of rows) {
      if (await settle(kind, id, false).catch((error: unknown) => log.error("Publishing a held post or comment failed", { kind, id, error }))) {
        settled++;
      }
    }
  }
  return settled;
}
