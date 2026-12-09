import { prisma, type Product } from "@tuti/db";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { getPortalChangelogEntry } from "@/server/operations/changelog-portal";
import { getPortalDocsSearch } from "@/server/operations/docs-portal";
import { getPortalAccount } from "@/server/operations/portal-account";
import { getPortalFrame } from "@/server/operations/portal-frame";
import { getPortalPost } from "@/server/operations/portal-post";
import { getPortalRoadmap } from "@/server/operations/portal-roadmap";
import { call } from "@/test/call";
import { actAs, createProject, onPortal, onPortalHost, signUp } from "@/test/helpers";

import AccountPage from "./account/page";
import { GET as postMarkdown } from "./feedback/[board]/[post]/md/route";
import BoardPage from "./feedback/[board]/page";

/** An off product in the portal (docs/plan.md ST37): the other products' pages link nothing of it. Its own pages are missing (proxy.test.ts). */

// The pages' links that come back with their query, and their forms' router.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

// Get updates is a popover, its content not in the page until it opens: here it's in place.
vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  PopoverTrigger: () => null,
  PopoverContent: ({ children }: { children: ReactNode }) => createElement("div", null, children),
}));

test("while one product is off, the others' pages link nothing of it: a shipped idea's entry (its page and Markdown copy), an entry's ideas, Get updates' changelog, the Account's posts and votes, the docs' feedback", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const post = await prisma.post.create({
    data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode", body: "", status: "COMPLETED" },
  });
  const entry = await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Dark mode is here", publishedAt: new Date() } });
  await prisma.changelogEntryPost.create({ data: { entryId: entry.id, postId: post.id } });
  const off = (...productsOff: Product[]) => prisma.project.update({ where: { id: project.id }, data: { productsOff } });
  const page = async (render: Promise<ReactNode>) => renderToStaticMarkup(await render).replace(/&#x27;/g, "'");
  const board = () => page(BoardPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests" }), searchParams: Promise.resolve({}) } as never));
  actAs(owner);
  const account = () => page(AccountPage({ params: Promise.resolve({ project: project.slug }) } as never));

  // Both on: each links the other.
  expect((await call(getPortalPost, as, { number: 1 })).shippedIn).toEqual({ number: 1, slug: null, title: "Dark mode is here" });
  const copy = async () => (await postMarkdown(new Request("http://x/"), { params: Promise.resolve({ project: project.slug, board: "feature-requests", post: "dark-mode-1" }) })).text();
  expect(await copy()).toContain("Shipped in Dark mode is here");
  expect((await call(getPortalRoadmap, as, {})).shipped).toEqual({ 1: { number: 1, slug: null, title: "Dark mode is here" } });
  expect((await call(getPortalChangelogEntry, as, { number: 1 })).entry.posts).toMatchObject([{ number: 1, title: "Dark mode" }]);
  expect(await board()).toContain("Read the changelog");
  expect(await account()).toContain("Your posts");
  const search = () => call(getPortalDocsSearch, as, { q: "Quantum flux" });
  expect((await search()).feedbackPath).toBe("/feedback/feature-requests");

  // The changelog off: Feedback's pages name no entry, and Get updates offers no changelog (its reads would refuse).
  await off("CHANGELOG");
  expect((await call(getPortalPost, as, { number: 1 })).shippedIn).toBeNull();
  expect(await copy()).not.toContain("Shipped in");
  expect((await call(getPortalRoadmap, as, {})).shipped).toEqual({});
  // The team has no line of its own there, so no bell at all; someone signed out still has theirs, with no changelog.
  expect(await board()).not.toContain("Get updates");
  actAs(null);
  const withoutChangelog = await board();
  expect(withoutChangelog).toContain("Get updates");
  expect(withoutChangelog).not.toContain("/changelog");
  actAs(owner);

  // Feedback off: an entry lists none of its ideas, the Account none of the posts and votes, and the docs' search no board.
  await off("FEEDBACK");
  expect((await call(getPortalChangelogEntry, as, { number: 1 })).entry.posts).toEqual([]);
  const withoutFeedback = await account();
  expect(withoutFeedback).toContain("Emails");
  expect(withoutFeedback).not.toContain("Your posts");
  expect(withoutFeedback).not.toContain("Your votes");
  expect((await search()).feedbackPath).toBeNull();
});

test("a private portal tells someone who may not read it nothing of which products are on or off", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE", productsOff: ["CHANGELOG"] } });
  const outsider = await signUp("Outsider");
  const as = (user: typeof owner) => ({ actor: { kind: "user" as const, userId: user.id }, projectId: project.id });
  await onPortal(outsider, project);
  actAs(outsider);
  expect((await call(getPortalFrame, as(outsider), {})).productsOff).toEqual([]);
  expect((await call(getPortalAccount, as(outsider), {})).feedback).toBe(false);
  // Its team, who may read it (signed in to the app): as it is.
  actAs(owner);
  expect((await call(getPortalFrame, as(owner), {})).productsOff).toEqual(["CHANGELOG"]);
  expect((await call(getPortalAccount, as(owner), {})).feedback).toBe(true);
});
