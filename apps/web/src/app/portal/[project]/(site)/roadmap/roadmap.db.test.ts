import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { actAs, createProject, onPortalHost, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";

/** The portal's roadmap read (roadmap.portal): only what the page shows. */

test("the roadmap's read (open to any reader at /api/trpc) gives no one's id, nor a Team only board, nor more of a card than it shows", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const [author, voter] = [await signUp("Author"), await signUp("Voter")];
  const board = project.boards[0]!;
  // A public idea on a Team only board (a card under All boards, its board unnamed), and one on the portal's board with
  // its author, the team's owner assigned and someone else's vote; a shipped one too.
  const team = await prisma.board.create({ data: { projectId: project.id, slug: "notes", name: "Secret notes", description: "What we plan next", postVisibility: "TEAM" } });
  await prisma.post.create({ data: { projectId: project.id, boardId: team.id, authorId: author.id, ownerId: owner.id, number: 1, title: "Audit log", body: "", status: "PLANNED" } });
  const idea = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: author.id, ownerId: owner.id, number: 2, title: "Dark mode", body: "", status: "IN_PROGRESS", voteCount: 1 } });
  await prisma.vote.create({ data: { projectId: project.id, postId: idea.id, userId: voter.id } });
  await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: author.id, ownerId: owner.id, number: 3, title: "Offline mode", body: "", status: "COMPLETED" } });
  onPortalHost(project.slug);
  actAs(null);

  const roadmap = await createCaller(await requestContext(new Headers({ host: request.host }))).roadmap.portal({ project: project.slug });
  const read = JSON.stringify(roadmap);
  expect(read).toContain("Dark mode");
  expect(read).toContain("Audit log");
  for (const hidden of [owner.id, author.id, voter.id, team.id, "Secret notes", "What we plan next"]) {
    expect(read).not.toContain(hidden);
  }
  // A card: what it shows, its board by its slug alone (named only from the boards listed, which a Team only one isn't).
  const card = (roadmap.columns as { board: object }[][]).flat()[0]!;
  expect(Object.keys(card).sort()).toEqual(["author", "board", "body", "commentCount", "eta", "id", "number", "status", "title", "visibility", "voteCount"]);
  expect(Object.keys(card.board)).toEqual(["slug"]);
  expect((roadmap.boards as { slug: string }[]).map(({ slug }) => slug)).toEqual([board.slug]);
  // All boards counts every card, the Team only board's public idea too; each listed board its own, and only those.
  expect(roadmap.counts).toEqual({ all: 3, boards: { [board.id]: 2 } });
});
