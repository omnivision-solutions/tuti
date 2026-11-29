import { billingFile } from "@tuti/testkit";
import { prisma } from "@tuti/db";
import { afterEach, expect, test, vi } from "vitest";
import { actAs, callerNow, createProject, signUp } from "@/test/helpers";
import { createArticle, publishArticle, updateArticle } from "./operations/docs";
import { inputSchema } from "./operations/openapi";
import { call } from "./operations/run";

/** The app's Publish and Publish changes (the publish queue's): published, or the operation's refusal code. */
const fromDocs = (publish: Promise<unknown>) => publish.then(() => ({}), (error: { cause?: { code?: string } }) => ({ code: error.cause?.code }));
const publishFromDocs = async (project: string, slug: string, revision?: string | null) => fromDocs((await callerNow()).articles.publish({ project, slug, revision }));
const publishChangesFromDocs = async (project: string, slug: string, savedAt: string, revision?: string | null) => fromDocs((await callerNow()).articles.publishChanges({ project, slug, savedAt, revision }));

afterEach(() => { vi.unstubAllEnvs(); });

async function draft() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const context = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const article = await call(createArticle, context, { title: "Plans", body: "The reviewed words." });
  const newest = () => prisma.articleRevision.findFirstOrThrow({ where: { article: { projectId: project.id, slug: article.slug } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  return { owner, project, context, article, newest };
}

test("publishing a draft refuses a save made since its reviewed revision, then accepts the current revision", async () => {
  const { owner, project, context, article, newest } = await draft();
  const reviewed = await newest();
  await call(updateArticle, context, { slug: article.slug, body: "A half-finished save." });
  await expect(call(publishArticle, context, { slug: article.slug, revision: reviewed.id })).rejects.toMatchObject({ status: 409, code: "changed" });
  expect(await prisma.article.findUniqueOrThrow({ where: { projectId_slug: { projectId: project.id, slug: article.slug } } })).toMatchObject({ publishedAt: null, body: "A half-finished save." });
  actAs(owner);
  expect(await publishFromDocs(project.slug, article.slug, reviewed.id)).toMatchObject({ code: "changed" });
  const current = await newest();
  expect(await publishFromDocs(project.slug, article.slug, current.id)).toEqual({});
  expect((await prisma.article.findUniqueOrThrow({ where: { projectId_slug: { projectId: project.id, slug: article.slug } } })).publishedAt).not.toBeNull();
});

test("the publish revision guard is optional and documented in the API schema", async () => {
  const { context, article } = await draft();
  const schema = inputSchema(publishArticle);
  expect(schema.properties?.revision).toMatchObject({ anyOf: expect.arrayContaining([{ type: "null" }, expect.objectContaining({ type: "string" })]), description: expect.stringContaining("null") });
  expect(schema.required).not.toContain("revision");
  await expect(call(publishArticle, context, { slug: article.slug })).resolves.toMatchObject({ status: "published" });
});

test("queue publishing requests error codes independently of revisions and reports plan limits for drafts and saved changes, preserving legacy errors", async () => {
  const { owner, project, context, article, newest } = await draft();
  actAs(owner);
  vi.stubEnv("BILLING_CONFIG", billingFile((_, { free }) => { free.limits.articles = 0; }));
  const reviewed = await newest();
  expect(await publishFromDocs(project.slug, article.slug, undefined)).toMatchObject({ code: "article_limit" });
  const imported = await prisma.article.create({ data: { projectId: project.id, slug: "imported", title: "Imported draft" } });
  expect(await publishFromDocs(project.slug, imported.slug, null)).toMatchObject({ code: "article_limit" });
  expect(await publishFromDocs(project.slug, article.slug, reviewed.id)).toMatchObject({ code: "article_limit" });
  vi.stubEnv("BILLING_CONFIG", billingFile((_, { free }) => { free.limits.articles = 1; }));
  expect(await publishFromDocs(project.slug, article.slug, reviewed.id)).toEqual({});
  const saved = await call(updateArticle, context, { slug: article.slug, body: "New saved words." });
  const current = await newest();
  vi.stubEnv("BILLING_CONFIG", billingFile((_, { free }) => { free.limits.articles = 0; }));
  expect(await publishChangesFromDocs(project.slug, article.slug, saved.changes!.savedAt, current.id)).toMatchObject({ code: "article_limit" });
});

test("a draft reviewed without revisions refuses its first arriving body, while an unchanged revisionless draft can publish", async () => {
  const { owner, project, context } = await draft();
  const imported = await prisma.article.create({ data: { projectId: project.id, slug: "imported", title: "Imported draft" } });
  const old = await prisma.article.create({ data: { projectId: project.id, slug: "old", title: "Old draft", body: "Existing words." } });
  await call(updateArticle, context, { slug: imported.slug, body: "The arriving body, not yet reviewed." });
  await expect(call(publishArticle, context, { slug: imported.slug, revision: null })).rejects.toMatchObject({ status: 409, code: "changed" });
  actAs(owner);
  expect(await publishFromDocs(project.slug, imported.slug, null)).toMatchObject({ code: "changed" });
  expect((await prisma.article.findUniqueOrThrow({ where: { id: imported.id } })).publishedAt).toBeNull();
  expect(await publishFromDocs(project.slug, old.slug, null)).toEqual({});
  expect((await prisma.article.findUniqueOrThrow({ where: { id: old.id } })).publishedAt).not.toBeNull();
});
