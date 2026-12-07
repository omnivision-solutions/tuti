import { prisma } from "@tuti/db";
import { isValidElement, type ReactNode } from "react";
import { expect, onTestFinished, test } from "vitest";

import { DocsSearchLog } from "@/components/docs-search-log";
import { DocsSearchResults } from "@/components/portal-docs";
import { call } from "@/test/call";
import { actAs, createProject, inGroupNamed, onPortalHost, signUp } from "@/test/helpers";
import { portalUrl } from "@/lib/hosts";
import { request } from "@/test/next-headers";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { searchesLogged } from "@/server/docs-search";
import { createApiReference, updateApiReference } from "@/server/operations/api-references";
import { createArticle, createCollection, createTab, publishArticle, updateTab } from "@/server/operations/docs";

import DocsPage, { generateMetadata as docsMetadata } from "./page";
import DocsSlugPage, { generateMetadata as slugMetadata } from "./[slug]/page";
import DocsOperationPage, { generateMetadata as operationMetadata } from "./[slug]/[operation]/page";

/** In what a locked article and a hidden operation say, and nowhere else. */
const SECRET = "zebra";

const SPEC = `
openapi: 3.1.0
info: { title: Acme API, version: "1" }
tags: [{ name: Posts, description: "What people post. " }]
paths:
  /posts:
    get:
      tags: [Posts]
      summary: List posts
      responses: { "200": { description: The posts } }
  /posts/{number}:
    patch:
      tags: [Posts, Admin]
      summary: Edit a post
      description: Changes a post.
      servers: [{ url: "https://{region}.acme.com", variables: { region: { default: eu, enum: [eu, us], description: Where } } }]
      parameters: [{ name: number, in: path, required: true, description: "The post's number", schema: { type: integer, format: int64 } }]
      requestBody:
        content:
          application/json:
            schema: { oneOf: [{ type: object, properties: { title: { type: string, nullable: true } } }, { type: string }] }
      responses: { "200": { description: Edited } }
  /everything:
    delete:
      tags: [Posts]
      summary: Delete everything
      description: Wipes the ${SECRET} data.
      security: [{ internalKey: [] }]
      responses: { "204": { description: Gone } }
components:
  securitySchemes:
    internalKey: { type: apiKey, in: header, name: X-Internal-Key, description: "Staff only: the ${SECRET} admin token" }
`;

/**
 * A project with a Guides tab (Basics: an article for everyone, one for a group shown to others with a lock), an API tab
 * (a reference with one operation hidden), and a Partners tab for the group, shown to others with a lock, whose page is an
 * article with SECRET in its slug.
 */
async function docs() {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const group = await prisma.readerGroup.create({ data: { projectId: project.id, key: "vip-group", name: "VIPs", conditions: inGroupNamed("vip-group") } });
  await call(createTab, as, { name: "Guides" });
  await call(createTab, as, { name: "API" });
  await call(createCollection, as, { name: "Basics", tab: "guides" });
  for (const [title, body] of [
    ["Getting started", "Start here, then set up sign-in."],
    ["Single sign-on", `The ${SECRET} setup for sign-in.`],
  ]) {
    const { slug } = await call(createArticle, as, { title, body, collection: "basics" });
    await call(publishArticle, as, { slug });
  }
  // One that links to another.
  const link = { type: "text", text: "Getting started", marks: [{ type: "link", attrs: { href: `${portalUrl(project.slug)}/help/getting-started` } }] };
  const content = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "After " }, link, { type: "text", text: ", invite your team." }] }] };
  await call(publishArticle, as, { slug: (await call(createArticle, as, { title: "Next steps", content, collection: "basics" })).slug });
  await prisma.article.updateMany({
    where: { projectId: project.id, slug: "single-sign-on" },
    data: { access: "GROUPS", noAccess: "LOCK" },
  });
  const locked = await prisma.article.findFirstOrThrow({ where: { projectId: project.id, slug: "single-sign-on" }, select: { id: true } });
  await prisma.articleGroup.create({ data: { articleId: locked.id, groupId: group.id } });
  await call(createTab, as, { name: "Partners" });
  await call(createCollection, as, { name: "Partner basics", tab: "partners" });
  const { slug: pick } = await call(createArticle, as, { title: `The ${SECRET} handbook`, body: "For partners.", collection: "partner-basics" });
  await call(publishArticle, as, { slug: pick });
  await call(updateTab, as, { slug: "partners", landing: "page", landingPage: pick });
  await prisma.docsTab.update({
    where: { projectId_slug: { projectId: project.id, slug: "partners" } },
    data: { access: "GROUPS", noAccess: "LOCK", groups: { create: { groupId: group.id } } },
  });
  // Their names in German, for a page at /de.
  const german = (name: string) => ({ de: { name, description: "", auto: false, source: null } });
  await prisma.docsTab.update({ where: { projectId_slug: { projectId: project.id, slug: "guides" } }, data: { translations: german("Anleitungen") } });
  await prisma.collection.updateMany({ where: { projectId: project.id, slug: "basics" }, data: { translations: german("Grundlagen") } });
  await call(createApiReference, as, { name: "Reference", spec: SPEC, tab: "api" });
  await call(updateApiReference, as, { slug: "reference", hide: ["DELETE /everything"] });
  // The same API in the Partners tab, locked for others.
  await call(createApiReference, as, { name: "Partner API", spec: SPEC, tab: "partners" });
  await call(updateApiReference, as, { slug: "partner-api", hide: ["DELETE /everything"] });
  actAs(null);
  return { owner, project, group };
}

test("the docs' reads (open to any reader at /api/trpc), in each of their shapes, give no one's id, no article's raw text or who may read it, nothing a locked article says, nor what the team hid from an API reference", async () => {
  const { owner, project, group } = await docs();
  const caller = createCaller(await requestContext(new Headers({ host: request.host })));
  const project_ = project.slug;
  // Every shape each read has, so the output check (operations/define.ts) looks at each field they send: the docs' home, an
  // article linking to another, one locked, a collection, a locked tab, an API reference and its operations (with
  // parameters, a body and answers), searches finding articles, operations or nothing, and what Try it reads.
  const reads = await Promise.all([
    caller.docs.portalPage({ project: project_, slug: null }),
    caller.docs.portalPage({ project: project_, slug: "next-steps" }),
    caller.docs.portalPage({ project: project_, slug: "single-sign-on" }),
    caller.docs.portalPage({ project: project_, slug: "basics" }),
    caller.docs.portalPage({ project: project_, slug: "partners" }),
    caller.docs.portalPage({ project: project_, slug: "reference" }),
    caller.docs.portalOperation({ project: project_, reference: "reference", operation: "list-posts" }),
    caller.docs.portalOperation({ project: project_, reference: "reference", operation: "edit-a-post" }),
    caller.docs.portalSearch({ project: project_, q: "sign-in" }),
    caller.docs.portalSearch({ project: project_, q: "Edit a post" }),
    caller.docs.portalSearch({ project: project_, q: "Quantum flux" }),
    caller.apiReferences.tryTarget({ project: project_, reference: "reference", operation: "edit-a-post" }),
  ]);
  const [, linking, , , partners, , , edit, , operations] = reads;
  expect(linking.view).toMatchObject({ links: { articles: { "getting-started": { slug: "getting-started", preview: { title: "Getting started" } } } } });
  expect(partners.view).toEqual({ kind: "lockedTab" });
  expect(edit.operation).toMatchObject({ alsoIn: ["Admin"], servers: [{ variables: { region: { enum: ["eu", "us"] } } }] });
  expect(operations.results).toContainEqual(expect.objectContaining({ method: "PATCH", title: "Edit a post" }));
  // At /de: the tab's and collection's names in German, marked so.
  request.headers = { "x-tuti-language": "de", "x-tuti-language-prefix": "/de", "x-tuti-language-default": "en" };
  onTestFinished(() => {
    request.headers = {};
  });
  const german = await caller.docs.portalPage({ project: project_, slug: "basics" });
  expect(german.docs.tabs[0]).toMatchObject({ name: "Anleitungen", lang: "de" });
  expect(german.view).toMatchObject({ collection: { name: "Grundlagen", lang: "de" } });
  // The references' words in German: an operation's page carries its own and the tree's titles, translated and marked so,
  // never another operation's; a locked one's, only the title it shows.
  const words = { "List posts": "Beiträge auflisten", "The posts": "Die Beiträge", "Edit a post": "Beitrag bearbeiten", "Changes a post.": "Ändert einen Beitrag.", "The post's number": "Die Nummer des Beitrags", Edited: "Bearbeitet", "What people post.": "Was Leute posten." };
  await prisma.apiReference.updateMany({ where: { projectId: project.id }, data: { translations: { de: { words, source: null } } } });
  const [operation, lockedReference, lockedOperation] = await Promise.all([
    caller.docs.portalOperation({ project: project_, reference: "reference", operation: "list-posts" }),
    caller.docs.portalPage({ project: project_, slug: "partner-api" }),
    caller.docs.portalOperation({ project: project_, reference: "partner-api", operation: "list-posts" }),
  ]);
  // With a group's description as its card looks it up: its block, though the spec wrote the line with a space after it.
  expect(operation.reference).toMatchObject({ words: { translated: expect.arrayContaining(["Beiträge auflisten", "Die Beiträge", "Beitrag bearbeiten", "Was Leute posten."]) } });
  expect(JSON.stringify(operation)).not.toMatch(/Ändert einen Beitrag|Nummer des Beitrags|Bearbeitet/);
  expect(lockedOperation).toMatchObject({ title: "Beiträge auflisten", reference: { kind: "locked", words: { translated: ["Beiträge auflisten"] } } });
  expect(lockedReference.view).toMatchObject({ reference: { kind: "locked", words: { translated: [] } } });
  expect(JSON.stringify([lockedReference, lockedOperation])).not.toMatch(/Beitrag bearbeiten|Ändert einen Beitrag|Nummer des Beitrags|Bearbeitet/);
  const text = JSON.stringify(reads);
  // What they're for: the article, the locked one by its title, the reference's shown operation.
  expect(text).toContain("invite your team");
  expect(text).toContain("Single sign-on");
  expect(text).toContain("List posts");
  // The Partners tab is listed with a lock, by its name alone: never the page it opens on.
  expect(text).toContain("Partners");
  const articles = await prisma.article.findMany({ where: { projectId: project.id }, select: { id: true, publicId: true } });
  for (const id of [owner.id, project.id, group.id, group.key, ...articles.flatMap((article) => [article.id, article.publicId])]) {
    expect(text).not.toContain(id);
  }
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain("Delete everything");
});

test("a malformed docs address is a 404 with no metadata, never a server error: a name too long for any page, or one Postgres can't hold", async () => {
  const { project } = await docs();
  for (const slug of ["x".repeat(201), "a\u0000b"]) {
    const params = Promise.resolve({ project: project.slug, slug, operation: "list-posts" });
    await expect(slugMetadata({ params } as never)).resolves.toEqual({});
    await expect(DocsSlugPage({ params } as never)).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    await expect(operationMetadata({ params } as never)).resolves.toEqual({});
    await expect(DocsOperationPage({ params } as never)).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    const operation = Promise.resolve({ project: project.slug, slug: "reference", operation: slug });
    await expect(operationMetadata({ params: operation } as never)).resolves.toEqual({});
    await expect(DocsOperationPage({ params: operation } as never)).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  }
  // A search for it finds nothing, as any other would.
  const search = { params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({ q: "a\u0000b" }) } as never;
  await expect(docsMetadata(search)).resolves.toMatchObject({ robots: { index: false } });
  await expect(DocsPage(search)).resolves.toBeTruthy();
});

/** The props of the first element of component `type` in a page's tree (components in it aren't run). */
function propsOf<P>(node: ReactNode, type: (props: P) => ReactNode): P | undefined {
  if (Array.isArray(node)) {
    return node.map((child) => propsOf(child, type)).find(Boolean);
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return undefined;
  }
  return node.type === type ? (node.props as P) : propsOf(node.props.children, type);
}

test("a search on /help is counted from the browser (DocsSearchLog) with the results the page shows; rendering it writes nothing", async () => {
  const { project } = await docs();
  const searched = async (q: string) => {
    const page = await DocsPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({ q }) } as never);
    return { log: propsOf(page, DocsSearchLog), shown: propsOf(page, DocsSearchResults)?.results.length };
  };
  const found = await searched("sign-in");
  expect(found.shown).toBeGreaterThan(0);
  expect(found.log).toEqual({ project: project.slug, q: "sign-in", results: found.shown });
  expect((await searched("Quantum flux")).log).toEqual({ project: project.slug, q: "Quantum flux", results: 0 });
  // Matching only an article locked for them: shown (by its title), but a failed search in the team's insights, as before.
  const lockedOnly = await searched("Single sign-on");
  expect(lockedOnly.shown).toBeGreaterThan(0);
  expect(lockedOnly.log).toEqual({ project: project.slug, q: "Single sign-on", results: 0 });
  // Any count still on its way has landed: rendering wrote none.
  await searchesLogged();
  expect(await prisma.docsSearchDay.count({ where: { projectId: project.id } })).toBe(0);
});
