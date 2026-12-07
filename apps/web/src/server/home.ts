import { Prisma, prisma, type Product } from "@tuti/db";
import { answersEnabled } from "@tuti/shared";

import { firstLine, heldCommentName } from "@/lib/format";
import { githubConfig } from "@/lib/github";
import { type ProjectUse, SETUP_STEP_KEYS } from "@/lib/project-uses";
import { progressWarning, treeOrder } from "@/lib/autopilot-words";
import { autopilotTargets, emailedOnCompletion, emailedOnMove } from "@/server/operations/code-changes";
import { awake } from "@/server/operations/conversations";
import { portalAddress } from "@/server/custom-domains";
import type { HomeKind } from "@/server/operations/home";
import { failedSearchesSql, insightsSince } from "@/server/operations/docs-insights";
import { supportDomain } from "@/server/inbound";
import { hasOwnContent } from "@/server/sample-content";

/** The product each of "What you use"'s picks is. */
const USE_PRODUCTS: Record<ProjectUse, Product> = { feedback: "FEEDBACK", docs: "HELP_CENTER", changelog: "CHANGELOG", support: "INBOX" };

/**
 * Whether Home shows what's for any of `any`: one the team picked (nothing picked, every one) and hasn't switched off
 * (docs/plan.md, ST40: an off product's steps and numbers go whatever the picks say).
 */
export const homeUses = (picked: string[], off: Product[], any: readonly ProjectUse[]) =>
  any.some((use) => (picked.length === 0 || picked.includes(use)) && !off.includes(USE_PRODUCTS[use]));

/** Each kind of "Waiting on you"'s product (To review's rows: their own, a post's or an article's). */
const KIND_PRODUCTS: Record<Exclude<HomeKind, "review">, Product> = { replies: "INBOX", held: "FEEDBACK", triage: "FEEDBACK", duplicates: "FEEDBACK", docs: "HELP_CENTER" };

/** What needs the team (by kind, oldest first), what's left to set up and the trending feedback. */
export type HomeOverview = Awaited<ReturnType<typeof homeOverview>>;

/** How many rows "Waiting on you" lists, for All and for one kind; past it, a kind's "See all" opens its list. */
const ATTENTION = 8;
const DAY = 86_400_000;

/** One thing waiting for the team, with what to do about it. */
export type AttentionItem = {
  key: string;
  kind: HomeKind;
  at: Date;
  title: string;
  /** What its muted line says after its kind, instead of its age (a search's "26 searches"). */
  detail?: string;
  /** What its muted line says after its kind, before its age (a held comment's post). */
  about?: string;
  action: string;
  href: string;
  /** Autopilot's updates going out by themselves, with when the first goes (Publish now, Stop). */
  /** `warning`: what Publish now's confirm says instead of completing's (a progress update's). */
  scheduled?: { ids: string[]; dueAt: string; emails: number; posts: number; warning?: string };
  /** Held for approval: Approve and Reject on the row (a comment's with its id), in place of its action. */
  held?: { number: number; title: string; commentId?: string };
};

/**
 * A project's Home (docs/plan.md, the redesign's step 3; its numbers are operations/home.ts's): what
 * waits on the team as one list, oldest first (conversations needing a reply, Autopilot's posts and articles to review,
 * posts and comments held for approval, posts to triage, possible duplicates, docs searches that found nothing), each with its action: with `show`, that kind's
 * first few (as its own list ranks them: the oldest; Autopilot's in To review's order, the searches the most searched);
 * without, the most recent few across kinds. With how many of each kind (its filter) and its list; "Get set up" while a step is neither done nor skipped (verifying the person's own email
 * isn't a step: the strip above every page in /app asks for it), with sample content offered until the project has content of its own; and the ideas with the most
 * votes this week.
 * Sample content (server/sample-content.ts) is left out of all of it.
 */
export async function homeOverview(projectId: string, slug: string, show?: HomeKind) {
  // All: each kind's newest, the newest of them shown; one kind: its first few.
  const order = show ? "asc" : "desc";
  const now = Date.now();
  const week = new Date(now - 7 * DAY);
  // Searches as Reporting → Searches counts them (the page their number opens): its days.
  const month = insightsSince(new Date(now));
  const base = `/app/${slug}`;
  // What waits for a reply: the Inbox's Open view (and the sidebar's count).
  const needsReply = { projectId, spam: false, sample: false, handledBy: "TEAM" as const, status: "OPEN" as const, ...awake() };
  const conversationSelect = { number: true, subject: true, waitingSince: true, lastMessageAt: true } as const;
  // Not held ones (heldAt): they wait for approval, not triage.
  const toTriage = { projectId, sample: false, duplicateOfId: null, heldAt: null, status: "OPEN" as const };
  // As Feedback's Possible duplicates lists them: neither post merged since; neither held.
  const duplicate = { projectId, status: "PENDING" as const, post: { duplicateOfId: null, heldAt: null }, original: { duplicateOfId: null, heldAt: null } };
  // Held for approval (Feedback's Awaiting approval lists the posts); a comment on a post still held waits for its post.
  const heldPost = { projectId, sample: false, duplicateOfId: null, heldAt: { not: null } };
  const heldComment = { projectId, heldAt: { not: null }, post: { sample: false, heldAt: null } };
  const [replies, replyCount, triage, triageCount, duplicates, duplicateCount, targetsByProduct, failedSearches, failedQueries, setup, trendingVotes, started, [firstEmail], portal, heldPosts, heldPostCount, heldComments, heldCommentCount] =
    await Promise.all([
    // Set back to Open by hand, one has no `waitingSince`: its last message says how long. Both kinds' oldest, merged below.
    Promise.all([
      prisma.conversation.findMany({ where: { ...needsReply, waitingSince: { not: null } }, orderBy: { waitingSince: order }, take: ATTENTION, select: conversationSelect }),
      prisma.conversation.findMany({ where: { ...needsReply, waitingSince: null }, orderBy: { lastMessageAt: order }, take: ATTENTION, select: conversationSelect }),
    ]).then((lists) => lists.flat()),
    prisma.conversation.count({ where: needsReply }),
    prisma.post.findMany({ where: toTriage, orderBy: { createdAt: order }, take: ATTENTION, select: { number: true, title: true, createdAt: true } }),
    prisma.post.count({ where: toTriage }),
    prisma.duplicateSuggestion.findMany({
      where: duplicate,
      orderBy: { createdAt: order },
      take: ATTENTION,
      select: { id: true, createdAt: true, post: { select: { number: true, title: true } }, original: { select: { title: true } } },
    }),
    prisma.duplicateSuggestion.count({ where: duplicate }),
    // Autopilot's To review (posts and articles, the sidebar's count too), ordered below.
    autopilotTargets(projectId),
    // The queries that found nothing in the last 30 days and weren't dismissed since: the most searched first, as Reporting →
    // Searches lists them (the page its link opens); for All, the newest.
    prisma.$queryRaw<{ query: string; count: number; firstDay: Date }[]>`SELECT * FROM (${failedSearchesSql(projectId, month)}) s ORDER BY ${show ? Prisma.sql`count DESC` : Prisma.sql`"firstDay" DESC, count DESC`}, query LIMIT ${ATTENTION}`,
    prisma.$queryRaw<[{ count: number }]>`SELECT count(*)::int AS count FROM (${failedSearchesSql(projectId, month)}) s`,
    prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        name: true,
        widgetSeenAt: true,
        ssoSecret: true,
        supportInbox: true,
        uses: true,
        productsOff: true,
        setupSkipped: true,
        brandLogoId: true,
        brandLogoDarkId: true,
        brandColor: true,
        aiAnsweredAt: true,
        githubInstallation: { select: { projectId: true } },
        // The latest says whether one runs (one at a time, so a running one is the latest) or stopped: never every import's row.
        dataImports: { orderBy: { createdAt: "desc" }, select: { state: true }, take: 1 },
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
    prisma.vote.groupBy({ by: ["postId"], where: { projectId, createdAt: { gte: week }, post: { sample: false, heldAt: null } }, _count: { postId: true }, orderBy: { _count: { postId: "desc" } }, take: 5 }),
    hasOwnContent(projectId),
    // An email to the support address that went into the Inbox (not one ignored or refused, nor a reply to a conversation's
    // address, support+<token>@): the support email works. Imported conversations come with no email received. Its conversation
    // may be gone since (past the plan's history): still done.
    prisma.$queryRaw<[{ found: boolean }]>`SELECT EXISTS (SELECT 1 FROM inbound_email i LEFT JOIN conversation c ON c.id = i."conversationId" WHERE i."projectId" = ${projectId} AND i.status = 'ADDED' AND i.recipient NOT LIKE 'support+%' AND (c.id IS NULL OR c.origin = 'EMAIL')) AS found`,
    portalAddress(slug),
    prisma.post.findMany({ where: heldPost, orderBy: { heldAt: order }, take: ATTENTION, select: { number: true, title: true, heldAt: true } }),
    prisma.post.count({ where: heldPost }),
    prisma.comment.findMany({ where: heldComment, orderBy: { heldAt: order }, take: ATTENTION, select: { id: true, body: true, heldAt: true, post: { select: { number: true, title: true } } } }),
    prisma.comment.count({ where: heldComment }),
  ]);

  // A product switched off: nothing of it waits on Home, and nothing links into it.
  const on = (product: Product) => !setup.productsOff.includes(product);
  // Autopilot's To review in its order, an off product's and sample content left out: a sample row leading its board keeps the board's place.
  const targets = treeOrder([...(on("FEEDBACK") ? targetsByProduct.feedback : []), ...(on("HELP_CENTER") ? targetsByProduct.helpCenter : [])]).filter((target) => !target.sample);

  // Publish now on what completes a post emails people: Home asks first, saying how many.
  const shown = (show ? targets : [...targets].sort((a, b) => b.since.localeCompare(a.since))).slice(0, ATTENTION);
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
  const everyKind: { key: HomeKind; title: string; total: number; href: string; link?: string; items: AttentionItem[] }[] = [
    {
      key: "replies",
      title: "Needs reply",
      total: replyCount,
      href: `${base}/inbox`,
      items: replies
        .map((c): AttentionItem => ({ key: `c${c.number}`, kind: "replies", at: c.waitingSince ?? c.lastMessageAt, title: c.subject, action: "Reply", href: `${base}/inbox/${c.number}` }))
        .sort((a, b) => a.at.getTime() - b.at.getTime())
        // All takes the newest of every kind below.
        .slice(0, show ? ATTENTION : undefined),
    },
    {
      // To review's rows: a post or article each (whatever pull requests and Verify runs are behind it), opening its review.
      key: "review",
      title: "To review",
      total: targets.length,
      href: `${base}/code-changes`,
      items: shown.map((target): AttentionItem => {
        // A post's path is `feedback/<its id>`.
        const completes = completing.has(target.path.slice("feedback/".length));
        const moving = progress.get(target.path.slice("feedback/".length))?.IN_PROGRESS ?? 0;
        return {
          key: `t${target.path}`,
          kind: "review",
          at: new Date(target.since),
          title: target.title,
          action: "Review",
          href: `${base}/code-changes/${target.path}`,
          ...(target.nextDueAt && {
            scheduled: completes
              ? { ids: target.scheduled, dueAt: target.nextDueAt, emails: emails.get(target.path.slice("feedback/".length)) ?? 0, posts: 1 }
              : { ids: target.scheduled, dueAt: target.nextDueAt, emails: moving, posts: 0, ...(moving > 0 && { warning: progressWarning(moving) }) },
          }),
        };
      }),
    },
    {
      key: "held",
      title: "Awaiting approval",
      total: heldPostCount + heldCommentCount,
      // Feedback's list has the posts, not the comments: "See held posts", and only while there are some.
      href: heldPostCount > 0 ? `${base}/feedback?show=held` : "",
      link: "See held posts",
      items: [
        ...heldPosts.map((p): AttentionItem => ({ key: `h${p.number}`, kind: "held", at: p.heldAt!, title: p.title, action: "Open", href: `${base}/p/${p.number}`, held: { number: p.number, title: p.title } })),
        ...heldComments.map((c): AttentionItem => ({
          key: `hc${c.id}`,
          kind: "held",
          at: c.heldAt!,
          // An image alone has no words: named as one.
          title: firstLine(c.body) ? `“${firstLine(c.body)}”` : "A comment with an image",
          about: `Comment on ${c.post.title}`,
          action: "Open",
          href: `${base}/p/${c.post.number}`,
          // Named by its words, as on the post page: two on one post apart.
          held: { number: c.post.number, title: heldCommentName(c.body), commentId: c.id },
        })),
      ]
        .sort((a, b) => (show ? a.at.getTime() - b.at.getTime() : b.at.getTime() - a.at.getTime()))
        .slice(0, ATTENTION),
    },
    {
      key: "triage",
      title: "To triage",
      total: triageCount,
      href: `${base}/feedback`,
      items: triage.map((p): AttentionItem => ({ key: `p${p.number}`, kind: "triage", at: p.createdAt, title: p.title, action: "Triage", href: `${base}/p/${p.number}` })),
    },
    {
      key: "duplicates",
      title: "Duplicates",
      total: duplicateCount,
      href: `${base}/feedback?show=duplicates`,
      items: duplicates.map((d): AttentionItem => ({ key: `d${d.id}`, kind: "duplicates", at: d.createdAt, title: `${d.post.title} → ${d.original.title}`, action: "Merge", href: `${base}/feedback?show=duplicates` })),
    },
    {
      key: "docs",
      title: "Missing from docs",
      total: failedQueries[0].count,
      href: `${base}/reporting/searches`,
      // It lists only the most searched.
      link: "Open Searches",
      items: failedSearches.map((s): AttentionItem => ({
        key: `s${s.query}`,
        kind: "docs",
        // Counted by day: All ranks it by the end of its first one (or now), not that day's midnight.
        at: new Date(Math.min(now, s.firstDay.getTime() + DAY)),
        title: `“${s.query}”`,
        detail: `${s.count} ${s.count === 1 ? "search" : "searches"}`,
        action: "Write",
        href: `${base}/docs/new?title=${encodeURIComponent(s.query)}`,
      })),
    },
  ];
  // A kind with rows stays even if its count (a query of its own, not a snapshot with them) came back 0: the page looks each row's kind up.
  const kinds = everyKind.filter((kind) => (kind.total > 0 || kind.items.length > 0) && (kind.key === "review" || on(KIND_PRODUCTS[kind.key])));
  // One kind: its rows as its list has them. All: the newest across kinds, oldest first.
  const attention = show
    ? (kinds.find((kind) => kind.key === show)?.items ?? [])
    : kinds
        .flatMap((kind) => kind.items)
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, ATTENTION)
        .reverse();

  const trendingPosts = await prisma.post.findMany({
    where: { id: { in: trendingVotes.map((v) => v.postId) }, duplicateOfId: null },
    select: { id: true, number: true, title: true, voteCount: true },
  });
  const trending = (on("FEEDBACK") ? trendingVotes : []).flatMap((v) => {
    const post = trendingPosts.find((p) => p.id === v.postId);
    return post ? [{ ...post, thisWeek: v._count.postId }] : [];
  });

  // What the team said it will use after "Create project" picks the steps; nothing picked (projects from before, or skipped), every step.
  const uses = (...any: ProjectUse[]) => homeUses(setup.uses, setup.productsOff, any);
  // Support is set up once its first email is in (any, a test or a forwarding confirmation too), or once the inbox is on where
  // the server takes no email.
  const supportSet = setup.supportInbox && (firstEmail.found || supportDomain() === null);
  // An import running: nothing for the team to do on it until it finishes. The latest one failed, and none finished:
  // it stopped, and is to do again.
  const imported = setup._count.dataImports > 0;
  const importing = !imported && setup.dataImports[0]?.state === "RUNNING";
  const stopped = !imported && setup.dataImports[0]?.state === "FAILED";
  // Ten steps in two stages (make it yours, launch), in the order a team does them. Each with what it's
  // for, in a line under its title: the same whatever the server or the project has turned on (a product choice: most
  // teams will use it all).
  const all: Record<
    (typeof SETUP_STEP_KEYS)[number],
    { stage: "see" | "live"; title: string; description: string; action: string; done: boolean; waiting?: string; inProgress?: boolean; failed?: boolean; href: string; shown: boolean }
  > = {
    import: { stage: "see", title: "Import your data", description: stopped ? "What came across so far is kept." : "Your posts, articles and users come with you.", action: stopped ? "Try again" : "Import", done: imported, inProgress: importing, failed: stopped, href: `${base}/settings/import-export`, shown: true },
    // One of its own: a logo (either theme's) or an accent colour.
    brand: { stage: "see", title: "Add your logo", description: "Your portal, widget and emails look like yours.", action: "Add logo", done: setup.brandLogoId !== null || setup.brandLogoDarkId !== null || setup.brandColor !== null, href: `${base}/settings/branding`, shown: true },
    article: { stage: "see", title: "Publish an article", description: "The start of your help center.", action: "Write", done: setup._count.articles > 0, href: `${base}/docs/new`, shown: uses("docs") },
    // Only where the server's AI can answer; asked on the portal's help center, where Ask AI is (so not while it's off). Done once it has
    // answered one (kept on the project: the questions go with old history).
    ask: { stage: "see", title: "Ask the AI", description: "It answers from your articles.", action: "Ask a question", done: setup.aiAnsweredAt !== null, href: `${portal}/help`, shown: answersEnabled() && uses("docs", "support") && on("HELP_CENTER") },
    // Only where the server can connect it; Autopilot updates feedback, docs and the changelog from merges.
    github: { stage: "see", title: "Connect GitHub", description: "Autopilot follows what you ship.", action: "Connect", done: setup.githubInstallation !== null, href: `${base}/settings/integrations`, shown: githubConfig() !== null && uses("feedback", "docs", "changelog") },
    changelog: { stage: "see", title: "Publish an update", description: "Show users what shipped.", action: "New entry", done: setup._count.changelogEntries > 0, href: `${base}/changelog/new`, shown: uses("changelog") },
    widget: { stage: "live", title: "Add the widget", description: `Help, feedback and news inside ${setup.name}.`, action: "Get snippet", done: setup.widgetSeenAt !== null, href: `${base}/settings/widget`, shown: true },
    support: { stage: "live", title: "Set up the inbox", description: "Widget messages and support email, together.", action: "Set up", done: supportSet, waiting: setup.supportInbox && !supportSet ? "Waiting for your first email" : undefined, href: `${base}/settings/support`, shown: uses("support") },
    // Who's posting and who's writing in, signed in from the team's own app.
    sso: { stage: "live", title: "Set up SSO", description: "Posts and messages say who they're from.", action: "Set up", done: setup.ssoSecret !== null, href: `${base}/settings/access-sign-in#sso`, shown: uses("feedback", "support") },
    team: { stage: "live", title: "Invite your team", description: "Share triage and replies.", action: "Invite", done: setup._count.team > 1 || setup._count.invitations > 0, href: `${base}/settings/team`, shown: true },
  };
  // In that order, done or not: the next step is the first neither done nor skipped (nor in progress). A skipped one stays in the list.
  const steps = SETUP_STEP_KEYS.flatMap((key) => {
    const { shown, ...step } = all[key];
    return shown ? [{ key, ...step, skipped: !step.done && setup.setupSkipped.includes(key) }] : [];
  });

  return {
    // Each kind's name, how many and its list (the filters), and the rows shown.
    kinds: kinds.map(({ items: _, ...kind }) => kind),
    attention,
    show: show ?? null,
    // Nothing of its own yet (sample content aside): Home offers sample content, and says how to start rather than "all caught up".
    started,
    // Get set up's pictures show it.
    name: setup.name,
    // Over once every step is done or skipped.
    setup: steps.every((step) => step.done || step.skipped) ? null : steps,
    trending,
  };
}
