import { prisma } from "@tuti/db";
import { nextMonth, resumePause } from "@tuti/jobs";

import type { FormState } from "./form-state";

/**
 * Resumes a project's paused email (packages/jobs/src/email-limits.ts) from the operator's link (the link is the
 * operator's: whoever has it may), only the pause it was sent for: the resume page's button posts to
 * /app/admin/email/resume/confirm, a route left as it is (docs/plan.md, "Routes that stay routes": an email link with its
 * own signed token). Its rates count from
 * now: today's counts so far are cleared (earlier days aren't counted any more), and bounces and
 * complaints for emails sent before don't count, so the emails that paused it don't pause it again.
 */
export async function resumeEmailSending(token: string): Promise<FormState> {
  const pause = resumePause(String(token));
  if (!pause) {
    return { error: "This link doesn't work any more" };
  }
  const now = new Date();
  const resumed = await prisma.$transaction(async (tx) => {
    const { count } = await tx.project.updateMany({
      where: { id: pause.projectId, emailPausedAt: pause.pausedAt },
      data: { emailPausedAt: null, emailPausedReason: null, emailPauseToldAt: null, emailResumedAt: now },
    });
    if (count === 1) {
      // What the pause held to many people (changelog entries, posts' shipped emails, replies' emails to voters, comments' to authors) isn't sent:
      // they went to the list that bounced or complained. Replies to a conversation still go: someone's waiting on them.
      // Published ones only: an unpublished entry keeps what's left of its emails for when it's published again. Not
      // what the monthly limit holds for next month (due at its first instant): the pause didn't hold it. What the daily cap
      // held (due a minute past tomorrow's start, never that instant) went to the same list: dropped with the rest.
      await tx.changelogEntry.updateMany({
        where: { projectId: pause.projectId, publishedAt: { not: null }, subscribersEmailDueAt: { not: nextMonth(now) } },
        data: { subscribersEmailDueAt: null },
      });
      await tx.post.updateMany({ where: { projectId: pause.projectId, shippedEmailsDueAt: { not: nextMonth(now) } }, data: { shippedEmailsDueAt: null } });
      await tx.comment.updateMany({ where: { projectId: pause.projectId, votersEmailDueAt: { not: nextMonth(now) } }, data: { votersEmailDueAt: null } });
      await tx.comment.updateMany({ where: { projectId: pause.projectId, authorEmailDueAt: { not: nextMonth(now) } }, data: { authorEmailDueAt: null } });
      // The cap's count (claimed) stays: it's today's either way.
      await tx.projectEmailDay.updateMany({
        where: { projectId: pause.projectId, day: new Date(now.toISOString().slice(0, 10)) },
        data: { sent: 0, bounced: 0, complained: 0 },
      });
    }
    return count === 1;
  });
  return resumed ? {} : { error: "This pause is over" };
}
