import { prisma } from "@tuti/db";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, onTestFinished, test, vi } from "vitest";

import { CommentList } from "@/components/comments";
import { MESSAGES } from "@tuti/shared/messages";

import { shipsNext, SubscribeButton } from "@/components/subscribe-button";
import { VoterFaces } from "@/components/voter-faces";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { actAs, createProject, onPortal, onPortalHost, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";

import PostPage, { generateMetadata } from "./page";

/** The props of the first element of component `type` in the page's tree (components in it aren't run). */
function propsOf<P>(node: ReactNode, type: (props: P) => ReactNode): P | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = propsOf(child, type);
      if (found) {
        return found;
      }
    }
    return undefined;
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return undefined;
  }
  return node.type === type ? (node.props as P) : propsOf(node.props.children, type);
}

/** The text of the page's tree (components in it aren't run; the page header's back link and title are read too). */
const textOf = (node: ReactNode): string =>
  Array.isArray(node)
    ? node.map(textOf).join("")
    : isValidElement<{ back?: ReactNode; title?: ReactNode; children?: ReactNode }>(node)
      ? textOf([node.props.back, node.props.title, node.props.children])
      : typeof node === "string" || typeof node === "number"
        ? String(node)
        : "";

test("a portal post says when the team expects it, from this month on; not a month that's passed, nor once it's completed or closed", async () => {
  // Mid-month, so the test and the page agree on this month (only Date is faked: the database's timers run).
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(Date.UTC(2026, 10, 15, 12)) });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const now = new Date();
  // Months from this one, as the team's ETA saves them (a month's first day, UTC).
  const month = (from: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + from));
  const label = (date: Date) => date.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const post = await prisma.post.create({
    data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode", body: "", status: "PLANNED", eta: month(1) },
  });
  actAs(null);
  const shown = async () =>
    textOf(await PostPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests", post: "dark-mode-1" }), searchParams: Promise.resolve({}) } as never));

  expect(await shown()).toContain(`Expected ${label(month(1))}`);
  // This month: still to come.
  await prisma.post.update({ where: { id: post.id }, data: { eta: month(0) } });
  expect(await shown()).toContain(`Expected ${label(month(0))}`);
  // Last month, and the post still Planned: a missed date isn't shown.
  await prisma.post.update({ where: { id: post.id }, data: { eta: month(-1) } });
  expect(await shown()).not.toContain("Expected");
  // Shipped or closed: nothing left to expect, whatever the month.
  for (const status of ["COMPLETED", "CLOSED"] as const) {
    await prisma.post.update({ where: { id: post.id }, data: { eta: month(1), status } });
    expect(await shown()).not.toContain("Expected");
  }
});

test("a portal post's history has its status changes and when, not who made them or how many were emailed; five of its voters' faces, the latest first", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const ada = await signUp("Ada");
  const post = await prisma.post.create({
    data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: ada.id, number: 1, title: "Dark mode", body: "", status: "PLANNED", voteCount: 6 },
  });
  await prisma.postEvent.create({ data: { postId: post.id, actorId: owner.id, from: "OPEN", to: "PLANNED", emailed: 3 } });
  // Six voters, a day apart: Ada first (their initials tell them apart).
  for (const [n, name] of ["Ada", "Bo", "Cy", "Di", "Ed", "Flo"].entries()) {
    const voter = await signUp(name);
    await prisma.vote.create({ data: { postId: post.id, userId: voter.id, projectId: project.id, createdAt: new Date(Date.UTC(2026, 9, n + 1)) } });
  }

  actAs(null);
  const page = await PostPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests", post: "dark-mode-1" }), searchParams: Promise.resolve({}) } as never);

  const events = propsOf(page, CommentList)!.events!;
  expect(events).toEqual([{ id: expect.any(String), from: "OPEN", to: "PLANNED", createdAt: expect.any(Date) }]);
  const voters = propsOf(page, VoterFaces)!;
  // All six counted; five faces, the latest first.
  expect(voters.count).toBe(6);
  // Beside the faces "+1 more" (the count is on the vote pill); for screen readers, which skip the faces, the whole sentence.
  const label = renderToStaticMarkup(voters.label as ReactElement);
  expect(label).toContain('<span aria-hidden="true">+1 more</span>');
  expect(label).toContain('<span class="sr-only">6 people want this</span>');
  // Faces only: their initials, no names or ids in the page's data (a vote isn't signed).
  expect(voters.voters.map((voter) => voter.name)).toEqual(["F", "E", "D", "C", "B"]);
  expect(JSON.stringify(voters.voters)).not.toMatch(/Flo|Ed|Di|Cy|Bo/);
});

test("a team member's comment is the team's, with its badge, unless they wrote it signed in on a portal (a reader's then)", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode", body: "" } });
  await prisma.comment.create({ data: { projectId: project.id, postId: post.id, authorId: owner.id, body: "From the app" } });
  await prisma.comment.create({ data: { projectId: project.id, postId: post.id, authorId: owner.id, body: "From the portal", asReader: true } });

  actAs(null);
  const page = await PostPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests", post: "dark-mode-1" }), searchParams: Promise.resolve({}) } as never);
  const shown = textOf(CommentList(propsOf(page, CommentList)!));
  expect(shown.match(/Team/g)).toHaveLength(1);
});

test("Subscribe is there while a post may still ship, signed out and for people its email reaches (who posted, voted or commented already follow); not for an unverified address, someone already told it shipped, nor on a completed or closed post", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const post = await prisma.post.create({
    data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode", body: "" },
  });
  const [verified, unverified] = [await signUp("Verified"), await signUp("Unverified", undefined, { verified: false })];
  const subscribe = async () =>
    propsOf(
      await PostPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests", post: "dark-mode-1" }), searchParams: Promise.resolve({}) } as never),
      SubscribeButton,
    );

  actAs(null);
  expect(await subscribe()).toMatchObject({ signedIn: false });
  actAs(verified);
  expect(await subscribe()).toMatchObject({ signedIn: true, subscribed: false, following: false });
  // Voting with a subscription, they hear anyway: following, so the line, not a toggle.
  await prisma.postSubscription.create({ data: { postId: post.id, userId: verified.id } });
  await prisma.vote.create({ data: { postId: post.id, userId: verified.id, projectId: project.id } });
  expect(await subscribe()).toMatchObject({ subscribed: true, following: true });
  await prisma.vote.deleteMany({ where: { postId: post.id, userId: verified.id } });
  await prisma.postSubscription.deleteMany({ where: { postId: post.id, userId: verified.id } });
  // Commenting, they hear anyway (as its author and voters do).
  await prisma.comment.create({ data: { postId: post.id, projectId: project.id, authorId: verified.id, body: "Me too" } });
  expect(await subscribe()).toMatchObject({ following: true });
  actAs(owner);
  // The team isn't emailed: no Subscribe.
  expect(await subscribe()).toBeUndefined();
  actAs(verified);
  // Not verified: signed in on the portal, as signing in on the app needs a verified address.
  actAs(unverified);
  await onPortal(unverified, project);
  expect(await subscribe()).toBeUndefined();
  // As voting: signed in through another project's single sign-on, they can't act here, so it says sign in.
  const fromSso = await signUp("From another app");
  await prisma.user.update({ where: { id: fromSso.id }, data: { emailVerified: true } });
  await prisma.ssoIdentity.create({ data: { projectId: (await createProject(owner)).id, externalId: "user-1", userId: fromSso.id } });
  actAs(fromSso);
  expect(await subscribe()).toMatchObject({ signedIn: false });
  // Told it shipped, then reopened: no email comes again, so neither the button nor the line (a claim not sent yet changes nothing).
  await prisma.shippedEmail.create({ data: { postId: post.id, userId: verified.id } });
  actAs(verified);
  expect(await subscribe()).toMatchObject({ signedIn: true });
  await prisma.shippedEmail.update({ where: { postId_userId: { postId: post.id, userId: verified.id } }, data: { sentAt: new Date() } });
  expect(await subscribe()).toBeUndefined();
  // Not for others.
  actAs(null);
  expect(await subscribe()).toMatchObject({ signedIn: false });
  for (const status of ["COMPLETED", "CLOSED"] as const) {
    await prisma.post.update({ where: { id: post.id }, data: { status } });
    actAs(verified);
    expect(await subscribe()).toBeUndefined();
    actAs(null);
    expect(await subscribe()).toBeUndefined();
  }
});

test("Subscribe and \"You'll hear as it moves forward and when it ships.\" follow the Account's switches: its author by Posts I wrote, everyone else by Posts I voted on or follow", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const verified = async (name: string) => {
    const user = await signUp(name);
    await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
    return user;
  };
  const [ada, bo, cy] = [await verified("Ada"), await verified("Bo"), await verified("Cy")];
  // Ada wrote it (and voted for it, as writing one does); Bo voted; Cy didn't.
  const post = await prisma.post.create({
    data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: ada.id, number: 1, title: "Dark mode", body: "", voteCount: 2 },
  });
  for (const user of [ada, bo]) {
    await prisma.vote.create({ data: { postId: post.id, userId: user.id, projectId: project.id } });
  }
  const subscribe = async () =>
    propsOf(
      await PostPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests", post: "dark-mode-1" }), searchParams: Promise.resolve({}) } as never),
      SubscribeButton,
    );
  const choose = (userId: string, ownPosts: boolean, followedPosts: boolean) =>
    prisma.emailPreference.upsert({
      where: { userId_projectId: { userId, projectId: project.id } },
      create: { userId, projectId: project.id, ownPosts, followedPosts },
      update: { ownPosts, followedPosts },
    });

  // Its author: "Posts I wrote" off, the shipped email won't come, so no line (though their vote is on it).
  await choose(ada.id, false, true);
  actAs(ada);
  expect(await subscribe()).toBeUndefined();
  // Only "Posts I voted on or follow" off: still told, as their own post.
  await choose(ada.id, true, false);
  expect(await subscribe()).toMatchObject({ following: true });

  // A voter: "Posts I voted on or follow" off, neither the line nor Subscribe; only "Posts I wrote" off changes nothing here.
  await choose(bo.id, true, false);
  actAs(bo);
  expect(await subscribe()).toBeUndefined();
  await choose(bo.id, false, true);
  expect(await subscribe()).toMatchObject({ following: true });

  // Not voting: Subscribe would follow it, which that switch turns off, so it isn't offered.
  await choose(cy.id, true, false);
  actAs(cy);
  expect(await subscribe()).toBeUndefined();
  await choose(cy.id, true, true);
  expect(await subscribe()).toMatchObject({ signedIn: true, following: false });
});

test("a public post on a Team only board doesn't name the board to readers: not in its way back, nor in its details", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const board = await prisma.board.create({ data: { projectId: project.id, slug: "escalations", name: "Enterprise escalations", postVisibility: "TEAM" } });
  await prisma.post.create({
    data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: 1, title: "Dark mode", body: "", visibility: "PUBLIC" },
  });
  const shown = async () =>
    textOf(await PostPage({ params: Promise.resolve({ project: project.slug, board: "escalations", post: "dark-mode-1" }), searchParams: Promise.resolve({}) } as never));

  actAs(null);
  const read = await shown();
  expect(read).toContain("Dark mode");
  expect(read).not.toContain("Enterprise escalations");
  // The team sees where it is.
  actAs(owner);
  expect(await shown()).toContain("Enterprise escalations");
});

test("a post address ending in -0 is a missing post (404), its metadata none, never a server error", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const params = Promise.resolve({ project: project.slug, board: "feature-requests", post: "dark-mode-0" });
  actAs(null);
  await expect(generateMetadata({ params } as never)).resolves.toEqual({});
  await expect(PostPage({ params, searchParams: Promise.resolve({}) } as never)).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
});

test("Subscribe's line promises only what's still to come for the post: its moves forward and shipping, then shipping once it's in progress", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const lines: Record<string, string> = {};
  for (const [number, status] of [
    [1, "OPEN"],
    [2, "PLANNED"],
    [3, "IN_PROGRESS"],
    [4, "UNDER_REVIEW"],
  ] as const) {
    await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number, title: "Dark mode", body: "", status } });
    // Signed out: Subscribe, with its line under it.
    actAs(null);
    const props = propsOf(
      await PostPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests", post: `dark-mode-${number}` }), searchParams: Promise.resolve({}) } as never),
      SubscribeButton,
    );
    lines[status] = shipsNext(props!.status) ? MESSAGES.en.feedback.emailWhenShips : MESSAGES.en.feedback.emailAsMoves;
  }
  expect(lines).toEqual({
    OPEN: "Get an email as it moves forward and when it ships.",
    PLANNED: "Get an email as it moves forward and when it ships.",
    IN_PROGRESS: "Get an email when it ships.",
    UNDER_REVIEW: "Get an email as it moves forward and when it ships.",
  });
  // The line for someone who hears anyway follows it too.
  expect(shipsNext("IN_PROGRESS") ? MESSAGES.en.feedback.hearWhenShips : MESSAGES.en.feedback.hearAsMoves).toBe("You'll hear when it ships.");
});

test("a post's read (feedback.portalPost, open to any reader at /api/trpc) gives no one's id, nor a Team only board's name to someone not on the team", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const [reader, someone] = [await signUp("Reader"), await signUp("Someone")];
  // A public post on a Team only board, the team's owner assigned, a reader's comment, and a similar idea by someone else.
  const board = await prisma.board.create({ data: { projectId: project.id, slug: "roadmap-notes", name: "Secret notes", description: "What we plan next", postVisibility: "TEAM" } });
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, ownerId: owner.id, number: 70, title: "Dark mode", body: "" } });
  await prisma.comment.create({ data: { projectId: project.id, postId: post.id, authorId: reader.id, body: "Me too" } });
  await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: someone.id, number: 71, title: "Dark mode for the editor", body: "" } });
  onPortalHost(project.slug);
  actAs(null);
  const read = JSON.stringify(await createCaller(await requestContext(new Headers({ host: request.host }))).feedback.portalPost({ project: project.slug, number: 70 }));
  expect(read).toContain("Dark mode");
  for (const hidden of [owner.id, reader.id, someone.id, "Secret notes", "What we plan next"]) {
    expect(read).not.toContain(hidden);
  }
});
