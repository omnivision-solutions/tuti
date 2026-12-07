import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { actAs, asTheApp, createProject, signUp } from "@/test/helpers";

import type { AppSearchResult } from "./operations/command-menu";
import { upsertProjectUser } from "./project-users";

/** ⌘K's search as the app asks it (commandMenu.search), as whoever's signed in: its results, or a refusal's `error`. */
const searchApp = (project: string, q: string) =>
  asTheApp((caller) => caller.commandMenu.search({ project, q })) as Promise<{ results?: AppSearchResult[]; error?: string }>;

test("⌘K finds the project's posts, conversations, articles and collections by name (posts and conversations by number too), never another project's", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const other = await createProject(owner);
  for (const p of [project, other]) {
    await prisma.post.create({ data: { projectId: p.id, boardId: p.boards[0]!.id, authorId: owner.id, number: 7, title: "Dark mode" } });
    await prisma.conversation.create({ data: { projectId: p.id, number: 3, subject: "Dark mode on mobile?", status: "OPEN", origin: "API", lastMessageAt: new Date() } });
    await prisma.article.create({ data: { projectId: p.id, slug: "dark-mode", title: "Turning on dark mode" } });
    await prisma.collection.create({ data: { projectId: p.id, slug: "dark-themes", name: "Dark themes" } });
  }
  // Another collection named alike, inside one: its result says where it is.
  const parent = await prisma.collection.findFirstOrThrow({ where: { projectId: project.id, slug: "dark-themes" } });
  await prisma.collection.create({ data: { projectId: project.id, slug: "dark-mode-faq", name: "Dark themes", parentId: parent.id } });
  await upsertProjectUser(project.id, "u-1", { name: "Dark Helmet", email: "e2e-helmet@example.com" });
  await upsertProjectUser(other.id, "u-2", { name: "Dark Helmet", email: "e2e-helmet@example.com" });
  await prisma.conversation.create({
    data: { projectId: project.id, number: 4, subject: "Dark mode for cheap", status: "OPEN", origin: "API", spam: true, lastMessageAt: new Date() },
  });
  // Merged into #7, and deleted: neither is found.
  const seven = await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: 7 } });
  await prisma.post.create({
    data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 9, title: "Dark theme please", duplicateOfId: seven.id },
  });
  await prisma.article.create({ data: { projectId: project.id, slug: "dark-mode-old", title: "Dark mode (old)", deletedAt: new Date() } });
  actAs(owner);
  const base = `/app/${project.slug}`;
  const { results } = await searchApp(project.slug, "dark");
  expect(results!.map((r) => [r.kind, r.href])).toEqual([
    ["post", `${base}/p/7`],
    ["conversation", `${base}/inbox/3`], // not the spam one
    ["article", `${base}/help-center/dark-mode`],
    ["collection", `${base}/help-center/collections/dark-mode-faq`],
    ["collection", `${base}/help-center/collections/dark-themes`],
    ["user", `${base}/users?q=u-1`], // by their id in the project's product; not the other project's u-2
  ]);
  expect(results!.filter((r) => r.kind === "collection").map((r) => r.meta)).toEqual(["Collection in Dark themes", "Collection"]);
  expect((await searchApp(project.slug, "#7")).results!.map((r) => r.href)).toEqual([`${base}/p/7`]);
  // The number typed comes first, even when more popular posts have it in their title.
  for (let n = 20; n < 26; n++) {
    await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: n, title: `Plan #7 idea ${n}`, voteCount: 10 } });
  }
  expect((await searchApp(project.slug, "#7")).results!.filter((r) => r.kind === "post")[0]!.href).toBe(`${base}/p/7`);
  // A number finds its conversation too, but never a spam conversation or a merged post.
  expect((await searchApp(project.slug, "#3")).results!.map((r) => r.href)).toEqual([`${base}/inbox/3`]);
  expect((await searchApp(project.slug, "#4")).results).toEqual([]);
  expect((await searchApp(project.slug, "#9")).results).toEqual([]);
  // An off product's content isn't found: its pages would only refuse (operations/products.ts).
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["FEEDBACK", "INBOX", "HELP_CENTER"] } });
  expect((await searchApp(project.slug, "dark")).results!.map((r) => r.kind)).toEqual(["user"]);
  expect((await searchApp(project.slug, "#7")).results).toEqual([]);
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: [] } });
  // "_" and "%" are themselves, not LIKE's wildcards.
  expect((await searchApp(project.slug, "__")).results).toEqual([]);
  expect((await searchApp(project.slug, "%%")).results).toEqual([]);
  // A number too big to be one isn't looked up as one (nor does it fail the search).
  expect((await searchApp(project.slug, "99999999999")).results).toEqual([]);
  // Longer than the box takes: refused, rather than what its first 200 characters match.
  await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 8, title: "a".repeat(200) } });
  expect((await searchApp(project.slug, "a".repeat(200))).results!.map((r) => r.href)).toEqual([`${base}/p/8`]);
  expect(await searchApp(project.slug, `${"a".repeat(200)}b`)).toHaveProperty("error");
  // Too short to search: nothing (the menu still matches pages and actions itself).
  expect((await searchApp(project.slug, "d")).results).toEqual([]);
  // Someone outside the team is refused.
  actAs(await signUp("Stranger"));
  expect(await searchApp(project.slug, "dark")).toHaveProperty("error");
});
