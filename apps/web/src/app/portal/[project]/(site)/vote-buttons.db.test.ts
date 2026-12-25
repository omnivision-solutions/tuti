import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { placeholderEmail } from "@tuti/jobs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { readerGuestKey } from "@/server/auth/visitor-session";
import { createComment, createPost } from "@/server/operations/create";
import { call } from "@/test/call";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { actAs, createProject, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";

import BoardPage from "./feedback/[board]/page";
import PostPage from "./feedback/[board]/[post]/page";
import RoadmapPage from "./roadmap/page";
import FeedbackOverview from "./feedback/page";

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
  // Its Reply and Like are links to sign in too, signed out.
  await call(createComment, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { number: post.number, body: "On its way" });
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
    // None for crawlers to follow: past sign-in, each /continue is a new address.
    expect(html.match(/<a [^>]*href="\/sign-in[^>]*>/g)!.filter((link) => !link.includes('rel="nofollow"'))).toEqual([]);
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

/** A guest on a board and Feedback's overview (server/guests.ts, by the portal's reader cookie): they vote and post, and see their own held post. */
test("with guests on, a board and the overview vote as a guest, and a guest's held post says it's waiting to them alone, who may vote on it and open it", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  await call(createPost, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { board: "feature-requests", title: "Dark mode" });
  const render = async (page: (props: never) => Promise<React.ReactNode>, params: object, cookie?: string) => {
    request.cookie = cookie ? `tuti_reader=${cookie}` : "";
    return renderToStaticMarkup(await page({ params: Promise.resolve({ project: project.slug, ...params }), searchParams: Promise.resolve({}) } as never));
  };
  const board = (cookie?: string) => render(BoardPage, { board: "feature-requests" }, cookie);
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
  // Feedback's overview (two boards) the same.
  await prisma.board.create({ data: { projectId: project.id, slug: "bugs", name: "Bugs" } });
  const overview = await render(FeedbackOverview, {});
  expect(overview).not.toMatch(signInToVote);
  expect(overview.match(voteButton)![0]).not.toContain(' disabled=""');

  // Sam's post is held (guests' are): theirs to see, saying so; nobody else's.
  const asSam = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${sam}` })));
  const posted = await asSam.posts.create({ project: project.slug, board: "feature-requests", title: "Guest idea", guest: { name: "Sam" } });
  expect(posted.held).toBe(true);
  const own = await board(sam);
  expect(own).toContain("Guest idea");
  expect(own).toContain("Waiting for approval");
  const others = await board(someoneElse);
  expect(others).not.toContain("Guest idea");
  expect(others).not.toContain("Waiting for approval");
  // The overview's top ideas too.
  expect(await render(FeedbackOverview, {}, sam)).toContain("Waiting for approval");
  expect(await render(FeedbackOverview, {}, someoneElse)).not.toContain("Guest idea");
  // A guest who has only uploaded an image (guestUser's "upload") is still asked their name and email.
  const uploader = randomUUID();
  const uploaderKey = readerGuestKey(uploader)!;
  await prisma.user.create({ data: { id: randomUUID(), name: "Guest", email: placeholderEmail(project.id, uploaderKey, "guest"), guestProjectId: project.id, guestKey: uploaderKey } });
  const asUploader = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${uploader}` })));
  await expect(asUploader.feedback.portalBoard({ project: project.slug, board: "feature-requests" })).resolves.toMatchObject({ guests: true, guest: false });
  // Theirs to take their vote back from, and to open.
  await expect(asSam.votes.set({ project: project.slug, number: posted.number, voted: false })).resolves.toMatchObject({ votes: 0 });
  expect(await render(PostPage, { board: "feature-requests", post: `guest-idea-${posted.number}` }, sam)).toContain("Guest idea");
});

/** A guest on a post's page: they vote and comment as one, asked their name and email the first time, and see their own held comment. */
test("with guests on, a post's page votes and comments as a guest, asking a name and email once, and a held comment says it's waiting to its author alone", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const post = await call(createPost, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { board: "feature-requests", title: "Dark mode" });
  const page = async (cookie?: string) => {
    request.cookie = cookie ? `tuti_reader=${cookie}` : "";
    return renderToStaticMarkup(
      await PostPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests", post: `dark-mode-${post.number}` }), searchParams: Promise.resolve({}) } as never),
    );
  };
  const [sam, someoneElse] = [randomUUID(), randomUUID()];
  actAs(null);

  // Off, as a project starts: signing in to vote and to comment.
  const off = await page(sam);
  expect(off).toMatch(/<a aria-label="Upvote \(1 vote\), sign in to vote"/);
  expect(off).toContain("Sign in to comment and vote.");
  expect(off).not.toContain("Name (optional)");

  await prisma.project.update({ where: { id: project.id }, data: { guestsOn: true, moderation: "GUESTS", moderateComments: true } });
  // A first visit: Upvote votes, and the comment box asks their name and email (both optional).
  const first = await page();
  expect(first.match(/<button[^>]*aria-label="Upvote \(1 vote\)"[^>]*>/)![0]).not.toContain(' disabled=""');
  expect(first).not.toContain("Sign in to comment and vote.");
  expect(first).toContain("Name (optional)");
  expect(first).toContain("Email (optional)");

  // An image pasted first makes the guest (guestUser's "upload"), with nothing typed yet: still asked.
  const key = readerGuestKey(sam)!;
  await prisma.user.create({ data: { id: randomUUID(), name: "Guest", email: placeholderEmail(project.id, key, "guest"), guestProjectId: project.id, guestKey: key } });
  expect(await page(sam)).toContain("Name (optional)");

  // Sam votes and comments: the vote is theirs on the page, the comment is held and says so to them alone.
  const asSam = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${sam}` })));
  await asSam.votes.set({ project: project.slug, number: post.number, voted: true, guest: { name: "Sam" } });
  const commented = await asSam.comments.create({ project: project.slug, number: post.number, body: "Me too, please" });
  expect(commented).toMatchObject({ held: true });
  const own = await page(sam);
  expect(own).toMatch(/<button[^>]*aria-label="Upvoted \(2 votes\)"/);
  expect(own).toContain("Me too, please");
  expect(own).toContain("Waiting for approval");
  // Known now: not asked again.
  expect(own).not.toContain("Name (optional)");
  // A name given, then the vote taken back: known still, not asked again.
  const riley = randomUUID();
  const asRiley = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${riley}` })));
  await asRiley.votes.set({ project: project.slug, number: post.number, voted: true, guest: { name: "Riley" } });
  await asRiley.votes.set({ project: project.slug, number: post.number, voted: false });
  expect(await page(riley)).not.toContain("Name (optional)");
  // An email alone given, then the vote taken back: known too.
  const sky = randomUUID();
  const asSky = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${sky}` })));
  await asSky.votes.set({ project: project.slug, number: post.number, voted: true, guest: { email: "e2e-sky@example.com" } });
  await asSky.votes.set({ project: project.slug, number: post.number, voted: false });
  expect(await page(sky)).not.toContain("Name (optional)");
  // Neither given, a vote kept: known by what they did.
  const quinn = randomUUID();
  const asQuinn = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${quinn}` })));
  await asQuinn.votes.set({ project: project.slug, number: post.number, voted: true, guest: {} });
  expect(await page(quinn)).not.toContain("Name (optional)");
  // Neither given, only a comment, or only a post: known by what they did too.
  const pat = randomUUID();
  const asPat = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${pat}` })));
  await asPat.comments.create({ project: project.slug, number: post.number, body: "Same here" });
  expect(await page(pat)).not.toContain("Name (optional)");
  const kim = randomUUID();
  const asKim = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${kim}` })));
  // Posting votes for it too: taken back, so only the post is left.
  const offline = await asKim.posts.create({ project: project.slug, board: "feature-requests", title: "Offline mode", guest: {} });
  await asKim.votes.set({ project: project.slug, number: offline.number, voted: false });
  expect(await page(kim)).not.toContain("Name (optional)");
  const others = await page(someoneElse);
  expect(others).not.toContain("Me too, please");
  expect(others).not.toContain("Waiting for approval");
});

/** The roadmap's cards, as the board's: with guests on, a guest's vote button, and their own votes shown as theirs. */
test("with guests on, the roadmap's vote buttons vote as a guest, and show the guest's own votes", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const post = await call(createPost, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { board: "feature-requests", title: "Dark mode" });
  await prisma.post.updateMany({ where: { projectId: project.id, number: post.number }, data: { status: "PLANNED" } });
  const roadmap = async (cookie?: string) => {
    request.cookie = cookie ? `tuti_reader=${cookie}` : "";
    return renderToStaticMarkup(await RoadmapPage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({}) } as never));
  };
  const sam = randomUUID();

  // Off: signing in to vote, on the cards and under the title.
  expect(await roadmap(sam)).toContain(">Sign in</a> to vote");

  await prisma.project.update({ where: { id: project.id }, data: { guestsOn: true } });
  const before = await roadmap();
  expect(before).not.toMatch(/<a aria-label="Sign in to vote/);
  expect(before).not.toContain(">Sign in</a> to vote");
  expect(before.match(/<button[^>]*aria-label="Upvote \(1 vote\)"[^>]*>/)![0]).not.toContain(' disabled=""');

  // Sam votes as a guest: their roadmap shows it as theirs; someone else's doesn't.
  const asSam = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${sam}` })));
  await asSam.votes.set({ project: project.slug, number: post.number, voted: true, guest: { name: "Sam" } });
  expect(await roadmap(sam)).toMatch(/<button[^>]*aria-label="Remove vote \(2 votes\)"/);
  expect(await roadmap(randomUUID())).toMatch(/<button[^>]*aria-label="Upvote \(2 votes\)"/);
});
