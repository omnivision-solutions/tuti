import { type Doc, toPlainText } from "@tuti/content";
import { Prisma, type PostVisibility, prisma } from "@tuti/db";
import { replyEmail, sendEmail } from "@tuti/email";
import { type JobInput, plansEnabled } from "@tuti/shared";

import { cappedProjects, claimProjectEmail, dueAgain, heldDueDates, monthCappedProjects, nextMonth, releaseProjectEmail, tellEmailLimit, tomorrow } from "./email-limits";
import { emailsTogether } from "./emails-together";
import { portalPostUrl } from "./events";
import { enqueue, type JobLogger, type JobResult } from "./index";
import { lastingMediaUrls } from "./lasting-media";
import { portalAddress, type PortalAddress } from "./portal-address";
import { EMAILED_AS_SQL, emailedAs, postAudience, readerEmailLanguage, visibilityChanged } from "./post-audience";
import { emailBrand } from "./email-brand";
import { projectEmailWaits, projectSender } from "./project-sender";

/** An unsent claim (or a due reply) this old belongs to a run that died or never started. */
export const LATE_MINUTES = 10;
/** After a day, a reply's emails aren't news anymore. */
const RESUBMIT_FOR_HOURS = 24;
/** Well under LATE_MINUTES, so a live run's claim never looks abandoned. */
const RENEW_MS = 60_000;

const late = () => new Date(Date.now() - LATE_MINUTES * 60_000);

/**
 * Takes on emailing one person a comment: a new claim, or one a crashed run left unsent. Returns the claim's time, which
 * the run then uses to mark it sent or release it (never touching a claim another run took over); null when someone
 * else has it, it's sent (by this email or the other: the reply's to voters, or the comment's to the post's author), or
 * its email isn't due any more (`due`: the reply's to voters or the comment's to the author; a resume dropped a pause's).
 */
export async function claim(
  commentId: string,
  userId: string,
  visibility: PostVisibility,
  due: "votersEmailDueAt" | "authorEmailDueAt" = "votersEmailDueAt",
  claimedAt = new Date(),
): Promise<Date | null> {
  return prisma.$transaction(async (tx) => {
    // Its post's row held first (as a merge locks posts, then their comments): a visibility change since the audience
    // was read fails the run (its retry reads who may see it now), and one made meanwhile waits for this claim.
    // Before it, its board's row (as deleting a board locks it, then its posts): turning the board off waits for this
    // claim, or this claim sees it off. Moved to another board meanwhile, it's read again (the run's retry).
    const [board] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM board WHERE id = (SELECT p."boardId" FROM post p JOIN comment c ON c."postId" = p.id WHERE c.id = ${commentId}) FOR SHARE`;
    const [post] = await tx.$queryRaw<{ id: string; visibility: PostVisibility; boardId: string }[]>`
      SELECT id, ${EMAILED_AS_SQL} AS visibility, "boardId" FROM post WHERE id = (SELECT "postId" FROM comment WHERE id = ${commentId}) FOR SHARE`;
    // The reply's row locked, so a resume that drops a pause's emails waits for this claim, or this claim sees it.
    const [comment] = await tx.$queryRaw<{ due: Date | null }[]>`SELECT ${Prisma.raw(`"${due}"`)} AS due FROM comment WHERE id = ${commentId} FOR UPDATE`;
    if (!comment?.due || !post) {
      return null;
    }
    if (post.visibility !== visibility || post.boardId !== board?.id) {
      throw visibilityChanged(post.id);
    }
    const { count } = await tx.replyEmail.createMany({ data: [{ commentId, userId, claimedAt }], skipDuplicates: true });
    if (count === 1) {
      return claimedAt;
    }
    const taken = await tx.replyEmail.updateMany({ where: { commentId, userId, sentAt: null, claimedAt: { lt: late() } }, data: { claimedAt } });
    return taken.count === 1 ? claimedAt : null;
  });
}

/** A comment as an email quotes it: plain text, without its images' alt text (the reply's images are shown under it). */
export function quotedText(comment: { body: string; content: unknown }): string {
  const doc = comment.content as Doc | null;
  return doc ? toPlainText({ ...doc, content: doc.content?.filter((node) => node.type !== "image") }) : comment.body;
}

/**
 * Sends while holding claims (one email about these comments, all claimed at `claimedAt`), renewing them every minute
 * meanwhile, then marks them sent, or (the send failed) releases them for a retry. Both touch only this run's claims.
 * Returns the send's error, if any.
 */
export async function whileClaimed(commentIds: string[], userId: string, claimedAt: Date, send: () => Promise<unknown>) {
  const commentId = { in: commentIds };
  let current = claimedAt;
  let renewing = Promise.resolve();
  const renew = async () => {
    const next = new Date();
    const { count } = await prisma.replyEmail.updateMany({ where: { commentId, userId, claimedAt: current }, data: { claimedAt: next } });
    if (count > 0) {
      current = next;
    }
  };
  const heartbeat = setInterval(() => (renewing = renewing.then(renew, renew)), RENEW_MS);
  let error: Error | null = null;
  try {
    await send();
  } catch (e) {
    error = e as Error;
  } finally {
    clearInterval(heartbeat);
    await renewing.catch(() => {});
  }
  const mine = { commentId, userId, claimedAt: current };
  if (error) {
    // Released as stale, not deleted: still unsent, so another run finishing meanwhile doesn't take the reply as done
    // (and clear its due time, which the retry needs), and the retry takes it over.
    await prisma.replyEmail.updateMany({ where: mine, data: { claimedAt: new Date(0) } });
    return error;
  }
  // Sent: never released from here on. If saving this fails, the claim stays unsent and is taken over later,
  // which may email them twice; better than not at all.
  await prisma.replyEmail.updateMany({ where: mine, data: { sentAt: new Date() } });
  return null;
}

/**
 * The team replied to a post with Email voters: emails its voters the reply (not the one who wrote it, and only
 * as postAudience has who may be told). Each once, with the project's sender, daily cap and pause.
 */
export async function replyEmailed({ commentId }: JobInput<"replyEmailed">, log: JobLogger): Promise<JobResult> {
  const comment = await prisma.comment.findUnique({
    where: { id: commentId },
    select: {
      authorId: true,
      body: true,
      content: true,
      votersEmailDueAt: true,
      heldAt: true,
      author: { select: { name: true } },
      post: {
        select: {
          number: true,
          title: true,
          status: true,
          voteCount: true,
          board: { select: { slug: true, name: true, off: true, postVisibility: true } },
          projectId: true,
          authorId: true,
          visibility: true,
          heldAt: true,
          project: { select: { name: true, slug: true, portalAccess: true, plan: true, brandColor: true } },
          votes: { select: { userId: true } },
        },
      },
    },
  });
  // Not due (sent, never asked for, or its post merged into another since: the merge clears it).
  if (!comment?.votersEmailDueAt) {
    await prisma.comment.updateMany({ where: { id: commentId }, data: { votersEmailDueAt: null } });
    return { skipped: true };
  }
  // Held for approval: never emailed (the resubmit cron leaves it too).
  if (comment.heldAt) {
    return { skipped: true };
  }
  const { post } = comment;
  const { projectId, project } = post;
  // The project's email is paused: still due, till the resume drops it (apps/web/src/server/email-pause.ts).
  if (await projectEmailWaits(projectId)) {
    return { waiting: "the project's email is paused" };
  }
  const people = await postAudience(
    projectId,
    project,
    post,
    post.votes.map((vote) => vote.userId).filter((id) => id !== comment.authorId),
  );
  // Claims a crashed try left unsent for people no longer to be told (unsubscribed, joined the team since) are
  // dropped, so they don't keep the reply due. A run still sending keeps its claim (not stale yet).
  await prisma.replyEmail.deleteMany({ where: { commentId, sentAt: null, claimedAt: { lt: late() }, userId: { notIn: people.map((person) => person.id) } } });

  const origin = await portalAddress(project.slug);
  const [sender, brand] = await Promise.all([projectSender(projectId, "FEEDBACK"), emailBrand(projectId)]);
  // Each voter's email in their language (readerEmailLanguage), its links at that language's address (a prefix on the
  // portal's: still the portal's address).
  const emailLanguage = await readerEmailLanguage(projectId);
  const doc = (comment.content as Doc | null) ?? undefined;
  const mediaUrls = lastingMediaUrls(doc);
  const text = quotedText(comment);
  let emailed = 0;
  let failed = 0;
  let held = false;
  await emailsTogether(people, async ({ id, address, unsubscribeToken, language: chosen }, send) => {
    const { language, prefix } = emailLanguage(chosen);
    const base = `${origin}${prefix}` as PortalAddress;
    // Claimed before sending, so a retry or a second run doesn't email them twice.
    const claimedAt = await claim(commentId, id, emailedAs(post));
    if (!claimedAt) {
      return;
    }
    // A new project's daily cap, the month's limit (and a pause since the run began): past it, they're let go and wait.
    const now = new Date();
    const claimed = await claimProjectEmail(projectId, now);
    if (!claimed) {
      await prisma.replyEmail.deleteMany({ where: { commentId, userId: id, claimedAt } });
      held = true;
      return "stop";
    }
    const token = encodeURIComponent(unsubscribeToken);
    void send(async (gently) => {
      const error = await whileClaimed([commentId], id, claimedAt, () =>
        gently(() => sendEmail({
          to: address,
          ...replyEmail({
            ...brand,
            authorName: comment.author.name,
            postTitle: post.title,
            votes: post.voteCount,
            // A Team only board isn't on the portal: its post's page doesn't name it, nor does the email.
            board: post.board.postVisibility === "TEAM" ? undefined : post.board.name,
            status: post.status,
            text,
            doc,
            mediaUrls,
            postUrl: portalPostUrl(base, post),
            unsubscribeUrl: `${base}/unsubscribe?token=${token}`,
            language,
            teamLanguage: emailLanguage(null).language,
          }),
          ...sender,
          // One-click unsubscribe (RFC 8058): mail apps POST to this URL.
          headers: { "List-Unsubscribe": `<${origin}/unsubscribe/confirm?token=${token}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
        })),
      );
      if (error) {
        failed++;
        await releaseProjectEmail(projectId, claimed);
        log.warn(`couldn't email reply ${commentId} to a voter: ${error.message}`);
        return;
      }
      emailed++;
    });
  });
  if (failed > 0) {
    // Held for a month (dueAgain), the safety nets would take it every run, for good: due from now instead, so it's retried
    // like any other failure, within their look-back.
    await prisma.comment.updateMany({ where: { id: commentId, votersEmailDueAt: { in: heldDueDates() } }, data: { votersEmailDueAt: new Date() } });
    throw new Error(`${failed} reply email(s) for comment ${commentId} failed; retrying those`);
  }
  if (held) {
    // Due from now, so the cron keeps bringing it back (it looks back a day) until the rest may go; past the month's limit, from next month.
    await prisma.comment.updateMany({ where: { id: commentId, votersEmailDueAt: { not: null } }, data: { votersEmailDueAt: await dueAgain(projectId) } });
    return { emailed, waiting: "the project's daily cap, its monthly limit, or a pause" };
  }
  // Done once nobody's email is left in flight: if another run is still sending one and dies, the cron finds it.
  await prisma.comment.updateMany({ where: { id: commentId, replyEmails: { none: { sentAt: null } } }, data: { votersEmailDueAt: null } });
  log.info(`reply ${commentId}: emailed ${emailed} voter(s)`);
  return { emailed };
}

/** The safety net: a reply whose emails are still due after a while gets its job again. Claims keep that from emailing anyone twice. */
export async function resubmitReplyEmails(_input: JobInput<"resubmitReplyEmails">, log: JobLogger): Promise<JobResult> {
  // Not a paused project's (projectEmailWaits): it'd wait again, and fill the batch before ones that can go. The longest due first.
  // A project whose month is full: what's due now waits for next month, where these find it (a job that never ran
  // would otherwise leave it here, past the look-back, for good).
  const full = await monthCappedProjects();
  if (full.length > 0) {
    // Not a paused one's: what the pause holds, its resume lets go (or drops).
    // Nor sample content, which never has effects outside (the team's notice included).
    const moving = { projectId: { in: full }, project: { emailPausedAt: null }, post: { sample: false }, votersEmailDueAt: { lt: late(), gt: new Date(Date.now() - RESUBMIT_FOR_HOURS * 3_600_000) } };
    const projects = await prisma.comment.findMany({ where: moving, distinct: ["projectId"], select: { projectId: true } });
    await prisma.comment.updateMany({ where: moving, data: { votersEmailDueAt: nextMonth(new Date()) } });
    // Their teams hear (once a month), as when a claim is refused.
    for (const { projectId } of projects) {
      await tellEmailLimit(projectId, new Date());
    }
  }
  const capped = await cappedProjects();
  // A new project past its daily cap: what's due now (its job never ran) is due when the cap resets, as what a run held
  // is (dueAgain), so it's still within the look-back then.
  const daily = capped.filter((id) => !full.includes(id));
  if (daily.length > 0) {
    await prisma.comment.updateMany({
      where: { projectId: { in: daily }, project: { emailPausedAt: null }, votersEmailDueAt: { lt: late(), gt: new Date(Date.now() - RESUBMIT_FOR_HOURS * 3_600_000) } },
      data: { votersEmailDueAt: tomorrow(new Date()) },
    });
  }
  const due = await prisma.comment.findMany({
    where: {
      // Due a while ago, or held by the monthly limit (dueAgain): once its month has reset, or now where the project has room again (an upgrade).
      OR: [{ votersEmailDueAt: { lt: late(), gt: new Date(Date.now() - RESUBMIT_FOR_HOURS * 3_600_000) } }, { votersEmailDueAt: { in: heldDueDates() } }],
      // Not one held for approval (heldAt): never emailed.
      heldAt: null,
      ...(plansEnabled() && { project: { emailPausedAt: null } }),
      // Not a capped project's (its month full, or a new one's daily cap): it'd wait again. What they hold is due when
      // the cap resets (dueAgain), within the look-back then.
      ...(capped.length > 0 && { projectId: { notIn: capped } }),
    },
    orderBy: { votersEmailDueAt: "asc" },
    select: { id: true },
    take: 500,
  });
  let queued = 0;
  for (const comment of due) {
    try {
      await enqueue("replyEmailed", { commentId: comment.id });
      queued++;
    } catch (error) {
      log.warn(`couldn't queue reply emails for comment ${comment.id} again: ${(error as Error).message}`);
    }
  }
  if (due.length > 0) {
    log.info(`queued reply emails again for ${queued} of ${due.length} replies`);
  }
  return { found: due.length, queued };
}
