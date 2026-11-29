import { type Doc, editedSections, toPlainText } from "@tuti/content";
import { docOf, hasTeammateEdit, landEdit, lockProject } from "@tuti/jobs";
import { prisma } from "@tuti/db";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ARTICLE_REVISIONS_KEPT, createArticle, createCollection, deleteArticle, publishArticle, restoreArticle, restoreTakesOut, updateArticle } from "@/server/operations/docs";
import { applyCodeChangeAction } from "@/server/operations/code-changes";
import { call } from "@/server/operations/run";
import { actAs, callerNow, createProject, landArticleEdit, saveFromEditor, sectionsDoc, signUp, type TestUser } from "@/test/helpers";

/**
 * V3's save rules (docs/plan.md): while Autopilot's edits wait in an article's unpublished changes, a save says the
 * version it was made on (applied by section onto the newest, refused on the same section) and Restore says first
 * what it takes out.
 */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});

afterEach(() => vi.restoreAllMocks());

const team = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });

/** A published article in three sections. */
async function sectioned() {
  const created = await call(createArticle, team(), { title: "Change the theme", content: sectionsDoc("Themes change how the app looks.", ["Light", "Pick Light in Settings."], ["Dark", "Dark is coming."]) });
  await call(publishArticle, team(), { slug: created.slug });
  return prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: created.slug }, select: { id: true, slug: true } });
}
/** The text with one section's paragraph (by its heading, "" before the first) replaced. */
const rewrite = (heading: string, text: string) => (doc: Doc): Doc => {
  const blocks = [...(doc.content ?? [])];
  const at = heading === "" ? 0 : blocks.findIndex((block) => block.type === "heading" && toPlainText(block) === heading) + 1;
  blocks[at] = { type: "paragraph", content: [{ type: "text", text }] };
  return { type: "doc", content: blocks };
};
const newest = async (articleId: string) => (await prisma.articleRevision.findFirstOrThrow({ where: { articleId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] })).id;
const changes = async (articleId: string) => (await prisma.articleChanges.findUnique({ where: { articleId }, select: { body: true } }))?.body ?? null;
const statusOf = async (id: string) => (await prisma.codeChangeAction.findUniqueOrThrow({ where: { id } })).status;
const START = sectionsDoc("Themes change how the app looks.", ["Light", "Pick Light in Settings."], ["Dark", "Dark is coming."]);

test("a save made before a pull request's edit: applied by section onto it when they changed other sections, the edit kept", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  const edit = await landArticleEdit(project.id, article.id, 61, rewrite("Light", "Pick Light or Dark in Settings."));
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("Dark", "Dark is here, in Settings.")(START), revision: opened });
  expect(await changes(article.id)).toBe("Themes change how the app looks.\nLight\nPick Light or Dark in Settings.\nDark\nDark is here, in Settings.");
  expect(await statusOf(edit.id)).toBe("PENDING");
});

test("a save made before a pull request's edit to the same section is refused (409), saying so; nothing is saved", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 62, rewrite("Light", "Pick Light or Dark in Settings."));
  await expect(call(updateArticle, team(), { slug: article.slug, content: rewrite("Light", "Pick Light, always.")(START), revision: opened })).rejects.toMatchObject({
    status: 409,
    code: "autopilot_changed",
  });
  expect(await changes(article.id)).toBe("Themes change how the app looks.\nLight\nPick Light or Dark in Settings.\nDark\nDark is coming.");
});

test("an API save with no revision is refused while an edit waits; with the newest, or with none waiting, it saves", async () => {
  const article = await sectioned();
  // Nothing waits: as before, no revision needed.
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("", "Themes change everything.")(START) });
  await landArticleEdit(project.id, article.id, 63, rewrite("Light", "Pick Light or Dark in Settings."));
  await expect(call(updateArticle, team(), { slug: article.slug, body: "Start again." })).rejects.toMatchObject({ status: 409, code: "revision_required" });
  // Not the text: the title alone changes nothing of the edit's.
  await call(updateArticle, team(), { slug: article.slug, title: "Themes" });
  const saved = await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id }, select: { content: true, body: true } });
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("Dark", "Dark is here.")(saved.content as Doc), revision: await newest(article.id) });
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light or Dark in Settings.\nDark\nDark is here.");
});

test("a save made before a teammate's save is refused as before, Autopilot's edit or not", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("", "Themes change everything.")(START), revision: opened });
  const refused = { status: 409, code: "changed", message: "The article was saved again since. Reload it to see the changes." };
  await expect(call(updateArticle, team(), { slug: article.slug, content: rewrite("Dark", "Dark is here.")(START), revision: opened })).rejects.toMatchObject(refused);
  await landArticleEdit(project.id, article.id, 64, rewrite("Light", "Pick Light or Dark in Settings."));
  await expect(call(updateArticle, team(), { slug: article.slug, content: rewrite("Dark", "Dark is here.")(START), revision: opened })).rejects.toMatchObject(refused);
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light or Dark in Settings.\nDark\nDark is coming.");
});

test("Restore while edits wait says first which it takes out (409), and with dismissEdits dismisses those, keeping the rest", async () => {
  const article = await sectioned();
  // The version to restore: the opening rewritten (it has neither edit's sections changed).
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("", "Themes change everything.")(START), revision: await newest(article.id) });
  const restoreTo = await newest(article.id);
  const light = await landArticleEdit(project.id, article.id, 65, rewrite("Light", "Pick Light or Dark in Settings."));
  // Restoring the version before both edits takes them out.
  await expect(call(restoreArticle, team(), { slug: article.slug, revision: restoreTo })).rejects.toMatchObject({
    status: 409,
    code: "edits_waiting",
    message: `Restoring this version takes out PR #65's edit, which waits in the unpublished changes: it's dismissed if you restore it (dismissEdits: ${light.id})`,
  });
  expect(await statusOf(light.id)).toBe("PENDING");
  // A version that has an edit's sections as the edit wrote them keeps it.
  const dark = await landArticleEdit(project.id, article.id, 66, rewrite("Dark", "Dark is here."));
  const withBoth = await newest(article.id);
  await call(updateArticle, team(), { slug: article.slug, title: "Themes" });
  await call(restoreArticle, team(), { slug: article.slug, revision: withBoth });
  expect([await statusOf(light.id), await statusOf(dark.id)]).toEqual(["PENDING", "PENDING"]);
  // Confirming only the one named before: the other, landed since, is named again, and nothing is restored.
  await expect(call(restoreArticle, team(), { slug: article.slug, revision: restoreTo, dismissEdits: [light.id] })).rejects.toMatchObject({
    code: "edits_waiting",
    message: expect.stringContaining("Restoring this version takes out the edits of PR #65, PR #66, which wait in the unpublished changes: they're dismissed if you restore it") as string,
  });
  expect([await statusOf(light.id), await statusOf(dark.id)]).toEqual(["PENDING", "PENDING"]);
  await call(restoreArticle, team(), { slug: article.slug, revision: restoreTo, dismissEdits: [light.id, dark.id] });
  expect([await statusOf(light.id), await statusOf(dark.id)]).toEqual(["DISMISSED", "DISMISSED"]);
  expect((await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: light.id } })).dismissReason).toBe("Taken out by restoring an earlier version");
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light in Settings.\nDark\nDark is coming.");
});

test("after a refusal, a save that saw the newest version keeps Autopilot's edits elsewhere: the teammate's text wins only where both changed", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  // One pull request's edit changes Light and Dark; another's only the opening.
  const both = await landArticleEdit(project.id, article.id, 67, (doc) => rewrite("Dark", "Dark is here.")(rewrite("Light", "Pick Light or Dark in Settings.")(doc)));
  const opening = await landArticleEdit(project.id, article.id, 68, rewrite("", "Themes change everything."));
  const mine = rewrite("Light", "Pick Light, always.")(START);
  await expect(call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened })).rejects.toMatchObject({ code: "autopilot_changed" });
  // Shown the newest, they save again (on the version they opened, having seen that one).
  await call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened, seen: await newest(article.id) });
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light, always.\nDark\nDark is here.");
  // (PR #67's Dark is still in the changes: it keeps waiting, under the teammate's Light.)
  expect([await statusOf(both.id), await statusOf(opening.id)]).toEqual(["PENDING", "PENDING"]);
});

test("a save that saw an older newest version is checked again: another edit landed since is merged by section or refused", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 69, rewrite("Light", "Pick Light or Dark in Settings."));
  const seen = await newest(article.id);
  await landArticleEdit(project.id, article.id, 70, rewrite("Light", "Pick Light, Dark or System in Settings."));
  await expect(call(updateArticle, team(), { slug: article.slug, content: rewrite("Light", "Pick Light, always.")(START), revision: opened, seen })).rejects.toMatchObject({
    code: "autopilot_changed",
  });
});

test("the teammate's own change of collection (no new text) since the editor opened doesn't make its text save a 409", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 71, rewrite("Light", "Pick Light or Dark in Settings."));
  const collection = await call(createCollection, team(), { name: "Appearance" });
  await call(updateArticle, team(), { slug: article.slug, collection: collection.slug });
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("Dark", "Dark is here.")(START), revision: opened });
  expect(await changes(article.id)).toBe("Themes change how the app looks.\nLight\nPick Light or Dark in Settings.\nDark\nDark is here.");
});

test("after a refusal, a save that saw the newest version and moves sections around goes in whole, never refused again", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 72, rewrite("Light", "Pick Light or Dark in Settings."));
  // Dark before Light, and Light rewritten.
  const moved = sectionsDoc("Themes change how the app looks.", ["Dark", "Dark is coming."], ["Light", "Pick Light, always."]);
  await expect(call(updateArticle, team(), { slug: article.slug, content: moved, revision: opened })).rejects.toMatchObject({ code: "autopilot_changed" });
  await call(updateArticle, team(), { slug: article.slug, content: moved, revision: opened, seen: await newest(article.id) });
  expect(await changes(article.id)).toBe("Themes change how the app looks.\nDark\nDark is coming.\nLight\nPick Light, always.");
});

test("a save says the version it left newest, and whether it merged the text onto Autopilot's edits (so an editor still typing stays on its own version)", async () => {
  const article = await sectioned();
  const plain = await call(updateArticle, team(), { slug: article.slug, content: rewrite("", "Themes change everything.")(START), revision: await newest(article.id) });
  expect(plain).toMatchObject({ revision: await newest(article.id), merged: false });
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 73, rewrite("Light", "Pick Light or Dark in Settings."));
  const merged = await call(updateArticle, team(), { slug: article.slug, content: rewrite("Dark", "Dark is here.")(rewrite("", "Themes change everything.")(START)), revision: opened });
  expect(merged).toMatchObject({ revision: await newest(article.id), merged: true });
});

test("the newest version shown after a refused save pairs its text with a revision no newer than it: a save landing as it's read can't be written over unseen", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 74, rewrite("Light", "Pick Light or Dark in Settings."));
  // As the editor's refusal reads the newest version, another edit lands.
  const find = prisma.articleRevision.findFirst.bind(prisma.articleRevision) as (...args: unknown[]) => Promise<unknown>;
  let landed = false;
  vi.spyOn(prisma.articleRevision, "findFirst").mockImplementation((async (...args: unknown[]) => {
    const query = args[0] as { where?: { articleId?: string } };
    if (!landed && query.where?.articleId === article.id) {
      landed = true;
      await landArticleEdit(project.id, article.id, 75, rewrite("Dark", "Dark is here."));
    }
    return find(...args);
  }) as never);
  const form = new FormData();
  form.set("title", "Change the theme");
  form.set("content", JSON.stringify(rewrite("Light", "Pick Light, always.")(START)));
  form.set("revision", opened);
  const result = await saveFromEditor(project.slug, article.slug, form);
  vi.restoreAllMocks();
  expect(landed).toBe(true);
  expect(result.newest).toBeDefined();
  // Shown with the newest revision, it shows the newest text (the edit that landed included); else an older revision.
  if (result.newest!.revision === (await newest(article.id))) {
    expect(JSON.stringify(result.newest!.content)).toContain("Dark is here.");
  }
});

test("Restore's confirmation names the edits it takes out on a deleted article too (as the restore finds it), never none", async () => {
  const article = await sectioned();
  const before = await newest(article.id);
  const edit = await landArticleEdit(project.id, article.id, 76, rewrite("Light", "Pick Light or Dark in Settings."));
  await call(deleteArticle, team(), { slug: article.slug });
  // What Restore asks to confirm, by name (useArticleSaves reads it after articles.restore's edits_waiting).
  expect(await (await callerNow()).articles.restoreTakesOut({ project: project.slug, slug: article.slug, revision: before })).toEqual({
    message: "Restoring this version takes out PR #76's edit, which waits in the unpublished changes: it's dismissed if you restore it",
    edits: [edit.id],
  });
});

test("an edit a later one rewrote on the same section isn't taken out by text that leaves that section as it is now (Restore, and a save that saw the newest)", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  // PR #77 changes Light; PR #78, written on it, changes Light again.
  const first = await landArticleEdit(project.id, article.id, 77, rewrite("Light", "Pick Light or Dark in Settings."));
  const second = await landArticleEdit(project.id, article.id, 78, rewrite("Light", "Pick Light, Dark or System in Settings."));
  const layered = await newest(article.id);
  await call(updateArticle, team(), { slug: article.slug, title: "Themes" });
  // Restoring the text as it is now takes nothing out.
  await call(restoreArticle, team(), { slug: article.slug, revision: layered });
  expect([await statusOf(first.id), await statusOf(second.id)]).toEqual(["PENDING", "PENDING"]);
  // A save that saw the newest and changed only the opening dismisses neither.
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("", "Themes change everything.")(START), revision: opened, seen: await newest(article.id) });
  expect([await statusOf(first.id), await statusOf(second.id)]).toEqual(["PENDING", "PENDING"]);
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light, Dark or System in Settings.\nDark\nDark is coming.");
});

test("an article saved before revisions existed: the editor's save (no version) is refused while an edit waits, then saved once it saw the newest", async () => {
  const created = await prisma.article.create({
    data: { projectId: project.id, slug: "old-theme", title: "Change the theme", body: toPlainText(START), content: START, publishedAt: new Date() },
    select: { id: true, slug: true },
  });
  const edit = await landArticleEdit(project.id, created.id, 79, rewrite("Light", "Pick Light or Dark in Settings."));
  const form = new FormData();
  form.set("title", "Change the theme");
  form.set("content", JSON.stringify(rewrite("Light", "Pick Light, always.")(START)));
  // (The editor opened with no version: its revision field is empty.)
  form.set("revision", "");
  const refused = await saveFromEditor(project.slug, created.slug, form);
  expect(refused.error).toBe("Autopilot changed the article since you opened it. Your text is kept: compare it with the newest version, then save again.");
  expect(refused.newest?.revision).toBe(await newest(created.id));
  form.set("seen", refused.newest!.revision!);
  expect((await saveFromEditor(project.slug, created.slug, form)).error).toBeUndefined();
  expect(await changes(created.id)).toBe("Themes change how the app looks.\nLight\nPick Light, always.\nDark\nDark is coming.");
  expect((await prisma.codeChangeAction.findUniqueOrThrow({ where: { id: edit.id } })).dismissReason).toBe("Replaced in the editor");
});

test("a save made on the newest version is a teammate's edit on top: a one-word fix in an edit's section keeps it waiting, to approve together", async () => {
  const article = await sectioned();
  const light = await landArticleEdit(project.id, article.id, 80, rewrite("Light", "Pick Light or Dark in Settings."));
  const saved = async () => docOf(await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id } }));
  // The teammate opened the editor on the newest (the edit in front of them) and fixes one word in its section.
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("Light", "Pick Light or Dark in Preferences.")(await saved()), revision: await newest(article.id) });
  expect(await statusOf(light.id)).toBe("PENDING");
  expect(await hasTeammateEdit(article.id)).toBe(true);
  expect(await changes(article.id)).toBe("Themes change how the app looks.\nLight\nPick Light or Dark in Preferences.\nDark\nDark is coming.");
});

test("after a save that merged, its own revision isn't taken for someone else's: an edit landing after it is layered on the next save", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 82, rewrite("Light", "Pick Light or Dark in Settings."));
  // The teammate's save (Dark), made on the version they opened: merged onto the edit.
  const mine = rewrite("Dark", "Dark is here.")(START);
  const first = await call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened });
  expect(first.merged).toBe(true);
  // Another edit lands (the opening) while they keep typing (a new section).
  await landArticleEdit(project.id, article.id, 83, rewrite("", "Themes change everything."));
  const more: Doc = { type: "doc", content: [...(mine.content ?? []), ...(sectionsDoc(["System", "Follows the device."]).content ?? [])] };
  // (As the editor sends it: the sections changed since the text it last sent.)
  const second = await call(updateArticle, team(), { slug: article.slug, content: more, revision: opened, own: first.revision!, edited: editedSections(mine, more) });
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light or Dark in Settings.\nDark\nDark is here.\nSystem\nFollows the device.");
  // Changing a section an edit landing since changed is refused as Autopilot's change, never "someone saved".
  await landArticleEdit(project.id, article.id, 84, rewrite("Light", "Pick Light, Dark or System in Settings."));
  await expect(
    call(updateArticle, team(), {
      slug: article.slug,
      content: rewrite("Light", "Pick Light, always.")(more),
      revision: opened,
      own: second.revision!,
      edited: editedSections(more, rewrite("Light", "Pick Light, always.")(more)),
    }),
  ).rejects.toMatchObject({ code: "autopilot_changed" });
});

test("the article's page reads the editor's version before its text: an edit landing between leaves the text newer than the version, never older", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  // As the page reads the newest version, an edit lands.
  const find = prisma.articleRevision.findFirst.bind(prisma.articleRevision) as (...args: unknown[]) => Promise<unknown>;
  let landed = false;
  vi.spyOn(prisma.articleRevision, "findFirst").mockImplementation((async (...args: unknown[]) => {
    const read = await find(...args);
    if (!landed && JSON.stringify(args[0]).includes(article.slug)) {
      landed = true;
      await landArticleEdit(project.id, article.id, 77, rewrite("Light", "Pick Light or Dark in Settings."));
    }
    return read;
  }) as never);
  const { article: page } = await (await callerNow()).docs.article({ project: project.slug, slug: article.slug });
  vi.restoreAllMocks();
  expect(landed).toBe(true);
  // The version from before the edit, with the text after it: a save made on it is checked against the edit.
  expect(page!.newest!.id).toBe(opened);
  expect(JSON.stringify(page!.edited.content)).toContain("Pick Light or Dark in Settings.");
});

test("after a save that merged, going on typing in one's own section isn't a conflict when another edit lands elsewhere", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  // PR #85 changes Dark; the teammate saves Light (merged onto it) and keeps typing in Light.
  await landArticleEdit(project.id, article.id, 85, rewrite("Dark", "Dark is here."));
  const first = await call(updateArticle, team(), { slug: article.slug, content: rewrite("Light", "Pick Light.")(START), revision: opened });
  expect(first.merged).toBe(true);
  // PR #86 changes the opening.
  await landArticleEdit(project.id, article.id, 86, rewrite("", "Themes change everything."));
  const second = await call(updateArticle, team(), {
    slug: article.slug,
    content: rewrite("Light", "Pick Light, the default.")(START),
    revision: opened,
    own: first.revision!,
    edited: editedSections(rewrite("Light", "Pick Light.")(START), rewrite("Light", "Pick Light, the default.")(START)),
  });
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light, the default.\nDark\nDark is here.");
  // Changing PR #85's section, merged in by their save, is still refused as Autopilot's.
  await expect(
    call(updateArticle, team(), {
      slug: article.slug,
      content: rewrite("Dark", "Dark, soon.")(rewrite("Light", "Pick Light, the default.")(START)),
      revision: opened,
      own: second.revision!,
      edited: editedSections(rewrite("Light", "Pick Light, the default.")(START), rewrite("Dark", "Dark, soon.")(rewrite("Light", "Pick Light, the default.")(START))),
    }),
  ).rejects.toMatchObject({ code: "autopilot_changed" });
});

test("a save that overwrites one of an edit's two sections keeps it waiting (its other section is still in the changes): replaced only when all are", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  const both = await landArticleEdit(project.id, article.id, 88, (doc) => rewrite("Dark", "Dark is here.")(rewrite("Light", "Pick Light or Dark in Settings.")(doc)));
  const mine = rewrite("Light", "Pick Light, always.")(START);
  await expect(call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened })).rejects.toMatchObject({ code: "autopilot_changed" });
  await call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened, seen: await newest(article.id) });
  expect(await statusOf(both.id)).toBe("PENDING");
  expect(await changes(article.id)).toBe("Themes change how the app looks.\nLight\nPick Light, always.\nDark\nDark is here.");
  // Both its sections replaced: dismissed.
  const opened2 = await newest(article.id);
  const again = await landArticleEdit(project.id, article.id, 89, rewrite("", "Themes change everything."));
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("", "Themes, in short.")(docOf(await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id } }))), revision: opened2, seen: await newest(article.id) });
  expect(await statusOf(again.id)).toBe("DISMISSED");
});

test("an editor whose version was pruned isn't stuck: refused once, then its save that saw the newest goes in", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  // More than are kept saved since (titles only), and nothing tagged keeps the editor's version.
  for (let n = 1; n <= ARTICLE_REVISIONS_KEPT + 1; n++) {
    await call(updateArticle, team(), { slug: article.slug, title: `Change the theme ${n}` });
  }
  expect(await prisma.articleRevision.count({ where: { id: opened } })).toBe(0);
  const mine = rewrite("Dark", "Dark is here.")(START);
  await expect(call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened })).rejects.toMatchObject({ code: "changed" });
  await call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened, seen: await newest(article.id) });
  expect(await changes(article.id)).toBe("Themes change how the app looks.\nLight\nPick Light in Settings.\nDark\nDark is here.");
});

test("Restore of a version that reverts one of an edit's two sections says so first and dismisses it (an editor save would leave it waiting)", async () => {
  const article = await sectioned();
  const both = await landArticleEdit(project.id, article.id, 90, (doc) => rewrite("Dark", "Dark is here.")(rewrite("Light", "Pick Light or Dark in Settings.")(doc)));
  const saved = async () => docOf(await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id } }));
  // A teammate's save puts Light back: a teammate's edit on top, the edit still waiting.
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("Light", "Pick Light in Settings.")(await saved()), revision: await newest(article.id) });
  const lightBack = await newest(article.id);
  expect(await statusOf(both.id)).toBe("PENDING");
  // Then Light as the edit wrote it again; restoring the version with Light put back reverts one of its sections.
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("Light", "Pick Light or Dark in Settings.")(await saved()), revision: await newest(article.id) });
  await expect(call(restoreArticle, team(), { slug: article.slug, revision: lightBack })).rejects.toMatchObject({ code: "edits_waiting" });
  await call(restoreArticle, team(), { slug: article.slug, revision: lightBack, dismissEdits: [both.id] });
  expect(await statusOf(both.id)).toBe("DISMISSED");
});

test("after a save that merged and renamed, renaming again once another edit landed is the saver's own, not someone else's", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 91, rewrite("Dark", "Dark is here."));
  const first = await call(updateArticle, team(), { slug: article.slug, title: "Paying", content: rewrite("Light", "Pick Light.")(START), revision: opened });
  expect(first.merged).toBe(true);
  await landArticleEdit(project.id, article.id, 92, rewrite("", "Themes change everything."));
  await call(updateArticle, team(), { slug: article.slug, title: "Paying by card", content: rewrite("Light", "Pick Light.")(START), revision: opened, own: first.revision!, edited: [] });
  expect((await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id }, select: { title: true } })).title).toBe("Paying by card");
});

test("after a save that saw an edit and wrote its own text over one of its sections, going on typing there isn't blamed on Autopilot", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  // PR #93 changes Light and Dark; the teammate's Light is refused, then saved having seen it (Dark kept: merged).
  await landArticleEdit(project.id, article.id, 93, (doc) => rewrite("Dark", "Dark is here.")(rewrite("Light", "Pick Light or Dark in Settings.")(doc)));
  const mine = rewrite("Light", "Pick Light, always.")(START);
  await expect(call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened })).rejects.toMatchObject({ code: "autopilot_changed" });
  const first = await call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened, seen: await newest(article.id) });
  expect(first.merged).toBe(true);
  // PR #94 lands in the opening; the teammate goes on in Light (their own now).
  await landArticleEdit(project.id, article.id, 94, rewrite("", "Themes change everything."));
  await call(updateArticle, team(), {
    slug: article.slug,
    content: rewrite("Light", "Pick Light, always, by default.")(START),
    revision: opened,
    own: first.revision!,
    edited: editedSections(mine, rewrite("Light", "Pick Light, always, by default.")(START)),
  });
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light, always, by default.\nDark\nDark is here.");
});

test("restoring an edit's own version over a teammate's tweak to it keeps the edit waiting (nothing of it is taken out)", async () => {
  const article = await sectioned();
  const edit = await landArticleEdit(project.id, article.id, 97, rewrite("Light", "Pick Light or Dark in Settings."));
  const editsOwn = await newest(article.id);
  // A teammate tweaks the edit's section (an edit on top), then restores the edit's own version.
  const saved = docOf(await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id } }));
  await call(updateArticle, team(), { slug: article.slug, content: rewrite("Light", "Pick Light or Dark in Preferences.")(saved), revision: editsOwn });
  await call(restoreArticle, team(), { slug: article.slug, revision: editsOwn });
  expect(await statusOf(edit.id)).toBe("PENDING");
  expect(await changes(article.id)).toBe("Themes change how the app looks.\nLight\nPick Light or Dark in Settings.\nDark\nDark is coming.");
});

test("a title is saved only if sent: the editor leaving it alone keeps a teammate's rename since; one it sends is applied, a change back to how it opened too", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 98, rewrite("Dark", "Dark is here."));
  await call(updateArticle, team(), { slug: article.slug, title: "Paying by card" });
  // The editor's save, its title untouched (not sent): the rename stays, the text goes in by section.
  const form = new FormData();
  form.set("content", JSON.stringify(rewrite("Light", "Pick Light.")(START)));
  form.set("revision", opened);
  const first = await saveFromEditor(project.slug, article.slug, form);
  expect(first.error).toBeUndefined();
  const title = async () => (await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id }, select: { title: true } })).title;
  expect(await title()).toBe("Paying by card");
  // Renamed by its user, then changed back to how it opened: both are theirs, and applied.
  const own = first.saved!.revision!;
  await call(updateArticle, team(), { slug: article.slug, title: "Paying", content: rewrite("Light", "Pick Light.")(START), revision: opened, own, edited: [] });
  expect(await title()).toBe("Paying");
  await call(updateArticle, team(), { slug: article.slug, title: "Change the theme", content: rewrite("Light", "Pick Light.")(START), revision: opened, own: await newest(article.id), edited: [] });
  expect(await title()).toBe("Change the theme");
});

test("publishing goes only through a version the saver saw: a stale save that publishes is refused, title-only or merging; on the newest it publishes", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  const edit = await landArticleEdit(project.id, article.id, 99, rewrite("Dark", "Dark is here."));
  await expect(call(updateArticle, team(), { slug: article.slug, title: "New", revision: opened, publish: true })).rejects.toMatchObject({ code: "changed" });
  await expect(
    call(updateArticle, team(), { slug: article.slug, content: rewrite("Light", "Pick Light.")(START), revision: opened, publish: true }),
  ).rejects.toMatchObject({ code: "changed" });
  // Without any version while it waits: refused too.
  await expect(call(updateArticle, team(), { slug: article.slug, title: "New", publish: true })).rejects.toMatchObject({ code: "revision_required" });
  expect(await statusOf(edit.id)).toBe("PENDING");
  // Made on the newest (the edit in front of it): it publishes, approving the edit with it.
  await call(updateArticle, team(), { slug: article.slug, title: "New", revision: await newest(article.id), publish: true });
  expect(await statusOf(edit.id)).toBe("APPLIED");
});

test("an API save of a title as it was at its version keeps a teammate's rename since; a different one is refused", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await call(updateArticle, team(), { slug: article.slug, title: "Paying by card" });
  await call(updateArticle, team(), { slug: article.slug, title: "Change the theme", content: rewrite("Dark", "Dark is here.")(START), revision: opened });
  expect((await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id }, select: { title: true } })).title).toBe("Paying by card");
  await expect(call(updateArticle, team(), { slug: article.slug, title: "Themes", revision: opened })).rejects.toMatchObject({ code: "changed" });
});

test("the merged save's panel names whose change it kept: Autopilot's edit, or someone's save", async () => {
  const article = await sectioned();
  const form = (content: Doc, revision: string, extra: Record<string, string> = {}) => {
    const data = new FormData();
    data.set("content", JSON.stringify(content));
    data.set("revision", revision);
    for (const [key, value] of Object.entries(extra)) {
      data.set(key, value);
    }
    return data;
  };
  // Autopilot's edit since: its wording.
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 100, rewrite("Dark", "Dark is here."));
  const byAutopilot = await saveFromEditor(project.slug, article.slug, form(rewrite("Light", "Pick Light.")(START), opened));
  expect(byAutopilot.saved).toMatchObject({ merged: true, version: { byAutopilot: true } });
  // A teammate's save since: refused, then saved having seen it, keeping their part: not Autopilot's.
  const teammate = await signUp("Tom Teammate");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: teammate.id, role: "MEMBER" } });
  const reopened = await newest(article.id);
  const now = docOf(await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id } }));
  await call(updateArticle, { actor: { kind: "user" as const, userId: teammate.id }, projectId: project.id }, { slug: article.slug, content: rewrite("", "Themes, in short.")(now), revision: reopened });
  const mine = rewrite("Light", "Pick Light, always.")(now);
  const refused = await saveFromEditor(project.slug, article.slug, form(mine, reopened));
  expect(refused.newest).toBeDefined();
  const kept = await saveFromEditor(project.slug, article.slug, form(mine, reopened, { seen: refused.newest!.revision! }));
  expect(kept.saved).toMatchObject({ merged: true, version: { byAutopilot: false } });
});

test("`own` is only the saver's own: another teammate's revision passed as it is ignored, so their rename isn't overwritten", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  const teammate = await signUp("Tina Teammate");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: teammate.id, role: "MEMBER" } });
  await call(updateArticle, { actor: { kind: "user" as const, userId: teammate.id }, projectId: project.id }, { slug: article.slug, title: "Paying by card" });
  const theirs = await newest(article.id);
  // A stale save that renames, claiming the teammate's revision as its own: refused as a rename both made.
  await expect(call(updateArticle, team(), { slug: article.slug, title: "Themes", revision: opened, own: theirs })).rejects.toMatchObject({ code: "changed" });
  expect((await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id }, select: { title: true } })).title).toBe("Paying by card");
});

test("after the editor's own save, a teammate's rename made since isn't overwritten by its next rename: refused", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 101, rewrite("Dark", "Dark is here."));
  const first = await call(updateArticle, team(), { slug: article.slug, title: "Paying", content: rewrite("Light", "Pick Light.")(START), revision: opened });
  expect(first.merged).toBe(true);
  const teammate = await signUp("Tara Teammate");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: teammate.id, role: "MEMBER" } });
  await call(updateArticle, { actor: { kind: "user" as const, userId: teammate.id }, projectId: project.id }, { slug: article.slug, title: "Paying by card" });
  await expect(
    call(updateArticle, team(), { slug: article.slug, title: "Paying online", content: rewrite("Light", "Pick Light.")(START), revision: opened, own: first.revision! }),
  ).rejects.toMatchObject({ code: "changed" });
  expect((await prisma.articleChanges.findUniqueOrThrow({ where: { articleId: article.id }, select: { title: true } })).title).toBe("Paying by card");
});

test("the merged save's panel doesn't read another article's revision as the editor's starting point", async () => {
  const article = await sectioned();
  const other = await call(createArticle, team(), { title: "Elsewhere", body: "Elsewhere." });
  const otherRevision = (await prisma.articleRevision.findFirstOrThrow({ where: { article: { slug: other.slug, projectId: project.id } } })).id;
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 102, rewrite("Dark", "Dark is here."));
  // A teammate's save before the editor opened, and another article's revision sent as the editor's version: only
  // what came since the article's own version counts (Autopilot's edit, so its wording).
  const form = new FormData();
  form.set("content", JSON.stringify(rewrite("Light", "Pick Light.")(START)));
  form.set("revision", opened);
  const saved = await saveFromEditor(project.slug, article.slug, form);
  expect(saved.saved).toMatchObject({ merged: true, version: { byAutopilot: true } });
  form.set("revision", otherRevision);
  // Not this article's: refused (no such version of it), never read as its start.
  expect((await saveFromEditor(project.slug, article.slug, form)).error).toBeDefined();
});

test("the merged save's panel counts Autopilot's edit saved in the same millisecond as the save (ties by id)", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T12:00:00.000Z"));
  try {
    const article = await sectioned();
    const opened = await newest(article.id);
    await landArticleEdit(project.id, article.id, 103, rewrite("Dark", "Dark is here."));
    const form = new FormData();
    form.set("content", JSON.stringify(rewrite("Light", "Pick Light.")(START)));
    form.set("revision", opened);
    const saved = await saveFromEditor(project.slug, article.slug, form);
    expect(saved.saved).toMatchObject({ merged: true, version: { byAutopilot: true } });
  } finally {
    vi.useRealTimers();
  }
});

test("Restore's confirmation reads the newest text and the edits in it under the project's lock (one landing waits for it)", async () => {
  const article = await sectioned();
  const before = await newest(article.id);
  await landArticleEdit(project.id, article.id, 104, rewrite("Light", "Pick Light or Dark in Settings."));
  let lookup: Promise<unknown> | undefined;
  let done = false;
  await prisma.$transaction(async (tx) => {
    await lockProject(tx, project.id);
    const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    lookup = restoreTakesOut(project.id, article.slug, before).then(() => (done = true));
    // Until Postgres shows a session waiting on this transaction (the lookup), or it's done (it didn't wait); bounded.
    for (const deadline = Date.now() + 10_000; !done && Date.now() < deadline; ) {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
      if (waiting > 0) {
        break;
      }
    }
    expect(done).toBe(false);
  });
  await lookup;
});

test("an `own` save that changes one of the saver's own sections back to how the editor opened keeps that change", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 105, rewrite("Dark", "Dark is here."));
  const first = await call(updateArticle, team(), { slug: article.slug, content: rewrite("Light", "Pick Light.")(START), revision: opened });
  expect(first.merged).toBe(true);
  await landArticleEdit(project.id, article.id, 106, rewrite("", "Themes change everything."));
  // Light back as it opened: theirs, not lost to the version they saved.
  await call(updateArticle, team(), { slug: article.slug, content: START, revision: opened, own: first.revision!, edited: editedSections(rewrite("Light", "Pick Light.")(START), START) });
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light in Settings.\nDark\nDark is here.");
});

test("Restore takes out more than 50 waiting edits when they're all named", async () => {
  const article = await sectioned();
  const before = await newest(article.id);
  const edits = [];
  for (let n = 0; n < 51; n++) {
    edits.push(await landArticleEdit(project.id, article.id, 200 + n, rewrite("", `Themes, take ${n}.`)));
  }
  await call(restoreArticle, team(), { slug: article.slug, revision: before, dismissEdits: edits.map((edit) => edit.id) });
  expect(await prisma.codeChangeAction.count({ where: { id: { in: edits.map((edit) => edit.id) }, status: "DISMISSED" } })).toBe(51);
}, 60_000);

test("the editor's save replaces only the sections its user changed: a teammate's section its save merged in is never written back over", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  const teammate = await signUp("Theo Teammate");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: teammate.id, role: "MEMBER" } });
  // A teammate changes Dark; the editor (opened before) changes Light: merged, the teammate's Dark kept.
  await call(updateArticle, { actor: { kind: "user" as const, userId: teammate.id }, projectId: project.id }, { slug: article.slug, content: rewrite("Dark", "Dark, by Theo.")(START), revision: opened });
  const mine = rewrite("Light", "Pick Light.")(START);
  const first = await call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened, edited: editedSections(START, mine) });
  expect(first.merged).toBe(true);
  // Typing on in Light (its text still has the old Dark): only Light goes in.
  const more = rewrite("Light", "Pick Light, the default.")(START);
  await call(updateArticle, team(), { slug: article.slug, content: more, revision: opened, own: first.revision!, seen: first.revision!, edited: editedSections(mine, more) });
  expect(await changes(article.id)).toBe("Themes change how the app looks.\nLight\nPick Light, the default.\nDark\nDark, by Theo.");
});

test("a section the editor adds mid-document goes after the one before it, and editing it again isn't a conflict", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 107, rewrite("", "Themes change everything."));
  const withContrast = sectionsDoc("Themes change how the app looks.", ["Light", "Pick Light in Settings."], ["Contrast", "High contrast is in Settings."], ["Dark", "Dark is coming."]);
  const first = await call(updateArticle, team(), { slug: article.slug, content: withContrast, revision: opened, edited: editedSections(START, withContrast) });
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light in Settings.\nContrast\nHigh contrast is in Settings.\nDark\nDark is coming.");
  const again = rewrite("Contrast", "High contrast is under Appearance.")(withContrast);
  await call(updateArticle, team(), { slug: article.slug, content: again, revision: opened, own: first.revision!, edited: editedSections(withContrast, again) });
  expect(await changes(article.id)).toBe("Themes change everything.\nLight\nPick Light in Settings.\nContrast\nHigh contrast is under Appearance.\nDark\nDark is coming.");
});


test("the editor's save can't say how a section was: one an edit changed since the version it had is a 409, the edit kept", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  const edit = await landArticleEdit(project.id, article.id, 108, rewrite("Light", "Pick Light or Dark in Settings."));
  const mine = rewrite("Light", "Pick Light.")(START);
  // Only keys: how it was is read from the version it was made on, never taken from the save.
  await expect(call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened, edited: [{ key: "Light\u00000", before: mine.content!.slice(1, 3) }] as never })).rejects.toMatchObject({ status: 400 });
  await expect(call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened, edited: editedSections(START, mine) })).rejects.toMatchObject({ status: 409, code: "autopilot_changed" });
  expect(await statusOf(edit.id)).toBe("PENDING");
  expect(await changes(article.id)).toContain("Pick Light or Dark in Settings.");
});

test("the editor's save that moves sections around goes in whole: when nothing changed since, or having seen the newest (then refused before)", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  const swapped = (doc: Doc): Doc => ({ type: "doc", content: [doc.content![0]!, ...doc.content!.slice(3, 5), ...doc.content!.slice(1, 3)] });
  // A rename since (the text as it was): the new order is kept.
  await call(updateArticle, team(), { slug: article.slug, title: "Themes" });
  const first = await call(updateArticle, team(), { slug: article.slug, content: swapped(START), revision: opened, edited: editedSections(START, swapped(START)) });
  expect(await changes(article.id)).toBe("Themes change how the app looks.\nDark\nDark is coming.\nLight\nPick Light in Settings.");
  // An edit landing since: refused, then kept whole once it saw the newest (the edit it writes over dismissed).
  const edit = await landArticleEdit(project.id, article.id, 109, rewrite("Light", "Pick Light or Dark in Settings."));
  const back = START;
  await expect(call(updateArticle, team(), { slug: article.slug, content: back, revision: first.revision!, edited: editedSections(swapped(START), back) })).rejects.toMatchObject({ status: 409 });
  await call(updateArticle, team(), { slug: article.slug, content: back, revision: first.revision!, seen: await newest(article.id), edited: editedSections(swapped(START), back) });
  expect(await changes(article.id)).toBe(toPlainText(START));
  expect(await statusOf(edit.id)).toBe("DISMISSED");
});

test("after the editor's own save moved sections around, its next save on that order isn't refused", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  const swapped = (doc: Doc): Doc => ({ type: "doc", content: [doc.content![0]!, ...doc.content!.slice(3, 5), ...doc.content!.slice(1, 3)] });
  await call(updateArticle, team(), { slug: article.slug, title: "Themes" });
  const first = await call(updateArticle, team(), { slug: article.slug, content: swapped(START), revision: opened, edited: editedSections(START, swapped(START)) });
  const next = rewrite("Light", "Pick Light.")(swapped(START));
  await call(updateArticle, team(), { slug: article.slug, content: next, revision: opened, own: first.revision!, edited: editedSections(swapped(START), next) });
  expect(await changes(article.id)).toBe(toPlainText(next));
});

test("the editor's refusal says who changed the section that clashes: someone's save, though an edit landed elsewhere", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  const teammate = await signUp("Theo Teammate");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: teammate.id, role: "MEMBER" } });
  await call(updateArticle, { actor: { kind: "user" as const, userId: teammate.id }, projectId: project.id }, { slug: article.slug, content: rewrite("Light", "Light, by Theo.")(START), revision: opened });
  await landArticleEdit(project.id, article.id, 110, rewrite("Dark", "Dark is here."));
  const mine = rewrite("Light", "Pick Light.")(START);
  await expect(call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened, edited: editedSections(START, mine) })).rejects.toMatchObject({ status: 409, code: "changed" });
  // Autopilot's section: Autopilot's.
  const dark = rewrite("Dark", "Dark, soon.")(START);
  await expect(call(updateArticle, team(), { slug: article.slug, content: dark, revision: opened, edited: editedSections(START, dark) })).rejects.toMatchObject({ status: 409, code: "autopilot_changed" });
});

test("an API save by nobody (its key's creator gone) in the section that clashes is someone's save, not Autopilot's", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 111, rewrite("Dark", "Dark is here."));
  const key = { actor: { kind: "apiKey" as const, keyId: "key", projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id };
  const saved = await call(updateArticle, key, { slug: article.slug, content: rewrite("Light", "Light, by the API.")(START), revision: await newest(article.id) });
  // The key's creator deleted since: the save is nobody's.
  await prisma.articleRevision.update({ where: { id: saved.revision! }, data: { authorId: null } });
  const mine = rewrite("Light", "Pick Light.")(START);
  await expect(call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened, edited: editedSections(START, mine) })).rejects.toMatchObject({ status: 409, code: "changed" });
});

test("after a refusal, a section copied from the newest is as the editor has it: its next save there isn't refused, the edit kept waiting", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 112, rewrite("", "Themes change everything."));
  const dark = await landArticleEdit(project.id, article.id, 113, rewrite("Dark", "Dark is here."));
  const mine = rewrite("Dark", "Dark, soon.")(START);
  await expect(call(updateArticle, team(), { slug: article.slug, content: mine, revision: opened, edited: editedSections(START, mine) })).rejects.toMatchObject({ status: 409 });
  // Shown the newest, the teammate copies its Dark into their text, changes Light and saves: merged (the opening is
  // Autopilot's).
  const copied = rewrite("Light", "Pick Light.")(rewrite("Dark", "Dark is here.")(START));
  const first = await call(updateArticle, team(), { slug: article.slug, content: copied, revision: opened, seen: await newest(article.id), edited: editedSections(START, copied) });
  expect(first.merged).toBe(true);
  // Another edit lands elsewhere; going on in Dark (their text has it as copied) isn't a conflict.
  await landArticleEdit(project.id, article.id, 114, rewrite("", "Themes change it all."));
  const more = rewrite("Dark", "Dark is here, in Settings.")(copied);
  await call(updateArticle, team(), { slug: article.slug, content: more, revision: opened, own: first.revision!, seen: first.revision!, edited: editedSections(copied, more) });
  expect(await changes(article.id)).toBe("Themes change it all.\nLight\nPick Light.\nDark\nDark is here, in Settings.");
  expect(await statusOf(dark.id)).toBe("PENDING");
});

test("a save that leaves the article as it is makes no new version: a review of the newest still approves", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 115, rewrite("", "Themes change everything."));
  const dark = await landArticleEdit(project.id, article.id, 116, rewrite("Dark", "Dark is here."));
  const reviewed = await newest(article.id);
  const versions = await prisma.articleRevision.count({ where: { articleId: article.id } });
  // The editor (opened before both) writes Dark as the edit has it: merged, the text is the newest's as it was.
  const same = rewrite("Dark", "Dark is here.")(START);
  const saved = await call(updateArticle, team(), { slug: article.slug, content: same, revision: opened, edited: editedSections(START, same) });
  expect(saved).toMatchObject({ merged: true, newVersion: false, revision: reviewed });
  expect(await prisma.articleRevision.count({ where: { articleId: article.id } })).toBe(versions);
  expect(await call(applyCodeChangeAction, team(), { id: dark.id, revision: reviewed })).toMatchObject({ status: "applied", published: true });
});

test("an editor that sent the newest as it is (no new version) goes on from the newest: editing a section there after isn't refused", async () => {
  const article = await sectioned();
  const opened = await newest(article.id);
  await landArticleEdit(project.id, article.id, 117, rewrite("", "Themes change everything."));
  await landArticleEdit(project.id, article.id, 118, rewrite("Dark", "Dark is here."));
  // The teammate copies the newest whole into their text and saves: nothing changes.
  const copied = rewrite("", "Themes change everything.")(rewrite("Dark", "Dark is here.")(START));
  const saved = await call(updateArticle, team(), { slug: article.slug, content: copied, revision: opened, edited: editedSections(START, copied) });
  expect(saved).toMatchObject({ merged: false, newVersion: false, revision: await newest(article.id) });
  // As the editor then has it: made on that version, having the text it sent. (Its taking that up is the editor's,
  // unit-tested in staysAsItWas; this shows the server's side: the save it then makes goes in.)
  const more = rewrite("Dark", "Dark is here, in Settings.")(copied);
  await call(updateArticle, team(), { slug: article.slug, content: more, revision: saved.revision!, edited: editedSections(copied, more) });
  expect(await changes(article.id)).toBe(toPlainText(more));
});

test("an edit written on an older text that another edit already made (two pull requests, one change) lands nothing", async () => {
  const article = await sectioned();
  const before = await prisma.article.findUniqueOrThrow({ where: { id: article.id }, select: { body: true, content: true, changes: { select: { body: true, content: true } } } });
  const writtenOn = docOf(before.changes ?? before);
  const change = rewrite("Light", "[Screenshot: the Light theme]");
  const first = await landArticleEdit(project.id, article.id, 63, change);
  const second = await prisma.codeChangeAction.create({ data: { codeChangeId: first.codeChangeId, kind: "ARTICLE_EDIT", articleId: article.id, probability: 0.9, reason: "PR 64's edit" } });
  const outcome = await prisma.$transaction(async (tx) => {
    await lockProject(tx, project.id);
    return landEdit(tx, article.id, second.id, writtenOn, change(writtenOn));
  });
  expect(outcome).toBe("nothing");
  expect(await prisma.articleRevision.count({ where: { codeChangeActionId: second.id } })).toBe(0);
});
