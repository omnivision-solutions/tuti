import { prisma } from "@tuti/db";
import { expect, test } from "vitest";

import UnsubscribePage from "@/app/portal/[project]/(site)/unsubscribe/page";
import { actAs, createProject, onPortal, onPortalHost, signUp } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { requestContext } from "../trpc/context";
import { createCaller } from "../trpc/server";

/** A caller as a request to /api/trpc on the portal's address, with whoever actAs signed in. */
const caller = async () => createCaller(await requestContext(new Headers({ host: request.host, ...(request.cookie && { cookie: request.cookie }) })));

test("the Account page's read (open to any reader at /api/trpc) gives the signed-in reader their own, and no one's id nor the changelog's unsubscribe token; signed out, no one's", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const reader = await signUp("Reader");
  await prisma.user.update({ where: { id: reader.id }, data: { emailVerified: true } });
  const board = await prisma.board.findFirstOrThrow({ where: { projectId: project.id }, select: { id: true } });
  const mine = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: reader.id, number: 1, title: "Dark mode", body: "" } });
  const theirs = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: 2, title: "Single sign-on", body: "" } });
  await prisma.vote.create({ data: { postId: theirs.id, userId: reader.id, projectId: project.id } });
  const subscriber = await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: reader.email.toLowerCase(), confirmedAt: new Date() } });

  actAs(null);
  expect(await (await caller()).account.portal({})).toMatchObject({ user: null, preferences: null, changelog: null, posts: [], votes: [] });

  actAs(reader);
  const read = await (await caller()).account.portal({});
  expect(read).toMatchObject({
    user: { name: "Reader", email: reader.email },
    posts: [{ number: 1, title: "Dark mode" }],
    votes: [{ number: 2, title: "Single sign-on" }],
    changelog: { email: reader.email.toLowerCase(), proven: true },
  });
  const text = JSON.stringify(read);
  for (const id of [owner.id, reader.id, project.id, mine.id, theirs.id, board.id, subscriber.id, subscriber.token]) {
    expect(text).not.toContain(id);
  }
});

test("the sign-in page's read names where single sign-on sends people, never its secret", async () => {
  const project = await createProject(await signUp("Owner"));
  onPortalHost(project.slug);
  await prisma.project.update({ where: { id: project.id }, data: { ssoSecret: "sso-secret-never-shown", ssoSignInUrl: "https://app.example/login" } });
  actAs(null);
  const read = await (await caller()).portal.signIn({});
  expect(read).toEqual({ name: project.name, private: false, sso: "https://app.example/login", keepPage: false, refused: null, unverified: false, signedIn: false });
  expect(JSON.stringify(read)).not.toContain("sso-secret-never-shown");
});

test("an unsubscribe link with a NUL in its token is a broken link, never a server error", async () => {
  const project = await createProject(await signUp("Owner"));
  onPortalHost(project.slug);
  const page = UnsubscribePage({ params: Promise.resolve({ project: project.slug }), searchParams: Promise.resolve({ token: "a\u0000b.c" }) } as never);
  await expect(page).resolves.toBeTruthy();
});

test("Account gives someone a private portal won't let read none of its posts, not even their own, until they may read it", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const reader = await signUp("Reader");
  await prisma.user.update({ where: { id: reader.id }, data: { emailVerified: true } });
  const board = await prisma.board.findFirstOrThrow({ where: { projectId: project.id }, select: { id: true } });
  // Written and voted on while the portal was public.
  await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: reader.id, number: 1, title: "Dark mode", body: "" } });
  const theirs = await prisma.post.create({ data: { projectId: project.id, boardId: board.id, authorId: owner.id, number: 2, title: "Single sign-on", body: "" } });
  await prisma.vote.create({ data: { postId: theirs.id, userId: reader.id, projectId: project.id } });
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  actAs(reader);
  const refused = await (await caller()).account.portal({});
  expect(refused).toMatchObject({ user: { name: "Reader" }, posts: [], votes: [], boards: false });
  expect(JSON.stringify(refused)).not.toContain("Dark mode");

  // Once the team adds them, theirs again.
  await prisma.portalReader.create({ data: { projectId: project.id, email: reader.email.toLowerCase() } });
  await onPortal(reader, project);
  expect(await (await caller()).account.portal({})).toMatchObject({ posts: [{ title: "Dark mode" }], votes: [{ title: "Single sign-on" }], boards: true });
});
