import { prisma } from "@tuti/db";
import { billingFile } from "@tuti/testkit";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { docsContents } from "@/server/docs-queries";
import { applyCodeChangeAction, getCodeChangeTarget, listCodeChangeTargets, undoCodeChangeAction } from "@/server/operations/code-changes";
import { createArticle, createCollection, createTab, deleteArticle, deleteCollection, publishArticle, updateArticle, updateCollection, updateTab } from "@/server/operations/docs";
import { updateCollectionTranslation } from "@/server/operations/label-translations";
import { updateLanguages } from "@/server/operations/languages";
import { call } from "@/test/call";
import { actAs, createProject, signUp, type TestUser } from "@/test/helpers";

/** Where a new article's draft goes (docs/plan.md, D5): the place on its update, shown in its review, acted on by Approve. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

beforeEach(async () => {
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});

const team = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const CONTENT = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Pick CSV or JSON, then Export." }] }] };

let number = 0;
/** A new article's draft waiting, its payload with `place` (left out: as the previous release wrote it). */
async function draft(place?: object) {
  const change = await prisma.codeChange.create({
    data: { projectId: project.id, repoId: 1, repo: "acme/app", number: ++number, url: `https://github.com/acme/app/pull/${number}`, title: "Exports", author: "octo", mergedAt: new Date(), state: "READY" },
  });
  return prisma.codeChangeAction.create({
    data: { codeChangeId: change.id, kind: "NEW_ARTICLE", probability: 0.9, payload: { title: "Export your data", content: CONTENT, body: "Pick CSV or JSON, then Export.", ...(place && { place }) } },
  });
}

/** Billing, with Invoices, Refunds and Taxes in it (in that order). */
async function billing() {
  const collection = await call(createCollection, team(), { name: "Billing" });
  const { id } = await prisma.collection.findUniqueOrThrow({ where: { projectId_slug: { projectId: project.id, slug: collection.slug } } });
  for (const title of ["Invoices", "Refunds", "Taxes"]) {
    await call(createArticle, team(), { title, body: `${title}.`, collection: "billing" });
  }
  const article = (title: string) => prisma.article.findFirstOrThrow({ where: { projectId: project.id, title }, select: { id: true, slug: true } });
  return { id, invoices: await article("Invoices"), taxes: await article("Taxes") };
}

const approve = async (id: string, input: { collection?: string | null } = {}) => ((await call(applyCodeChangeAction, team(), { id, ...input })) as { article: string }).article;
/** The titles in collection `id`, in order (null: in no collection). */
const titlesIn = async (collectionId: string | null) =>
  (await prisma.article.findMany({ where: { projectId: project.id, collectionId, deletedAt: null }, orderBy: [{ order: "asc" }, { title: "asc" }], select: { title: true } })).map((a) => a.title);
const placeOf = async (id: string) => (await call(getCodeChangeTarget, team(), { type: "articles", id })).actions[0]!.place;

test("into an existing collection, after the article it follows; the review says where", async () => {
  const { id, invoices } = await billing();
  const action = await draft({ collection: id, after: invoices.id });
  expect(await placeOf(action.id)).toEqual({
    collection: { slug: "billing", name: "Billing", icon: null },
    newCollection: null,
    afterArticle: { slug: invoices.slug, title: "Invoices" },
    first: false,
  });
  await approve(action.id);
  expect(await titlesIn(id)).toEqual(["Invoices", "Export your data", "Refunds", "Taxes"]);
  // One version, in Billing: Undo can take it back.
  await call(undoCodeChangeAction, team(), { id: action.id });
  expect(await titlesIn(id)).toEqual(["Invoices", "Refunds", "Taxes"]);
});

test("approved and published at once (publishDraft); refused by the plan's article limit, it's applied as a draft, saying why", async () => {
  const { id } = await billing();
  const first = await draft({ collection: id, after: null });
  const published = await call(applyCodeChangeAction, team(), { id: first.id, publishDraft: true });
  expect(published).toMatchObject({ status: "applied", published: true });
  // Said as published in Reviewed, with no Undo (it deletes a draft, never a published article).
  expect((await call(listCodeChangeTargets, team(), { view: "decided" })).helpCenter).toEqual([expect.objectContaining({ outcome: expect.objectContaining({ outcome: "published" }) })]);
  expect((await call(getCodeChangeTarget, team(), { type: "articles", id: first.id })).actions[0]).toMatchObject({ publishedNew: true, canUndo: false });
  expect(await prisma.article.findFirstOrThrow({ where: { projectId: project.id, title: "Export your data" }, select: { publishedAt: true } })).toMatchObject({ publishedAt: expect.any(Date) });

  vi.stubEnv("BILLING_CONFIG", billingFile((_, { free }) => { free.limits.articles = 1; }));
  const full = await draft();
  expect(await call(applyCodeChangeAction, team(), { id: full.id, publishDraft: true })).toMatchObject({
    status: "applied",
    published: false,
    notPublished: expect.stringMatching(/^Your plan publishes up to 1 article/),
  });
  // Written, as a draft, and applied.
  expect(await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: full.id }, select: { status: true } })).toEqual({ status: "APPLIED" });
  expect(await prisma.article.count({ where: { projectId: project.id, title: "Export your data", publishedAt: null } })).toBe(1);
  // Publishing failing otherwise (the database, say): still applied, a draft, saying to publish it from the help center.
  vi.unstubAllEnvs();
  // (Publishing's write fails; the draft's own writes don't use it.)
  const transaction = prisma.$transaction.bind(prisma) as (run: (tx: unknown) => Promise<unknown>, options?: object) => Promise<unknown>;
  vi.spyOn(prisma, "$transaction").mockImplementation(((run: unknown, options?: object) =>
    typeof run !== "function"
      ? transaction(run as never, options)
      : transaction(
          (tx) =>
            (run as (tx: unknown) => Promise<unknown>)(
              new Proxy(tx as object, {
                get: (target, key) =>
                  key === "article"
                    ? new Proxy((target as { article: object }).article, {
                        get: (article, method) => (method === "updateMany" ? () => Promise.reject(new Error("connection lost")) : Reflect.get(article, method)),
                      })
                    : Reflect.get(target, key),
              }),
            ),
          options,
        )) as never);
  const failing = await draft();
  expect(await call(applyCodeChangeAction, team(), { id: failing.id, publishDraft: true })).toMatchObject({
    status: "applied",
    published: false,
    notPublished: "Something went wrong publishing it: publish it from the help center.",
  });
});

test("published on approve, then something after it failing: it says Published, with no Undo; the published mark failing doesn't fail it", async () => {
  const { id } = await billing();
  // Publishing commits, then fails (its search indexing, say).
  const transaction = prisma.$transaction.bind(prisma) as (run: (tx: unknown) => Promise<unknown>, options?: object) => Promise<unknown>;
  const spy = vi.spyOn(prisma, "$transaction").mockImplementation((async (run: unknown, options?: object) => {
    if (typeof run !== "function") {
      return transaction(run as never, options);
    }
    let publishing = false;
    const result = await transaction(
      (tx) =>
        (run as (tx: unknown) => Promise<unknown>)(
          new Proxy(tx as object, {
            get: (target, key) =>
              key === "article"
                ? new Proxy((target as { article: object }).article, {
                    get: (article, method) => {
                      publishing ||= method === "updateMany";
                      return Reflect.get(article, method);
                    },
                  })
                : Reflect.get(target, key),
          }),
        ),
      options,
    );
    if (publishing) {
      throw new Error("connection lost");
    }
    return result;
  }) as never);
  const live = await draft({ collection: id, after: null });
  expect(await call(applyCodeChangeAction, team(), { id: live.id, publishDraft: true })).toMatchObject({ status: "applied", published: true });
  expect(await call(getCodeChangeTarget, team(), { type: "articles", id: live.id })).toMatchObject({ actions: [expect.objectContaining({ publishedNew: true, canUndo: false })] });
  spy.mockRestore();

  // Published, but its published mark not saved: still applied, said as published.
  const update = prisma.codeChangeAction.update.bind(prisma.codeChangeAction);
  vi.spyOn(prisma.codeChangeAction, "update").mockImplementation(((args: { data: { payload?: { published?: boolean } } }) =>
    args.data.payload?.published ? Promise.reject(new Error("connection lost")) : update(args as never)) as never);
  const unmarked = await draft();
  expect(await call(applyCodeChangeAction, team(), { id: unmarked.id, publishDraft: true })).toMatchObject({ status: "applied", published: true });
});

test("first in a collection (after: null)", async () => {
  const { id } = await billing();
  await approve((await draft({ collection: id, after: null })).id);
  expect(await titlesIn(id)).toEqual(["Export your data", "Invoices", "Refunds", "Taxes"]);
});

test("into a new collection, hidden from readers until its first article is published; Undo removes it", async () => {
  const action = await draft({ newCollection: "Exports", icon: "download" });
  expect(await placeOf(action.id)).toEqual({ collection: null, newCollection: { name: "Exports", icon: "download" }, afterArticle: null, first: false });
  await approve(action.id);
  const exports = await prisma.collection.findFirstOrThrow({ where: { projectId: project.id, name: "Exports" }, select: { id: true, icon: true } });
  expect(exports.icon).toBe("download");
  expect(await titlesIn(exports.id)).toEqual(["Export your data"]);
  // Only a draft in it: readers don't see it.
  expect(JSON.stringify(await docsContents(project.slug))).not.toContain("Exports");
  await call(undoCodeChangeAction, team(), { id: action.id });
  expect(await prisma.collection.count({ where: { projectId: project.id, name: "Exports" } })).toBe(0);

  // Approved again (another pull request's), and published: there it is.
  const again = await draft({ newCollection: "Exports", icon: "download" });
  await call(publishArticle, team(), { slug: await approve(again.id) });
  expect(JSON.stringify(await docsContents(project.slug))).toContain("Exports");
});

test("a new collection someone made meanwhile under that name is used; Undo leaves a collection with something else in it", async () => {
  const first = await draft({ newCollection: "Exports", icon: null });
  const second = await draft({ newCollection: "exports", icon: null });
  await approve(first.id);
  await approve(second.id);
  expect(await prisma.collection.count({ where: { projectId: project.id, name: { equals: "exports", mode: "insensitive" } } })).toBe(1);
  // The second one's draft is still in it: the collection stays.
  await call(undoCodeChangeAction, team(), { id: first.id });
  expect(await prisma.collection.count({ where: { projectId: project.id, name: "Exports" } })).toBe(1);
});

test("two approvals at once of drafts proposing the same new collection make one", async () => {
  const drafts = await Promise.all([1, 2, 3].map(() => draft({ newCollection: "Exports", icon: null })));
  await Promise.all(drafts.map((one) => approve(one.id)));
  const exports = await prisma.collection.findMany({ where: { projectId: project.id, name: "Exports" }, select: { _count: { select: { articles: true } } } });
  expect(exports).toEqual([{ _count: { articles: 3 } }]);
});

test("a new collection made since (another draft's approval): the review names it, and Approve puts the draft last in it", async () => {
  const first = await draft({ newCollection: "Exports", icon: "download" });
  const second = await draft({ newCollection: "exports", icon: null });
  await approve(first.id);
  expect(await placeOf(second.id)).toEqual({
    collection: { slug: "exports", name: "Exports", icon: "download" },
    newCollection: null,
    afterArticle: null,
    first: false,
  });
});

test("saving the draft failing after its new collection was made: the collection goes too, and the update waits", async () => {
  const action = await draft({ newCollection: "Exports", icon: "download" });
  // The collection's transaction goes through; the draft's (articles.create's) fails.
  const real = prisma.$transaction.bind(prisma);
  vi.spyOn(prisma, "$transaction")
    .mockImplementationOnce(real as never)
    .mockRejectedValueOnce(new Error("lock timeout"));
  await expect(call(applyCodeChangeAction, team(), { id: action.id })).rejects.toThrow("lock timeout");
  vi.restoreAllMocks();
  expect((await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: action.id } })).status).toBe("PENDING");
  expect(await prisma.collection.count({ where: { projectId: project.id } })).toBe(0);
  expect(await prisma.article.count({ where: { projectId: project.id } })).toBe(0);
});

test("a new collection's name a collection can't have (blank, too long) is no place: the review says no collection, and that's where it goes", async () => {
  for (const name of ["   ", "x".repeat(61)]) {
    const action = await draft({ newCollection: name, icon: "download" });
    expect(await placeOf(action.id)).toBeNull();
    const slug = await approve(action.id);
    expect(await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug }, select: { collectionId: true } })).toEqual({ collectionId: null });
  }
  // One with spaces around it reads, and is made, trimmed.
  const spaced = await draft({ newCollection: "  Exports ", icon: null });
  expect((await placeOf(spaced.id))?.newCollection).toEqual({ name: "Exports", icon: null });
  await approve(spaced.id);
  expect(await prisma.collection.count({ where: { projectId: project.id, name: "Exports" } })).toBe(1);
  expect(await prisma.collection.count({ where: { projectId: project.id } })).toBe(1);
});

test("a failure making the new collection leaves nothing (no collection without its icon) and the update waiting", async () => {
  const action = await draft({ newCollection: "Exports", icon: "download" });
  vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("lock timeout"));
  await expect(call(applyCodeChangeAction, team(), { id: action.id })).rejects.toThrow("lock timeout");
  vi.restoreAllMocks();
  expect((await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: action.id } })).status).toBe("PENDING");
  expect(await prisma.collection.count({ where: { projectId: project.id } })).toBe(0);
  expect(await prisma.article.count({ where: { projectId: project.id } })).toBe(0);
  // Approved again: with its icon.
  await approve(action.id);
  expect(await prisma.collection.findFirstOrThrow({ where: { projectId: project.id, name: "Exports" }, select: { icon: true } })).toEqual({ icon: "download" });
});

test("Undo leaves the collection it made while a published article's unpublished changes move it there", async () => {
  const action = await draft({ newCollection: "Exports", icon: null });
  await approve(action.id);
  const { slug } = await call(createArticle, team(), { title: "Old exports", body: "Old." });
  await call(publishArticle, team(), { slug });
  await call(updateArticle, team(), { slug, collection: "exports" });
  expect(await prisma.articleChanges.count({ where: { collection: { name: "Exports" } } })).toBe(1);
  await call(undoCodeChangeAction, team(), { id: action.id });
  expect(await prisma.collection.count({ where: { projectId: project.id, name: "Exports" } })).toBe(1);
});

test("an icon Lucide doesn't have: the review shows none, and the collection is made without it", async () => {
  const action = await draft({ newCollection: "Exports", icon: "no-such-icon" });
  expect((await placeOf(action.id))?.newCollection).toEqual({ name: "Exports", icon: null });
  await approve(action.id);
  expect(await prisma.collection.findFirstOrThrow({ where: { projectId: project.id, name: "Exports" }, select: { icon: true } })).toEqual({ icon: null });
});

test("deleted since: the collection, then no collection; the article it follows, then last; neither fails the approval", async () => {
  const { id, invoices } = await billing();
  const gone = await draft({ collection: id, after: invoices.id });
  const moved = await draft({ collection: id, after: invoices.id });
  await call(deleteArticle, team(), { slug: invoices.slug });
  expect((await placeOf(moved.id))?.afterArticle).toBeNull();
  await approve(moved.id);
  expect(await titlesIn(id)).toEqual(["Refunds", "Taxes", "Export your data"]);

  await call(deleteCollection, team(), { slug: "billing" });
  expect(await placeOf(gone.id)).toBeNull();
  const slug = await approve(gone.id);
  expect(await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug, deletedAt: null }, select: { collectionId: true } })).toEqual({ collectionId: null });
});

test("the team's pick: another collection (last there), or none; one that isn't there is refused, still waiting", async () => {
  const { id, taxes } = await billing();
  await call(createCollection, team(), { name: "Guides" });
  const guides = await prisma.collection.findFirstOrThrow({ where: { projectId: project.id, slug: "guides" }, select: { id: true } });
  await call(createArticle, team(), { title: "Start here", body: "Hello.", collection: "guides" });

  const picked = await draft({ collection: id, after: null });
  await approve(picked.id, { collection: "guides" });
  expect(await titlesIn(guides.id)).toEqual(["Start here", "Export your data"]);

  const none = await draft({ newCollection: "Exports", icon: null });
  await approve(none.id, { collection: null });
  expect(await titlesIn(null)).toEqual(["Export your data"]);
  expect(await prisma.collection.count({ where: { projectId: project.id, name: "Exports" } })).toBe(0);

  const refused = await draft({ collection: id, after: taxes.id });
  await expect(call(applyCodeChangeAction, team(), { id: refused.id, collection: "nowhere" })).rejects.toThrow("There's no collection “nowhere”");
  expect((await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: refused.id } })).status).toBe("PENDING");
});

test("a draft from before places (no place): in no collection, as before", async () => {
  await billing();
  const action = await draft();
  expect(await placeOf(action.id)).toBeNull();
  const slug = await approve(action.id);
  expect(await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug }, select: { collectionId: true } })).toEqual({ collectionId: null });
});

test("a failure finding its place leaves it waiting, nothing saved", async () => {
  const { id } = await billing();
  const action = await draft({ collection: id, after: null });
  vi.spyOn(prisma.collection, "findFirst").mockRejectedValueOnce(new Error("database blip"));
  await expect(call(applyCodeChangeAction, team(), { id: action.id })).rejects.toThrow("database blip");
  expect((await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: action.id } })).status).toBe("PENDING");
  expect(await prisma.article.count({ where: { projectId: project.id, title: "Export your data" } })).toBe(0);
});

/** Runs `meanwhile` just before the `nth` prisma.$transaction (1: the next), as a teammate's change between two steps. */
function before(nth: number, meanwhile: () => Promise<unknown>) {
  const real = prisma.$transaction.bind(prisma);
  let calls = 0;
  vi.spyOn(prisma, "$transaction").mockImplementation((async (...args: Parameters<typeof real>) => {
    if (++calls === nth) {
      await meanwhile();
    }
    return real(...args);
  }) as typeof prisma.$transaction);
}

const draftOf = async (id: string) =>
  prisma.article.findFirstOrThrow({ where: { id: (await prisma.codeChangeAction.findUniqueOrThrow({ where: { id } })).articleId! }, select: { collection: { select: { name: true } } } });

test("its collection deleted between finding the place and saving the draft: in no collection, the approval doesn't fail", async () => {
  const { id, invoices } = await billing();
  const action = await draft({ collection: id, after: invoices.id });
  before(1, () => prisma.collection.delete({ where: { id } }));
  await approve(action.id);
  expect(await draftOf(action.id)).toEqual({ collection: null });
});

test("its collection renamed between finding the place and saving the draft: in it still, after the article it follows", async () => {
  const { id, invoices } = await billing();
  const action = await draft({ collection: id, after: invoices.id });
  before(1, () => prisma.collection.update({ where: { id }, data: { name: "Payments", slug: "payments" } }));
  await approve(action.id);
  expect(await titlesIn(id)).toEqual(["Invoices", "Export your data", "Refunds", "Taxes"]);
});

test("the new collection taken out between making it and saving the draft (another draft's failed approval): made again, and Undo removes it", async () => {
  const action = await draft({ newCollection: "Exports", icon: null });
  // The first transaction makes Exports; before the draft's save, it's gone.
  before(2, () => prisma.collection.deleteMany({ where: { projectId: project.id, name: "Exports" } }));
  await approve(action.id);
  vi.restoreAllMocks();
  expect(await draftOf(action.id)).toEqual({ collection: { name: "Exports" } });
  await call(undoCodeChangeAction, team(), { id: action.id });
  expect(await prisma.collection.count({ where: { projectId: project.id } })).toBe(0);
});

test("Undo keeps the collection approving made once the team changed it, and its dialog says so", async () => {
  const kept = await draft({ newCollection: "Exports", icon: null });
  await approve(kept.id);
  const undoes = async (id: string) => (await call(getCodeChangeTarget, team(), { type: "articles", id: (await prisma.codeChangeAction.findUniqueOrThrow({ where: { id } })).articleId! })).actions[0]!;
  expect((await undoes(kept.id)).undoRemovesCollection).toBe("Exports");
  await call(updateCollection, team(), { slug: "exports", description: "Getting your data out." });
  expect((await undoes(kept.id)).undoRemovesCollection).toBeUndefined();
  await call(undoCodeChangeAction, team(), { id: kept.id });
  expect(await prisma.collection.findFirstOrThrow({ where: { projectId: project.id, name: "Exports" }, select: { description: true } })).toEqual({ description: "Getting your data out." });
});

test("Undo keeps the collection approving made once the team wrote its name in another language", async () => {
  await call(updateLanguages, team(), { languages: [{ code: "de", newPages: "manual" }] });
  const action = await draft({ newCollection: "Exports", icon: null });
  await approve(action.id);
  await call(updateCollectionTranslation, team(), { slug: "exports", language: "de", keepUpToDate: false, name: "Exporte" });
  await call(undoCodeChangeAction, team(), { id: action.id });
  expect(await prisma.collection.findFirstOrThrow({ where: { projectId: project.id, name: "Exports" }, select: { translations: true } })).toMatchObject({ translations: { de: { name: "Exporte" } } });
});

test("Undo keeps the collection approving made once a tab shows it as its landing page", async () => {
  // A tab first, so the collection approving makes lands in it.
  await call(createTab, team(), { name: "Guides" });
  const action = await draft({ newCollection: "Landing", icon: null });
  await approve(action.id);
  const collection = await prisma.collection.findFirstOrThrow({ where: { projectId: project.id, name: "Landing" }, select: { id: true, slug: true, tab: { select: { slug: true } } } });
  await call(updateTab, team(), { slug: collection.tab!.slug, landing: "page", landingPage: collection.slug });
  await call(undoCodeChangeAction, team(), { id: action.id });
  expect(await prisma.collection.count({ where: { id: collection.id } })).toBe(1);
});
