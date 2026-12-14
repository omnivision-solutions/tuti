import { prisma } from "@tuti/db";
import { expect, test, vi } from "vitest";

import { teamDocs } from "@/server/team-docs";
import { actAs, addMember, callerNow, createProject, signUp } from "@/test/helpers";

// The tree as a page read it a moment before a teammate's save: `stale` while set.
const stale = vi.hoisted(() => ({ docs: null as unknown }));
vi.mock("@/server/team-docs", async (original) => {
  const actual = await original<typeof import("@/server/team-docs")>();
  return { ...actual, teamDocs: async (projectId: string) => (stale.docs as Awaited<ReturnType<typeof actual.teamDocs>> | null) ?? actual.teamDocs(projectId) };
});

test("a tab renamed while its Settings load answers where it went, not a 404", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const caller = await callerNow();
  await caller.tabs.create({ project: project.slug, name: "Guides" });
  stale.docs = await teamDocs(project.id);
  await caller.tabs.update({ project: project.slug, slug: "guides", name: "Handbook" });

  expect(await caller.docs.tab({ project: project.slug, slug: "guides", settings: true })).toEqual({ moved: { to: "handbook" }, tab: null });
});

test("an article's page finds it at its exact slug only: an old slug, its id, or one too long for any article, is a 404", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const caller = await callerNow();
  // A draft's slug follows its title: renamed, it's at "payments", and "billing" is an old slug.
  await caller.articles.create({ project: project.slug, title: "Billing", body: "Pay by card." });
  await caller.articles.update({ project: project.slug, slug: "billing", title: "Payments" });
  expect(await caller.docs.article({ project: project.slug, slug: "billing" })).toEqual({ article: null });
  // articles.get finds it by its id too; the page doesn't.
  const { id } = await caller.articles.get({ project: project.slug, slug: "payments" });
  expect(await caller.docs.article({ project: project.slug, slug: id })).toEqual({ article: null });
  expect(await caller.docs.article({ project: project.slug, slug: "a".repeat(201) })).toEqual({ article: null });
  // As the address has it: with a space after it, or only a space, it's no article's (not trimmed into one, nor refused).
  expect(await caller.docs.article({ project: project.slug, slug: "payments " })).toEqual({ article: null });
  expect(await caller.docs.article({ project: project.slug, slug: " " })).toEqual({ article: null });
  // ?language= with no version behind it (empty, unknown, long): none, so the page shows the article's own editor.
  for (const language of ["", "xx", "a".repeat(50)]) {
    expect(await caller.docs.articleVersion({ project: project.slug, slug: "payments", language })).toEqual({ view: null });
  }
});

test("the Verify panel's read shows a stopped run as failed and leaves it as it is; articles.settleVerifications settles it and says it's over", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const caller = await callerNow();
  const { slug } = await caller.articles.create({ project: project.slug, title: "Billing", body: "Pay by card." });
  const { id } = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug }, select: { id: true } });
  // Marked running, but started a day ago: its job died.
  const run = await prisma.articleVerification.create({ data: { projectId: project.id, articleId: id, startedAt: new Date(Date.now() - 86_400_000) } });
  const read = await caller.docs.article({ project: project.slug, slug, verify: true });
  // Finished as of when it stopped counting as going (30 minutes after it started), before and after it's settled.
  const stoppedAt = new Date(run.startedAt!.getTime() + 30 * 60_000).toISOString();
  expect(read.article?.verifications).toMatchObject([{ id: run.id, state: "failed", reason: "It didn't finish. Verify again.", finishedAt: stoppedAt }]);
  // Stored as running, though: the panel's ask is mounted for it (verifyStale).
  expect(read.article?.verifyStale).toBe(true);
  expect(await prisma.articleVerification.findUniqueOrThrow({ where: { id: run.id }, select: { state: true } })).toEqual({ state: "RUNNING" });
  expect(await caller.articles.settleVerifications({ project: project.slug, slug })).toEqual({ running: false });
  // A run under way (started a minute ago) is left going, and said so.
  const live = await prisma.articleVerification.create({ data: { projectId: project.id, articleId: id, startedAt: new Date(Date.now() - 60_000) } });
  expect(await caller.articles.settleVerifications({ project: project.slug, slug })).toEqual({ running: true });
  expect(await prisma.articleVerification.findUniqueOrThrow({ where: { id: live.id }, select: { state: true } })).toEqual({ state: "RUNNING" });
  await prisma.articleVerification.delete({ where: { id: live.id } });
  expect(await prisma.articleVerification.findUniqueOrThrow({ where: { id: run.id }, select: { state: true } })).toEqual({ state: "FAILED" });
  const settled = (await caller.docs.article({ project: project.slug, slug, verify: true })).article;
  expect(settled?.verifyStale).toBe(false);
  expect(settled?.verifications).toMatchObject([{ id: run.id, state: "failed", finishedAt: stoppedAt }]);
});

test("an article's version's read: the way back is the article's own (its collection, else Docs), its help center address once published, and Manage languages for owners and admins", async () => {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  actAs(owner);
  const caller = await callerNow();
  // Written by the team (manual): nothing is translated meanwhile.
  await caller.languages.update({ project: project.slug, languages: [{ code: "pt-BR", newPages: "manual" }] });
  await caller.collections.create({ project: project.slug, name: "Payments" });
  await caller.articles.create({ project: project.slug, title: "Billing", body: "Pay by card.", collection: "payments" });
  await caller.articles.publish({ project: project.slug, slug: "billing" });
  const read = async (slug = "billing", as = caller) => (await as.docs.articleVersion({ project: project.slug, slug, language: "pt-BR" })).view!;

  // Not written yet: no address on the help center.
  const before = await read();
  expect(before.back).toEqual({ href: `/app/${project.slug}/help-center/collections/payments`, label: "Payments" });
  expect(before.url).toBeNull();
  expect(before.canManageLanguages).toBe(true);
  // A draft saved: still none.
  const content = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Pague com cartão." }] }] };
  const { version } = await caller.articles.saveVersion({ project: project.slug, slug: "billing", language: "pt-BR", title: "Cobrança", content, version: (before.version as { version: string }).version, publish: false, take: [] });
  expect((await read()).url).toBeNull();
  // Published: at its language's address, which is lowercase (as the help center matches it).
  await caller.articles.saveVersion({ project: project.slug, slug: "billing", language: "pt-BR", content, version, publish: true, take: [] });
  expect((await read()).url).toMatch(/\/pt-br\/help\/billing$/);
  // Served nowhere public (hidden, or a source for AI answers only): none.
  for (const listing of ["HIDDEN", "AI_ONLY"] as const) {
    await prisma.article.update({ where: { projectId_slug: { projectId: project.id, slug: "billing" } }, data: { listing } });
    expect((await read()).url).toBeNull();
  }

  // Unpublished changes moving it to another collection: back to that one, as the English editor's is.
  await caller.collections.create({ project: project.slug, name: "Money" });
  await caller.articles.update({ project: project.slug, slug: "billing", title: "Billing", collection: "money" });
  expect((await read()).back).toEqual({ href: `/app/${project.slug}/help-center/collections/money`, label: "Money" });
  // Its text column is the default language's: wide once its English (here, unsaved changes) has two headings, though
  // this version has none.
  expect((await read()).wide).toBe(false);
  const heading = (text: string) => ({ type: "heading", attrs: { level: 2 }, ...(text && { content: [{ type: "text", text }] }) });
  // (A heading left empty isn't one of the two: the portal lists no section for it.)
  await caller.articles.update({ project: project.slug, slug: "billing", title: "Billing", content: { type: "doc", content: [heading("Cards"), heading("")] } });
  expect((await read()).wide).toBe(false);
  await caller.articles.update({ project: project.slug, slug: "billing", title: "Billing", content: { type: "doc", content: [heading("Cards"), heading("Invoices")] } });
  expect((await read()).wide).toBe(true);

  // In no collection: back to Docs.
  await caller.articles.create({ project: project.slug, title: "Refunds", body: "A week." });
  await caller.articles.publish({ project: project.slug, slug: "refunds" });
  expect((await read("refunds")).back).toEqual({ href: `/app/${project.slug}/help-center`, label: "Help center" });
  expect((await caller.docs.article({ project: project.slug, slug: "refunds" })).article!.canManageLanguages).toBe(true);
  // A member reads them too, without Manage languages (Settings → Languages is the owners' and admins'), in either language.
  actAs(await addMember(project.id, "MEMBER"));
  const member = await callerNow();
  expect((await read("refunds", member)).canManageLanguages).toBe(false);
  expect((await member.docs.article({ project: project.slug, slug: "refunds" })).article!.canManageLanguages).toBe(false);
});
