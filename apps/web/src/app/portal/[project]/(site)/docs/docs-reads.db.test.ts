import { prisma } from "@tuti/db";
import { isValidElement, type ReactNode } from "react";
import { expect, test } from "vitest";

import { DocsSearchLog } from "@/components/docs-search-log";
import { DocsSearchResults } from "@/components/portal-docs";
import { call } from "@/test/call";
import { actAs, createProject, inGroupNamed, onPortalHost, signUp } from "@/test/helpers";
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
paths:
  /posts:
    get:
      tags: [Posts]
      summary: List posts
      responses: { "200": { description: The posts } }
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
  await call(createApiReference, as, { name: "Reference", spec: SPEC, tab: "api" });
  await call(updateApiReference, as, { slug: "reference", hide: ["DELETE /everything"] });
  actAs(null);
  return { owner, project, group };
}

test("the docs' reads (open to any reader at /api/trpc) give no one's id, no article's raw text or who may read it, nothing a locked article says, nor what the team hid from an API reference", async () => {
  const { owner, project, group } = await docs();
  const caller = createCaller(await requestContext(new Headers({ host: request.host })));
  const project_ = project.slug;
  const reads = await Promise.all([
    caller.docs.portalPage({ project: project_, slug: null }),
    caller.docs.portalPage({ project: project_, slug: "getting-started" }),
    caller.docs.portalPage({ project: project_, slug: "single-sign-on" }),
    caller.docs.portalPage({ project: project_, slug: "basics" }),
    caller.docs.portalPage({ project: project_, slug: "reference" }),
    caller.docs.portalOperation({ project: project_, reference: "reference", operation: "list-posts" }),
    caller.docs.portalSearch({ project: project_, q: "sign-in" }),
  ]);
  const text = JSON.stringify(reads);
  // What they're for: the article, the locked one by its title, the reference's shown operation.
  expect(text).toContain("Start here");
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
  // An article as its page shows it, never its row (its raw text, who may read it); a locked one, its title and where it is.
  const [, article, locked] = reads as { view: { article: object } }[];
  expect(Object.keys(article!.view.article).sort()).toEqual(
    ["collection", "description", "doc", "language", "listing", "noindex", "publishedAt", "restricted", "sample", "summary", "tab", "title", "untranslated", "updatedAt"],
  );
  expect(Object.keys(locked!.view.article).sort()).toEqual(["collection", "language", "signedIn", "slug", "tab", "title", "untranslated"]);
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

test("a search on /docs is counted from the browser (DocsSearchLog) with the results the page shows; rendering it writes nothing", async () => {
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
