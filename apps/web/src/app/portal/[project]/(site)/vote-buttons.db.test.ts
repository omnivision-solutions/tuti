import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { createPost } from "@/server/operations/create";
import { call } from "@/test/call";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { actAs, createProject, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";

import BoardPage from "./feedback/[board]/page";
import PostPage from "./feedback/[board]/[post]/page";
import RoadmapPage from "./roadmap/page";

// Links that come back to the page with its query ("Sign in to vote", the board's tabs), and the idea box's router.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/roadmap",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

/** Vote buttons, as the vote itself decides: someone from another project's single sign-on can't vote here. */
test("the roadmap's, a board's and a post's vote buttons only for those who may vote here, and signed out a link to sign in", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const other = await createProject(owner);
  const post = await call(createPost, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { board: "feature-requests", title: "Dark mode" });
  await prisma.post.updateMany({ where: { projectId: project.id, number: post.number }, data: { status: "PLANNED" } });
  const render = async (page: (props: never) => Promise<React.ReactNode>, params: object) =>
    renderToStaticMarkup(await page({ params: Promise.resolve({ project: project.slug, ...params }), searchParams: Promise.resolve({}) } as never));
  const pages = async () => [
    await render(RoadmapPage, {}),
    await render(BoardPage, { board: "feature-requests" }),
    await render(PostPage, { board: "feature-requests", post: `dark-mode-${post.number}` }),
  ];
  const voteButton = (html: string) => html.match(/<button[^>]*aria-label="(Upvote|Remove vote)[^"]*"[^>]*>/)![0];

  // Signed out: a link to sign in, coming back to the page.
  actAs(null);
  // The roadmap's and the board's show the count alone: "Sign in to vote". The post's says "Upvote": its words first.
  const [roadmap, board, postPage] = await pages();
  for (const html of [roadmap!, board!]) {
    expect(html).toMatch(/<a aria-label="Sign in to vote \(1 vote\)"[^>]* href="\/sign-in\?next=%2Froadmap"/);
  }
  expect(postPage).toMatch(/<a aria-label="Upvote \(1 vote\), sign in to vote"[^>]* href="\/sign-in\?next=%2Froadmap"/);
  for (const html of [roadmap!, board!, postPage!]) {
    expect(html).not.toMatch(/<button[^>]*aria-label="Upvote/);
  }

  actAs(await signUp("Ada"));
  for (const html of await pages()) {
    expect(voteButton(html)).not.toContain(' disabled=""');
  }

  const fromSso = await signUp("From another app");
  await prisma.ssoIdentity.create({ data: { projectId: other.id, externalId: "user-1", userId: fromSso.id } });
  actAs(fromSso);
  for (const html of await pages()) {
    expect(voteButton(html)).toContain(' disabled=""');
    expect(voteButton(html)).toContain('title="Sign in to vote"');
  }
  // The roadmap says so where it shows, too.
  expect((await pages())[0]).toContain(">Sign in</a> to vote");
});

/** A guest on a board (server/guests.ts, by the portal's reader cookie): they vote and post, and see their own held post. */
test("with guests on, a board signed out votes as a guest, and a guest's held post says it's waiting to them alone", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  await call(createPost, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { board: "feature-requests", title: "Dark mode" });
  const board = async (cookie?: string) => {
    request.cookie = cookie ? `tuti_reader=${cookie}` : "";
    return renderToStaticMarkup(await BoardPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests" }), searchParams: Promise.resolve({}) } as never));
  };
  const [sam, someoneElse] = [randomUUID(), randomUUID()];
  const signInToVote = /<a aria-label="Sign in to vote/;
  const voteButton = /<button[^>]*aria-label="Upvote \(1 vote\)"[^>]*>/;

  // Off, as a project starts: signing in to vote.
  expect(await board(sam)).toMatch(signInToVote);

  await prisma.project.update({ where: { id: project.id }, data: { guestsOn: true, moderation: "GUESTS" } });
  // A first visit too, before the page's answer brings the reader cookie.
  const before = await board();
  expect(before).not.toMatch(signInToVote);
  expect(before.match(voteButton)![0]).not.toContain(' disabled=""');

  // Sam's post is held (guests' are): theirs to see, saying so; nobody else's.
  const asSam = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${sam}` })));
  await asSam.posts.create({ project: project.slug, board: "feature-requests", title: "Guest idea", guest: { name: "Sam" } });
  const own = await board(sam);
  expect(own).toContain("Guest idea");
  expect(own).toContain("Waiting for approval");
  const others = await board(someoneElse);
  expect(others).not.toContain("Guest idea");
  expect(others).not.toContain("Waiting for approval");
});
