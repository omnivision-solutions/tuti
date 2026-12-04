import { type PostStatus, prisma } from "@tuti/db";
import { log as logger, type JobInput } from "@tuti/shared";
import { openSlackToken, slackApi, slackConfig, slackEscape, SLACK_TRANSIENT, SlackUnavailable } from "@tuti/shared/slack";

import { portalPostUrl, postGeneration } from "./events";
import { emailedAs } from "./post-audience";
import { portalAddress } from "./portal-address";
import { enqueue, type JobLogger, type JobResult } from "./index";

/** The statuses said in a post's Slack thread, as they're said there. */
const SAID: Partial<Record<PostStatus, string>> = { PLANNED: "Planned", IN_PROGRESS: "In progress", COMPLETED: "Completed" };

/** The Slack threads a post's status is said in: its own, and those of posts merged into it. */
const threadsOf = (postId: string) => ({ OR: [{ postId }, { post: { duplicateOfId: postId } }] });

/**
 * After a status change commits (its post_event `eventId`): queues its post in Slack, if the post (or one merged into
 * it) came from Slack and the move is to a status said there. Never fails the change: a job not queued is logged.
 */
export async function queueSlackStatus(postId: string, eventId: string, to: PostStatus, generation: number) {
  try {
    if (SAID[to] && (await prisma.slackThread.count({ where: threadsOf(postId) })) > 0) {
      // ponytail: no resubmit cron; a post Hatchet never took is lost (logged). Add one if that happens.
      await enqueue("slackStatusPosted", { eventId, postId, generation });
    }
  } catch (error) {
    logger.warn("Couldn't post a status change in Slack", { postId, eventId, error });
  }
}

/**
 * A linked post moved to Planned, In progress or Completed (docs/plan.md, Level with UserJot, Slack, SL3): a short reply
 * in each of its Slack threads, with a link to the post. Only through the project's Slack install, and only in threads
 * of its workspace (one from a workspace the project had before gets nothing). Each thread is claimed before it's
 * posted in, so a retry never posts it twice; a Slack outage (an HTTP error or a transient `ok: false`: nothing was posted) releases the claim and
 * fails the run for a retry, while a refusal (an archived channel, the bot removed) or no answer is logged and let go.
 * Nothing once the post has moved again (its job, one at a time per post, says the newer status).
 */
export async function slackStatusPosted({ eventId, generation }: JobInput<"slackStatusPosted">, log: JobLogger): Promise<JobResult> {
  const slack = slackConfig();
  const event = await prisma.postEvent.findUnique({
    where: { id: eventId },
    select: { to: true, post: { select: { id: true, projectId: true, number: true, title: true, sample: true, heldAt: true, visibility: true, board: { select: { slug: true, off: true } }, project: { select: { slug: true } } } } },
  });
  const said = event && SAID[event.to];
  if (!slack) {
    log.warn(`Slack status post skipped (event ${eventId}): the worker has no SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and SLACK_SIGNING_SECRET`);
    return { skipped: true };
  }
  // Not for sample content, nor a post only the team sees (Team only, on a board turned off, or held for approval: emailedAs):
  // a Slack thread may have people outside the team (the message's author, a shared channel's guests).
  const as = event && emailedAs(event.post);
  if (!event || !said || event.post.sample || as === "TEAM") {
    return { skipped: true };
  }
  const { post } = event;
  // Only while it's the post's latest move (postGeneration, counted under the post's lock, not by clocks): a retry after
  // the post moved on would end the thread on a status it no longer has.
  if ((await postGeneration(post.id)) !== generation) {
    return { skipped: true };
  }
  const install = await prisma.slackInstallation.findUnique({ where: { projectId: post.projectId }, select: { teamId: true, botToken: true } });
  if (!install?.botToken || !install.teamId) {
    return { skipped: true };
  }
  const rows = await prisma.slackThread.findMany({
    // A private post's title only in its own thread (its author's), never in those of posts merged into it.
    where: { projectId: post.projectId, teamId: install.teamId, ...(as === "PRIVATE" ? { postId: post.id } : threadsOf(post.id)) },
    select: { id: true, channelId: true, threadTs: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  // One reply per Slack thread: two messages of one thread made into posts, then merged, are one thread. The claim is on
  // the thread in Slack, so a post merged in between retries can't make it new.
  const byThread = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = `${row.channelId} ${row.threadTs}`;
    if (!byThread.has(key)) {
      byThread.set(key, row);
    }
  }
  const threads = [...byThread.values()];
  const text = `${said}: <${portalPostUrl(await portalAddress(post.project.slug), post)}|${slackEscape(post.title)}>`;
  const token = openSlackToken(install.botToken);
  let posted = 0;
  let failed = 0;
  for (const thread of threads) {
    // Again before each thread: a move made during a slow call before it is said by its own job.
    if ((await postGeneration(post.id)) !== generation) {
      break;
    }
    const claim = { eventId, teamId: install.teamId, channelId: thread.channelId, threadTs: thread.threadTs };
    const { count } = await prisma.slackStatusPost.createMany({ data: [claim], skipDuplicates: true });
    if (count === 0) {
      continue;
    }
    try {
      const { ok, error } = await slackApi(slack, "chat.postMessage", { channel: thread.channelId, thread_ts: thread.threadTs, text, unfurl_links: "false" }, token);
      if (ok) {
        posted++;
      } else if (SLACK_TRANSIENT.has(error ?? "")) {
        // Slack failing for now (internal_error, ratelimited…): nothing was posted, so it's tried again.
        await prisma.slackStatusPost.deleteMany({ where: claim });
        failed++;
        log.warn(`Slack couldn't take a status post in thread ${thread.id} for now: ${error}`);
      } else {
        // For good (not_in_channel: a private channel or DM the app isn't in; channel_not_found; is_archived): let go.
        log.warn(`Slack refused a status post in thread ${thread.id}: ${error}`);
      }
    } catch (error) {
      if (error instanceof SlackUnavailable) {
        await prisma.slackStatusPost.deleteMany({ where: claim });
        failed++;
      }
      // No answer (a timeout): it may have been posted, so it isn't tried again.
      log.warn(`Couldn't post a status change in Slack thread ${thread.id}: ${(error as Error).message}`);
    }
  }
  if (failed > 0) {
    throw new Error(`${failed} Slack status post(s) for event ${eventId} failed; retrying those`);
  }
  return { posted };
}
