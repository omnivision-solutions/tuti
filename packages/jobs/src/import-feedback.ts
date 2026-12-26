import { type HtmlContent, htmlToContent, type LeftOut, type LeftOutReason, type MediaImporter } from "@tuti/content/html";
import { imageKey, imageWidths } from "@tuti/content/media";
import { randomUUID } from "node:crypto";

import { type PostStatus, type Prisma, prisma } from "@tuti/db";
import { boardLimit, embeddingsEnabled, log } from "@tuti/shared";
import { savedPicture } from "@tuti/shared/media-links";
import { titleSlug } from "@tuti/shared/post-urls";
import { mediaStorage } from "@tuti/shared/storage";

import { embedPosts } from "./duplicates";
import { type FeaturebaseAuthor, type FeaturebaseBoard, type FeaturebaseComment, type FeaturebaseLocalized, type FeaturebasePost, type FeaturebaseVoter } from "./featurebase";
import { mediaImporter } from "./import-media";
import { IMPORT_SOURCES } from "./import-sources";
import { CSV_PAGE } from "./import-sources/csv";
import { adminMember, ALREADY_HERE, contactUsers, type ImportJob, loadAdmins, sourceUserId, type StepPage, tally } from "./imports";
import { GUEST_NAME, placeholderEmail, syncUsersIn } from "./project-users";

/**
 * Feedback from Featurebase (docs/plan.md, Switching from Featurebase, I3): boards, posts, votes and comments, written
 * straight to the database as sample content is (server/sample-content.ts), so nothing is emailed, queued or sent to
 * webhooks, with their original dates. What only some people see in Featurebase stays out, counted. Then the posts are
 * embedded for duplicates. Contacts' avatars are their own part, last (avatarsPage).
 */

type Tx = Prisma.TransactionClient;
const NOTHING: StepPage["save"] = async () => {};
/**
 * A page's limits, well within its 5 minutes (Featurebase's reads have 3 of them: imports.ts PAGE_READ_MS):
 * at most `posts` posts and `avatars` avatars (`avatarsAtOnce` copied at a time); past `softMs` from its start no more of them are begun (what's begun but
 * not done is left for the next page); past `hardMs` the first one's remaining images are left out, as ones that
 * couldn't be fetched (each fetch takes 30 seconds at most), so one post with many slow images can't hold the import
 * up for good. `now` is the page's clock. Tests shorten them, and drive the clock.
 */
export const FEEDBACK_PAGE = { posts: 25, avatars: 100, avatarsAtOnce: 10, softMs: 120_000, hardMs: 210_000, now: () => Date.now() };

/** Media begun past the page's soft limit: left, with what it's in, to the next page. */
class Later extends Error {}

/** The page's media importer with its time limits (FEEDBACK_PAGE); `first`: whether the page has done nothing yet. */
function timedImporter(job: ImportJob, begun: number, first: () => boolean): MediaImporter | undefined {
  const media = importer(job);
  return (
    media &&
    (async (source) => {
      const elapsed = FEEDBACK_PAGE.now() - begun;
      if (!first() && elapsed > FEEDBACK_PAGE.softMs) {
        throw new Later();
      }
      return elapsed > FEEDBACK_PAGE.hardMs ? { leftOut: "unreachable" } : media(source);
    })
  );
}

/** What the project's imports from this source made of these Featurebase ids (`kind`: board, post, comment). */
async function recorded(db: Tx, job: ImportJob, kind: string, externalIds: string[]): Promise<Map<string, string>> {
  const rows = await db.importedRecord.findMany({ where: { projectId: job.projectId, source: job.source, kind, externalId: { in: externalIds } }, select: { externalId: true, localId: true } });
  return new Map(rows.map((row) => [row.externalId, row.localId]));
}

const remember = (tx: Tx, job: ImportJob, kind: string, records: { externalId: string; localId: string }[]) =>
  tx.importedRecord.createMany({ data: records.map((record) => ({ projectId: job.projectId, source: job.source, kind, ...record })) });

/** Images, files and videos the content left out, and what it copied, counted. */
function countMedia(job: ImportJob, content: HtmlContent) {
  if (content.mediaIds.length > 0) {
    tally(job.counts, "images", null, content.mediaIds.length);
  }
  content.leftOut.forEach((item: LeftOut) => tally(job.counts, `${item.kind}s`, mediaReason(item.reason)));
}

/** Why an image (or avatar) was left out, after "2 images …". */
function mediaReason(reason: LeftOutReason): string {
  if (reason === "unsupported") {
    return mediaStorage() ? "Tuti has no place for" : "with no media storage on this server";
  }
  return { type: "of a type Tuti doesn't take", size: "over the upload limit", quota: "past the project's media quota", unreachable: "that couldn't be fetched" }[reason];
}

/** The page's media importer, its copies kept for the page (null once the person who started it is gone). */
const importer = (job: ImportJob): MediaImporter | undefined => (job.startedById ? mediaImporter({ projectId: job.projectId, uploaderId: job.startedById }) : undefined);

// Boards

/** Seen by only some people in Featurebase (admins, some roles, all but some roles, a segment): left out, with their posts. */
const restricted = ({ access }: FeaturebaseBoard) => Boolean(access?.adminOnly || access?.allowedRoles?.length || access?.deniedRoles?.length || access?.segments?.length);

/** A board made from Featurebase's: one whose new posts are only their author's makes them Private here too. */
const boardVisibility = (board: FeaturebaseBoard) => (board.postDefaults?.visibility === "authorOnly" ? { postVisibility: "PRIVATE" as const } : {});

/** As apps/web lib/board-texts.ts BOARD_TEXT_LIMITS, and the board form's description. */
const LIMITS = { description: 280, postButton: 30, detailsPlaceholder: 120 };

/** A board's words in the locale its name is in (else the first one), those that fit Tuti's. */
function boardWords(board: FeaturebaseBoard) {
  const words = board.localization ?? {};
  const locale = Object.entries(words.name ?? {}).find(([, name]) => name === board.name)?.[0];
  const pick = (field: FeaturebaseLocalized | undefined, max: number) => {
    const value = (field && ((locale && field[locale]) || Object.values(field)[0]))?.trim();
    return value && value.length <= max ? value : undefined;
  };
  return {
    description: pick(words.description, LIMITS.description),
    postButton: pick(words.submitButtonText, LIMITS.postButton),
    detailsPlaceholder: pick(words.formPlaceholder, LIMITS.detailsPlaceholder),
  };
}

/**
 * The project's board for each Featurebase board everyone sees: one of the same name (a new project's Feature requests),
 * else a new one, turned off (Board.off: the team's alone until an upgrade turns it on) once the plan has no room
 * (boardLimit counts boards that are on); one whose source can't say who sees it (`off`) comes turned off whatever the
 * room, the board it lands in too, for the team to turn on once checked. A new project's untouched board (its only one, without posts of its own,
 * matched by none and no import's) becomes the first one made, renamed, so it costs the plan no slot. Remembered,
 * so every page (and a later import) puts them in the same place. Imports from before boards could be off put a board
 * past the limit into the last one imported, its posts with them: remembered so (`board-past-limit`), it stays so.
 * `count`: counted (the step's first page). Under the page's project lock (imports.ts `locked`), as boards made in
 * the app take it, so the limit holds.
 */
async function importBoards(tx: Tx, job: ImportJob, boards: FeaturebaseBoard[], count: boolean): Promise<Map<string, string>> {
  const visible = boards.filter((board) => !restricted(board));
  const known = await recorded(tx, job, "board", visible.map((board) => board.id));
  const pastLimit = await recorded(tx, job, "board-past-limit", visible.map((board) => board.id));
  const existing = await tx.board.findMany({ where: { projectId: job.projectId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, name: true, slug: true, off: true } });
  const { plan } = await tx.project.findUniqueOrThrow({ where: { id: job.projectId }, select: { plan: true } });
  const limit = boardLimit(plan);
  const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const only = existing.length === 1 ? existing[0]! : undefined;
  let spare =
    only &&
    !visible.some((board) => sameName(board.name.slice(0, 60), only.name)) &&
    // Sample content (setup's "Add sample content", likely while this runs) doesn't count: "Remove sample content" takes it.
    (await tx.post.count({ where: { boardId: only.id, sample: false } })) === 0 &&
    (await tx.importedRecord.count({ where: { projectId: job.projectId, source: job.source, kind: "board", localId: only.id } })) === 0
      ? only
      : undefined;
  for (const board of visible) {
    let id = known.get(board.id);
    let here = id !== undefined;
    // Its posts went into another board for want of room, by an import from before boards could be off.
    let folded = pastLimit.has(board.id);
    // One deleted since is made again.
    if (!id || !existing.some((b) => b.id === id)) {
      await tx.importedRecord.deleteMany({ where: { projectId: job.projectId, source: job.source, kind: { in: ["board", "board-past-limit", "board-made-private"] }, externalId: board.id } });
      folded = false;
      here = false;
      const name = board.name.trim().slice(0, 60) || "Feedback";
      let same = existing.find((b) => sameName(b.name, name));
      // One the source can't say who sees (`off`) never lands in a board with posts of its own, on or off: one on would go
      // dark on the portal, and another board's posts (another import's, still off) would be mixed in. It's a new board,
      // turned off, beside it; only an untouched board is taken.
      if (same && board.off && (await tx.post.count({ where: { boardId: same.id, sample: false } })) > 0) {
        same = undefined;
      }
      const words = boardWords(board);
      // Made Private by this import (Featurebase's posts there were their author's), not by the team: see visibilityFor.
      let madePrivate = Boolean(boardVisibility(board).postVisibility);
      if (same) {
        id = same.id;
        await tx.board.update({ where: { id }, data: { ...words, ...(board.off && { off: true }) } });
        // Only their author's in Featurebase: Private here too, unless the team chose already (Private or Team only). Brought
        // Private by the team's choice (postsPage), only a board of theirs still untouched: its posts come Private anyway.
        const untouched = job.publicPosts || (await tx.post.count({ where: { boardId: id, sample: false } })) === 0;
        madePrivate &&= untouched && (await tx.board.updateMany({ where: { id, postVisibility: "PUBLIC" }, data: { postVisibility: "PRIVATE" } })).count > 0;
      } else {
        // No room on the plan: brought turned off, for an upgrade to turn on.
        const off = Boolean(board.off) || (!spare && limit !== null && existing.filter((b) => !b.off).length >= limit);
        const slugged = titleSlug(name, "board").slice(0, 36).replace(/-+$/, "");
        const base = slugged.length >= 2 ? slugged : "board";
        let slug = base;
        for (let n = 2; existing.some((b) => b !== spare && b.slug === slug); n++) {
          slug = `${base}-${n}`;
        }
        // As a board made in the app: taking a slug that redirected to another board ends that redirect.
        await tx.boardRedirect.deleteMany({ where: { projectId: job.projectId, slug } });
        if (spare) {
          // As the app's rename: links to its old address keep working.
          if (spare.slug !== slug) {
            await tx.boardRedirect.upsert({
              where: { projectId_slug: { projectId: job.projectId, slug: spare.slug } },
              create: { projectId: job.projectId, boardId: spare.id, slug: spare.slug },
              update: { boardId: spare.id },
            });
          }
          await tx.board.update({ where: { id: spare.id }, data: { name, slug, ...words, ...(board.off && { off: true }) } });
          // Private only from Public, as a board of the same name: one the team keeps to itself (Team only) stays so.
          madePrivate &&= (await tx.board.updateMany({ where: { id: spare.id, postVisibility: "PUBLIC" }, data: { postVisibility: "PRIVATE" } })).count > 0;
          Object.assign(spare, { name, slug, ...(board.off && { off: true }) });
          id = spare.id;
          spare = undefined;
        } else {
          const created = await tx.board.create({
            data: { projectId: job.projectId, name, slug, off, ...words, ...boardVisibility(board) },
            select: { id: true, name: true, slug: true, off: true },
          });
          existing.push(created);
          id = created.id;
        }
      }
      await remember(tx, job, "board", [{ externalId: board.id, localId: id }]);
      if (madePrivate) {
        await remember(tx, job, "board-made-private", [{ externalId: board.id, localId: id }]);
      }
    } else if (job.publicPosts && !folded && boardVisibility(board).postVisibility && !(await recorded(tx, job, "board-made-private", [board.id])).size) {
      // Brought by an import from before author-only boards came Private: made so now, once (a board the team made Public
      // again since stays so), if it's still Public. Not for the team's choice of Private (postsPage): that's the posts
      // this import brings, never a board an earlier import made.
      const { count: changed } = await tx.board.updateMany({ where: { id, postVisibility: "PUBLIC" }, data: { postVisibility: "PRIVATE" } });
      if (changed > 0) {
        await tx.importedRecord.createMany({ data: [{ projectId: job.projectId, source: job.source, kind: "board-made-private", externalId: board.id, localId: id }], skipDuplicates: true });
      }
    }
    known.set(board.id, id);
    if (count) {
      tally(job.counts, "boards", folded ? "past the plan's board limit, their posts in the last board" : here ? ALREADY_HERE : null);
    }
  }
  if (count && boards.length > visible.length) {
    tally(job.counts, "boards", "only some people see", boards.length - visible.length);
  }
  return known;
}

// Held for approval

/** The approvals list's kept period (kind "approvals"): `localId` its start, `sourceUpdatedAt` where its last read ended. */
const WINDOW = "window";

/** Approved ids, and the period read, kept for the posts and comments pages that judge (none for a read cut short). */
async function keepApprovals(tx: Tx, job: ImportJob, ids: string[], window: { since: string; until: string } | null) {
  await tx.importedRecord.createMany({ data: ids.map((externalId) => ({ projectId: job.projectId, source: job.source, kind: "approved", externalId, localId: "" })), skipDuplicates: true });
  if (window) {
    const key = { projectId: job.projectId, source: job.source, kind: "approvals", externalId: WINDOW };
    await tx.importedRecord.upsert({
      where: { projectId_source_kind_externalId: key },
      create: { ...key, localId: window.since, sourceUpdatedAt: new Date(window.until) },
      update: { localId: window.since, sourceUpdatedAt: new Date(window.until) },
    });
  }
}

/**
 * Feedback's first step, for a source with an approvals list (ImportReaders.approvals; none for others): the list read
 * from its oldest post's date to now, a page of it per step page, each approved id kept as a record (a big workspace has
 * tens of thousands: never the import's state), and at its end the period read. A page that fails is tried again as
 * any read is (imports.ts waitBefore).
 */
async function approvalsPage(job: ImportJob, cursor: string | null): Promise<StepPage> {
  if (!job.read.approvals) {
    return { next: null, save: NOTHING };
  }
  const at = cursor ? (JSON.parse(cursor) as { page: string; since: string }) : null;
  const { ids, next, window } = await job.read.approvals(at?.page ?? null);
  const since = at?.since ?? window.since;
  return { next: next && JSON.stringify({ page: next, since }), save: (tx) => keepApprovals(tx, job, ids, next ? null : { since, until: window.until }) };
}

/** What judges a page's posts or comments: those approved among them, and the period the list covers (what's older is published). */
type Approvals = { approved: Set<string>; from: Date; save: (tx: Tx) => Promise<void> } | null;

/**
 * Reads the approvals list on, from where its last read ended to now (a held one approved meanwhile is dated then, so
 * it's caught), after the page it judges was fetched, so nothing made between the two slips through; with the approved
 * among `ids` kept before. A read that doesn't reach its end throws: nothing is judged on part of the list, which would
 * publish what's still waiting. Null for a source without a list. `save` keeps what was read, with the page.
 */
async function approvalsFor(job: ImportJob, ids: string[]): Promise<Approvals> {
  if (!job.read.approvals) {
    return null;
  }
  const kept = await prisma.importedRecord.findUnique({ where: { projectId_source_kind_externalId: { projectId: job.projectId, source: job.source, kind: "approvals", externalId: WINDOW } } });
  const read: string[] = [];
  let window: { since: string; until: string } | undefined;
  for (let cursor: string | null = null; ; ) {
    const page = await job.read.approvals(cursor, cursor ? undefined : kept?.sourceUpdatedAt?.toISOString());
    read.push(...page.ids);
    window ??= page.window;
    if (!page.next) {
      break;
    }
    cursor = page.next;
  }
  const since = kept?.localId || window!.since;
  const approved = new Set([...read, ...(await recorded(prisma, job, "approved", ids)).keys()]);
  return { approved, from: new Date(since), save: (tx) => keepApprovals(tx, job, read, { since, until: window!.until }) };
}

/** Held for approval by the list: missing from it, made in the period it covers, and not the team's. */
const heldBy = (approvals: Approvals, id: string, createdAt: string, author: FeaturebaseAuthor) =>
  Boolean(approvals && author?.type !== "admin" && !approvals.approved.has(id) && dateOf(createdAt, new Date()) >= approvals.from);

// Posts

/** Tuti's statuses by their names, and by Featurebase's types for its own names. */
const STATUS_NAMES: Record<string, PostStatus> = { open: "OPEN", "under review": "UNDER_REVIEW", planned: "PLANNED", "in progress": "IN_PROGRESS", completed: "COMPLETED", closed: "CLOSED" };
const STATUS_TYPES: Record<string, PostStatus> = { reviewing: "UNDER_REVIEW", unstarted: "PLANNED", active: "IN_PROGRESS", completed: "COMPLETED", canceled: "CLOSED" };
export const postStatus = (status: FeaturebasePost["status"] | null) =>
  STATUS_NAMES[status?.name?.trim().toLowerCase() ?? ""] ?? STATUS_TYPES[status?.type ?? ""] ?? "OPEN";

/** A date Featurebase gave, else `fallback`. */
const dateOf = (value: string | null | undefined, fallback: Date) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : fallback;
};

/** Tuti keeps an ETA as its month (the first day, UTC). */
function etaMonth(eta: string | null): Date | null {
  const date = eta ? new Date(eta) : null;
  return date && !Number.isNaN(date.getTime()) ? new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)) : null;
}

/** Featurebase showed it only to some people, its author among them: it comes as Private (its author and the team). */
const forItsAuthor = (post: FeaturebasePost) => Boolean(post.access?.userIds?.length && post.author?.id && post.access.userIds.includes(post.author.id));

/**
 * Why a post stays out (null: it comes), its board's too. One only some people see comes as Private when its author is
 * among them (forItsAuthor: the others named lose sight of it, nobody gains it); one for others, or a company's (Tuti
 * has no companies' posts), stays out.
 */
function postLeftOut(post: FeaturebasePost, boards: Map<string, FeaturebaseBoard>): string | null {
  const board = boards.get(post.boardId);
  if (!board || restricted(board) || post.access?.companyExternalIds?.length || (post.access?.userIds?.length && !forItsAuthor(post))) {
    return "only some people see";
  }
  return post.portalHidden ? "hidden from the portal" : post.inReview ? "waiting for moderation" : null;
}

/** The contacts among authors and voters, read before the page's transaction (contactUsers); admins' too (loadAdmins). */
async function people(job: ImportJob, authors: (FeaturebaseAuthor | FeaturebaseVoter)[]) {
  if (authors.some((author) => author?.type === "admin")) {
    await loadAdmins(job);
  }
  return contactUsers(job, authors.flatMap((author) => (author?.id && (author.type === "customer" || author.type === "lead") ? [author.id] : [])));
}

/** What `authorsOf` answers: the user someone who wrote something (`of`: its id in the source) is here. */
type AuthorOf = (author: FeaturebaseAuthor, of: string) => string;

/**
 * Who wrote a page's posts or comments here, found or made for the whole page at once: an admin the team member with
 * their address, else their placeholder (adminMember); a contact their user; anyone else (a guest, a bot, a contact
 * Featurebase no longer has) a user of the project's under their name, as a lead without an id of their own is
 * (`featurebase:<id>`); one without an id is someone of their own, by what they wrote (`of`: the post's or comment's
 * id), so two anonymous guests aren't one person.
 */
async function authorsOf(tx: Tx, job: ImportJob, written: { author: FeaturebaseAuthor; of: string }[], contacts: Map<string, string>): Promise<AuthorOf> {
  const others = written.filter(({ author }) => !(author?.id && (author.type === "admin" || contacts.has(author.id))));
  const admins = await adminsOf(tx, job, written.flatMap(({ author }) => (author?.id && author.type === "admin" ? [{ ...author, id: author.id }] : [])));
  const guests = await importedGuests(tx, job, others.flatMap(({ author }) => (author?.id && author.guest ? [{ ...author, id: author.id }] : [])));
  const idOf = (author: FeaturebaseAuthor, of: string) => sourceUserId(job.source, author?.id || `guest:${of}`);
  const unlisted = others.filter(({ author }) => !(author?.id && author.guest)).map(({ author, of }) => ({ externalId: idOf(author, of), name: author?.name?.trim() || "Anonymous" }));
  const users = await unlistedUsers(tx, job, unlisted.map(({ externalId }) => externalId));
  // Made once, by the first thing they wrote: their name isn't changed by what a later post says.
  const fresh = new Map(unlisted.filter(({ externalId }) => !users.has(externalId)).reverse().map((user) => [user.externalId, user]));
  if (fresh.size > 0) {
    const { userIds } = await syncUsersIn(tx, job.projectId, [...fresh.values()]);
    userIds.forEach((userId, externalId) => users.set(externalId, userId));
  }
  return (author, of) => {
    if (author?.id && author.type === "admin") {
      return admins(author.id, author.email);
    }
    return (author?.id && (contacts.get(author.id) ?? (author.guest && guests.get(author.id)))) || users.get(idOf(author, of))!;
  };
}

/** Who a page's admins are here (adminMember), each looked up once for the address it's seen with. */
async function adminsOf(tx: Tx, job: ImportJob, seen: { id: string; name?: string | null; email?: string | null }[]): Promise<(id: string, email?: string | null) => string> {
  const key = (id: string, email?: string | null) => JSON.stringify([id, email ?? null]);
  const users = new Map<string, string>();
  for (const admin of seen) {
    if (!users.has(key(admin.id, admin.email))) {
      users.set(key(admin.id, admin.email), (await adminMember(tx, job, admin.id, admin)).userId);
    }
  }
  return (id, email) => users.get(key(id, email))!;
}

/**
 * People the source says weren't signed in, as Tuti's guests (apps/web server/guests.ts), by their id there: under their
 * name (else a guest's), the address they typed kept as `guestEmail` (never emailed, never matched to accounts), found
 * again by a key no browser's hashed one can be (`import:<source>:<id>`). Made once: a later post doesn't change them.
 */
async function importedGuests(tx: Tx, job: ImportJob, seen: { id: string; name?: string | null; email?: string | null }[]): Promise<Map<string, string>> {
  if (seen.length === 0) {
    return new Map();
  }
  const keyOf = (id: string) => `import:${job.source.toLowerCase()}:${id}`;
  const find = async (ids: string[]) =>
    new Map((await tx.user.findMany({ where: { guestProjectId: job.projectId, guestKey: { in: ids.map(keyOf) } }, select: { id: true, guestKey: true } })).map((user) => [user.guestKey!, user.id]));
  let users = await find(seen.map(({ id }) => id));
  const fresh = new Map(seen.filter(({ id }) => !users.has(keyOf(id))).reverse().map((guest) => [guest.id, guest]));
  if (fresh.size > 0) {
    await tx.user.createMany({
      data: [...fresh.values()].map((guest) => ({
        id: randomUUID(),
        name: guest.name?.trim() || GUEST_NAME,
        email: placeholderEmail(job.projectId, keyOf(guest.id), "guest"),
        guestEmail: guest.email?.trim() || null,
        guestProjectId: job.projectId,
        guestKey: keyOf(guest.id),
      })),
    });
    users = await find(seen.map(({ id }) => id));
  }
  return new Map(seen.map(({ id }) => [id, users.get(keyOf(id))!]));
}

/** The project's users for guests (or contacts Featurebase no longer has) authorsOf made, by their external id, those it made. */
async function unlistedUsers(tx: Tx, job: ImportJob, externalIds: string[]): Promise<Map<string, string>> {
  if (externalIds.length === 0) {
    return new Map();
  }
  const known = await tx.$queryRaw<{ externalId: string; userId: string }[]>`SELECT "externalId", "userId" FROM sso_identity WHERE "projectId" = ${job.projectId} AND "externalId" = ANY(${externalIds}::text[])`;
  return new Map(known.map((row) => [row.externalId, row.userId]));
}

/**
 * New posts' tags by name, each the project's tag of that name whatever its case, made when it has none (as tags.create:
 * a name is the project's once, by the unique index on lower(name), lowered by Postgres as it is). Names past 40 characters are
 * cut there (never through an emoji).
 */
async function tagPosts(tx: Tx, job: ImportJob, posts: { id: string; tags: FeaturebasePost["tags"] }[]) {
  const wanted = posts.flatMap(({ id, tags }) =>
    [...new Map((tags ?? []).map((tag) => (tag.name ?? "").trim().slice(0, 40).replace(/[\uD800-\uDBFF]$/, "").trim()).filter(Boolean).map((name) => [name.toLowerCase(), name])).values()].map((name) => ({ postId: id, name })),
  );
  if (!wanted.length) {
    return;
  }
  const names = [...new Set(wanted.map(({ name }) => name))];
  await tx.postTag.createMany({ data: names.map((name) => ({ projectId: job.projectId, name })), skipDuplicates: true });
  // Held until this commits, as posts.setTags holds them: one deleted meanwhile is gone first, or after with its taggings.
  await tx.$queryRaw`SELECT id FROM post_tag WHERE "projectId" = ${job.projectId} AND lower(name) IN (SELECT lower(n) FROM unnest(${names}::text[]) n) ORDER BY id FOR SHARE`;
  await tx.$executeRaw`
    INSERT INTO post_tagging ("postId", "tagId")
    SELECT w."postId", t.id FROM unnest(${wanted.map(({ postId }) => postId)}::text[], ${wanted.map(({ name }) => name)}::text[]) AS w("postId", name)
    JOIN post_tag t ON t."projectId" = ${job.projectId} AND lower(t.name) = lower(w.name)
    ON CONFLICT DO NOTHING`;
}

/**
 * Ids for `n` rows written together, sorting in their order, as Prisma's own (cuids: the time, then a counter) do: lists
 * put posts and comments of one date in their ids' order, and many sources' dates have no time.
 */
function idsInOrder(n: number): string[] {
  const at = Date.now().toString(36);
  return Array.from({ length: n }, (_, i) => `c${at}${i.toString(36).padStart(4, "0")}${randomUUID().replaceAll("-", "").slice(0, 12)}`);
}

/** Whether the source is files read whole already: a page of theirs asks nothing of anyone, so it can be bigger. */
const fromFile = (job: ImportJob) => IMPORT_SOURCES[job.source].credential === "file";

/** Where the posts step got to: Featurebase's page (its cursor) and the last of its posts done (null: none yet). */
type PostsAt = { page: string | null; after: { id: string; createdAt: string } | null };

/**
 * Posts in date order (numbered so), a few at a time, with their boards: content (images copied first, outside the
 * lock), author, date, status (with its event, as sample content writes one), ETA and tags, and the author's vote, as Tuti
 * gives every author (Featurebase counts it among the voters too). Merged posts aren't listed: Featurebase moved their
 * votes and comments already.
 */
async function postsPage(job: ImportJob, cursor: string | null): Promise<StepPage> {
  const begun = FEEDBACK_PAGE.now();
  const at = cursor ? (JSON.parse(cursor) as PostsAt) : { page: null, after: null };
  // Brought Private (the team's choice, for a source that can't say who saw each post): each board as one whose posts
  // are only their author's, so the boards' rules make it Private and its posts with it.
  const boards = (await job.read.boards!()).map((board) => (job.publicPosts ? board : { ...board, postDefaults: { ...board.postDefaults, visibility: "authorOnly" as const } }));
  const { items, next } = await job.read.posts!(at.page);
  const byId = new Map(boards.map((board) => [board.id, board]));
  // After the last one done; one gone since (merged, deleted), after where it was by date.
  const index = at.after ? items.findIndex((post) => post.id === at.after!.id) : -1;
  const later = at.after ? items.findIndex((post) => post.createdAt > at.after!.createdAt) : 0;
  const start = index >= 0 ? index + 1 : later >= 0 ? later : items.length;
  const window = items.slice(start, start + (fromFile(job) ? CSV_PAGE.rows : FEEDBACK_PAGE.posts));
  const known = await recorded(prisma, job, "post", window.map((post) => post.id));
  // Read on after the page's fetch, then judged. Never held: one merged into another or another merged into (Tuti never
  // merges into a held post; the source merges only approved ones).
  const approvals = await approvalsFor(job, window.map((post) => post.id));
  for (const post of window) {
    post.held ||= !post.duplicateOf && !post.hasDuplicates && heldBy(approvals, post.id, post.createdAt, post.author);
  }
  const fresh = (post: FeaturebasePost) => !known.has(post.id) && !postLeftOut(post, byId);
  // Featurebase read before copying, while the page's reads have time.
  const contacts = await people(job, window.filter(fresh).map((post) => post.author));
  const contents = new Map<string, HtmlContent | { error: string }>();
  let done = 0;
  const media = timedImporter(job, begun, () => done === 0);
  for (const post of window) {
    if (done > 0 && FEEDBACK_PAGE.now() - begun > FEEDBACK_PAGE.softMs) {
      break;
    }
    if (fresh(post)) {
      try {
        contents.set(post.id, await htmlToContent("post", post.content ?? "", { media }));
      } catch (error) {
        if (error instanceof Later) {
          break;
        }
        throw error;
      }
    }
    done++;
  }
  const chunk = window.slice(0, done);
  const last = chunk.at(-1);
  return {
    next: start + done < items.length ? JSON.stringify({ page: at.page, after: { id: last!.id, createdAt: last!.createdAt } }) : next && JSON.stringify({ page: next, after: null }),
    save: async (tx) => {
      const boardIds = await importBoards(tx, job, boards, cursor === null);
      // A new post takes its board's visibility, as one made here does: a board the team made private keeps its posts so.
      const visibilityOf = new Map(
        (await tx.board.findMany({ where: { id: { in: [...boardIds.values()] } }, select: { id: true, postVisibility: true } })).map((board) => [board.id, board.postVisibility]),
      );
      // Boards Private only because a Featurebase board's posts were its author's: another board's posts folded into one
      // (past the plan's limit) were everyone's in Featurebase, and stay so.
      const privateFromImport = new Set((await recorded(tx, job, "board-made-private", boards.map((board) => board.id))).values());
      const visibilityFor = (post: FeaturebasePost) => {
        const source = byId.get(post.boardId);
        const target = boardIds.get(post.boardId)!;
        // A board the team keeps to itself keeps every post so.
        if (visibilityOf.get(target) === "TEAM") {
          return "TEAM" as const;
        }
        if (forItsAuthor(post) || (source && boardVisibility(source).postVisibility)) {
          return "PRIVATE" as const;
        }
        return privateFromImport.has(target) && visibilityOf.get(target) === "PRIVATE" ? ("PUBLIC" as const) : visibilityOf.get(target);
      };
      const users = await contacts.save(tx);
      await approvals?.save(tx);
      const saved = await recorded(tx, job, "post", chunk.map((post) => post.id));
      const made: { post: FeaturebasePost; content: HtmlContent }[] = [];
      for (const post of chunk) {
        const leftOut = postLeftOut(post, byId);
        const content = contents.get(post.id);
        if (leftOut || (content && "error" in content)) {
          tally(job.counts, "posts", leftOut ?? "whose content couldn't be read");
          continue;
        }
        if (saved.has(post.id) || !content) {
          tally(job.counts, "posts", ALREADY_HERE);
          continue;
        }
        made.push({ post, content });
        tally(job.counts, "posts", null);
        // A duplicate's isn't its own: the original's list brings it (linkDuplicates).
        if (!post.duplicateOf) {
          tally(job.counts, "votes", null);
        }
        countMedia(job, content);
      }
      if (made.length > 0) {
        const authorOf = await authorsOf(tx, job, made.map(({ post }) => ({ author: post.author, of: post.id })), users);
        const { postCount } = await tx.project.update({ where: { id: job.projectId }, data: { postCount: { increment: made.length } }, select: { postCount: true } });
        const ids = idsInOrder(made.length);
        const rows = made.map(({ post, content }, i) => {
          const createdAt = dateOf(post.createdAt, new Date());
          return {
            id: ids[i]!,
            projectId: job.projectId,
            boardId: boardIds.get(post.boardId)!,
            // Featurebase's "only the author" (and whoever else it named): Private, its author and the team.
            visibility: visibilityFor(post),
            authorId: authorOf(post.author, post.id),
            number: postCount - made.length + 1 + i,
            title: (post.title ?? "").trim().slice(0, 120) || "Untitled",
            body: content.text,
            content: content.doc,
            status: postStatus(post.status),
            eta: etaMonth(post.eta),
            voteCount: 1,
            createdAt,
            updatedAt: dateOf(post.updatedAt, createdAt),
            // As moderation holds one: seen only by its author and the team, to approve or reject.
            heldAt: post.held ? createdAt : null,
          };
        });
        await tx.post.createMany({ data: rows });
        await tx.vote.createMany({ data: rows.map((row) => ({ postId: row.id, userId: row.authorId, projectId: job.projectId, createdAt: row.createdAt })) });
        await tx.postEvent.createMany({ data: rows.flatMap((row) => (row.status === "OPEN" ? [] : [{ postId: row.id, from: "OPEN" as const, to: row.status, createdAt: row.updatedAt }])) });
        await remember(tx, job, "post", made.map(({ post }, i) => ({ externalId: post.id, localId: ids[i]! })));
        await tagPosts(tx, job, made.map(({ post }, i) => ({ id: ids[i]!, tags: post.tags })));
      }
      await linkDuplicates(tx, job, made.map(({ post }) => post), chunk);
    },
  };
}

/**
 * Posts merged into another in the source come as its duplicates (`duplicateOfId`) once both are here (the original may
 * come on a later page), left as Tuti's merge leaves them (apps/web operations/manage.ts mergePosts): no votes or
 * comments of their own, nor a pin. The source lists what its merge moved under the original (its author's vote too),
 * which brings them there, each once: the duplicate's own aren't read (votesPage, the source's reader), and the vote
 * its author was given here is dropped. Only a duplicate this import made (`made`: one brought earlier, unmerged then,
 * may have votes and comments of its own here since; the team merges it), never into a held original (as the app's
 * merge) or one the team merged into another, nor once anyone else has voted or commented on it here. `page`: the page's posts, any of them an original.
 */
async function linkDuplicates(tx: Tx, job: ImportJob, made: FeaturebasePost[], page: FeaturebasePost[]) {
  await tx.importedRecord.createMany({
    data: made.flatMap((post) => (post.duplicateOf ? [{ projectId: job.projectId, source: job.source, kind: "duplicate-of", externalId: post.id, localId: post.duplicateOf }] : [])),
    skipDuplicates: true,
  });
  const ids = page.map((post) => post.id);
  const pairs = await tx.importedRecord.findMany({
    where: { projectId: job.projectId, source: job.source, kind: "duplicate-of", OR: [{ externalId: { in: ids } }, { localId: { in: ids } }] },
    select: { externalId: true, localId: true },
  });
  const local = await recorded(tx, job, "post", pairs.flatMap((pair) => [pair.externalId, pair.localId]));
  for (const pair of pairs) {
    const from = local.get(pair.externalId);
    const to = local.get(pair.localId);
    if (!from || !to || from === to) {
      continue;
    }
    // Both locked first, in a fixed order, as mergePosts locks them, and checked under the lock: a vote, comment, merge
    // or approval committing meanwhile is seen, never deleted or merged past.
    const locked = await tx.$queryRaw<{ id: string; duplicateOfId: string | null; held: boolean }[]>`
      SELECT id, "duplicateOfId", "heldAt" IS NOT NULL AS held FROM post WHERE id IN (${from}, ${to}) ORDER BY id FOR NO KEY UPDATE`;
    const original = locked.find((row) => row.id === to);
    const duplicate = await tx.post.findUnique({ where: { id: from }, select: { authorId: true, duplicateOfId: true, _count: { select: { comments: true, notes: true } } } });
    const others = duplicate && (await tx.vote.count({ where: { postId: from, userId: { not: duplicate.authorId } } }));
    if (!original || original.held || original.duplicateOfId || !duplicate || duplicate.duplicateOfId || others || duplicate._count.comments || duplicate._count.notes) {
      continue;
    }
    await tx.post.update({ where: { id: from }, data: { duplicateOfId: to, voteCount: 0, commentCount: 0, pinnedCommentId: null } });
    // Only its author's vote, the one it was given here: nobody else has one (checked under the lock).
    await tx.vote.deleteMany({ where: { postId: from, userId: duplicate.authorId } });
  }
}

// Votes

/** Where the votes step got to: the post (by Featurebase id, in that order) and its voters' cursor. */
type VotesAt = { post: string; voters: string | null };
/** A page reads at most this many posts' voters, in at most this many requests (a file's: each 100 voters count as one). */
const VOTE_POSTS = 100;
const VOTE_REQUESTS = 10;

/** Counts the votes and comments of these posts again, from what they have. */
async function recount(tx: Tx, postIds: string[]) {
  await tx.$executeRaw`
    UPDATE post SET "voteCount" = (SELECT count(*) FROM vote WHERE "postId" = post.id), "commentCount" = (SELECT count(*) FROM comment WHERE "postId" = post.id AND "heldAt" IS NULL)
    WHERE id = ANY(${[...new Set(postIds)]}::text[])`;
}

/**
 * Voters as votes, a few posts at a time (those imported, in Featurebase's id order; a post with many voters over
 * several pages). Featurebase keeps no vote's date: a vote is dated by the post, or the voter's joining if later.
 * voteCount is counted from the votes, the author's own among them (made and counted with the post). A vote already
 * here (an earlier import's) is counted as such.
 */
async function votesPage(job: ImportJob, cursor: string | null): Promise<StepPage> {
  const at = cursor ? (JSON.parse(cursor) as VotesAt) : null;
  const posts = await prisma.importedRecord.findMany({
    where: { projectId: job.projectId, source: job.source, kind: "post", ...(at && { externalId: { gte: at.post } }) },
    orderBy: { externalId: "asc" },
    take: VOTE_POSTS + 1,
    select: { externalId: true, localId: true },
  });
  // Merged in the source, as the import links them (linkDuplicates): their votes are listed on the original.
  const merged = await recorded(prisma, job, "duplicate-of", posts.map((post) => post.externalId));
  const sourceMerged = new Set(posts.filter((post) => merged.has(post.externalId)).map((post) => post.localId));
  const read: { postId: string; voters: FeaturebaseVoter[] }[] = [];
  let next: VotesAt | null = posts.length > VOTE_POSTS ? { post: posts[VOTE_POSTS]!.externalId, voters: null } : null;
  let requests = 0;
  for (const post of posts.slice(0, VOTE_POSTS)) {
    let voters = at?.post === post.externalId ? at.voters : null;
    if (requests >= VOTE_REQUESTS) {
      next = { post: post.externalId, voters };
      break;
    }
    do {
      // Null: a post an earlier import brought that the source no longer has (deleted, merged): its votes here stay as they are.
      const page = await job.read.voters!(post.externalId, voters);
      requests += fromFile(job) ? (page?.items.length ?? 0) / 100 : 1;
      if (page) {
        read.push({ postId: post.localId, voters: page.items });
      }
      voters = page?.next ?? null;
    } while (voters && requests < VOTE_REQUESTS);
    if (voters) {
      next = { post: post.externalId, voters };
      break;
    }
  }
  const contacts = await people(job, read.flatMap((page) => page.voters));
  return {
    next: next && JSON.stringify(next),
    save: async (tx) => {
      const users = await contacts.save(tx);
      const posts = new Map((await tx.post.findMany({ where: { projectId: job.projectId, id: { in: read.map((page) => page.postId) } }, select: { id: true, createdAt: true, authorId: true, duplicateOfId: true } })).map((post) => [post.id, post]));
      const votes: Prisma.VoteCreateManyInput[] = [];
      // A duplicate the import linked: its votes are its original's, listed there.
      const counted = read.flatMap(({ postId, voters }) => {
        const post = posts.get(postId);
        return post && !(post.duplicateOfId && sourceMerged.has(postId)) ? voters.map((voter) => ({ post, voter })) : [];
      });
      const isContact = (voter: FeaturebaseVoter) => voter.type === "customer" || voter.type === "lead";
      const admins = await adminsOf(tx, job, counted.flatMap(({ voter }) => (voter.type === "admin" ? [voter] : [])));
      const guests = await importedGuests(tx, job, counted.flatMap(({ voter }) => (voter.type !== "admin" && !isContact(voter) && voter.guest ? [voter] : [])));
      const userOf = (voter: FeaturebaseVoter) => (voter.type === "admin" ? admins(voter.id, voter.email) : (isContact(voter) ? users : guests).get(voter.id));
      const unlisted = await unlistedUsers(tx, job, counted.flatMap(({ voter }) => (voter.id && !userOf(voter) ? [sourceUserId(job.source, voter.id)] : [])));
      for (const { post, voter } of counted) {
        const userId = userOf(voter);
        // A guest (or someone Featurebase no longer has) among their own post's voters: the author's vote, made and
        // counted with the post.
        if ((userId ?? unlisted.get(sourceUserId(job.source, voter.id))) === post.authorId) {
          continue;
        }
        if (!userId) {
          tally(job.counts, "votes", isContact(voter) ? `by people ${IMPORT_SOURCES[job.source].name} no longer has` : "by guests");
          continue;
        }
        const joined = dateOf(voter.createdAt, post.createdAt);
        votes.push({ postId: post.id, userId, projectId: job.projectId, createdAt: joined > post.createdAt ? joined : post.createdAt });
      }
      const { count } = await tx.vote.createMany({ data: votes, skipDuplicates: true });
      if (count > 0) {
        tally(job.counts, "votes", null, count);
      }
      if (count < votes.length) {
        tally(job.counts, "votes", ALREADY_HERE, votes.length - count);
      }
      await recount(tx, [...posts.keys()]);
    },
  };
}

// Comments

/** Why a comment stays out (null: it comes). A private one is the team's note: only by the team. */
function commentLeftOut(comment: FeaturebaseComment, posts: Map<string, string>): string | null {
  if (comment.isDeleted || comment.isSpam) {
    return "deleted or spam";
  }
  if (comment.inReview) {
    return "waiting for moderation";
  }
  if (!posts.has(comment.postId!)) {
    return "on posts left out";
  }
  return comment.isPrivate && !(comment.author?.type === "admin" && comment.author.id) ? "private but not by the team" : null;
}

/** Where the comments step got to: Featurebase's page (its cursor) and the last of its comments done (null: none yet). */
type CommentsAt = { page: string | null; after: { id: string; createdAt: string } | null };

/**
 * Comments in date order (a changelog's left alone), joined to their posts by the record map: public ones as comments
 * (flat: a reply follows its thread in time), private ones by the team as internal notes. Their images are copied, as
 * posts' are: past the page's soft limit no more comments are begun, and the next page reads the same list page from
 * there. commentCount is counted from them.
 */
async function commentsPage(job: ImportJob, cursor: string | null): Promise<StepPage> {
  const begun = FEEDBACK_PAGE.now();
  // A Featurebase cursor alone: an import from before comments' pages were split.
  const at: CommentsAt = cursor?.startsWith("{") ? JSON.parse(cursor) : { page: cursor, after: null };
  let done = 0;
  const media = timedImporter(job, begun, () => done === 0);
  const page = await job.read.comments!(at.page);
  const listed = page.items.filter((comment) => comment.postId);
  // After the last one done; one gone since (deleted, its post merged), after where it was by date.
  const index = at.after ? listed.findIndex((comment) => comment.id === at.after!.id) : -1;
  const later = at.after ? listed.findIndex((comment) => comment.createdAt > at.after!.createdAt) : 0;
  const rest = listed.slice(index >= 0 ? index + 1 : later >= 0 ? later : listed.length);
  const posts = await recorded(prisma, job, "post", rest.map((comment) => comment.postId!));
  const known = await recorded(prisma, job, "comment", rest.map((comment) => comment.id));
  // Read on after the page's fetch, then judged: only public comments are held (a note is the team's).
  const approvals = await approvalsFor(job, rest.map((comment) => comment.id));
  for (const comment of rest) {
    comment.held ||= !comment.isPrivate && heldBy(approvals, comment.id, comment.createdAt, comment.author);
  }
  const fresh = new Set(rest.filter((comment) => !known.has(comment.id) && !commentLeftOut(comment, posts)));
  // Featurebase read before copying, while the page's reads have time.
  const contacts = await people(job, [...fresh].map((comment) => comment.author));
  const contents = new Map<string, HtmlContent | { error: string }>();
  for (const comment of rest) {
    if (done > 0 && FEEDBACK_PAGE.now() - begun > FEEDBACK_PAGE.softMs) {
      break;
    }
    if (fresh.has(comment)) {
      try {
        contents.set(comment.id, await htmlToContent("comment", comment.content ?? "", { media }));
      } catch (error) {
        if (error instanceof Later) {
          break;
        }
        throw error;
      }
    }
    done++;
  }
  const items = rest.slice(0, done);
  return {
    next: done < rest.length ? JSON.stringify({ page: at.page, after: { id: items.at(-1)!.id, createdAt: items.at(-1)!.createdAt } }) : page.next,
    save: async (tx) => {
      const users = await contacts.save(tx);
      await approvals?.save(tx);
      const saved = await recorded(tx, job, "comment", items.map((comment) => comment.id));
      // Replies keep their parent when it came as a top-level comment (not a note) on the same post, on this page or before.
      const parentIds = await recorded(tx, job, "comment", items.flatMap((comment) => (comment.parentId ? [comment.parentId] : [])));
      const parents = new Map(
        (await tx.comment.findMany({ where: { id: { in: [...parentIds.values()] }, parentId: null }, select: { id: true, postId: true } })).map((parent) => [parent.id, parent.postId]),
      );
      const live = new Set((await tx.post.findMany({ where: { projectId: job.projectId, id: { in: [...posts.values()] } }, select: { id: true } })).map((post) => post.id));
      const made: { comment: FeaturebaseComment; content: HtmlContent; postId: string; id: string; parentId: string | null }[] = [];
      const ids = idsInOrder(items.length);
      for (const [i, comment] of items.entries()) {
        const kind = comment.isPrivate ? "notes" : "comments";
        const content = contents.get(comment.id);
        const postId = posts.get(comment.postId!);
        const leftOut = commentLeftOut(comment, posts) ?? (postId && !live.has(postId) ? "on posts left out" : null);
        if (leftOut || (content && ("error" in content || (!content.text.trim() && content.mediaIds.length === 0)))) {
          tally(job.counts, "comments", leftOut ?? (content && "error" in content ? "whose content couldn't be read" : "with nothing left in them"));
          continue;
        }
        if (saved.has(comment.id) || !content) {
          tally(job.counts, kind, ALREADY_HERE);
          continue;
        }
        const id = ids[i]!;
        const parentId = comment.parentId ? parentIds.get(comment.parentId) : undefined;
        made.push({ comment, content, postId: postId!, id, parentId: parentId && parents.get(parentId) === postId ? parentId : null });
        if (!comment.isPrivate && !comment.parentId) {
          parentIds.set(comment.id, id);
          parents.set(id, postId!);
        }
        tally(job.counts, kind, null);
        countMedia(job, content);
      }
      if (made.length === 0) {
        return;
      }
      // A private one is an admin's (commentLeftOut).
      const authorOf = await authorsOf(tx, job, made.map(({ comment }) => ({ author: comment.author, of: comment.id })), users);
      const rows = made.map(({ comment, content, postId, id, parentId }) => {
        const createdAt = dateOf(comment.createdAt, new Date());
        return { comment, parentId, row: { id, postId, authorId: authorOf(comment.author, comment.id), body: content.text, content: content.doc, createdAt } };
      });
      await tx.postNote.createMany({ data: rows.flatMap(({ comment, row }) => (comment.isPrivate ? [row] : [])) });
      await tx.comment.createMany({
        data: rows.flatMap(({ comment, row, parentId }) =>
          comment.isPrivate ? [] : [{ ...row, projectId: job.projectId, updatedAt: row.createdAt, parentId, heldAt: comment.held ? row.createdAt : null }],
        ),
      });
      await remember(tx, job, "comment", made.map(({ comment, id }) => ({ externalId: comment.id, localId: id })));
      for (const { comment, postId, id } of made) {
        // Only a published top-level comment, never on a duplicate (as posts.pinComment allows).
        if (comment.pinned && !comment.isPrivate && !comment.parentId && !comment.held) {
          await tx.post.updateMany({ where: { id: postId, duplicateOfId: null }, data: { pinnedCommentId: id } });
        }
      }
      await recount(tx, made.map(({ postId }) => postId));
    },
  };
}

// Avatars and embeddings


/**
 * Contacts' uploaded avatars (those whose user still has the link the import gave them) copied into media storage and
 * pointed at, as Account's photo is (its smallest size, saved without host or path and read as a lasting link);
 * Featurebase's generated ones never came across (contactDetails). One that can't be copied is left out, counted, and their initials show. Without media
 * storage, the links stay as they are. The `avatars` part, last of all: the least of what an import brings, and the
 * slowest (a fetch each), so nothing waits for it; several are copied at a time.
 */
export async function avatarsPage(job: ImportJob, cursor: string | null): Promise<StepPage> {
  const begun = FEEDBACK_PAGE.now();
  const copies: { user: { id: string; image: string }; copy: Awaited<ReturnType<MediaImporter>> }[] = [];
  const media = timedImporter(job, begun, () => copies.length === 0);
  if (!media || !mediaStorage()) {
    return { next: null, save: NOTHING };
  }
  const users = await prisma.$queryRaw<{ id: string; image: string }[]>`
    SELECT u.id, u.image FROM imported_record r JOIN "user" u ON u.id = r."localId"
    WHERE r."projectId" = ${job.projectId} AND r.source = ${job.source}::"ImportSource" AND r.kind = 'contact'
      AND NOT EXISTS (SELECT 1 FROM imported_record l WHERE l."projectId" = r."projectId" AND l.source = r.source AND l.kind = 'linked' AND l."externalId" = r."externalId")
      AND u."imageId" IS NULL AND u.image ~ '^https?://' AND u.id > ${cursor ?? ""}
    ORDER BY u.id LIMIT ${FEEDBACK_PAGE.avatars}`;
  // One copy for contacts with the same picture, begun together or not (the importer's cache has only finished ones).
  const copying = new Map<string, ReturnType<MediaImporter>>();
  const copyOf = (url: string) => copying.get(url) ?? copying.set(url, media({ kind: "image", url, key: url })).get(url)!;
  copying: for (let i = 0; i < users.length; i += FEEDBACK_PAGE.avatarsAtOnce) {
    const batch = users.slice(i, i + FEEDBACK_PAGE.avatarsAtOnce);
    const results = await Promise.allSettled(batch.map((user) => copyOf(user.image)));
    // In order, up to the first one begun past the soft limit: the cursor is the last one kept.
    for (const [j, result] of results.entries()) {
      if (result.status === "fulfilled") {
        copies.push({ user: batch[j]!, copy: result.value });
      } else if (result.reason instanceof Later) {
        break copying;
      } else {
        throw result.reason;
      }
    }
  }
  return {
    next: copies.length < users.length || users.length === FEEDBACK_PAGE.avatars ? copies.at(-1)!.user.id : null,
    save: async (tx) => {
      for (const { user, copy } of copies) {
        const width = "mediaId" in copy ? copy.width : null;
        const data = "mediaId" in copy && width ? { image: savedPicture(imageKey(copy.mediaId, imageWidths(width)[0]!)), imageId: copy.mediaId } : { image: null };
        // Unless their avatar changed meanwhile (an SSO sign-in).
        const { count } = await tx.user.updateMany({ where: { id: user.id, imageId: null, image: user.image }, data });
        if (count > 0) {
          tally(job.counts, "avatars", "leftOut" in copy ? mediaReason(copy.leftOut) : width ? null : mediaReason("type"));
        }
      }
    },
  };
}

/** Posts embedded a page: this many requests at once, each of 100 posts. */
const EMBEDDING_REQUESTS = 4;

/**
 * The imported posts embedded for duplicates, 100 a request; they're checked for duplicates by the embeddings backfill
 * (scripts/backfill-embeddings.ts), which takes up every post not checked yet. Duplicate detection is a nicety: an
 * embedding provider failing ends this step, logged, never the import that brought everything (the backfill embeds them).
 */
async function embeddingsPage(job: ImportJob, cursor: string | null): Promise<StepPage> {
  if (!embeddingsEnabled()) {
    return { next: null, save: NOTHING };
  }
  const records = await prisma.importedRecord.findMany({
    where: { projectId: job.projectId, source: job.source, kind: "post", ...(cursor && { externalId: { gt: cursor } }) },
    orderBy: { externalId: "asc" },
    take: EMBEDDING_REQUESTS * 100,
    select: { externalId: true, localId: true },
  });
  try {
    const posts = await prisma.post.findMany({ where: { projectId: job.projectId, id: { in: records.map((record) => record.localId) } }, select: { id: true, projectId: true, title: true, body: true } });
    await Promise.all(Array.from({ length: EMBEDDING_REQUESTS }, (_, i) => embedPosts(posts.slice(i * 100, (i + 1) * 100))));
  } catch (error) {
    log.warn(`Import ${job.id}: embedding its posts for duplicates failed, so they're left unembedded`, { error });
    return { next: null, save: NOTHING };
  }
  return { next: records.length === EMBEDDING_REQUESTS * 100 ? records.at(-1)!.externalId : null, save: NOTHING };
}

/** Feedback's steps, in order (@tuti/jobs IMPORT_PARTS). */
export const feedbackSteps = [
  { name: "approvals", page: approvalsPage },
  { name: "posts", page: postsPage },
  { name: "votes", page: votesPage },
  { name: "comments", page: commentsPage },
  { name: "embeddings", page: embeddingsPage },
];
