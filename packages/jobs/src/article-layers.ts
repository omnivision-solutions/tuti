import { isDeepStrictEqual } from "node:util";

import { changedSections, type Doc, fromPlainText, keyed, mergeSections, sameDoc, sameSection, toPlainText } from "@tuti/content";
import { type CodeChangeActionStatus, Prisma, prisma } from "@tuti/db";
import { articleVersionsStored } from "@tuti/shared";

import { type AutopilotSettings, scheduleTogether } from "./autopilot";

/**
 * An article's update is its unpublished changes (docs/plan.md, V3): each pull request's edit is written on top of the
 * article's newest text and saved there as a revision tagged with its update, so each one's diff is its revision against
 * the one before. Edits are compared, merged and taken out by section: what's before the first heading, then each
 * heading and what follows it up to the next.
 */

type Block = NonNullable<Doc["content"]>[number];

export { ARTICLE_REVISIONS_KEPT } from "@tuti/shared";

/** An update whose tagged revision is still in play: waiting, going out by itself, or applied (Undo can take it out). */
export const LIVE_EDIT: CodeChangeActionStatus[] = ["PENDING", "STALE", "SCHEDULED", "APPLIED"];
/** Waiting for the team or going out by itself: in the article's unpublished changes. */
export const WAITING_EDIT: CodeChangeActionStatus[] = ["PENDING", "SCHEDULED"];
/** In the article's unpublished changes: waiting, going out, or out of date (its text is there all the same). */
const IN_CHANGES: CodeChangeActionStatus[] = ["PENDING", "STALE", "SCHEDULED"];

/** A saved version's text as a document (an article written before rich text has only its text). */
export const docOf = (version: { content: unknown; body: string }): Doc => (version.content as Doc | null) ?? fromPlainText(version.body);

export { changedSections, mergeSections, sameDoc, sections, withSectionsOf } from "@tuti/content";

const newestFirst: Prisma.ArticleRevisionOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];
const versionSelect = { title: true, body: true, content: true, collectionId: true } as const;

type Version = Prisma.ArticleRevisionGetPayload<{ select: typeof versionSelect }>;

/** The article's published (or draft) version, and the one last saved: its unpublished changes if it has some. */
export async function versions(tx: Prisma.TransactionClient, articleId: string): Promise<{ live: Version; saved: Version }> {
  const { changes, ...live } = await tx.article.findUniqueOrThrow({
    where: { id: articleId },
    select: { ...versionSelect, changes: { select: versionSelect } },
  });
  return { live, saved: changes ?? live };
}

/**
 * Records the article's version as last saved (its unpublished changes, if it has some) as a
 * revision, unless it's the same as the newest one (a save that changed nothing), and lets the
 * oldest go past the number stored for any plan (not those Autopilot's edits still need: pruneRevisions).
 * Call it in the transaction that saved the article, with the project locked, so saves can't interleave.
 */
export async function recordRevision(tx: Prisma.TransactionClient, articleId: string, authorId: string | null, sent?: Doc, at = new Date()) {
  const article = (await versions(tx, articleId)).saved;
  const newest = await tx.articleRevision.findFirst({ where: { articleId }, orderBy: newestFirst, select: versionSelect });
  if (newest && isDeepStrictEqual(article, newest)) {
    return;
  }
  // Timed here, after the lock, so revisions are in the order their saves were (an import's are dated as they were
  // saved where it came from: `at`).
  await tx.articleRevision.create({
    data: { articleId, ...article, content: article.content ?? Prisma.DbNull, authorId, createdAt: at, ...(sent && { sentContent: sent }) },
  });
  await pruneRevisions(tx, articleId);
}

/** The article's newest revision's id (null: none yet), as articles.update orders them. */
export const newestRevision = async (articleId: string, db: Prisma.TransactionClient = prisma) => (await newestRevisions([articleId], db)).get(articleId) ?? null;

/** newestRevision of many articles at once, by article id. */
export async function newestRevisions(articleIds: string[], db: Prisma.TransactionClient = prisma): Promise<Map<string, string | null>> {
  if (articleIds.length === 0) {
    return new Map();
  }
  // Each article's own newest from the index: Prisma's `take` on a relation reads every revision of all of them.
  const rows = await db.$queryRaw<{ articleId: string; id: string | null }[]>`
    SELECT a.id AS "articleId", (SELECT r.id FROM article_revision r WHERE r."articleId" = a.id ORDER BY r."createdAt" DESC, r.id DESC LIMIT 1) AS id
    FROM unnest(${articleIds}::text[]) AS a(id)`;
  return new Map(rows.map((row) => [row.articleId, row.id]));
}

/**
 * An article's revisions past its newest `kept`, but not a tagged one (nor the one it's based on) while its update is
 * in play: its diff, Dismiss and Undo need both. Past the project's plan's count they're hidden from its team
 * (articleVersionsKept); past articleVersionsStored they go (pruneRevisions).
 */
export async function revisionsPast(db: Prisma.TransactionClient, articleId: string, kept: number): Promise<string[]> {
  const old = await db.articleRevision.findMany({ where: { articleId }, orderBy: newestFirst, skip: kept, select: { id: true } });
  if (old.length === 0) {
    return [];
  }
  const tagged = await db.articleRevision.findMany({
    where: { articleId, codeChangeAction: { status: { in: LIVE_EDIT } } },
    select: { id: true, basedOnId: true },
  });
  const live = new Set(tagged.flatMap((revision) => [revision.id, revision.basedOnId ?? ""]));
  return old.filter((revision) => !live.has(revision.id)).map((revision) => revision.id);
}

/**
 * Lets an article's oldest revisions go past the number stored for any plan (articleVersionsStored), so a project on a
 * lower plan only has them hidden, and its plan back shows them again; never those Autopilot's edits still need
 * (revisionsPast). Call it with the project locked.
 */
export async function pruneRevisions(tx: Prisma.TransactionClient, articleId: string) {
  const gone = await revisionsPast(tx, articleId, articleVersionsStored());
  if (gone.length > 0) {
    await tx.articleRevision.deleteMany({ where: { id: { in: gone } } });
  }
}

/**
 * An edit's own change: the revision it was written on (`base`; null once that's gone, pruned by a release that didn't
 * keep it) and its tagged revision (`doc`), with whose it is.
 */
export type TaggedEdit = { revisionId: string; actionId: string; number: number | null; createdAt: Date; base: Doc | null; doc: Doc };

/** How an edit is named to the team: its pull request ("PR #12"), or Verify for a Verify run's fix (`number` null). */
export const editName = (edit: { number: number | null }) => (edit.number === null ? "Verify" : `PR #${edit.number}`);

/** The article's tagged edits whose updates are in `statuses`, oldest first: one written on another always after it. */
export const taggedEdits = async (articleId: string, statuses: CodeChangeActionStatus[], db: Prisma.TransactionClient = prisma): Promise<TaggedEdit[]> =>
  (await articlesTaggedEdits([articleId], statuses, db)).get(articleId) ?? [];

/** taggedEdits of many articles at once, by article id (those with none left out). */
async function articlesTaggedEdits(articleIds: string[], statuses: CodeChangeActionStatus[], db: Prisma.TransactionClient): Promise<Map<string, TaggedEdit[]>> {
  const all = await db.articleRevision.findMany({
    where: { articleId: { in: articleIds }, codeChangeAction: { status: { in: statuses } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, articleId: true, body: true, content: true, basedOnId: true, createdAt: true, codeChangeAction: { select: { id: true, codeChange: { select: { number: true } } } } },
  });
  const bases = new Map(
    (
      await db.articleRevision.findMany({
        where: { id: { in: all.flatMap((revision) => (revision.basedOnId ? [revision.basedOnId] : [])) } },
        select: { id: true, body: true, content: true },
      })
    ).map((base) => [base.id, base]),
  );
  const byArticle = new Map<string, typeof all>();
  for (const revision of all) {
    byArticle.set(revision.articleId, [...(byArticle.get(revision.articleId) ?? []), revision]);
  }
  return new Map(
    [...byArticle].map(([articleId, found]) => {
      // By time, then by what each was written on (two saved in one millisecond, or a clock that stepped back).
      const ids = new Set(found.map((revision) => revision.id));
      const revisions: typeof found = [];
      const rest = [...found];
      while (rest.length > 0) {
        const next = rest.findIndex((revision) => !revision.basedOnId || !ids.has(revision.basedOnId) || revisions.some((done) => done.id === revision.basedOnId));
        revisions.push(...rest.splice(Math.max(next, 0), 1));
      }
      return [
        articleId,
        revisions.map((revision) => {
          const base = bases.get(revision.basedOnId ?? "");
          return {
            revisionId: revision.id,
            actionId: revision.codeChangeAction!.id,
            number: revision.codeChangeAction!.codeChange?.number ?? null,
            createdAt: revision.createdAt,
            base: base ? docOf(base) : null,
            doc: docOf(revision),
          };
        }),
      ];
    }),
  );
}

/**
 * The article's newest text (`now`) by section, in order, against the edits waiting in it (`edits`, as taggedEdits lists
 * them): the edits that wrote each section (`by`, named), and whether it's `held`: one of those edits was changed by a
 * person since, so a later edit leaves all of that edit's sections as they are (docs/plan.md, E4). An edit was changed
 * by a person when a section it was the last to write doesn't read as it wrote it, or is gone. Sections are known by
 * their headings, so one a person renamed is gone under its old name: then a section in none of the edits' texts (a
 * person's, added or renamed since) is held too, for those edits. One whose base is gone (what it changed isn't known)
 * names no section.
 */
export function waitingSections(now: Doc, edits: TaggedEdit[]): { by: string[]; held: boolean }[] {
  const changed = edits.map((edit) => (edit.base ? changedSections(edit.base, edit.doc) : new Set<string>()));
  const wrote = edits.map((edit) => new Map(keyed(edit.doc)));
  const current = new Map(keyed(now));
  const lastWrote = (i: number) => [...changed[i]!].filter((key) => changed.findLastIndex((keys) => keys.has(key)) === i);
  const personChanged = edits.map((_, i) => lastWrote(i).some((key) => !sameSection(current.get(key), wrote[i]!.get(key))));
  const lost = edits.filter((_, i) => personChanged[i] && lastWrote(i).some((key) => wrote[i]!.has(key) && !current.has(key)));
  return [...current.keys()].map((key) => {
    const persons = wrote.every((sections) => !sections.has(key)) ? lost : [];
    return {
      by: [...edits.filter((_, i) => changed[i]!.has(key)), ...persons].map(editName),
      held: persons.length > 0 || edits.some((_, i) => personChanged[i] && changed[i]!.has(key)),
    };
  });
}

/**
 * Whether the article's unpublished changes hold more than its waiting edits: a teammate's edit (or anything that
 * can't be told apart from one). The published version with each waiting edit applied by section, in order, must
 * be its unpublished text exactly.
 */
export const hasTeammateEdit = async (articleId: string, db: Prisma.TransactionClient = prisma): Promise<boolean> => (await withTeammateEdit([articleId], db)).has(articleId);

/** Those of many articles hasTeammateEdit says yes to, read at once. */
export async function withTeammateEdit(articleIds: string[], db: Prisma.TransactionClient = prisma): Promise<Set<string>> {
  if (articleIds.length === 0) {
    return new Set();
  }
  const articles = await db.article.findMany({ where: { id: { in: articleIds } }, select: { id: true, ...versionSelect, publishedAt: true, changes: { select: versionSelect } } });
  const renamed = (article: (typeof articles)[number]) =>
    !!article.publishedAt && !!article.changes && (article.changes.title !== article.title || article.changes.collectionId !== article.collectionId);
  // Published with no unpublished changes: nothing to tell apart. Renamed or moved in them: a teammate's, whatever the text.
  const compared = articles.filter((article) => !article.publishedAt || (article.changes && !renamed(article)));
  const edits = compared.length > 0 ? await articlesTaggedEdits(compared.map((article) => article.id), IN_CHANGES, db) : new Map<string, TaggedEdit[]>();
  const beyondEdits = compared.filter((article) => {
    const mine = edits.get(article.id) ?? [];
    // A draft's edits are in its own text: the team's writing since the first one landed is what its text has beyond them.
    if (!article.publishedAt && mine.length === 0) {
      return false;
    }
    let text: Doc | null = article.publishedAt ? docOf(article) : mine[0]!.base;
    for (const edit of mine) {
      // One whose base is gone can't be told apart from a teammate's edit: counted as one.
      text = text && edit.base && mergeSections(edit.base, edit.doc, text);
    }
    return !text || !sameDoc(text, docOf(article.publishedAt ? article.changes! : article));
  });
  return new Set([...articles.filter(renamed), ...beyondEdits].map((article) => article.id));
}

/**
 * The edit (`edit.doc`, written on `edit.base`) taken out of `text` by section, or why not: the edits on top of it
 * (`edits`, as `taggedEdits` lists them: those after it are on top) that changed one of its sections, by pull request
 * number; none named, a teammate's edit did.
 */
export function takeOut(edit: TaggedEdit, text: Doc, edits: TaggedEdit[]): { doc: Doc } | { refused: string } {
  // Without what it was written on, its change isn't known: never "everything" (that would empty the article).
  if (!edit.base) {
    return { refused: "There's no record of what it changed any more: change it in the editor instead" };
  }
  const doc = mergeSections(edit.doc, edit.base, text);
  if (doc) {
    return { doc };
  }
  const mine = changedSections(edit.base, edit.doc);
  // Those after it in the list, matched by its revision (not listed: none is known to be on top).
  const at = edits.findIndex((other) => other.revisionId === edit.revisionId);
  const names = (at === -1 ? [] : edits.slice(at + 1))
    .filter((other) => other.base && [...changedSections(other.base, other.doc)].some((key) => mine.has(key)))
    .map(editName);
  return {
    refused:
      names.length > 0
        ? `${names.join(", ")}'s edit changed the same section since: take ${names.length === 1 ? "it" : "them"} out first`
        : "Someone edited the same section since: change it in the editor instead",
  };
}

/**
 * Saves an edit (`doc`, written on `writtenOn`) into the article's unpublished changes as a revision tagged with its
 * update; a draft's into its text, as the team's saves on a draft are (only the team sees it). A newer text than it
 * was written on gets only its changed sections; when that one changed one of the same sections, or the edit changes
 * one held for a person's change since (waitingSections), it's `conflict` (written again from the newest). `gone`: the
 * article was deleted. Call it with the project locked.
 */
export async function landEdit(
  tx: Prisma.TransactionClient,
  articleId: string,
  actionId: string,
  writtenOn: Doc,
  doc: Doc,
): Promise<"landed" | "conflict" | "gone" | "nothing"> {
  const article = await tx.article.findUnique({ where: { id: articleId }, select: { ...versionSelect, publishedAt: true, deletedAt: true, changes: { select: versionSelect } } });
  if (!article || article.deletedAt) {
    return "gone";
  }
  // A draft has no unpublished changes of its own (unpublishing makes them its text): its text is the newest.
  const draft = !article.publishedAt;
  const { title, body, content, collectionId } = (!draft && article.changes) || article;
  const saved = { title, body, content, collectionId };
  const now = docOf(saved);
  const text = sameDoc(now, writtenOn) ? doc : mergeSections(writtenOn, doc, now);
  if (!text) {
    return "conflict";
  }
  // Written on an older text: never over a waiting edit a person changed since (E4). Written again, it sees it held.
  if (!sameDoc(now, writtenOn)) {
    // Another edit landed the same change meanwhile (two pull requests finding one screenshot stale): nothing to add.
    if (sameDoc(text, now)) {
      return "nothing";
    }
    const marks = waitingSections(now, await taggedEdits(articleId, IN_CHANGES, tx));
    const held = new Set(keyed(now).flatMap(([key], i) => (marks[i]!.held ? [key] : [])));
    if ([...changedSections(writtenOn, doc)].some((key) => held.has(key))) {
      return "conflict";
    }
  }
  // Based on a revision of the text it's applied to: recorded first when the newest isn't (an article saved before revisions).
  const newest = await tx.articleRevision.findFirst({ where: { articleId }, orderBy: newestFirst, select: { id: true, ...versionSelect } });
  const base =
    newest && newest.title === saved.title && newest.collectionId === saved.collectionId && sameDoc(docOf(newest), now)
      ? newest.id
      : (await tx.articleRevision.create({ data: { articleId, ...saved, content: saved.content ?? Prisma.DbNull, createdAt: new Date() }, select: { id: true } })).id;
  const version = { title: saved.title, collectionId: saved.collectionId, body: toPlainText(text), content: text as Prisma.InputJsonValue };
  if (draft) {
    await tx.article.update({ where: { id: articleId }, data: { body: version.body, content: version.content } });
  } else {
    await tx.articleChanges.upsert({ where: { articleId }, create: { articleId, ...version }, update: version });
  }
  await tx.articleRevision.create({ data: { articleId, ...version, codeChangeActionId: actionId, basedOnId: base, createdAt: new Date() } });
  await pruneRevisions(tx, articleId);
  return "landed";
}

/**
 * After an edit lands on an article: its waiting edits go out by themselves together, the hold restarting for all of
 * them, only when every one qualifies (and nobody stopped one); otherwise they all wait for someone, each saying why.
 * Returns how many are scheduled.
 */
export async function scheduleArticle(tx: Prisma.TransactionClient, articleId: string, project: AutopilotSettings, { keepDue = false } = {}): Promise<number> {
  // An out-of-date one in the changes holds them all, as the runner does (publishing would send it too).
  const outdated = (await tx.codeChangeAction.count({ where: { articleId, kind: "ARTICLE_EDIT", status: "STALE", revisions: { some: {} } } })) > 0;
  return scheduleTogether(tx, { articleId, kind: "ARTICLE_EDIT", revisions: { some: {} } }, project, {
    keepDue,
    held: outdated ? "Another edit to its article waits for you" : null,
    other: "Another edit to its article waits for you",
  });
}

/**
 * The tagged revisions in the article's unpublished changes, oldest first: what a save, Restore and the 409 protect.
 * Pull requests' edits and Verify's fixes (V5: updates with no pull request) alike, so every rule over waiting tagged
 * revisions covers both.
 */
export const editsInChanges = (articleId: string, db: Prisma.TransactionClient = prisma) => taggedEdits(articleId, IN_CHANGES, db);

/**
 * Whether `text`, replacing the article's unpublished text `now`, keeps the edit. A save in the editor (`any` false)
 * takes it out only when it replaces all the sections the edit changed: some of them is a teammate's edit on top (it
 * keeps waiting, its other sections still in the changes). Restore (`any`) takes it out when it replaces any of them
 * (a version from before it: Restore says so first, and the edit is dismissed rather than approved half there), unless
 * it restores the edit's own text there. One a
 * later edit already rewrote on the same section isn't taken out by text that leaves it as now. An edit whose base is
 * gone: kept only if `text` changes nothing.
 */
export function keepsEdit(edit: TaggedEdit, text: Doc, now: Doc, { any = false } = {}): boolean {
  const replaced = changedSections(now, text);
  if (!edit.base) {
    return replaced.size === 0;
  }
  const mine = [...changedSections(edit.base, edit.doc)];
  if (any) {
    // A section it changes from now to other than the edit's own text (restoring the edit's own version keeps it).
    const unlikeEdit = changedSections(edit.doc, text);
    return !mine.some((key) => replaced.has(key) && unlikeEdit.has(key));
  }
  return mine.some((key) => !replaced.has(key));
}

/** The article's newest text: its unpublished changes, else what's published (or its draft). */
export async function newestText(articleId: string, db: Prisma.TransactionClient = prisma): Promise<Doc> {
  const article = await db.article.findUniqueOrThrow({ where: { id: articleId }, select: { body: true, content: true, changes: { select: { body: true, content: true } } } });
  return docOf(article.changes ?? article);
}

/**
 * Dismisses the tagged revisions in the changes that `text` (about to replace them: a restored version) takes out,
 * by `by`, and returns them. Each tagged revision's update is dismissed (a Verify fix's is its run's record of it). Call
 * it in the transaction that saves `text`, with the project locked.
 */
export async function dismissTakenOut(
  tx: Prisma.TransactionClient,
  articleId: string,
  text: Doc,
  by: string | null,
  { edits, reason = "Taken out by restoring an earlier version", any = false }: { edits?: TaggedEdit[]; reason?: string; any?: boolean } = {},
): Promise<TaggedEdit[]> {
  const now = await newestText(articleId, tx);
  const taken = (edits ?? (await editsInChanges(articleId, tx))).filter((edit) => !keepsEdit(edit, text, now, { any }));
  if (taken.length > 0) {
    await tx.codeChangeAction.updateMany({
      where: { id: { in: taken.map((edit) => edit.actionId) }, status: { in: IN_CHANGES } },
      data: { status: "DISMISSED", decidedById: by, decidedAt: new Date(), dueAt: null, dismissReason: reason },
    });
  }
  return taken;
}

/**
 * The article's edits in its unpublished changes (out of date ones too) once they're published (APPLIED, by `by`) or discarded (DISMISSED),
 * as one: they were in them. Call it in the transaction that published or discarded them, with the project locked.
 */
export async function settleWaitingEdits(tx: Prisma.TransactionClient, articleId: string, status: "APPLIED" | "DISMISSED", by: string | null) {
  await tx.codeChangeAction.updateMany({
    where: { articleId, kind: "ARTICLE_EDIT", status: { in: IN_CHANGES }, revisions: { some: {} } },
    data: { status, decidedById: by, decidedAt: new Date(), dueAt: null, ...(status === "DISMISSED" && { dismissReason: "Its changes were discarded" }) },
  });
}
