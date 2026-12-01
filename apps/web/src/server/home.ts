import { prisma } from "@tuti/db";
import { answersEnabled } from "@tuti/shared";

import { githubConfig } from "@/lib/github";
import { SETUP_STEP_KEYS } from "@/lib/project-uses";
import { progressWarning, treeOrder } from "@/lib/autopilot-words";
import { autopilotTargets, emailedOnCompletion, emailedOnMove } from "@/server/operations/code-changes";
import { awake } from "@/server/operations/conversations";
import { portalAddress } from "@/server/custom-domains";
import { failedSearchesSql, insightsSince } from "@/server/operations/docs-insights";
import { supportDomain } from "@/server/inbound";
import { hasOwnContent } from "@/server/sample-content";

/** Home's numbers, what needs the team (by kind, oldest first), what's left to set up and the trending feedback. */
export type HomeOverview = Awaited<ReturnType<typeof homeOverview>>;

/** How much each of "Needs your attention"'s groups lists; past it, "See all" opens its list. */
const ATTENTION = 3;
const DAY = 86_400_000;

/** One thing waiting for the team, with what to do about it. */
export type AttentionItem = {
  key: string;
  at: Date;
  title: string;
  action: string;
  href: string;
  /** Autopilot's updates going out by themselves, with when the first goes (Publish now, Stop). */
  /** `warning`: what Publish now's confirm says instead of completing's (a progress update's). */
  scheduled?: { ids: string[]; dueAt: string; emails: number; posts: number; warning?: string };
};

/**
 * A project's Home (docs/plan.md, the redesign's step 3): four numbers that each open their list; what
 * needs the team, by kind in the order it matters (conversations needing a reply, Autopilot's posts and articles to review,
 * posts to triage, possible duplicates, docs searches that found nothing), each kind's oldest few (the
 * searches: the most searched) with their action and its list; "Get set up" while a step is neither done nor skipped (verifying the person's own email
 * isn't a step: the strip above every page in /app asks for it), with sample content offered until the project has content of its own; and the ideas with the most
 * votes this week.
 * Sample content (server/sample-content.ts) is left out of all of it.
 */
export async function homeOverview(projectId: string, slug: string) {
  const now = Date.now();
  const week = new Date(now - 7 * DAY);
  // Searches as Reporting → Searches counts them (the page their number opens): its days.
  const month = insightsSince(new Date(now));
  const base = `/app/${slug}`;
  // What waits for a reply: the Inbox's Open view (and the sidebar's count).
  const needsReply = { projectId, spam: false, sample: false, handledBy: "TEAM" as const, status: "OPEN" as const, ...awake() };
  const conversationSelect = { number: true, subject: true, waitingSince: true, lastMessageAt: true } as const;
  const toTriage = { projectId, sample: false, duplicateOfId: null, status: "OPEN" as const };
  // As Feedback's Possible duplicates lists them: neither post merged since.
  const duplicate = { projectId, status: "PENDING" as const, post: { duplicateOfId: null }, original: { duplicateOfId: null } };
  const [newPosts, replies, replyCount, triage, triageCount, duplicates, duplicateCount, targets, failedSearches, failedQueries, failedTotal, setup, trendingVotes, started, [firstEmail], portal] =
    await Promise.all([
    prisma.post.count({ where: { projectId, sample: false, duplicateOfId: null, createdAt: { gte: week } } }),
    // Set back to Open by hand, one has no `waitingSince`: its last message says how long. Both kinds' oldest, merged below.
    Promise.all([
      prisma.conversation.findMany({ where: { ...needsReply, waitingSince: { not: null } }, orderBy: { waitingSince: "asc" }, take: ATTENTION, select: conversationSelect }),
      prisma.conversation.findMany({ where: { ...needsReply, waitingSince: null }, orderBy: { lastMessageAt: "asc" }, take: ATTENTION, select: conversationSelect }),
    ]).then((lists) => lists.flat()),
    prisma.conversation.count({ where: needsReply }),
    prisma.post.findMany({ where: toTriage, orderBy: { createdAt: "asc" }, take: ATTENTION, select: { number: true, title: true, createdAt: true } }),
    prisma.post.count({ where: toTriage }),
    prisma.duplicateSuggestion.findMany({
      where: duplicate,
      orderBy: { createdAt: "asc" },
      take: ATTENTION,
      select: { id: true, createdAt: true, post: { select: { number: true, title: true } }, original: { select: { title: true } } },
    }),
    prisma.duplicateSuggestion.count({ where: duplicate }),
    // Autopilot's To review (posts and articles, the sidebar's count too), sample content left out.
    // In To review's order first, then without sample content: a sample row leading its board keeps the board's place.
    autopilotTargets(projectId).then(({ feedback, helpCenter }) => treeOrder([...feedback, ...helpCenter]).filter((target) => !target.sample)),
    // The queries that found nothing in the last 30 days and weren't dismissed since, the one first seen longest ago first.
    // The most searched first, as Reporting → Searches lists them (the page its link opens).
    prisma.$queryRaw<{ query: string; count: number; firstDay: Date }[]>`SELECT * FROM (${failedSearchesSql(projectId, month)}) s ORDER BY count DESC, query LIMIT ${ATTENTION}`,
    prisma.$queryRaw<[{ count: number }]>`SELECT count(*)::int AS count FROM (${failedSearchesSql(projectId, month)}) s`,
    // Every search that found nothing, as Reporting → Searches counts them (past the queries kept each day).
    prisma.docsSearchDay.aggregate({ where: { projectId, day: { gte: month } }, _sum: { failed: true } }),
    prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        name: true,
        widgetSeenAt: true,
        ssoSecret: true,
        supportInbox: true,
        uses: true,
        setupSkipped: true,
        brandLogoId: true,
        brandLogoDarkId: true,
        brandColor: true,
        aiAnsweredAt: true,
        githubInstallation: { select: { projectId: true } },
        _count: {
          select: {
            team: true,
            // Sent ones: an import's invitations waiting to be sent aren't the team invited yet.
            invitations: { where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date(now) }, sentAt: { not: null } } },
            articles: { where: { publishedAt: { not: null }, deletedAt: null, sample: false } },
            changelogEntries: { where: { publishedAt: { not: null }, sample: false } },
            dataImports: { where: { state: "DONE" } },
          },
        },
      },
    }),
    prisma.vote.groupBy({ by: ["postId"], where: { projectId, createdAt: { gte: week }, post: { sample: false } }, _count: { postId: true }, orderBy: { _count: { postId: "desc" } }, take: 5 }),
    hasOwnContent(projectId),
    // An email to the support address that went into the Inbox (not one ignored or refused, nor a reply to a conversation's
    // address, support+<token>@): the support email works. Imported conversations come with no email received. Its conversation
    // may be gone since (past the plan's history): still done.
    prisma.$queryRaw<[{ found: boolean }]>`SELECT EXISTS (SELECT 1 FROM inbound_email i LEFT JOIN conversation c ON c.id = i."conversationId" WHERE i."projectId" = ${projectId} AND i.status = 'ADDED' AND i.recipient NOT LIKE 'support+%' AND (c.id IS NULL OR c.origin = 'EMAIL')) AS found`,
    portalAddress(slug),
  ]);

  // Publish now on what completes a post emails people: Home asks first, saying how many.
  const shown = targets.slice(0, ATTENTION);
  const completions = await prisma.codeChangeAction.findMany({
    where: { id: { in: shown.flatMap((target) => target.scheduled) }, kind: "RESOLVES", post: { status: { not: "COMPLETED" }, duplicateOfId: null } },
    select: { postId: true },
  });
  const completing = new Set(completions.flatMap((action) => (action.postId ? [action.postId] : [])));
  // And on a progress update that moves its post on to In progress (by itself it emails nobody; Publish now is the
  // teammate's, so it does), counted as Autopilot's review counts it.
  const progressing = await prisma.codeChangeAction.findMany({
    where: { id: { in: shown.flatMap((target) => target.scheduled) }, kind: "MOVES_FORWARD", post: { status: { in: ["OPEN", "UNDER_REVIEW", "PLANNED"] }, duplicateOfId: null } },
    select: { post: { select: { id: true, status: true } } },
  });
  const [emails, progress] = await Promise.all([
    emailedOnCompletion(projectId, [...completing]),
    emailedOnMove(projectId, progressing.flatMap((action) => (action.post && !completing.has(action.post.id) ? [action.post] : []))),
  ]);

  // Each kind with the list that has them all (`link`: "See all" unless it says otherwise); kinds with nothing waiting are left out.
  const attention: { key: string; title: string; total: number; href: string; link?: string; items: AttentionItem[] }[] = [
    {
      key: "replies",
      title: "Need a reply",
      total: replyCount,
      href: `${base}/inbox`,
      items: replies
        .map((c) => ({ key: `c${c.number}`, at: c.waitingSince ?? c.lastMessageAt, title: c.subject, action: "Reply", href: `${base}/inbox/${c.number}` }))
        .sort((a, b) => a.at.getTime() - b.at.getTime())
        .slice(0, ATTENTION),
    },
    {
      // To review's rows, in its order: a post or article each (whatever pull requests and Verify runs are behind it), opening its review.
      key: "autopilot",
      title: "To review in Autopilot",
      total: targets.length,
      href: `${base}/autopilot`,
      items: shown.map((target): AttentionItem => {
        // A post's path is `feedback/<its id>`.
        const completes = completing.has(target.path.slice("feedback/".length));
        const moving = progress.get(target.path.slice("feedback/".length))?.IN_PROGRESS ?? 0;
        return {
          key: `t${target.path}`,
          at: new Date(target.since),
          title: target.title,
          action: "Review",
          href: `${base}/autopilot/${target.path}`,
          ...(target.nextDueAt && {
            scheduled: completes
              ? { ids: target.scheduled, dueAt: target.nextDueAt, emails: emails.get(target.path.slice("feedback/".length)) ?? 0, posts: 1 }
              : { ids: target.scheduled, dueAt: target.nextDueAt, emails: moving, posts: 0, ...(moving > 0 && { warning: progressWarning(moving) }) },
          }),
        };
      }),
    },
    {
      key: "triage",
      title: "New posts to triage",
      total: triageCount,
      href: `${base}/feedback`,
      items: triage.map((p) => ({ key: `p${p.number}`, at: p.createdAt, title: p.title, action: "Triage", href: `${base}/p/${p.number}` })),
    },
    {
      key: "duplicates",
      title: "Possible duplicates",
      total: duplicateCount,
      href: `${base}/feedback?show=duplicates`,
      items: duplicates.map((d) => ({ key: `d${d.id}`, at: d.createdAt, title: `${d.post.title} → ${d.original.title}`, action: "Merge", href: `${base}/feedback?show=duplicates` })),
    },
    {
      key: "searches",
      title: "Queries that found nothing",
      total: failedQueries[0].count,
      href: `${base}/reporting/searches`,
      link: "Open Searches",
      items: failedSearches.map((s) => ({
        key: `s${s.query}`,
        at: s.firstDay,
        title: `“${s.query}” found nothing (${s.count} ${s.count === 1 ? "time" : "times"})`,
        action: "Write it",
        href: `${base}/docs/new?title=${encodeURIComponent(s.query)}`,
      })),
    },
  ].filter((group) => group.items.length > 0);

  const trendingPosts = await prisma.post.findMany({
    where: { id: { in: trendingVotes.map((v) => v.postId) }, duplicateOfId: null },
    select: { id: true, number: true, title: true, voteCount: true },
  });
  const trending = trendingVotes.flatMap((v) => {
    const post = trendingPosts.find((p) => p.id === v.postId);
    return post ? [{ ...post, thisWeek: v._count.postId }] : [];
  });

  // What the team said it will use after "Create project" picks the steps; nothing picked (projects from before, or skipped), every step.
  const picked = new Set(setup.uses);
  const uses = (...any: string[]) => picked.size === 0 || any.some((use) => picked.has(use));
  // Support is set up once its first email is in (any, a test or a forwarding confirmation too), or once the inbox is on where
  // the server takes no email.
  const supportSet = setup.supportInbox && (firstEmail.found || supportDomain() === null);
  // Ten steps in three stages (see it work, go live, bring the team), in the order a team does them. Each with what it's
  // for, in a line under its title: the same whatever the server or the project has turned on (a product choice: most
  // teams will use it all).
  const all: Record<
    (typeof SETUP_STEP_KEYS)[number],
    { stage: "see" | "live" | "team"; title: string; description: string; action: string; done: boolean; waiting?: string; href: string; shown: boolean }
  > = {
    import: { stage: "see", title: "Import from your old tool", description: "Your posts, articles and users come with you.", action: "Import", done: setup._count.dataImports > 0, href: `${base}/settings/import`, shown: true },
    // One of its own: a logo (either theme's) or an accent colour.
    brand: { stage: "see", title: "Add your logo and colour", description: "Your portal, widget and emails look like yours.", action: "Add logo", done: setup.brandLogoId !== null || setup.brandLogoDarkId !== null || setup.brandColor !== null, href: `${base}/settings/branding`, shown: true },
    article: { stage: "see", title: "Publish an article", description: "The start of your help center.", action: "Write", done: setup._count.articles > 0, href: `${base}/docs/new`, shown: uses("docs") },
    // Only where the server's AI can answer; asked on the portal's help center, where Ask AI is. Done once it has
    // answered one (kept on the project: the questions go with old history).
    ask: { stage: "see", title: "Ask the AI a question", description: "It answers from your articles.", action: "Ask a question", done: setup.aiAnsweredAt !== null, href: `${portal}/docs`, shown: answersEnabled() && uses("docs", "support") },
    // Only where the server can connect it; Autopilot updates feedback, docs and the changelog from merges.
    github: { stage: "see", title: "Connect GitHub", description: "Autopilot follows what you ship.", action: "Connect", done: setup.githubInstallation !== null, href: `${base}/settings/integrations`, shown: githubConfig() !== null && uses("feedback", "docs", "changelog") },
    changelog: { stage: "see", title: "Publish an update", description: "Show users what shipped.", action: "New entry", done: setup._count.changelogEntries > 0, href: `${base}/changelog/new`, shown: uses("changelog") },
    widget: { stage: "live", title: "Add the widget to your site", description: `Help, feedback and news inside ${setup.name}.`, action: "Get snippet", done: setup.widgetSeenAt !== null, href: `${base}/settings/widget`, shown: true },
    support: { stage: "live", title: "Set up your support inbox", description: "Widget messages and support email, together.", action: "Set up", done: supportSet, waiting: setup.supportInbox && !supportSet ? "Waiting for your first email" : undefined, href: `${base}/settings/support`, shown: uses("support") },
    // Who's posting and who's writing in, signed in from the team's own app.
    sso: { stage: "live", title: "Set up single sign-on", description: "Posts and messages say who they're from.", action: "Set up", done: setup.ssoSecret !== null, href: `${base}/settings/sso`, shown: uses("feedback", "support") },
    team: { stage: "team", title: "Invite your team", description: "Share triage and replies.", action: "Invite", done: setup._count.team > 1 || setup._count.invitations > 0, href: `${base}/settings/team`, shown: true },
  };
  // In that order, done or not: the next step is the first neither done nor skipped. A skipped one stays in the list.
  const steps = SETUP_STEP_KEYS.flatMap((key) => {
    const { shown, ...step } = all[key];
    return shown ? [{ key, ...step, skipped: !step.done && setup.setupSkipped.includes(key) }] : [];
  });

  return {
    numbers: {
      newPosts,
      needReply: replyCount,
      toReview: targets.length,
      searchesFailed: failedTotal._sum.failed ?? 0,
    },
    attention,
    // Nothing of its own yet (sample content aside): Home offers sample content, and says how to start rather than "all caught up".
    started,
    // Get set up's pictures show it.
    name: setup.name,
    // Over once every step is done or skipped.
    setup: steps.every((step) => step.done || step.skipped) ? null : steps,
    trending,
  };
}
