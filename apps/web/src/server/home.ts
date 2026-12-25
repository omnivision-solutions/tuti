import { prisma, type Product } from "@tuti/db";
import { answersEnabled } from "@tuti/shared";

import { firstLine, sharedWord } from "@/lib/format";
import { githubConfig } from "@/lib/github";
import { type ProjectUse, SETUP_STEP_KEYS } from "@/lib/project-uses";
import { progressWarning, treeOrder } from "@/lib/autopilot-words";
import { autopilotTargets, emailedOnCompletion, emailedOnMove } from "@/server/operations/code-changes";
import { awake, teamSubjects } from "@/server/operations/conversations";
import { portalAddress } from "@/server/custom-domains";
import type { HomeKind } from "@/server/operations/home";
import { failedSearchesSql, insightsSince } from "@/server/operations/docs-insights";
import { supportDomain, supportEmailReceived } from "@/server/inbound";
import { hasOwnContent } from "@/server/sample-content";

/** The product each of Home's parts is for. */
const USE_PRODUCTS: Record<ProjectUse, Product> = { feedback: "FEEDBACK", docs: "HELP_CENTER", changelog: "CHANGELOG", support: "INBOX" };

/**
 * Whether Home shows what's for any of `any`: one that isn't switched off (docs/plan.md, ST42; the first run's picks
 * set the switches since ST41).
 */
export const homeUses = (off: Product[], any: readonly ProjectUse[]) => any.some((use) => !off.includes(USE_PRODUCTS[use]));

/** Each of the lanes' kinds' product (Tuti AI's reviews: their own, a post's or an article's). */
const KIND_PRODUCTS: Record<Exclude<HomeKind, "review">, Product> = { replies: "INBOX", held: "FEEDBACK", triage: "FEEDBACK", duplicates: "FEEDBACK", docs: "HELP_CENTER" };

/** What waits on the team, lane by lane, what's left to set up and the trending feedback. */
export type HomeOverview = Awaited<ReturnType<typeof homeOverview>>;

/** How many conversations the Reply lane lists one by one, Tuti AI's updates going out the "In" lane lists, and titles a row's muted line names. */
const REPLY_ROWS = 3;
const SCHEDULED_ROWS = 4;
const TITLES = 3;
const DAY = 86_400_000;
/** An incident: at least this many reports in all, of which the Triage lane lists this many, and this week's possible duplicates it looks through. */
const INCIDENT_REPORTS = 3;
const INCIDENT_ROWS = 5;
// ponytail: this week's pending pairs, the newest 500; a project with more in a week shows the biggest among those.
const INCIDENT_PAIRS = 500;
/** Senders the Likely automated row names, and the addresses (with a name) it groups by domain. */
const SENDERS = 3;
// ponytail: the 200 commonest address-and-name pairs; past that, a domain's count and "+N more" can come out low.
const SENDER_GROUPS = 200;

/** One conversation waiting for a reply: how long, its subject, and where to reply. */
export type ReplyRow = { number: number; title: string; at: Date; href: string };

/** One of the Next and Later lanes' rows: a kind, how many, the first few's titles, and the list that has them all. */
export type LaneRow = { key: HomeKind; count: number; label: string; titles: string[]; action: string; href: string };

/** "2 posts to triage", "1 comment held for approval". */
const counted = (n: number, one: string, many: string) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

/**
 * A project's Home (docs/plan.md, "Home: urgency rail (V5C)"; its numbers are operations/home.ts's): what waits on the
 * team in lanes, the most urgent first, each only while it has something.
 * - `replies`: people's conversations needing a reply (the Inbox's Open view, less Likely automated): how many, how many
 *   have nobody assigned, the recent ones (under a week) oldest first, and those waiting longer as one count with the oldest.
 * - `automated`: the Inbox's Likely automated (Open's that a service's notice started): how many, and their senders.
 * - `incident`: a burst of reports about one problem (a new post to triage and its possible duplicates from this week), the
 *   biggest, with the posts behind it; they leave `next`'s triage row.
 * - `scheduled`: Tuti AI's updates that go out by themselves, the soonest first, with what Stop and Publish now need.
 * - `next`: decisions only the team makes (held posts and comments, posts to triage, Tuti AI's updates to review);
 *   `later`: housekeeping (possible duplicates, help center searches that found nothing). A row a kind.
 * With "Get set up"'s steps while one is neither done nor skipped (verifying the person's own email isn't a step: the
 * strip above every page in /app asks for it), whether the project has content of its own yet, and the ideas with
 * the most votes this week. Sample content (server/sample-content.ts) is left out of all of it.
 */
export async function homeOverview(projectId: string, slug: string) {
  const now = Date.now();
  const week = new Date(now - 7 * DAY);
  // Searches as Reporting → Searches counts them (the page its row opens): its days.
  const month = insightsSince(new Date(now));
  const base = `/app/${slug}`;
  // What waits for a reply: the Inbox's Open view (and the sidebar's count). Set back to Open by hand, one has no
  // `waitingSince`: its last message says how long.
  const needsReply = { projectId, spam: false, sample: false, handledBy: "TEAM" as const, status: "OPEN" as const, ...awake() };
  // The Reply lane's are people's; those a service's notice started (the Inbox's Likely automated view) are one row apart.
  const people = { ...needsReply, likelyAutomated: false };
  const notices = { ...needsReply, likelyAutomated: true };
  const since = { waitingSince: { not: null } };
  const reopened = { waitingSince: null };
  const conversationSelect = { id: true, number: true, subject: true, waitingSince: true, lastMessageAt: true } as const;
  // Not held ones (heldAt): they wait for approval, not triage.
  const toTriage = { projectId, sample: false, duplicateOfId: null, heldAt: null, status: "OPEN" as const };
  // As Feedback's Possible duplicates lists them: neither post merged since; neither held.
  const duplicate = { projectId, status: "PENDING" as const, post: { duplicateOfId: null, heldAt: null }, original: { duplicateOfId: null, heldAt: null } };
  // Held for approval (Feedback's Awaiting approval lists the posts); a comment on a post still held waits for its post.
  const heldPost = { projectId, sample: false, duplicateOfId: null, heldAt: { not: null } };
  const heldComment = { projectId, heldAt: { not: null }, post: { sample: false, heldAt: null } };
  // This week's posts that could be an incident's reports: neither merged nor held, nor sample content.
  const thisWeek = { sample: false, duplicateOfId: null, heldAt: null, createdAt: { gte: week } };
  const [recent, oldest, replyCount, longCount, unassigned, automatedCount, automatedSenders, pairs, duplicates, duplicateCount, targetsByProduct, failedSearches, failedQueries, setup, trendingVotes, started, emailReceived, portal, heldPosts, heldPostCount, heldComments, heldCommentCount] =
    await Promise.all([
    // Waiting under a week, the longest first; and the longest of all. Each kind of wait's, merged below.
    Promise.all([
      prisma.conversation.findMany({ where: { ...people, waitingSince: { gte: week } }, orderBy: { waitingSince: "asc" }, take: REPLY_ROWS, select: conversationSelect }),
      prisma.conversation.findMany({ where: { ...people, ...reopened, lastMessageAt: { gte: week } }, orderBy: { lastMessageAt: "asc" }, take: REPLY_ROWS, select: conversationSelect }),
    ]).then((lists) => lists.flat()),
    Promise.all([
      prisma.conversation.findFirst({ where: { ...people, ...since }, orderBy: { waitingSince: "asc" }, select: conversationSelect }),
      prisma.conversation.findFirst({ where: { ...people, ...reopened }, orderBy: { lastMessageAt: "asc" }, select: conversationSelect }),
    ]),
    prisma.conversation.count({ where: people }),
    prisma.conversation.count({ where: { ...people, AND: [{ OR: [{ waitingSince: { lt: week } }, { ...reopened, lastMessageAt: { lt: week } }] }] } }),
    prisma.conversation.count({ where: { ...people, assigneeId: null } }),
    prisma.conversation.count({ where: notices }),
    prisma.conversation.groupBy({ by: ["email", "name", "userId"], where: notices, _count: { _all: true }, orderBy: [{ _count: { id: "desc" } }, { email: "asc" }], take: SENDER_GROUPS }),
    prisma.duplicateSuggestion.findMany({
      where: { ...duplicate, post: thisWeek, original: thisWeek },
      orderBy: { createdAt: "desc" },
      take: INCIDENT_PAIRS,
      select: { postId: true, originalId: true, post: { select: { status: true, createdAt: true } }, original: { select: { status: true, createdAt: true } } },
    }),
    prisma.duplicateSuggestion.findMany({ where: duplicate, orderBy: { createdAt: "desc" }, take: TITLES, select: { post: { select: { title: true } } } }),
    prisma.duplicateSuggestion.count({ where: duplicate }),
    // Tuti AI's To review (posts and articles, the sidebar's count too), ordered below.
    autopilotTargets(projectId),
    // The queries that found nothing in the last 30 days and weren't dismissed since: the most searched first, as
    // Reporting → Searches lists them (the page its row opens).
    prisma.$queryRaw<{ query: string }[]>`SELECT query FROM (${failedSearchesSql(projectId, month)}) s ORDER BY count DESC, query LIMIT ${TITLES}`,
    prisma.$queryRaw<[{ count: number }]>`SELECT count(*)::int AS count FROM (${failedSearchesSql(projectId, month)}) s`,
    prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        name: true,
        widgetSeenAt: true,
        ssoSecret: true,
        supportInbox: true,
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
    supportEmailReceived(projectId),
    portalAddress(slug),
    prisma.post.findMany({ where: heldPost, orderBy: { heldAt: "asc" }, take: TITLES, select: { title: true, heldAt: true } }),
    prisma.post.count({ where: heldPost }),
    prisma.comment.findMany({ where: heldComment, orderBy: { heldAt: "asc" }, take: TITLES, select: { body: true, heldAt: true, post: { select: { number: true } } } }),
    prisma.comment.count({ where: heldComment }),
  ]);

  // A product switched off: nothing of it waits on Home, and nothing links into it.
  const on = (product: Product) => !setup.productsOff.includes(product);
  // Tuti AI's To review in its order, an off product's and sample content left out.
  const targets = treeOrder([...(on("FEEDBACK") ? targetsByProduct.feedback : []), ...(on("HELP_CENTER") ? targetsByProduct.helpCenter : [])]).filter((target) => !target.sample);
  // Going out by themselves, the soonest first; the rest wait for a review.
  const going = targets.filter((target) => target.nextDueAt).sort((a, b) => a.nextDueAt!.localeCompare(b.nextDueAt!));
  const toReview = targets.filter((target) => !target.nextDueAt);

  // Publish now on what completes a post emails people: Home asks first, saying how many.
  const shown = going.slice(0, SCHEDULED_ROWS);
  const completions = await prisma.codeChangeAction.findMany({
    where: { id: { in: shown.flatMap((target) => target.scheduled) }, kind: "RESOLVES", post: { status: { not: "COMPLETED" }, duplicateOfId: null } },
    select: { postId: true },
  });
  const completing = new Set(completions.flatMap((action) => (action.postId ? [action.postId] : [])));
  // And on a progress update that moves its post on to In progress (by itself it emails nobody; Publish now is the
  // teammate's, so it does), counted as Tuti AI's review counts it.
  const progressing = await prisma.codeChangeAction.findMany({
    where: { id: { in: shown.flatMap((target) => target.scheduled) }, kind: "MOVES_FORWARD", post: { status: { in: ["OPEN", "UNDER_REVIEW", "PLANNED"] }, duplicateOfId: null } },
    select: { post: { select: { id: true, status: true } } },
  });
  const [emails, progress] = await Promise.all([
    emailedOnCompletion(projectId, [...completing]),
    emailedOnMove(projectId, progressing.flatMap((action) => (action.post && !completing.has(action.post.id) ? [action.post] : []))),
  ]);

  // An incident: a post to triage from this week with the posts from this week its possible duplicates link it to
  // (either side), at least three reports in all; the biggest (ties: the newest). Its posts leave Next's triage row.
  const linked = new Map<string, { status: string; createdAt: Date; others: Set<string> }>();
  for (const pair of pairs) {
    for (const [id, side, other] of [[pair.postId, pair.post, pair.originalId], [pair.originalId, pair.original, pair.postId]] as const) {
      const entry = linked.get(id) ?? { ...side, others: new Set<string>() };
      entry.others.add(other);
      linked.set(id, entry);
    }
  }
  const [lead] = [...linked]
    .filter(([, entry]) => entry.status === "OPEN" && entry.others.size + 1 >= INCIDENT_REPORTS)
    .sort(([, a], [, b]) => b.others.size - a.others.size || b.createdAt.getTime() - a.createdAt.getTime());
  const reports = on("FEEDBACK") && lead ? await prisma.post.findMany({ where: { projectId, id: { in: [lead[0], ...lead[1].others] } }, orderBy: { createdAt: "desc" }, select: { id: true, number: true, title: true, voteCount: true, createdAt: true } }) : [];
  const incident = (() => {
    const first = reports.find((post) => post.id === lead?.[0]);
    if (!first) return null;
    const others = reports.filter((post) => post !== first);
    const topic = sharedWord(reports.map((post) => post.title));
    // "today" while the oldest is under a day old; else the span from it to the newest, in whole days.
    const oldest = reports.at(-1)!.createdAt.getTime();
    const when = now - oldest < DAY ? "today" : `in ${counted(Math.max(1, Math.ceil((reports[0]!.createdAt.getTime() - oldest) / DAY)), "day", "days")}`;
    const ids = new Set(reports.map((post) => post.id));
    const included = pairs.filter((pair) => ids.has(pair.postId) && ids.has(pair.originalId)).length;
    const post = (p: (typeof reports)[number]) => ({ number: p.number, title: p.title, votes: p.voteCount, href: `${base}/p/${p.number}` });
    return {
      title: `${reports.length.toLocaleString("en")} ${topic ? `reports about ${topic}` : "similar reports"} ${when}`,
      sub: `1 new post to triage · ${counted(others.length, "possible duplicate", "possible duplicates")}`,
      href: `${base}/p/${first.number}`,
      // The new post first, then its possible duplicates, the newest first.
      posts: [first, ...others].slice(0, INCIDENT_ROWS).map(post),
      more: Math.max(0, reports.length - INCIDENT_ROWS),
      // Later's duplicate pairs include the incident's: the pairs among its posts.
      includes: `Includes ${included.toLocaleString("en")} ${topic ? `about ${topic}` : "in Triage"}`,
    };
  })();
  // Only the posts the lane lists leave Next's triage row: those past its "+N more" stay counted there.
  const notIncident = { ...toTriage, number: { notIn: incident?.posts.map((post) => post.number) ?? [] } };
  const [triage, triageCount] = await Promise.all([
    prisma.post.findMany({ where: notIncident, orderBy: { createdAt: "asc" }, take: TITLES, select: { title: true } }),
    prisma.post.count({ where: notIncident }),
  ]);

  // Customers waiting: the recent ones a row each, the longest first; those waiting over a week one row, opening the oldest.
  const at = (c: { waitingSince: Date | null; lastMessageAt: Date }) => c.waitingSince ?? c.lastMessageAt;
  const listed = recent.sort((a, b) => at(a).getTime() - at(b).getTime()).slice(0, REPLY_ROWS);
  // In the team's language where Tuti translated it, as the Inbox's list says it.
  const replySubjects = await teamSubjects(listed);
  const first = oldest.flatMap((c) => (c ? [c] : [])).sort((a, b) => at(a).getTime() - at(b).getTime())[0];
  const replies =
    on("INBOX") && replyCount > 0
      ? {
          total: replyCount,
          unassigned,
          href: `${base}/inbox`,
          rows: listed.map((c): ReplyRow => ({ number: c.number, title: replySubjects.get(c.id) ?? c.subject, at: at(c), href: `${base}/inbox/${c.number}` })),
          long: longCount > 0 && first ? { count: longCount, at: at(first), href: `${base}/inbox/${first.number}` } : null,
        }
      : null;

  // Mail from services: how many, and who from by email domain (one service's addresses count once), the most first,
  // each named by its commonest From name, else its domain.
  const domains = new Map<string, { count: number; names: Map<string, number> }>();
  // One from a known user's address keeps its address and name on the user, as the Inbox names it.
  const userIds = [...new Set(automatedSenders.flatMap((group) => (group.email || !group.userId ? [] : [group.userId])))];
  const users = new Map((userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true, name: true } }) : []).map((user) => [user.id, user]));
  for (const group of automatedSenders) {
    const user = group.email ? null : users.get(group.userId ?? "");
    const [email, name] = [group.email ?? user?.email ?? null, group.name ?? user?.name ?? null];
    // A known user is one person, not a service: keyed by their whole address, which no domain merge ever matches.
    const domain = (user ? email?.toLowerCase() : email?.split("@")[1]?.toLowerCase()) ?? "";
    const entry = domains.get(domain) ?? { count: 0, names: new Map<string, number>() };
    entry.count += group._count._all;
    if (name) entry.names.set(name, (entry.names.get(name) ?? 0) + group._count._all);
    domains.set(domain, entry);
  }
  // A service's domain and its subdomains (receipts@pay…, billing@mail.pay…) are one sender, under its outermost domain,
  // when they go by the same From name (or the subdomain's has none): a platform's customers on its subdomains stay apart.
  const commonest = (names: Map<string, number>) => [...names].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0];
  // An unnamed parent goes by the name of the service it joins (eu.mail.pay… "Paybox" → mail.pay… → pay… "Paybox").
  const nameOf = (domain: string): string | undefined => commonest(domains.get(domain)!.names) ?? (rootOf(domain) === domain ? undefined : nameOf(rootOf(domain)));
  const sameService = (sub: string, parent: string) => {
    const name = commonest(domains.get(sub)!.names);
    return !name || name === nameOf(parent);
  };
  // Each domain joins its nearest parent if it's the same service, and that parent its own: never past a service of another name.
  const roots = new Map<string, string>();
  const rootOf = (domain: string): string => {
    const known = roots.get(domain);
    if (known !== undefined) return known;
    const parent = [...domains.keys()].filter((other) => domain.endsWith(`.${other}`)).sort((a, b) => b.length - a.length)[0];
    const root = parent && sameService(domain, parent) ? rootOf(parent) : domain;
    roots.set(domain, root);
    return root;
  };
  const services = new Map<string, { count: number; names: Map<string, number> }>();
  for (const [domain, { count, names }] of domains) {
    const root = rootOf(domain);
    const entry = services.get(root) ?? { count: 0, names: new Map<string, number>() };
    entry.count += count;
    for (const [name, n] of names) entry.names.set(name, (entry.names.get(name) ?? 0) + n);
    services.set(root, entry);
  }
  // Each named by its commonest From name, unless another service has that name too ("Notifications"): then its domain.
  const named = [...services].map(([root, { count, names }]) => ({ root, count, name: commonest(names) }));
  const labels = new Map<string, number>();
  for (const { root, count, name } of named) {
    const label = name && named.filter((other) => other.name === name).length === 1 ? name : root;
    if (label) labels.set(label, (labels.get(label) ?? 0) + count);
  }
  const senders = [...labels].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const automated =
    on("INBOX") && automatedCount > 0
      ? {
          count: automatedCount,
          senders: [...senders.slice(0, SENDERS).map((s) => `${s.label} ${s.count.toLocaleString("en")}`), ...(senders.length > SENDERS ? [`+${(senders.length - SENDERS).toLocaleString("en")} more`] : [])].join(" · "),
          href: `${base}/inbox?view=automated`,
        }
      : null;

  const scheduled =
    going.length > 0
      ? {
          total: going.length,
          dueAt: going[0]!.nextDueAt!,
          href: `${base}/code-changes`,
          updates: shown.map((target) => {
            // A post's path is `feedback/<its id>`.
            const postId = target.path.slice("feedback/".length);
            const moving = progress.get(postId)?.IN_PROGRESS ?? 0;
            return {
              key: target.path,
              title: target.title,
              section: target.section,
              badge: target.badge,
              href: `${base}/code-changes/${target.path}`,
              ids: target.scheduled,
              ...(completing.has(postId) ? { emails: emails.get(postId) ?? 0, posts: 1 } : { emails: moving, posts: 0, ...(moving > 0 && { warning: progressWarning(moving) }) }),
            };
          }),
        }
      : null;

  // Held: Feedback's list has the posts, not the comments. Review opens where the oldest one is approved: a comment's post, or that list.
  const oldestComment = heldComments[0] && (!heldPosts[0] || heldComments[0].heldAt! < heldPosts[0].heldAt!) ? heldComments[0] : null;
  const heldTitles = [...heldPosts.map((p) => ({ at: p.heldAt!, title: p.title })), ...heldComments.map((c) => ({ at: c.heldAt!, title: firstLine(c.body) ? `“${firstLine(c.body)}”` : "A comment with an image" }))]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, TITLES)
    .map((held) => held.title);
  const rows = (
    [
      {
        key: "held",
        count: heldPostCount + heldCommentCount,
        // Both kinds held: two or more, so "posts and comments".
        label: counted(heldPostCount + heldCommentCount, heldCommentCount === 0 ? "post" : "comment", heldCommentCount === 0 ? "posts" : heldPostCount === 0 ? "comments" : "posts and comments") + " held for approval",
        titles: heldTitles,
        action: "Review",
        href: oldestComment ? `${base}/p/${oldestComment.post.number}` : `${base}/feedback?show=held`,
      },
      { key: "triage", count: triageCount, label: counted(triageCount, "post", "posts") + " to triage", titles: triage.map((p) => p.title), action: "Triage", href: `${base}/feedback` },
      { key: "review", count: toReview.length, label: counted(toReview.length, "Tuti AI update", "Tuti AI updates") + " to review", titles: toReview.slice(0, TITLES).map((t) => t.title), action: "Review", href: `${base}/code-changes` },
      {
        key: "duplicates",
        count: duplicateCount,
        label: counted(duplicateCount, "possible duplicate pair", "possible duplicate pairs"),
        titles: incident ? [incident.includes] : [...new Set(duplicates.map((d) => d.post.title))],
        action: "Review pairs",
        href: `${base}/feedback?show=duplicates`,
      },
      {
        key: "docs",
        count: failedQueries[0].count,
        label: counted(failedQueries[0].count, "help center search", "help center searches") + " with no results",
        titles: failedSearches.map((s) => `“${s.query}”`),
        action: "View searches",
        href: `${base}/reporting/searches`,
      },
    ] satisfies LaneRow[]
  ).filter((row) => row.count > 0 && (row.key === "review" || on(KIND_PRODUCTS[row.key])));
  const LATER: HomeKind[] = ["duplicates", "docs"];

  const trendingPosts = await prisma.post.findMany({
    where: { id: { in: trendingVotes.map((v) => v.postId) }, duplicateOfId: null },
    select: { id: true, number: true, title: true, voteCount: true },
  });
  const trending = (on("FEEDBACK") ? trendingVotes : []).flatMap((v) => {
    const post = trendingPosts.find((p) => p.id === v.postId);
    return post ? [{ ...post, thisWeek: v._count.postId }] : [];
  });

  // A product's steps show while it's on.
  const uses = (...any: ProjectUse[]) => homeUses(setup.productsOff, any);
  // Support is set up once its first email is in (any, a test or a forwarding confirmation too), or once the inbox is on where
  // the server takes no email.
  const supportSet = setup.supportInbox && (emailReceived || supportDomain() === null);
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
    article: { stage: "see", title: "Publish an article", description: "The start of your help center.", action: "Write", done: setup._count.articles > 0, href: `${base}/help-center/new`, shown: uses("docs") },
    // Only where the server's AI can answer; asked on the portal's help center, where Ask AI is (so not while it's off). Done once it has
    // answered one (kept on the project: the questions go with old history).
    ask: { stage: "see", title: "Ask the AI", description: "It answers from your articles.", action: "Ask a question", done: setup.aiAnsweredAt !== null, href: `${portal}/help`, shown: answersEnabled() && on("HELP_CENTER") },
    // Only where the server can connect it; Autopilot updates feedback, docs and the changelog from merges.
    github: { stage: "see", title: "Connect GitHub", description: "Tuti AI follows what you ship.", action: "Connect", done: setup.githubInstallation !== null, href: `${base}/settings/integrations`, shown: githubConfig() !== null && uses("feedback", "docs", "changelog") },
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
    replies,
    // Shown in the Reply lane, or in Later when no person waits.
    automated,
    incident,
    scheduled,
    next: rows.filter((row) => !LATER.includes(row.key)),
    later: rows.filter((row) => LATER.includes(row.key)),
    // Nothing of its own yet (sample content aside): Home offers sample content, and says how to start rather than "all caught up".
    started,
    // Get set up's pictures show it.
    name: setup.name,
    // Over once every step is done or skipped.
    setup: steps.every((step) => step.done || step.skipped) ? null : steps,
    trending,
  };
}
