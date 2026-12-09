import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { actAs, createProject, onPortalHost, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";

/** The portal's roadmap read (roadmap.portal): only what the page shows. */

test("the roadmap's read (open to any reader at /api/trpc) gives no one's id, nor a Team only board; votes and shipped entries by the ideas' numbers", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const [author, voter] = [await signUp("Author"), await signUp("Voter")];
  const board = project.boards[0]!;
  // A public idea on a Team only board (a card under All boards, its board unnamed), and one on the portal's board with
  // its author, the team's owner assigned and someone else's vote; a shipped one too.
  const team = await prisma.board.create({ data: { projectId: project.id, slug: "notes", name: "Secret notes", description: "What we plan next", postVisibility: "TEAM" } });
  await prisma.post.create({ data: { projectId: project.id, boardId: team.id, authorId: author.id, ownerId: owner.id, number: 1, title: "Audit log", body: "", status: "PLANNED" } });
  const idea = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: author.id, ownerId: owner.id, number: 2, title: "Dark mode", body: "", status: "IN_PROGRESS", voteCount: 1, eta: new Date("2099-03-01") } });
  await prisma.vote.create({ data: { projectId: project.id, postId: idea.id, userId: voter.id } });
  // The shipped one in a published changelog entry.
  const shipped = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: author.id, ownerId: owner.id, number: 3, title: "Offline mode", body: "", status: "COMPLETED" } });
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Offline at last", publishedAt: new Date(), posts: { create: { postId: shipped.id } } } });
  onPortalHost(project.slug);
  actAs(null);

  const roadmap = await createCaller(await requestContext(new Headers({ host: request.host }))).roadmap.portal({ project: project.slug });
  const read = JSON.stringify(roadmap);
  expect(read).toContain("Dark mode");
  expect(read).toContain("Audit log");
  for (const hidden of [owner.id, author.id, voter.id, team.id, "Secret notes", "What we plan next"]) {
    expect(read).not.toContain(hidden);
  }
  // Each card's fields are its output's (roadmap.portal, checked under the tests): its board by its slug alone, named
  // only from the boards listed, which a Team only one isn't.
  expect(roadmap.boards.map(({ slug }) => slug)).toEqual([board.slug]);
  // All boards counts every card, the Team only board's public idea too; each listed board its own, and only those.
  expect(roadmap.counts).toEqual({ all: 3, boards: { [board.slug]: 2 } });
  expect(roadmap.shipped).toEqual({ 3: { number: 1, slug: null, title: "Offline at last" } });

  // Someone who voted: their votes by the ideas' numbers.
  actAs(voter);
  const theirs = await createCaller(await requestContext(new Headers({ host: request.host }))).roadmap.portal({ project: project.slug });
  expect(theirs.voted).toEqual([2]);
  expect(JSON.stringify(theirs)).not.toContain(voter.id);
});
