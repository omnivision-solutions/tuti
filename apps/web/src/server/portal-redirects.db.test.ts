import { prisma } from "@tuti/db";
import { NextRequest } from "next/server";
import pg from "pg";
import { beforeEach, expect, test, vi } from "vitest";

import { proxy } from "@/proxy";
import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";

import { createApiReference, updateApiReference } from "./operations/api-references";
import { createArticle, createCollection, createTab, publishArticle, setArticleLanguageSlug, updateArticle, updateCollection } from "./operations/docs";
import { updateLanguages } from "./operations/languages";
import { createRedirect, deleteRedirect, listRedirects } from "./operations/redirects";

/** Settings → Address → Redirects: old addresses on a portal sent on to new ones, by proxy.ts. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
});

const as = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const host = () => `${project.slug}.localhost:3100`;
const visit = (path: string, method = "GET") => proxy(new NextRequest(`http://${host()}${path}`, { method, headers: { host: host() } }));
/** Where a visit to `path` goes ("308 <location>"), or "served". */
async function where(path: string, method = "GET") {
  const response = await visit(path, method);
  return response.headers.get("x-middleware-rewrite") ? "served" : `${response.status} ${response.headers.get("location")}`;
}

test("an old address goes to its new one: a path of the portal (with the request's query) or a whole address", async () => {
  await call(createRedirect, as(), { from: "https://old.example.com/hc/en-us/Articles/123-Billing/", to: "/help/billing" });
  await call(createRedirect, as(), { from: "/pricing", to: "https://acme.example/pricing?from=help" });
  expect(await where("/hc/en-us/articles/123-billing")).toBe(`308 http://${host()}/help/billing`);
  // Matched lowercase, trailing slash or not, and the query comes along.
  expect(await where("/HC/en-us/articles/123-billing/?ref=mail")).toBe(`308 http://${host()}/help/billing?ref=mail`);
  expect(await where("/pricing?x=1")).toBe("308 https://acme.example/pricing?from=help");
  expect((await visit("/pricing")).headers.get("cache-control")).toBe("no-store");
  // Everything else is the portal as before; forms aren't sent on.
  expect(await where("/help/billing")).toBe("served");
  expect(await where("/pricing", "POST")).not.toMatch(/^308/);
  expect((await call(listRedirects, as(), {})).redirects.map((r) => [r.from, r.to])).toEqual([
    ["/pricing", "https://acme.example/pricing?from=help"],
    ["/hc/en-us/articles/123-billing", "/help/billing"],
  ]);
});

test("the help center at /help (docs/plan.md ST6): its pages win over a rule from their address, which Redirects marks; /docs goes on after its own rules", async () => {
  await call(createArticle, as(), { title: "Billing" });
  await call(publishArticle, as(), { slug: "billing" });
  // A collection with nothing to read has no page: its address keeps its rule.
  await call(createCollection, as(), { name: "Guides" });
  // An old help center's addresses under /help, saved before the help center was there: the article's, and ones no page has.
  await call(createRedirect, as(), { from: "/help/billing", to: "/help/payments" });
  await call(createRedirect, as(), { from: "/help/guides", to: "/feedback" });
  await call(createRedirect, as(), { from: "/help/articles/42-refunds", to: "/docs/refunds" });
  await call(createRedirect, as(), { from: "/docs/plans", to: "/help/pricing" });
  expect(await where("/help/billing")).toBe("served");
  expect(await where("/help/guides")).toBe(`308 http://${host()}/feedback`);
  // A target at /docs is saved at its /help address.
  expect(await where("/help/articles/42-refunds")).toBe(`308 http://${host()}/help/refunds`);
  expect(await where("/docs/plans")).toBe(`308 http://${host()}/help/pricing`);
  expect(await where("/docs/billing?ref=mail")).toBe(`308 http://${host()}/help/billing?ref=mail`);
  // A target at a hidden rule's address is the page there, no chain; at a rule the proxy follows, it's one.
  await call(createRedirect, as(), { from: "/kb/billing", to: "/help/billing" });
  expect(await where("/kb/billing")).toBe(`308 http://${host()}/help/billing`);
  await expect(call(createRedirect, as(), { from: "/kb/guides", to: "/help/guides" })).rejects.toMatchObject({ message: expect.stringContaining("already part of another redirect") });
  // A hidden rule's reverse is still refused: unpublishing the page would send each address to the other.
  await expect(call(createRedirect, as(), { from: "/help/payments", to: "/help/billing" })).rejects.toMatchObject({ message: expect.stringContaining("already part of another redirect") });
  expect((await call(listRedirects, as(), {})).redirects.map((r) => [r.from, r.to, "hidden" in r])).toEqual([
    ["/kb/billing", "/help/billing", false],
    ["/docs/plans", "/help/pricing", false],
    ["/help/articles/42-refunds", "/help/refunds", false],
    ["/help/guides", "/feedback", false],
    ["/help/billing", "/help/payments", true],
  ]);
});

test("an API reference's pages hide a rule only once it's published, and a live language's rule is read without its prefix", async () => {
  const spec = "openapi: 3.1.0\ninfo: { title: Acme API, version: '1' }\npaths:\n  /posts:\n    post:\n      summary: Create a post\n      responses: { '201': { description: Created } }\n";
  await call(createApiReference, as(), { name: "API", spec });
  await call(createApiReference, as(), { name: "Drafts", spec });
  await call(updateApiReference, as(), { slug: "drafts", published: false });
  await call(createArticle, as(), { title: "Billing" });
  await call(publishArticle, as(), { slug: "billing" });
  await call(updateLanguages, as(), { languages: [{ code: "de", live: true }] });
  await call(createRedirect, as(), { from: "/help/api/create-a-post", to: "/feedback" });
  await call(createRedirect, as(), { from: "/help/drafts", to: "/changelog" });
  await call(createRedirect, as(), { from: "/help/drafts/create-a-post", to: "/roadmap" });
  await call(createRedirect, as(), { from: "/de/help/billing", to: "/de/help/payments" });
  // An old /docs address in the language keeps its own rule, before the blanket /docs one.
  await call(createRedirect, as(), { from: "/de/docs/old", to: "/de/feedback" });
  expect(await where("/help/api/create-a-post")).toBe("served");
  expect(await where("/help/drafts")).toBe(`308 http://${host()}/changelog`);
  expect(await where("/help/drafts/create-a-post")).toBe(`308 http://${host()}/roadmap`);
  expect(await where("/de/help/billing")).toBe("served");
  expect(await where("/de/docs/old")).toBe(`308 http://${host()}/de/feedback`);
  expect((await call(listRedirects, as(), {})).redirects.map((r) => [r.from, "hidden" in r])).toEqual([
    ["/de/docs/old", false],
    ["/de/help/billing", true],
    ["/help/drafts/create-a-post", false],
    ["/help/drafts", false],
    ["/help/api/create-a-post", true],
  ]);
});

test("every kind of help center page hides its own rule and no other, in one list, as the proxy serves them", async () => {
  // Published in a collection in a tab, the article and collection renamed, the article's German slug changed too; beside them, an empty collection and a draft.
  await call(createTab, as(), { name: "Guides" });
  await call(createCollection, as(), { name: "Money" });
  await call(createCollection, as(), { name: "Empty" });
  await call(createArticle, as(), { title: "Billing", collection: "money" });
  await call(publishArticle, as(), { slug: "billing" });
  await call(updateArticle, as(), { slug: "billing", newSlug: "invoices" });
  await call(updateCollection, as(), { slug: "money", name: "Payments" });
  await call(createArticle, as(), { title: "Draft" });
  await call(updateLanguages, as(), { languages: [{ code: "de", live: true }] });
  await call(setArticleLanguageSlug, as(), { slug: "invoices", language: "de", newSlug: "abrechnung" });
  await call(setArticleLanguageSlug, as(), { slug: "invoices", language: "de", newSlug: "rechnungen" });
  const rules = {
    "/help/invoices": true,
    "/help/invoices.md": true,
    "/de/help/invoices": true,
    "/help/billing": true,
    "/help/%69nvoices": true,
    "/de/help/rechnungen": true,
    "/de/help/abrechnung": true,
    "/help/payments": true,
    "/help/money": true,
    "/help/guides": true,
    "/help/empty": false,
    "/help/draft": false,
    "/help/refunds": false,
    // An article has no operations, and a stray % is no page's.
    "/help/invoices/refunds": false,
    "/help/50%off": false,
    "/hc/invoices": false,
  };
  for (const from of Object.keys(rules)) {
    await call(createRedirect, as(), { from, to: "/changelog" });
  }
  const { redirects } = await call(listRedirects, as(), {});
  expect(Object.fromEntries(redirects.map((r) => [r.from, "hidden" in r]))).toEqual(rules);
  const served = await Promise.all(Object.keys(rules).map(async (from) => [from, (await where(from)) === "served"]));
  expect(Object.fromEntries(served)).toEqual(rules);
});

test("the list's queries don't grow with its rules: as many for 20 as for 2", async () => {
  const add = (names: string[]) => prisma.portalRedirect.createMany({ data: names.map((name) => ({ projectId: project.id, from: `/help/${name}`, to: "/feedback" })) });
  const queries = async () => {
    const sent = vi.spyOn(pg.Client.prototype, "query");
    try {
      await call(listRedirects, as(), {});
      return sent.mock.calls.length;
    } finally {
      sent.mockRestore();
    }
  };
  await add(["old-0", "old-1"]);
  const few = await queries();
  expect(few).toBeGreaterThan(0);
  await add(Array.from({ length: 18 }, (_, i) => `older-${i}`));
  expect(await queries()).toBe(few);
});

test("deleting one gives the old address back at once", async () => {
  const { redirect } = await call(createRedirect, as(), { from: "/kb/billing", to: "/help/billing" });
  expect(await where("/kb/billing")).toMatch(/^308 /);
  await call(deleteRedirect, as(), { id: redirect.id });
  expect(await where("/kb/billing")).toBe("served");
  await expect(call(deleteRedirect, as(), { id: redirect.id })).rejects.toMatchObject({ status: 404 });
  // Another project's redirect isn't this one's to delete.
  const other = await createProject(owner);
  const { redirect: theirs } = await call(createRedirect, { ...as(), projectId: other.id }, { from: "/kb/x", to: "/help" });
  await expect(call(deleteRedirect, as(), { id: theirs.id })).rejects.toMatchObject({ status: 404 });
});

test("one rule per old address, none to itself, no chains (so no circles), not the portal's own addresses", async () => {
  await call(createRedirect, as(), { from: "/a", to: "/b" });
  await expect(call(createRedirect, as(), { from: "/A/", to: "/c" })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("already has a redirect") });
  await expect(call(createRedirect, as(), { from: "/self", to: "/Self" })).rejects.toMatchObject({ message: "A redirect can't send an address to itself" });
  // However it's written.
  await expect(call(createRedirect, as(), { from: "/café", to: "/x/../caf%C3%A9#top" })).rejects.toMatchObject({ message: "A redirect can't send an address to itself" });
  // b → c would make a → b → c; c → a would make c → a → b.
  await expect(call(createRedirect, as(), { from: "/b", to: "/c" })).rejects.toMatchObject({ message: expect.stringContaining("already part of another redirect") });
  await expect(call(createRedirect, as(), { from: "/c", to: "/a" })).rejects.toMatchObject({ message: expect.stringContaining("already part of another redirect") });
  await expect(call(createRedirect, as(), { from: "/sign-in", to: "/help" })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("portal's own") });
  await expect(call(createRedirect, as(), { from: "/x", to: "javascript:alert(1)" })).rejects.toMatchObject({ status: 400 });
  // A whole address on this portal is a path of it, so the same checks see it.
  await expect(call(createRedirect, as(), { from: "/loop", to: `http://${host()}/loop` })).rejects.toMatchObject({ message: "A redirect can't send an address to itself" });
  await expect(call(createRedirect, as(), { from: "/d", to: `http://${host()}/a` })).rejects.toMatchObject({ message: expect.stringContaining("already part of another redirect") });
  const { redirect } = await call(createRedirect, as(), { from: "/e", to: `http://${host()}/help?x=1#billing` });
  expect(redirect.to).toBe("/help?x=1#billing");
});

test("a rule saved before its address became one of the portal's own never takes it", async () => {
  await prisma.portalRedirect.create({ data: { projectId: project.id, from: "/llms-full.txt", to: "/llms.txt" } });
  await call(createRedirect, as(), { from: "/old", to: "/help" });
  expect(await where("/llms-full.txt")).toBe("served");
  expect(await where("/old")).toBe(`308 http://${host()}/help`);
});

test("up to 200 per project", async () => {
  await prisma.portalRedirect.createMany({ data: Array.from({ length: 200 }, (_, i) => ({ projectId: project.id, from: `/old/${i}`, to: "/help" })) });
  await expect(call(createRedirect, as(), { from: "/one-more", to: "/help" })).rejects.toMatchObject({ message: expect.stringContaining("Up to 200 redirects") });
});
