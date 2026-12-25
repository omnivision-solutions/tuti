import { type DiffLine, diffLines, nearChanges } from "@tuti/content";
import { type CodeChangeActionKind, type PostStatus, prisma } from "@tuti/db";
import { autopilotEmail, type AutopilotEmailChange, type AutopilotEmailUpdate, emailConfigured, sendEmail } from "@tuti/email";
import { codeChangesEnabled, log, planIncludes } from "@tuti/shared";
import { statusMoveEmails } from "@tuti/shared/status-emails";

import { hasTeammateEdit, newestRevision } from "./article-layers";
import { type AutopilotButton, holdsForTeam, inReview, POST_COMMENT_MAX, POST_UPDATE, postUpdate, reviewPath, signAutopilotButton } from "./autopilot";
import { draftPlace, type NewArticlePayload, placeWords } from "./code-change-docs";

/**
 * Autopilot's email (docs/plan.md, A5): when a change's analysis is saved, each person told about it
 * gets a notice; a minute's sweep sends each person's notices from the same ten minutes in one email.
 */

/** How long notices wait for others to join them in one email. */
const MERGE_MINUTES = 10;
/** How long a sweep's claim on notices holds: one that stopped before sending them (a deploy) leaves them to the next after this. */
const CLAIM_MINUTES = 15;
/** Sends of one email to an address the mail server refuses (5xx) before it's given up, CLAIM_MINUTES apart. */
const MAX_SENDS = 5;
/** Updates shown in an email; past them, "+N more in Tuti". */
const SHOWN = 5;

/** Kinds customers see once they go out (the rest are drafts only the team sees). */
const PUBLIC = new Set<CodeChangeActionKind>(["RESOLVES", "MOVES_FORWARD", "ARTICLE_EDIT"]);

/** Applied by Autopilot itself, nobody approving it. */
const auto = (action: { payload: unknown }) => ((action.payload ?? {}) as { auto?: boolean }).auto === true;
/** When Autopilot made an update its own: when the runner marked it (`autoAt`), or before that was kept, when it was decided. */
const goneAt = (action: { payload: unknown; decidedAt: Date | null }) => {
  const autoAt = ((action.payload ?? {}) as { autoAt?: unknown }).autoAt;
  return typeof autoAt === "string" ? new Date(autoAt) : action.decidedAt;
};
/** Gone out by itself where customers see it. */
const wentOut = (action: { kind: CodeChangeActionKind; status: string; payload: unknown }) => action.status === "APPLIED" && auto(action) && PUBLIC.has(action.kind);

const appOrigin = () => (process.env.APP_URL ? new URL(process.env.APP_URL).origin : "");

/**
 * Who's told about a change: its project's owners, admins when the project says so, and the team
 * members it chose, each unless they turned Autopilot's email off. Owners are told whatever they
 * chose when something customers see goes out by itself, so the hold never passes unseen. Returns how many.
 */
export async function queueAutopilotNotices(codeChangeId: string): Promise<number> {
  // Called once the analysis is saved: a failure here is logged, not the analysis's (which would mark it failed and run it again).
  return queueNotices(codeChangeId).catch((error: unknown) => {
    log.error("Queuing Autopilot's email failed", { error, codeChangeId });
    return 0;
  });
}

async function queueNotices(codeChangeId: string): Promise<number> {
  const change = await prisma.codeChange.findUnique({
    where: { id: codeChangeId },
    select: {
      projectId: true,
      project: { select: { autopilotTellAdmins: true } },
      actions: { where: { ...inReview, status: { in: ["PENDING", "STALE", "SCHEDULED", "APPLIED"] } }, select: { kind: true, status: true, payload: true, decidedAt: true } },
    },
  });
  // What customers see that went out by itself just now (no hold: the runner may apply it before this runs) is this analysis's.
  const justNow = new Date(Date.now() - MERGE_MINUTES * 60_000);
  const gone = change?.actions.filter((action) => wentOut(action) && (goneAt(action)?.getTime() ?? 0) > justNow.getTime()) ?? [];
  // Nothing to do or tell, nothing to say.
  if (!change || (!change.actions.some((action) => action.status !== "APPLIED") && gone.length === 0)) {
    return 0;
  }
  const goesOutUnseen = gone.length > 0 || change.actions.some((action) => action.status === "SCHEDULED" && PUBLIC.has(action.kind));
  const team = await prisma.teamMember.findMany({
    where: { projectId: change.projectId },
    select: { role: true, autopilotTold: true, userId: true, user: { select: { autopilotEmails: true } } },
  });
  const told = team.filter((member) => isTold(member, change.project, goesOutUnseen));
  const userIds = told.map(({ userId }) => userId);
  // In this order, so whatever a sweep does with someone's notice meanwhile (sends it, puts it back, drops it),
  // a later step catches it. Being sent right now (with what the analysis before found): left unsent by that
  // sweep, so it goes again.
  await prisma.$executeRaw`
    UPDATE autopilot_notice SET "newsFrom" = COALESCE("newsFrom", "createdAt" - make_interval(mins => ${MERGE_MINUTES})), "createdAt" = now() AT TIME ZONE 'UTC', attempts = 0
    WHERE "codeChangeId" = ${codeChangeId} AND "userId" = ANY(${userIds}) AND "sentAt" IS NULL AND "claimedAt" IS NOT NULL`;
  // Told already (an analysis before this one): told again, about what this one found; what Autopilot did by
  // itself before that email isn't news again (`since`).
  const again = await prisma.$executeRaw`
    UPDATE autopilot_notice SET "since" = "sentAt", "newsFrom" = NULL, "sentAt" = NULL, "claimedAt" = NULL, "createdAt" = now() AT TIME ZONE 'UTC', attempts = 0
    WHERE "codeChangeId" = ${codeChangeId} AND "userId" = ANY(${userIds}) AND "sentAt" IS NOT NULL`;
  // Not told yet (or the sweep dropped it): told now.
  const { count } = await prisma.autopilotNotice.createMany({
    data: userIds.map((userId) => ({ codeChangeId, userId })),
    skipDuplicates: true,
  });
  return count + again;
}

/** Whether someone on the team is told: owners (always, while something customers see goes out by itself), admins the project tells, members it picked; each unless they turned it off. */
function isTold(
  member: { role: string; autopilotTold: boolean; user: { autopilotEmails: string } },
  project: { autopilotTellAdmins: boolean },
  goesOutUnseen: boolean,
): boolean {
  const on = member.user.autopilotEmails === "AS_THEY_HAPPEN";
  if (member.role === "OWNER") {
    return on || goesOutUnseen;
  }
  return on && (member.autopilotTold || (member.role === "ADMIN" && project.autopilotTellAdmins));
}

const statusName = (status: string) => status.charAt(0) + status.slice(1).toLowerCase().replace("_", " ");

/** "in 24 hours", "now": when an update goes out, without the reader's time zone. */
const when = (dueAt: Date | null, now: Date) => {
  const hours = dueAt ? Math.round((dueAt.getTime() - now.getTime()) / 3_600_000) : 0;
  return hours < 1 ? "now" : hours === 1 ? "in an hour" : `in ${hours} hours`;
};

type ActionRow = {
  id: string;
  kind: CodeChangeActionKind;
  status: string;
  probability: number;
  dueAt: Date | null;
  decidedAt: Date | null;
  payload: unknown;
  postId: string | null;
  articleId: string | null;
  /** `sample`: Home's sample content, whose moves email nobody. */
  post: { title: string; status: PostStatus; duplicateOfId: string | null; sample: boolean } | null;
  article: { title: string; publishedAt: Date | null } | null;
};

/** Lines of an edit an email shows (changed ones, with one unchanged either side); the rest are on its page. */
const DIFF_LINES = 8;
/** How much of an unchanged line shows, for context. Changed ones show whole: they're what Approve publishes. */
const CONTEXT_LENGTH = 280;
const clip = (text: string) => (text.length > CONTEXT_LENGTH ? `${text.slice(0, CONTEXT_LENGTH - 1)}…` : text);
/** A diff with each run of removed paragraphs and their replacements interleaved: each old one, then its new one. */
function paired(lines: DiffLine[]): DiffLine[] {
  const out: DiffLine[] = [];
  for (let i = 0; i < lines.length; ) {
    if (lines[i]!.kind === "same") {
      out.push(lines[i++]!);
      continue;
    }
    const removed: DiffLine[] = [];
    const added: DiffLine[] = [];
    for (; i < lines.length && lines[i]!.kind !== "same"; i++) {
      (lines[i]!.kind === "removed" ? removed : added).push(lines[i]!);
    }
    for (let j = 0; j < Math.max(removed.length, added.length); j++) {
      out.push(...[removed[j], added[j]].filter((line) => line !== undefined));
    }
  }
  return out;
}

/**
 * Whether applying a progress update moves its post on to In progress (as codeChangeActions.apply: from a status before
 * it, not merged), emailing its people (never a sample post's).
 */
const movesForward = (post: ActionRow["post"]) =>
  !!post && !post.duplicateOfId && !post.sample && ["OPEN", "UNDER_REVIEW", "PLANNED"].includes(post.status) && statusMoveEmails(post.status, "IN_PROGRESS") === "progress";

/** An edit's lines an email shows (paired, cut after DIFF_LINES, unchanged ones clipped), and how many it leaves out. */
export function emailDiff(before: string, after: string): { diff: DiffLine[]; diffMore?: number } {
  const edit = paired(nearChanges(diffLines(before, after), 1));
  // Cut after DIFF_LINES, but not between a removed paragraph and its replacement.
  const cut = Math.min(DIFF_LINES, edit.length) + (edit[DIFF_LINES - 1]?.kind === "removed" && edit[DIFF_LINES]?.kind === "added" ? 1 : 0);
  return {
    diff: edit.slice(0, cut).map((line) => (line.kind === "same" ? { ...line, text: clip(line.text) } : line)),
    ...(edit.length > cut && { diffMore: edit.length - cut }),
  };
}

/** A progress update with nothing to post: it can't be approved as it is (applying it asks for the comment). */
const uncommented = (action: { kind: CodeChangeActionKind; payload: unknown }) =>
  action.kind === "MOVES_FORWARD" && !((action.payload ?? {}) as { comment?: string }).comment?.trim();

/**
 * One update as the email previews it: what it is, about what, and what it changes (line by line). A post's part waiting
 * shows its post's whole update (`posts`): what approving it does.
 */
function previewOf(action: ActionRow, now: Date, posts?: OneClick["posts"], places?: OneClick["places"]): AutopilotEmailUpdate {
  const whole = POST_UPDATE.includes(action.kind) && action.status !== "APPLIED" && action.postId ? posts?.get(action.postId) : undefined;
  if (whole) {
    action = { ...action, kind: whole.completes ? "RESOLVES" : "MOVES_FORWARD", payload: { comment: whole.comment } };
  }
  const payload = (action.payload ?? {}) as { comment?: string; line?: string; title?: string; problem?: string; before?: string; body?: string };
  const label: Record<CodeChangeActionKind, string> = {
    RESOLVES: "Completes the post",
    MOVES_FORWARD: "Progress update",
    LINKS: "Link",
    ARTICLE_EDIT: payload.problem === "missing" ? "Missing info" : "Out of date",
    NEW_ARTICLE: "New article",
    CHANGELOG_LINE: "Changelog line",
  };
  // Gone already (by itself, before this email): what it did, not what it will do.
  const done = action.status === "APPLIED";
  const fact: Record<CodeChangeActionKind, string> = {
    // A sample post's completion emails nobody.
    RESOLVES: `${done ? "Completed" : `${statusName(action.post?.status ?? "OPEN")} → Completed`}${action.post?.sample ? "" : ", emailing the people who asked"}`,
    // Approved (or published now) it emails the post's people, as completing does; going out by itself, nobody.
    MOVES_FORWARD: done
      ? "In progress, with this comment"
      : uncommented(action)
        ? "Marks it in progress: write its comment first"
        : !movesForward(action.post)
          ? "Marks it in progress, with this comment"
          : action.status === "SCHEDULED"
            ? "Marks it in progress with this comment; Publish now emails the people who asked"
            : "Marks it in progress with this comment, emailing the people who asked",
    LINKS: done ? "Linked the pull request" : "Links the pull request",
    // On a draft it stays in the draft, for the team to publish.
    ARTICLE_EDIT: action.article && !action.article.publishedAt ? (done ? "Kept this edit in the draft" : "Keeps this edit in the draft only your team sees") : done ? "Published this edit" : "Publishes this edit",
    // Where it goes, when the analysis said ("A draft only your team sees, in Billing, after “Invoices”").
    NEW_ARTICLE: ["A draft only your team sees", places?.get(action.id)].filter(Boolean).join(", "),
    CHANGELOG_LINE: done ? "Wrote this line in the changelog's draft" : "Writes this line in the changelog's draft",
  };
  const added = (text = "") => (text.trim() ? [{ kind: "added" as const, text }] : undefined);
  const edit = action.kind === "ARTICLE_EDIT" ? emailDiff(payload.before ?? "", payload.body ?? "") : undefined;
  const diff: Partial<Record<CodeChangeActionKind, DiffLine[]>> = {
    // Completing with progress updates folded in: their comment too.
    RESOLVES: added(payload.comment),
    MOVES_FORWARD: added(payload.comment),
    ARTICLE_EDIT: edit?.diff,
    CHANGELOG_LINE: added(payload.line),
  };
  return {
    kind: label[action.kind],
    title: action.post?.title ?? action.article?.title ?? payload.title ?? "Changelog",
    fact: fact[action.kind],
    ...(diff[action.kind] && { diff: diff[action.kind] }),
    ...(edit?.diffMore && { diffMore: edit.diffMore }),
    ...(action.status === "SCHEDULED" && { goesOut: when(action.dueAt, now) }),
    // A changelog line is written for every change, not guessed. Rounded down, as the setting compares it
    // ("Less than 90% sure" is never shown as 90).
    ...(action.kind !== "CHANGELOG_LINE" && { sure: Math.floor(action.probability * 100) }),
  };
}

type OneClick = {
  articles: Map<string, string | null>;
  posts: Map<string, { version: string; comment: string; completes: boolean; stopped: boolean; outdated: boolean }>;
  /** Where each new article's draft still to approve goes (placeWords), by its update's id. */
  places: Map<string, string>;
};

/**
 * What one click approves for each article with an edit waiting among `actions`: its newest revision (the version the
 * email shows; changed since, the click does nothing), or null when the click would publish more than the email shows:
 * a teammate's unpublished edit, or another pull request's edit waiting on it too (Review opens the page, which shows
 * them all and asks first). And each post's update with a part among them: the email shows all of it, pinned to its
 * version (a part landing, going or stopped since, the click does nothing); none while a teammate stopped a part of it
 * (Review opens the page, which shows that and asks).
 */
async function oneClickVersions(projectId: string, actions: { id: string; kind: CodeChangeActionKind; status: string; payload: unknown; articleId: string | null; postId: string | null }[]): Promise<OneClick> {
  const postIds = [...new Set(actions.flatMap((action) => (POST_UPDATE.includes(action.kind) && action.status !== "APPLIED" && action.postId ? [action.postId] : [])))];
  const posts = new Map(await Promise.all(postIds.map(async (id) => [id, await postUpdate(id)] as const)));
  const drafts = actions.filter((action) => action.kind === "NEW_ARTICLE" && action.status !== "APPLIED");
  const places = new Map(
    (await Promise.all(drafts.map(async (action) => [action.id, placeWords(await draftPlace(projectId, (action.payload as NewArticlePayload | null)?.place))] as const))).flatMap(
      ([id, words]) => (words ? [[id, words] as const] : []),
    ),
  );
  return { articles: await articleVersions(actions), posts, places };
}

async function articleVersions(actions: { kind: CodeChangeActionKind; status: string; articleId: string | null }[]): Promise<Map<string, string | null>> {
  const ids = [...new Set(actions.flatMap((action) => (action.kind === "ARTICLE_EDIT" && action.status === "PENDING" && action.articleId ? [action.articleId] : [])))];
  const alone = async (id: string) =>
    (await prisma.codeChangeAction.count({ where: { articleId: id, kind: "ARTICLE_EDIT", status: { in: ["PENDING", "STALE", "SCHEDULED"] }, revisions: { some: {} } } })) === 1;
  // The version read first, then checked: anything landing after the checks changes it, and the click does nothing.
  return new Map(
    await Promise.all(
      ids.map(async (id) => {
        const revision = await newestRevision(id);
        return [id, !(await alone(id)) || (await hasTeammateEdit(id)) ? null : revision] as const;
      }),
    ),
  );
}

/** Each list's order: posts it completes first, then progress updates, article edits, new articles, the changelog and links. */
const ORDER: CodeChangeActionKind[] = ["RESOLVES", "MOVES_FORWARD", "ARTICLE_EDIT", "NEW_ARTICLE", "CHANGELOG_LINE", "LINKS"];
/** By kind (each kind's own order, the surest first, kept). */
const byKind = <T extends { kind: CodeChangeActionKind }>(actions: T[]) => actions.toSorted((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));

type EmailedChange = { id: string; title: string; repo: string; number: number; summary: string; actions: (ActionRow & { waitReason?: string | null })[] };

/**
 * An email's five updates, each list kind with its own room across all its changes (whichever change comes first):
 * what needs the team (`needsYou` of them) first, but one place kept for what goes out by itself when anything
 * does (`goesOut`), so its Stop is always there; then what goes out; what's left for what went out and what's
 * done. `take` cuts a list to its kind's room left; `more` counts what didn't fit.
 */
function shownFive(needsYou: number, goesOut: number) {
  const first = Math.min(needsYou, SHOWN - (goesOut > 0 ? 1 : 0));
  const second = Math.min(goesOut, SHOWN - first);
  const room = { needsYou: first, goesOut: second, rest: SHOWN - first - second };
  let more = 0;
  return {
    take: (list: AutopilotEmailUpdate[], which: keyof typeof room) => {
      const shown = list.slice(0, room[which]);
      room[which] -= shown.length;
      more += list.length - shown.length;
      return shown;
    },
    more: () => more,
  };
}

/**
 * One change as an email shows it to `userId`: what goes out by itself (Publish now, Stop), what needs them
 * (Approve, Edit), and what Autopilot did by itself already (`gone`: what customers see; `drafts`: what only
 * the team sees), each list cut by `take` (the email's five).
 */
function emailChange(
  codeChange: EmailedChange,
  projectSlug: string,
  userId: string,
  now: Date,
  take: (list: AutopilotEmailUpdate[], which: "needsYou" | "goesOut" | "rest") => AutopilotEmailUpdate[],
  gone: ActionRow[],
  drafts: ActionRow[],
  versions: OneClick,
): AutopilotEmailChange {
  const autopilot = `${appOrigin()}/app/${projectSlug}/code-changes`;
  // The pull request's activity page: what it touched, each a link to its review.
  const page = `${autopilot}/activity/${codeChange.id}`;
  // One click for this person, signed in (see the act page); anyone else only gets the page.
  const act = (button: AutopilotButton) => {
    const token = signAutopilotButton(userId, codeChange.id, button, now);
    return token ? `${autopilot}/${codeChange.id}/act?token=${token}` : page;
  };
  const actions = byKind(codeChange.actions);
  // A post's part: its post's update, what one click approves.
  const postOf = (action: ActionRow) => (POST_UPDATE.includes(action.kind) && action.postId ? versions.posts.get(action.postId) : undefined);
  const scheduled = actions.filter((action) => action.status === "SCHEDULED");
  const goesOut = take(scheduled.map((action) => previewOf(action, now, versions.posts, versions.places)), "goesOut");
  // Publish now and Stop are for the ones it shows: not those past its five, nor others analysed again in their place.
  const shown = scheduled.slice(0, goesOut.length).map((action) => action.id).join(",");
  const needsYou = actions
    .filter((action) => action.status === "PENDING" || action.status === "STALE")
    .map((action) => ({
      ...previewOf(action, now, versions.posts, versions.places),
      // Out of date ones and progress updates with nothing to post can't be approved as they are, and one a teammate
      // stopped isn't to approve unasked: Edit only.
      // An article's edit approves the version shown (its newest revision), and none with a teammate's edit in it; a
      // post's part, its post's whole update as shown.
      ...(action.status === "PENDING" &&
        !holdsForTeam(action.waitReason) &&
        !(postOf(action)
          ? postOf(action)!.stopped ||
            postOf(action)!.comment.length > POST_COMMENT_MAX ||
            postOf(action)!.outdated ||
            (!postOf(action)!.completes && !postOf(action)!.comment)
          : uncommented(action)) &&
        !(action.kind === "ARTICLE_EDIT" && !versions.articles.get(action.articleId ?? "")) &&
        // One to a draft is approved on its review (it keeps the edit in the draft): Edit only.
        !(action.kind === "ARTICLE_EDIT" && action.article && !action.article.publishedAt) && {
          approveUrl: act(
            action.kind === "ARTICLE_EDIT"
              ? `approve:${action.id}@${versions.articles.get(action.articleId!)}`
              : postOf(action)
                ? `approve:${action.id}@${postOf(action)!.version}`
                : `approve:${action.id}`,
          ),
        }),
      // Its post's or article's review.
      editUrl: `${autopilot}/${reviewPath(action) ?? `activity/${codeChange.id}`}`,
    }));
  return {
    title: codeChange.title,
    pullRequest: `${codeChange.repo}#${codeChange.number}`,
    summary: codeChange.summary,
    reviewUrl: page,
    ...(shown && { publishUrl: act(`publish:${shown}`), stopUrl: act(`stop:${shown}`) }),
    goesOut,
    wentOut: take(byKind(gone).map((action) => previewOf(action, now)), "rest"),
    needsYou: take(needsYou, "needsYou"),
    done: take(byKind(drafts).map((action) => previewOf(action, now)), "rest"),
  };
}

/**
 * Whether a failed send was the mail server refusing this address (5xx to its RCPT TO): that's the address's.
 * Anything else (down, a failed login, the sender or the message refused, its limits) is the server's, and passes.
 */
function refusedAddress(error: unknown): boolean {
  const { responseCode: code, command } = error as { responseCode?: unknown; command?: unknown };
  return typeof code === "number" && code >= 500 && typeof command === "string" && /^RCPT\b/i.test(command);
}

/**
 * The minute's sweep: each person's notices from ten minutes ago or more (with any newer ones of the
 * same project, so nothing's left for a lonely email right after) go in one email, then are marked
 * sent. Claimed first, so two sweeps send each once; a failed send is tried again next minute.
 * Returns how many emails went.
 */
export async function sendAutopilotEmails(now = new Date()): Promise<number> {
  // Without a mail server nothing would go: they wait (unsent) rather than being marked sent.
  if (!codeChangesEnabled() || !emailConfigured()) {
    return 0;
  }
  // Not sent, and not being sent (or taken by a sweep that stopped before it could send them: a deploy).
  const free = { sentAt: null, OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - CLAIM_MINUTES * 60_000) } }] };
  const ripe = await prisma.autopilotNotice.findMany({
    where: { ...free, createdAt: { lte: new Date(now.getTime() - MERGE_MINUTES * 60_000) } },
    distinct: ["userId"],
    // Those tried least first: someone whose email keeps failing doesn't keep the others back.
    orderBy: [{ attempts: "asc" }, { createdAt: "asc" }],
    select: { userId: true },
    take: 100,
  });
  let sent = 0;
  for (const { userId } of ripe) {
    // The sweep's own time (as its claims are judged by it), never before now.
    const claimedAt = new Date(Math.max(now.getTime(), Date.now()));
    // One person's failing (a database error) leaves the others to go, and theirs to the next sweep.
    try {
      // Claimed first, then read as claimed: an analysis saved from here on refreshes them (queueNotices), and
      // what this sweep does with them holds only while they're as it read them. So two sweeps send each once.
      await prisma.autopilotNotice.updateMany({ where: { userId, ...free }, data: { claimedAt } });
      const notices = await prisma.autopilotNotice.findMany({
        where: { userId, claimedAt, sentAt: null },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          since: true,
          newsFrom: true,
          createdAt: true,
          attempts: true,
          user: { select: { email: true, autopilotEmails: true } },
          codeChange: {
            select: {
              id: true,
              title: true,
              repo: true,
              number: true,
              summary: true,
              project: { select: { id: true, slug: true, name: true, autopilotTellAdmins: true } },
              actions: {
                where: { ...inReview, status: { in: ["PENDING", "STALE", "SCHEDULED", "APPLIED"] } },
                orderBy: [{ probability: "desc" }, { id: "asc" }],
                select: {
                  id: true,
                  kind: true,
                  status: true,
                  probability: true,
                  dueAt: true,
                  decidedAt: true,
                  waitReason: true,
                  payload: true,
                  postId: true,
                  articleId: true,
                  post: { select: { title: true, status: true, duplicateOfId: true, sample: true } },
                  article: { select: { title: true, publishedAt: true } },
                },
              },
            },
          },
        },
      });
      // When what it says was read (after the claim): what the runner had in hand then showed as neither going out nor gone (tellOwners).
      const readAt = new Date();
      // One email per project: the first notice's, the rest of that project's with it; the others wait for the next sweep.
      const projectId = notices[0]?.codeChange.project.id;
      const mine = notices.filter((notice) => notice.codeChange.project.id === projectId);
      const ids = mine.map((notice) => notice.id);
      await prisma.autopilotNotice.updateMany({ where: { userId, claimedAt, id: { notIn: ids } }, data: { claimedAt: null } });
      if (mine.length === 0) {
        continue;
      }
      // Not sent after all: one sent before goes back to that (the page says they were emailed then), one never sent
      // goes; one analysed again meanwhile stays, for the next email.
      // `which`: those not sent after all (all of them, unless some of a failed send are given up and others not).
      const settle = async (which = mine) => {
        for (const notice of which) {
          const unchanged = { id: notice.id, claimedAt, createdAt: notice.createdAt };
          if (notice.since) {
            await prisma.autopilotNotice.updateMany({ where: unchanged, data: { sentAt: notice.since, since: null, claimedAt: null } });
          } else {
            await prisma.autopilotNotice.deleteMany({ where: unchanged });
          }
        }
        await prisma.autopilotNotice.updateMany({ where: { id: { in: which.map((notice) => notice.id) }, claimedAt, sentAt: null }, data: { claimedAt: null } });
      };
      const project = mine[0]!.codeChange.project;
      // Still told? (They may have left the team, or turned it off, since.) If not: dropped, not sent.
      const member = await prisma.teamMember.findUnique({
        where: { projectId_userId: { projectId: project.id, userId } },
        select: { role: true, autopilotTold: true, user: { select: { autopilotEmails: true } } },
      });
      // What Autopilot did by itself for this analysis: since a little before it was queued (as queuing reads it),
      // and since the email before this one about the change (if any). What went out between them isn't news.
      const lately = (notice: (typeof mine)[number]) => {
        // Kept apart from `createdAt` (refreshed while it waits): what went out meanwhile, never emailed, stays news.
        const queued = notice.newsFrom?.getTime() ?? notice.createdAt.getTime() - MERGE_MINUTES * 60_000;
        const from = Math.max(queued, notice.since?.getTime() ?? 0);
        return (action: ActionRow) => {
          // When it became Autopilot's own (it may have been applied, not yet marked, as an email read it).
          const at = goneAt(action);
          return auto(action) && at !== null && at.getTime() > from;
        };
      };
      const went = (notice: (typeof mine)[number]) => notice.codeChange.actions.filter((action) => wentOut(action) && lately(notice)(action));
      // Going out by itself, or gone already (a short hold passes before the email goes): owners hear of it.
      const goesOutUnseen = mine.some((notice) => went(notice).length > 0 || notice.codeChange.actions.some((action) => action.status === "SCHEDULED" && PUBLIC.has(action.kind)));
      if (!member || !isTold(member, project, goesOutUnseen)) {
        // Not told after all (left the team, turned it off): not sent.
        await settle();
        continue;
      }
      // The subject counts them all, not just the ones shown.
      const all = mine.flatMap(({ codeChange }) => codeChange.actions);
      // Drafts Autopilot wrote by itself lately (only the team sees them).
      const done = (notice: (typeof mine)[number]) => notice.codeChange.actions.filter((action) => action.status === "APPLIED" && lately(notice)(action) && !PUBLIC.has(action.kind));
      const totals = {
        goesOut: all.filter((action) => action.status === "SCHEDULED").length,
        wentOut: mine.reduce((sum, notice) => sum + went(notice).length, 0),
        needsYou: all.filter((action) => action.status === "PENDING" || action.status === "STALE").length,
        done: mine.reduce((sum, notice) => sum + done(notice).length, 0),
        first: when(
          all.filter((action) => action.status === "SCHEDULED").reduce<Date | null>((min, action) => (!min || (action.dueAt && action.dueAt < min) ? action.dueAt : min), null),
          now,
        ),
      };
      // Everything decided in the ten minutes before it went (the team approved it all, say): nothing to say.
      if (totals.goesOut + totals.wentOut + totals.needsYou + totals.done === 0) {
        await settle();
        continue;
      }
      const five = shownFive(totals.needsYou, totals.goesOut);
      const versions = await oneClickVersions(project.id, all);
      const changes: AutopilotEmailChange[] = mine.map((notice) => emailChange(notice.codeChange, project.slug, userId, now, five.take, went(notice), done(notice), versions));
      try {
        await sendEmail({
          to: mine[0]!.user.email,
          ...autopilotEmail({ projectName: project.name, changes, totals, more: five.more(), autopilotUrl: `${appOrigin()}/app/${project.slug}/code-changes`, emailsUrl: `${appOrigin()}/app/${project.slug}/code-changes?emails` }),
        });
      } catch (error) {
        // Not sent: tried again once its claim lapses (CLAIM_MINUTES on); the others still go. The mail server
        // down, or not taking it for now (4xx): for as long as that lasts. It refusing this address (5xx): a few
        // times, then given up.
        const refused = refusedAddress(error);
        log.error("Sending Autopilot's email failed", { error, userId, refused });
        if (refused) {
          await prisma.autopilotNotice.updateMany({ where: { id: { in: ids }, claimedAt }, data: { attempts: { increment: 1 } } });
          // Each given up on its own count: one queued lately with one tried four times has tries left.
          const spent = mine.filter((notice) => notice.attempts + 1 >= MAX_SENDS);
          if (spent.length > 0) {
            await settle(spent);
          }
        }
        continue;
      }
      // Sent, unless analysed again while it went: that one's left unsent, for the next email. As of when its
      // content was read (its claim): what Autopilot did since is in neither this email nor, otherwise, the next.
      const sentAt = claimedAt;
      for (const notice of mine) {
        await prisma.autopilotNotice.updateMany({ where: { id: notice.id, claimedAt, createdAt: notice.createdAt }, data: { sentAt, readAt } });
      }
      // Analysed again while it went: it did go, so what it said isn't news again (and, not sent after all next
      // time, it goes back to this send).
      await prisma.autopilotNotice.updateMany({ where: { id: { in: ids }, claimedAt, sentAt: null }, data: { since: sentAt, newsFrom: sentAt, claimedAt: null } });
      sent++;
    } catch (error) {
      log.error("Autopilot's email sweep failed for someone", { error, userId });
      await prisma.autopilotNotice.updateMany({ where: { userId, claimedAt, sentAt: null }, data: { claimedAt: null } }).catch(() => undefined);
    }
  }
  return sent;
}

/**
 * Something customers see went out by itself (the runner applied it): the project's owners hear of it.
 * The runner may apply it as the analysis's notices are queued (no hold), before they could tell it went,
 * so each owner who hasn't heard of it is told: one with no notice for the change, one whose last email
 * about it was read before these updates existed (`since`: the earliest's creation), and one whose last
 * email was read while the runner had them in hand (`inFlight`: from taking them till their mark was saved),
 * when they showed as neither going out nor gone.
 * One being sent right now goes again. An owner emailed in between heard of them (going out, or waiting).
 */
export async function tellOwners(codeChangeId: string, since: Date, inFlight?: { from: Date; to: Date }): Promise<number> {
  try {
    const change = await prisma.codeChange.findUnique({ where: { id: codeChangeId }, select: { projectId: true } });
    if (!change) {
      return 0;
    }
    const owners = (await prisma.teamMember.findMany({ where: { projectId: change.projectId, role: "OWNER" }, select: { userId: true } })).map(({ userId }) => userId);
    // In queueNotices' order, so whatever a sweep does with a notice meanwhile, a later step catches it. One being
    // sent is let go too: its read may have missed these, so its send can't count it as told (its news stays as it was).
    await prisma.$executeRaw`
      UPDATE autopilot_notice SET "newsFrom" = COALESCE("newsFrom", "createdAt" - make_interval(mins => ${MERGE_MINUTES})), "createdAt" = now() AT TIME ZONE 'UTC', attempts = 0, "claimedAt" = NULL
      WHERE "codeChangeId" = ${codeChangeId} AND "userId" = ANY(${owners}) AND "sentAt" IS NULL AND "claimedAt" IS NOT NULL`;
    // Its read ran from its claim (`sentAt`) to `readAt`; one that overlapped the runner's hold counts back from the
    // hold's start, so what it applied is news to the next email.
    const again = await prisma.$executeRaw`
      UPDATE autopilot_notice SET "since" = LEAST("sentAt", ${inFlight?.from ?? null}), "newsFrom" = NULL, "sentAt" = NULL, "claimedAt" = NULL, "createdAt" = now() AT TIME ZONE 'UTC', attempts = 0
      WHERE "codeChangeId" = ${codeChangeId} AND "userId" = ANY(${owners})
        AND ("sentAt" < ${since} OR ("readAt" >= ${inFlight?.from ?? null} AND "sentAt" < ${inFlight?.to ?? null}))`;
    const { count } = await prisma.autopilotNotice.createMany({ data: owners.map((userId) => ({ codeChangeId, userId })), skipDuplicates: true });
    return count + again;
  } catch (error) {
    log.error("Telling owners what Autopilot applied failed", { error, codeChangeId });
    return 0;
  }
}

/** The morning: the digest goes from 8 o'clock, the reader's time, till noon (a sweep or a mail server late by
 * then sends it the next morning; one chosen in the afternoon comes the next morning, not straight away). */
const DIGEST_HOUR = 8;
const DIGEST_UNTIL = 12;

/** The date ("2026-10-31") and hour it is in `timeZone`; null for a zone this server doesn't know. */
function localNow(now: Date, timeZone: string): { day: string; hour: number } | null {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
        .formatToParts(now)
        .map((part) => [part.type, part.value]),
    );
    return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
  } catch {
    return null;
  }
}

/**
 * The daily digest (A6): for each person who chose it, from their morning on (in the time zone their
 * browser reported), one email per project they're told about with what still waits for approval, newest
 * first; none on a day with nothing. Each project's for each of their days is claimed and sent on its own
 * (`autopilot_digest`): two sweeps send it once, and one that failed is tried again (CLAIM_MINUTES on, MAX_SENDS
 * at most) without the others going twice. Returns how many went.
 */
export async function sendAutopilotDigests(now = new Date()): Promise<number> {
  if (!codeChangesEnabled() || !emailConfigured()) {
    return 0;
  }
  // A week's claims are plenty to keep (a reader's day, wherever they are, is over by then).
  await prisma.autopilotDigest.deleteMany({ where: { day: { lt: new Date(now.getTime() - 7 * 86_400_000) } } });
  // Found from the teams (only a teammate gets one): this runs every minute, and most users are customers.
  const readers = await prisma.user.findMany({
    where: { autopilotEmails: "DIGEST", autopilotTimeZone: { not: null }, teamMemberships: { some: {} } },
    select: { id: true, email: true, autopilotTimeZone: true },
  });
  if (readers.length === 0) {
    return 0;
  }
  // Read once a sweep, not per reader: their teams, and the digests of their last days already settled (sent, or
  // given up), which need no claim again.
  const ids = readers.map((reader) => reader.id);
  const teams = new Map<string, Awaited<ReturnType<typeof readTeams>>>();
  const readTeams = () =>
    prisma.teamMember.findMany({
      where: { userId: { in: ids } },
      select: {
        userId: true,
        role: true,
        autopilotTold: true,
        project: { select: { id: true, slug: true, name: true, autopilotTellAdmins: true, analyseCodeChanges: true, plan: true } },
      },
    });
  for (const team of await readTeams()) {
    teams.set(team.userId, [...(teams.get(team.userId) ?? []), team]);
  }
  const settled = new Set(
    (
      await prisma.autopilotDigest.findMany({
        where: { userId: { in: ids }, day: { gte: new Date(now.getTime() - 2 * 86_400_000) }, OR: [{ sentAt: { not: null } }, { attempts: { gte: MAX_SENDS } }] },
        select: { userId: true, projectId: true, day: true },
      })
    ).map((digest) => `${digest.userId} ${digest.projectId} ${digest.day.toISOString()}`),
  );
  let sent = 0;
  for (const reader of readers) {
    const local = localNow(now, reader.autopilotTimeZone!);
    // Its morning only (a sweep that ran late sends it late, not never); once a day, by the claim below.
    if (!local || local.hour < DIGEST_HOUR || local.hour >= DIGEST_UNTIL) {
      continue;
    }
    const day = new Date(`${local.day}T00:00:00Z`);
    try {
      const memberships = (teams.get(reader.id) ?? []).filter((team) => !settled.has(`${reader.id} ${team.project.id} ${day.toISOString()}`));
      for (const { role, autopilotTold, project } of memberships) {
        if (role !== "OWNER" && !autopilotTold && !(role === "ADMIN" && project.autopilotTellAdmins)) {
          continue;
        }
        // Autopilot off there (or not on its plan): what's left waiting isn't news every morning.
        if (!project.analyseCodeChanges || !planIncludes(project.plan, "codeChanges")) {
          continue;
        }
        // Taken: new for the day, or one that failed (or whose sweep stopped) a while ago, with tries left. As of
        // now, not when the sweep started: a long sweep's claim isn't one another can take as lapsed.
        const claimedAt = new Date(Math.max(now.getTime(), Date.now()));
        const lapsed = new Date(claimedAt.getTime() - CLAIM_MINUTES * 60_000);
        const mine = { userId: reader.id, projectId: project.id, day };
        const { count: fresh } = await prisma.autopilotDigest.createMany({ data: [{ ...mine, claimedAt }], skipDuplicates: true });
        const taken =
          fresh > 0 ||
          (await prisma.autopilotDigest.updateMany({ where: { ...mine, sentAt: null, attempts: { lt: MAX_SENDS }, claimedAt: { lt: lapsed } }, data: { claimedAt } })).count > 0;
        if (!taken) {
          continue;
        }
        const waiting = await prisma.codeChange.findMany({
          where: { projectId: project.id, state: "READY", actions: { some: { ...inReview, status: { in: ["PENDING", "STALE"] } } } },
          orderBy: { mergedAt: "desc" },
          select: {
            id: true,
            title: true,
            repo: true,
            number: true,
            summary: true,
            actions: {
              where: { ...inReview, status: { in: ["PENDING", "STALE"] } },
              orderBy: [{ probability: "desc" }, { id: "asc" }],
              select: {
                id: true,
                kind: true,
                status: true,
                probability: true,
                dueAt: true,
                decidedAt: true,
                waitReason: true,
                payload: true,
                postId: true,
                articleId: true,
                post: { select: { title: true, status: true, duplicateOfId: true, sample: true } },
                article: { select: { title: true, publishedAt: true } },
              },
            },
          },
        });
        // Nothing waiting: nothing to say, and the day's done.
        if (waiting.length === 0) {
          await prisma.autopilotDigest.updateMany({ where: { ...mine, claimedAt }, data: { sentAt: claimedAt } });
          continue;
        }
        const needsYou = waiting.reduce((sum, change) => sum + change.actions.length, 0);
        // The newest first, five updates in all: changes past them only counted ("+N more in Tuti").
        const five = shownFive(needsYou, 0);
        const versions = await oneClickVersions(project.id, waiting.flatMap((change) => change.actions));
        const changes = waiting.map((change) => emailChange(change, project.slug, reader.id, now, five.take, [], [], versions)).filter((change) => change.needsYou.length > 0);
        try {
          await sendEmail({
            to: reader.email,
            ...autopilotEmail({
              projectName: project.name,
              changes,
              totals: { goesOut: 0, wentOut: 0, needsYou, first: "", pullRequests: waiting.length },
              more: five.more(),
              digest: true,
              autopilotUrl: `${appOrigin()}/app/${project.slug}/code-changes`,
              emailsUrl: `${appOrigin()}/app/${project.slug}/code-changes?emails`,
            }),
          });
        } catch (error) {
          // Tried again once the claim lapses: while the server's down, for as long as that lasts; the address
          // refused, a few times at most (tomorrow's comes all the same).
          const refused = refusedAddress(error);
          log.error("Sending Autopilot's digest failed", { error, userId: reader.id, projectId: project.id, refused });
          if (refused) {
            await prisma.autopilotDigest.updateMany({ where: { ...mine, claimedAt }, data: { attempts: { increment: 1 } } });
          }
          continue;
        }
        await prisma.autopilotDigest.updateMany({ where: { ...mine, claimedAt }, data: { sentAt: claimedAt } });
        sent++;
      }
    } catch (error) {
      // Its claims lapse, so what didn't go is tried again; the others' digests still go.
      log.error("Autopilot's digest sweep failed for someone", { error, userId: reader.id });
    }
  }
  return sent;
}
