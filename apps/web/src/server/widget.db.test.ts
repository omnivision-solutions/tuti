import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { SignJWT } from "jose";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { WIDGET_PANEL } from "@/lib/portal-base";
import { generateSsoSecret } from "@/server/auth/sso";
import { widgetToken } from "@/server/auth/widget-session";
import { requestContext } from "@/server/trpc/context";
import { createCaller } from "@/server/trpc/server";
import { actAs, callerAs, createProject, findSimilarPosts, onPortal, onPortalHost, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";
import { widgetCreatePost } from "@/test/posting";

import { WIDGET_READER_COOKIE } from "./auth/portal-readers";
import { currentReader } from "./portal-access";
import {
  widgetBoards,
  widgetIdeaNews,
  widgetIdeas,
  widgetReact,
  widgetReacted,
  widgetSignIn,
} from "@/test/widget-panel";

/**
 * A vote from the widget's panel, as it sends it: votes.set through /api/trpc's context, as the widget's person
 * (`Authorization: Widget <token>`), else the portal's own cookie session. The votes after, or the refusal's message.
 */
async function widgetVote(projectSlug: string, token: string | null, postId: string, voted: boolean): Promise<{ votes?: number; error?: string }> {
  // The panel names one of this project's posts by its number; another's isn't one of them.
  const found = await prisma.post.findFirst({ where: { id: postId, project: { slug: projectSlug } }, select: { number: true } });
  // From the panel's own page (the portal's host): the browser says it's same-origin.
  const headers = new Headers({
    host: `${projectSlug}.localhost:3100`,
    "sec-fetch-site": "same-origin",
    ...(token && { authorization: `Widget ${token}` }),
    ...(request.cookie && { cookie: request.cookie }),
  });
  return createCaller(await requestContext(headers))
    .votes.set({ project: projectSlug, number: found?.number ?? 999_999, voted })
    .then(
      (result) => ({ votes: result.votes }),
      (error: Error) => ({ error: error.message }),
    );
}

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let secret: string;

beforeEach(async () => {
  actAs(null);
  owner = await signUp();
  project = await createProject(owner);
  secret = generateSsoSecret();
  await prisma.project.update({ where: { id: project.id }, data: { ssoSecret: secret } });
});

/** A sign-in token from the project's own app, as its server would make it. */
function ssoToken(sub = `user-${randomUUID()}`, key = secret, name: string | null = "Ada from the app") {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ sub, jti: randomUUID(), ...(name && { name }), email: `e2e-${randomUUID()}@example.com` })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(new TextEncoder().encode(key));
}

const form = (title: string) => {
  const data = new FormData();
  data.set("boardSlug", "feature-requests");
  data.set("title", title);
  return data;
};

test("the widget trades an SSO token for its own, once, and posts as that person", async () => {
  const jwt = await ssoToken("app-user-1");
  const signedIn = await widgetSignIn(project.slug, jwt);
  // With their account's id and the email the app gave, which "Ask a person" starts with.
  const user = await prisma.ssoIdentity.findFirstOrThrow({ where: { externalId: "app-user-1" }, select: { userId: true } });
  expect(signedIn).toEqual({ id: user.userId, token: expect.any(String), name: "Ada from the app", named: true, email: expect.stringMatching(/^e2e-.*@example\.com$/) });
  expect(await widgetSignIn(project.slug, jwt)).toEqual({ error: "Couldn't sign you in" }); // used once

  const { token } = signedIn as { token: string };
  expect(await widgetCreatePost(project.slug, token, {}, form("Dark mode"))).toEqual({});
  const post = await prisma.post.findFirstOrThrow({
    where: { projectId: project.id, title: "Dark mode" },
    select: { author: { select: { name: true, ssoIdentity: { select: { externalId: true } } } } },
  });
  expect(post.author).toEqual({ name: "Ada from the app", ssoIdentity: { externalId: "app-user-1" } });
});

test("without a name from the app, the name made up from their email isn't one to greet them by", async () => {
  expect(await widgetSignIn(project.slug, await ssoToken("app-user-2", secret, null))).toMatchObject({ name: expect.stringMatching(/^e2e-/), named: false });
});

test("tokens that aren't this project's sign nobody in and post nothing", async () => {
  expect(await widgetSignIn(project.slug, await ssoToken(undefined, generateSsoSecret()))).toEqual({ error: "Couldn't sign you in" });
  expect(await widgetSignIn(project.slug, "not-a-jwt")).toEqual({ error: "Couldn't sign you in" });

  // A widget token from another project, or a made-up one, can't post here.
  const other = await createProject(await signUp());
  const otherSecret = generateSsoSecret();
  await prisma.project.update({ where: { id: other.id }, data: { ssoSecret: otherSecret } });
  const elsewhere = (await widgetSignIn(other.slug, await ssoToken(undefined, otherSecret))) as { token: string };
  expect(await widgetCreatePost(project.slug, elsewhere.token, {}, form("Sneaky"))).toEqual({ error: "Sign in again" });
  expect(await widgetCreatePost(project.slug, "made.up.token", {}, form("Sneaky"))).toEqual({ error: "Sign in again" });
  expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(0);
});

test("without SSO set up, the widget says so", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { ssoSecret: null } });
  expect(await widgetSignIn(project.slug, await ssoToken())).toEqual({ error: "Single sign-on isn't set up for this project" });
});

/** A post on `in`'s first board (or `board`), `daysAgo` old. */
let posts = 0;
const post = (title: string, data: { daysAgo?: number; voteCount?: number; status?: "COMPLETED" | "IN_PROGRESS"; authorId?: string; in?: typeof project; board?: string } = {}) => {
  const where = data.in ?? project;
  return prisma.post.create({
    data: {
      projectId: where.id,
      boardId: data.board ?? where.boards[0]!.id,
      authorId: data.authorId ?? owner.id,
      number: ++posts,
      title,
      body: "",
      voteCount: data.voteCount ?? 0,
      status: data.status,
      createdAt: new Date(Date.now() - (data.daysAgo ?? 0) * 86_400_000),
    },
  });
};

test("the widget lists the project's trending ideas, not shipped ones nor other projects', with its person's votes; Mine is what they posted or voted for", async () => {
  const fan = await signUp("Fan");
  await post("Old favourite", { daysAgo: 30, voteCount: 5 });
  const newHit = await post("New hit", { daysAgo: 2, voteCount: 1 });
  await prisma.vote.create({ data: { postId: newHit.id, userId: fan.id, projectId: project.id } });
  await post("Shipped", { daysAgo: 1, voteCount: 9, status: "COMPLETED", authorId: fan.id });
  await post("Elsewhere", { voteCount: 50, in: await createProject(await signUp()) });
  // Every board's, not only the one the widget posts to.
  const bugs = await prisma.board.create({ data: { projectId: project.id, slug: "bugs", name: "Bugs" } });
  const crash = await post("Crash on save", { daysAgo: 3, voteCount: 2, board: bugs.id });

  // This week's votes first, then the most votes; signed out, none of them voted for.
  const titles = (ideas: { title: string }[]) => ideas.map((idea) => idea.title);
  const signedOut = await widgetIdeas(project.slug, null);
  expect(titles(signedOut)).toEqual(["New hit", "Old favourite", "Crash on save"]);
  expect(signedOut.find((idea) => idea.title === "Crash on save")?.board).toEqual({ slug: "bugs" });
  expect(signedOut.every((idea) => !idea.voted)).toBe(true);
  expect(await widgetIdeas(project.slug, null, true)).toEqual([]);

  // As the person the customer's page signed in, or the portal's own signed-in user.
  const token = widgetToken(project.id, fan.id);
  expect((await widgetIdeas(project.slug, token)).map((idea) => [idea.title, idea.voted])).toEqual([
    ["New hit", true],
    ["Old favourite", false],
    ["Crash on save", false],
  ]);
  expect(titles(await widgetIdeas(project.slug, token, true))).toEqual(["Shipped", "New hit"]);
  // Voted for, the other board's idea is theirs too.
  expect(await widgetVote(project.slug, token, crash.id, true)).toEqual({ votes: 3 });
  expect(titles(await widgetIdeas(project.slug, token, true))).toEqual(["Shipped", "New hit", "Crash on save"]);
  actAs(fan);
  expect(titles(await widgetIdeas(project.slug, null, true))).toEqual(["Shipped", "New hit", "Crash on save"]);
});

test("the widget lists one board's ideas or every board's, in Trending, Top or New order; Mine on one board; a board they can't see has none", async () => {
  const fan = await signUp("Fan");
  const bugs = await prisma.board.create({ data: { projectId: project.id, slug: "bugs", name: "Bugs", postButton: "Report a bug", titlePlaceholder: "What broke?" } });
  const team = await prisma.board.create({ data: { projectId: project.id, slug: "roadmap-notes", name: "Notes", postVisibility: "TEAM" } });
  await post("Old favourite", { daysAgo: 30, voteCount: 5 });
  await post("New hit", { daysAgo: 2, voteCount: 1 });
  const crash = await post("Crash on save", { daysAgo: 3, voteCount: 2, board: bugs.id });
  await post("Typo", { daysAgo: 1, voteCount: 0, board: bugs.id });
  await post("Fixed crash", { daysAgo: 1, voteCount: 7, board: bugs.id, status: "COMPLETED" });
  await post("For the team", { voteCount: 9, board: team.id });
  await prisma.post.updateMany({ where: { title: "For the team" }, data: { visibility: "TEAM" } });
  await prisma.vote.create({ data: { postId: crash.id, userId: fan.id, projectId: project.id } });
  const titles = async (...args: Parameters<typeof widgetIdeas>) => (await widgetIdeas(...args)).map((idea) => idea.title);

  // Every board's by default (Trending: this week's votes first); one board's, its open ideas alone, in each order.
  expect(await titles(project.slug, null)).toEqual(["Crash on save", "Old favourite", "New hit", "Typo"]);
  expect(await titles(project.slug, null, false, { board: "bugs" })).toEqual(["Crash on save", "Typo"]);
  expect(await titles(project.slug, null, false, { board: "bugs", sort: "top" })).toEqual(["Crash on save", "Typo"]);
  expect(await titles(project.slug, null, false, { board: "bugs", sort: "new" })).toEqual(["Typo", "Crash on save"]);
  expect(await titles(project.slug, null, false, { sort: "top" })).toEqual(["Old favourite", "Crash on save", "New hit", "Typo"]);
  expect(await titles(project.slug, null, false, { sort: "new" })).toEqual(["Typo", "New hit", "Crash on save", "Old favourite"]);
  // Mine on one board: what they voted for there, done or not.
  const token = widgetToken(project.id, fan.id);
  expect(await titles(project.slug, token, true, { board: "bugs" })).toEqual(["Crash on save"]);
  expect(await titles(project.slug, token, true, { board: "feature-requests" })).toEqual([]);
  // A Team only board, one turned off, or none by that name: nothing, even for the team's own member in the widget.
  expect(await titles(project.slug, widgetToken(project.id, owner.id), false, { board: "roadmap-notes" })).toEqual([]);
  expect(await titles(project.slug, null, false, { board: "nope" })).toEqual([]);
  await prisma.board.update({ where: { id: bugs.id }, data: { off: true } });
  expect(await titles(project.slug, null, false, { board: "bugs" })).toEqual([]);
  await prisma.board.update({ where: { id: bugs.id }, data: { off: false } });

  // The panel's boards: those they see, each with its open ideas' count, its ideas' in each status (the done one too:
  // the status filter's) and its own words (null: the defaults).
  const [features, bugsBoard] = await widgetBoards(project.slug, null);
  expect(features).toEqual({ slug: "feature-requests", name: "Feature requests", lang: expect.anything(), count: 2, statuses: [{ status: "OPEN", count: 2 }], postButton: null, titlePlaceholder: null, detailsPlaceholder: null });
  expect(bugsBoard).toEqual({ slug: "bugs", name: "Bugs", lang: expect.anything(), count: 2, statuses: expect.any(Array), postButton: "Report a bug", titlePlaceholder: "What broke?", detailsPlaceholder: null });
  expect(bugsBoard!.statuses.toSorted((a, b) => a.status.localeCompare(b.status))).toEqual([{ status: "COMPLETED", count: 1 }, { status: "OPEN", count: 2 }]);
  // Feedback off: none.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["FEEDBACK"] } });
  expect(await widgetBoards(project.slug, null)).toEqual([]);
});

test("a private portal's widget lists ideas only to those who may read it", async () => {
  await post("Secret plan", { voteCount: 1 });
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  const outsider = await signUp("Outsider");
  await expect(widgetIdeas(project.slug, null)).rejects.toMatchObject({ code: "FORBIDDEN" });
  // A token isn't a way in: the panel reads a private portal by its reader cookie (see portal-access.ts).
  await expect(widgetIdeas(project.slug, widgetToken(project.id, outsider.id), true)).rejects.toMatchObject({ code: "FORBIDDEN" });
  actAs(outsider);
  await expect(widgetIdeas(project.slug, null)).rejects.toMatchObject({ code: "FORBIDDEN" });
  actAs(owner);
  expect((await widgetIdeas(project.slug, null)).map((idea) => idea.title)).toEqual(["Secret plan"]);
});

test("the widget votes as its person, and takes the vote back; nobody else's and not other projects' posts", async () => {
  const fan = await signUp("Fan");
  const idea = await post("Dark mode", { voteCount: 5 });
  const token = widgetToken(project.id, fan.id);
  expect(await widgetVote(project.slug, token, idea.id, true)).toEqual({ votes: 6 });
  expect(await widgetVote(project.slug, token, idea.id, true)).toEqual({ votes: 6 });
  expect(await prisma.vote.count({ where: { postId: idea.id, userId: fan.id } })).toBe(1);
  expect(await widgetVote(project.slug, token, idea.id, false)).toEqual({ votes: 5 });

  // The router's refusals: nobody, and a token that isn't one of ours.
  expect(await widgetVote(project.slug, null, idea.id, true)).toEqual({ error: "Sign in to do this" });
  expect(await widgetVote(project.slug, "made.up.token", idea.id, true)).toEqual({ error: "Sign in again" });
  const elsewhere = await post("Elsewhere", { in: await createProject(await signUp()) });
  expect(await widgetVote(project.slug, token, elsewhere.id, true)).toEqual({ error: expect.stringMatching(/^There's no post #/) });

  // On the portal's own site, its signed-in user.
  await onPortal(fan, project);
  actAs(fan);
  expect(await widgetVote(project.slug, null, idea.id, true)).toEqual({ votes: 6 });
  request.host = "";
});

test("similar ideas say whether whoever's asking voted for them: the widget's person, or the portal's signed-in user", async () => {
  vi.stubEnv("OPENAI_API_KEY", "");
  const fan = await signUp("Fan");
  const idea = await post("Dark mode for the dashboard", { voteCount: 1 });
  await prisma.vote.create({ data: { postId: idea.id, userId: fan.id, projectId: project.id } });
  const similar = async (token?: string) => (await findSimilarPosts(project.slug, "dark mode", token)).map((found) => [found.title, found.voted]);
  expect(await similar(widgetToken(project.id, fan.id))).toEqual([["Dark mode for the dashboard", true]]);
  expect(await similar("made.up.token")).toEqual([["Dark mode for the dashboard", false]]);
  expect(await similar()).toEqual([["Dark mode for the dashboard", false]]);
  actAs(fan);
  expect(await similar()).toEqual([["Dark mode for the dashboard", true]]);
});

test("a private portal's reader whose access the team takes away can't vote, post or react from the widget, though their token hasn't expired", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  const reader = await signUp("Reader");
  await prisma.user.update({ where: { id: reader.id }, data: { emailVerified: true } });
  const access = await prisma.portalReader.create({ data: { projectId: project.id, email: reader.email } });
  const idea = await post("Dark mode", { voteCount: 1 });
  const token = widgetToken(project.id, reader.id);
  expect(await widgetVote(project.slug, token, idea.id, true)).toEqual({ votes: 2 });

  await prisma.portalReader.delete({ where: { id: access.id } });
  expect(await widgetVote(project.slug, token, idea.id, false)).toEqual({ error: "You can't do this in this project" });
  expect(await widgetCreatePost(project.slug, token, {}, form("Sneaky"))).toEqual({ error: "You can't do this in this project" });
  expect(await prisma.post.count({ where: { projectId: project.id, title: "Sneaky" } })).toBe(0);
  expect((await prisma.post.findUniqueOrThrow({ where: { id: idea.id } })).voteCount).toBe(2);

  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Dark mode", publishedAt: new Date() } });
  expect(await widgetReact(project.slug, token, 1, "tada", true)).toHaveProperty("error");
  expect(await prisma.changelogReaction.count()).toBe(0);
});

test("the widget reacts to a published entry as its person, and says which reactions they left; not to drafts nor for nobody", async () => {
  const fan = await signUp("Fan");
  await prisma.changelogEntry.createMany({
    data: [
      { projectId: project.id, number: 1, title: "Dark mode", publishedAt: new Date() },
      { projectId: project.id, number: 2, title: "Draft", body: "Soon" },
    ],
  });
  const token = widgetToken(project.id, fan.id);
  expect(await widgetReacted(project.slug, token, 1)).toEqual([]);
  expect(await widgetReact(project.slug, token, 1, "tada", true)).toEqual({ reactions: { thumbs_up: 0, heart: 0, tada: 1 } });
  expect(await widgetReact(project.slug, token, 1, "heart", true)).toEqual({ reactions: { thumbs_up: 0, heart: 1, tada: 1 } });
  expect((await widgetReacted(project.slug, token, 1)).sort()).toEqual(["heart", "tada"]);
  expect(await widgetReact(project.slug, token, 1, "tada", false)).toEqual({ reactions: { thumbs_up: 0, heart: 1, tada: 0 } });
  expect(await widgetReacted(project.slug, token, 1)).toEqual(["heart"]);

  await expect(widgetReacted(project.slug, null, 1)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(await widgetReact(project.slug, null, 1, "tada", true)).toHaveProperty("error");
  expect(await widgetReact(project.slug, "made.up.token", 1, "tada", true)).toHaveProperty("error");
  expect(await widgetReact(project.slug, token, 2, "tada", true)).toEqual({ error: "There's no changelog entry #2" });
  expect(await prisma.changelogReaction.count()).toBe(1);

  // Without a token, on the portal's own site: its signed-in reader.
  const reader = await signUp("Reader");
  actAs(reader);
  expect(await widgetReact(project.slug, null, 1, "thumbs_up", true)).toEqual({ reactions: { thumbs_up: 1, heart: 1, tada: 0 } });
  expect(await widgetReacted(project.slug, null, 1)).toEqual(["thumbs_up"]);
});


/**
 * The widget panel's calls for comments, as it sends them: through /api/trpc's context, as the widget's person
 * (`Authorization: Widget <token>`), else the portal's own cookie session.
 */
async function panel(token: string | null) {
  const headers = new Headers({
    host: `${project.slug}.localhost:3100`,
    "sec-fetch-site": "same-origin",
    ...(token && { authorization: `Widget ${token}` }),
    ...(request.cookie && { cookie: request.cookie }),
  });
  const caller = createCaller(await requestContext(headers));
  const at = { project: project.slug };
  return {
    comment: (number: number, body: string) => caller.changelogComments.create({ ...at, number, body }),
    edit: (number: number, id: string, body: string) => caller.changelogComments.update({ ...at, number, id, body }),
    remove: (number: number, id: string) => caller.changelogComments.delete({ ...at, number, id }),
    mine: (number: number) => caller.changelogComments.mine({ ...at, number }).then(({ ids }) => ids),
  };
}

/** The refusal's code, or "ok". */
const answer = (call: Promise<unknown>) => call.then(() => "ok", (error: { code?: string }) => error.code ?? String(error));

test("the widget comments on a published entry as its person, who edits and deletes their own; nothing for nobody, nor on drafts", async () => {
  const fan = await signUp("Fan");
  const other = await signUp("Other");
  await prisma.changelogEntry.createMany({
    data: [
      { projectId: project.id, number: 1, title: "Dark mode", publishedAt: new Date() },
      { projectId: project.id, number: 2, title: "Draft", body: "Soon" },
    ],
  });
  const token = widgetToken(project.id, fan.id);
  const asFan = await panel(token);
  const { id } = await asFan.comment(1, "Love it");
  const theirs = await (await panel(widgetToken(project.id, other.id))).comment(1, "Me too");
  expect(await asFan.mine(1)).toEqual([id]);
  await expect((await callerAs(owner)).changelogComments.list({ project: project.slug, number: 1 })).resolves.toMatchObject({
    comments: [{ id, body: "Love it", author: { name: "Fan", team: false } }, { id: theirs.id, body: "Me too" }],
  });

  await asFan.edit(1, id, "Love it, thanks");
  expect((await prisma.changelogComment.findMany({ where: { entry: { projectId: project.id } }, orderBy: { createdAt: "asc" }, select: { body: true } })).map((c) => c.body)).toEqual(["Love it, thanks", "Me too"]);

  // Nobody, a token that doesn't check out, or another project's token: nobody here.
  const elsewhere = await createProject(await signUp());
  for (const nobody of [null, "made.up.token", widgetToken(elsewhere.id, fan.id)]) {
    const asNobody = await panel(nobody);
    const answers = await Promise.all([asNobody.mine(1), asNobody.comment(1, "Hi"), asNobody.edit(1, id, "Hi"), asNobody.remove(1, id)].map(answer));
    expect(answers, String(nobody)).toEqual(Array(4).fill("UNAUTHORIZED"));
  }
  // A draft, as the operations answer: there's no such entry to anyone off the team.
  await expect(asFan.mine(2)).rejects.toMatchObject({ message: "There's no changelog entry #2" });
  expect(await prisma.changelogComment.count({ where: { entry: { projectId: project.id } } })).toBe(2);

  // Without a token, on the portal's own site: its signed-in reader.
  actAs(fan);
  await onPortal(fan, project);
  const asReader = await panel(null);
  expect(await asReader.mine(1)).toEqual([id]);
  await asReader.remove(1, id);
  await asReader.comment(1, "Back again");
  expect((await prisma.changelogComment.findMany({ where: { entry: { projectId: project.id } }, orderBy: { createdAt: "asc" }, select: { body: true } })).map((c) => c.body)).toEqual(["Me too", "Back again"]);
});

test("a private portal's widget lists and takes comments only from those who may read it", async () => {
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Dark mode", publishedAt: new Date() } });
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  const outsider = await signUp("Outsider");
  const token = widgetToken(project.id, outsider.id);
  expect(await answer((await panel(token)).mine(1))).toBe("FORBIDDEN");
  expect(await answer((await panel(token)).comment(1, "Let me in"))).toBe("FORBIDDEN");
  actAs(outsider);
  await onPortal(outsider, project);
  expect(await answer((await panel(null)).comment(1, "Let me in"))).toBe("FORBIDDEN");
  expect(await prisma.changelogComment.count({ where: { entry: { projectId: project.id } } })).toBe(0);

  // A reader with access comments, until the team takes it away (their token outlives it).
  const reader = await signUp("Reader");
  await prisma.user.update({ where: { id: reader.id }, data: { emailVerified: true } });
  const access = await prisma.portalReader.create({ data: { projectId: project.id, email: reader.email } });
  actAs(reader);
  await onPortal(reader, project);
  const { id } = await (await panel(null)).comment(1, "Inside");
  expect(await (await panel(null)).mine(1)).toEqual([id]);
  await prisma.portalReader.delete({ where: { id: access.id } });
  actAs(null);
  const asFormerReader = await panel(widgetToken(project.id, reader.id));
  expect(await answer(asFormerReader.edit(1, id, "Still here?"))).toBe("FORBIDDEN");
  expect(await answer(asFormerReader.remove(1, id))).toBe("FORBIDDEN");
  expect(await prisma.changelogComment.count({ where: { entry: { projectId: project.id } } })).toBe(1);
});

test("a teammate the customer's site signs in is a reader in the widget: their comment isn't the team's, and team-only ideas stay hidden", async () => {
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Dark mode", publishedAt: new Date() } });
  await post("Dark mode, for the team only", { voteCount: 3 });
  await prisma.post.updateMany({ where: { projectId: project.id, title: "Dark mode, for the team only" }, data: { visibility: "TEAM" } });
  await post("Dark mode, out in the open", { voteCount: 1 });
  const token = widgetToken(project.id, owner.id);

  const { id } = await (await panel(token)).comment(1, "From the widget");
  expect(await prisma.changelogComment.findUniqueOrThrow({ where: { id: id! }, select: { asReader: true } })).toEqual({ asReader: true });
  expect((await widgetIdeas(project.slug, token)).map((idea) => idea.title)).toEqual(["Dark mode, out in the open"]);
  // Their ideas' news (both theirs, both just planned) and the ideas like what they type: the open one only.
  for (const { id: postId } of await prisma.post.findMany({ where: { projectId: project.id }, select: { id: true } })) {
    await prisma.post.update({ where: { id: postId }, data: { status: "PLANNED" } });
    await prisma.postEvent.create({ data: { postId, from: "OPEN", to: "PLANNED" } });
  }
  expect((await widgetIdeaNews(project.slug, token)).map((news) => news.title)).toEqual(["Dark mode, out in the open"]);
  vi.stubEnv("OPENAI_API_KEY", "");
  expect((await findSimilarPosts(project.slug, "Dark mode", token)).map((found) => found.title)).toEqual(["Dark mode, out in the open"]);
  // The widget panel's own page, by its reader cookie: a reader, never the team (null).
  request.host = `${project.slug}.localhost:3100`;
  request.cookie = `${WIDGET_READER_COOKIE}=${encodeURIComponent(token)}`;
  try {
    expect(await currentReader(project.id)).not.toBeNull();
  } finally {
    request.cookie = "";
    request.host = "";
  }
});

/** The widget's visitor nobody signed in, by the visitor token widgetSession.guest gives (server/guests.ts): a guest where the project takes them. */
test("with guests on, the widget makes a visitor a guest's token, and its list then shows their votes and their held post, saying so, to them alone", async () => {
  // Similar ideas by their words only: never the embeddings' service.
  vi.stubEnv("OPENAI_API_KEY", "");
  await post("Dark mode", { voteCount: 0 });
  // On the portal the panel is: widgetSession.* take the project from the request's host.
  onPortalHost(project.slug);
  const as = async (headers: Record<string, string> = {}) =>
    createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", ...headers })));
  const visitor = (token: string) => as({ authorization: `Visitor ${token}` });
  const guestToken = async () => (await (await as()).widgetSession.guest({})).token;
  const list = async (token: string, mine = false) => (await visitor(token)).widgetIdeas.list({ project: project.slug, mine });

  // Off, as a project starts: no token, and the list says so.
  expect(await guestToken()).toBeNull();
  expect(await (await as()).widgetIdeas.list({ project: project.slug })).toMatchObject({ guests: false, guest: false });

  await prisma.project.update({ where: { id: project.id }, data: { guestsOn: true, moderation: "GUESTS" } });
  const [sam, someoneElse] = [(await guestToken())!, (await guestToken())!];
  expect(sam).not.toEqual(someoneElse);
  expect(await list(sam)).toMatchObject({ guests: true, guest: false });
  // Signed in by the customer's page: not a guest.
  const signedIn = await as({ authorization: `Widget ${widgetToken(project.id, (await signUp("Fan")).id)}` });
  expect(await signedIn.widgetIdeas.list({ project: project.slug })).toMatchObject({ guests: false, guest: false });

  const asSam = await visitor(sam);
  await asSam.votes.set({ project: project.slug, number: posts, voted: true, guest: { name: "Sam" } });
  const posted = await asSam.posts.create({ project: project.slug, board: "feature-requests", title: "Guest idea" });
  expect(posted.held).toBe(true);

  const own = await list(sam);
  expect(own).toMatchObject({ guests: true, guest: true });
  expect(own.ideas.map((idea) => [idea.title, idea.voted, idea.held])).toEqual(
    expect.arrayContaining([
      ["Dark mode", true, false],
      ["Guest idea", true, true],
    ]),
  );
  // The similar ideas as they type say so too.
  expect((await asSam.posts.similar({ project: project.slug, title: "Dark mode" })).posts).toContainEqual(expect.objectContaining({ title: "Dark mode", voted: true }));
  // Mine is theirs too.
  expect((await list(sam, true)).ideas.map((idea) => idea.title).sort()).toEqual(["Dark mode", "Guest idea"]);
  const others = await list(someoneElse);
  expect(others).toMatchObject({ guests: true, guest: false });
  expect(others.ideas.map((idea) => [idea.title, idea.voted])).toEqual([["Dark mode", false]]);
  expect((await list(someoneElse, true)).ideas).toEqual([]);

  // The portal's cookie guest: on the portal, theirs; from the widget's panel (on the portal's own site it sends the cookie
  // too, and says it's the panel), never who it reads as, list or similar ideas: it acts by its token.
  const cookie = `tuti_reader=${randomUUID()}`;
  const darkMode = { title: "Dark mode" };
  const portalGuest = await as({ cookie });
  await portalGuest.votes.set({ project: project.slug, number: posts, voted: true });
  expect((await portalGuest.posts.similar({ project: project.slug, ...darkMode })).posts).toContainEqual(expect.objectContaining({ ...darkMode, voted: true }));
  const panel = await as({ cookie, [WIDGET_PANEL.header]: WIDGET_PANEL.value });
  expect(await panel.widgetIdeas.list({ project: project.slug })).toMatchObject({ guest: false, ideas: [expect.objectContaining({ ...darkMode, voted: false })] });
  expect((await panel.posts.similar({ project: project.slug, ...darkMode })).posts).toContainEqual(expect.objectContaining({ ...darkMode, voted: false }));

  // Only ever a guest's key: never a visitor in Messages (whose tokens come with an email and its limits).
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  await expect(asSam.widgetMessages.upload({ project: project.slug, filename: "a.png", contentType: "image/png", size: 1000 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });

  // Signing in on the widget with the guest's token, and the browser's cookie: what both guests did is the account's.
  const signIn = await as({ authorization: `Visitor ${sam}`, cookie });
  const { person } = await signIn.widgetSession.signIn({ token: await ssoToken() });
  expect(await prisma.post.findFirstOrThrow({ where: { projectId: project.id, title: "Guest idea" }, select: { authorId: true } })).toEqual({ authorId: person!.id });
  // Both voted for Dark mode: the account's one vote. Neither guest is left.
  expect(await prisma.vote.count({ where: { userId: person!.id } })).toBe(2);
  expect(await prisma.user.count({ where: { guestProjectId: project.id } })).toBe(0);
});

/** The panel's post view asks for one post's vote box as whoever the page signs in: as its portal page (canSeePost) shows it. */
test("widgetIdeas.list's `post` is that idea alone, any status, with its person's vote; none they may not see", async () => {
  onPortalHost(project.slug);
  const as = async (headers: Record<string, string> = {}) =>
    createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", ...headers })));
  const fan = await signUp("Fan");
  const asFan = await as({ authorization: `Widget ${widgetToken(project.id, fan.id)}` });
  const one = async (number: number, caller = asFan) => (await caller.widgetIdeas.list({ project: project.slug, post: number })).ideas.map((idea) => [idea.title, idea.voted, idea.held]);

  const shipped = await post("Shipped", { status: "COMPLETED", voteCount: 0 });
  await asFan.votes.set({ project: project.slug, number: shipped.number, voted: true });
  expect(await one(shipped.number)).toEqual([["Shipped", true, false]]);
  // Nobody's vote for anyone else.
  expect(await one(shipped.number, await as())).toEqual([["Shipped", false, false]]);
  // Private: its author's; held: its author's too.
  const theirs = await post("Their secret", { authorId: fan.id });
  const others = await post("Someone's secret");
  await prisma.post.updateMany({ where: { id: { in: [theirs.id, others.id] } }, data: { visibility: "PRIVATE" } });
  const held = await post("Held", { authorId: fan.id });
  await prisma.post.update({ where: { id: held.id }, data: { heldAt: new Date() } });
  expect(await one(theirs.number)).toEqual([["Their secret", false, false]]);
  // Said so (the panel links it only for someone the page's own read knows).
  expect((await asFan.widgetIdeas.list({ project: project.slug, post: theirs.number })).ideas[0]).toMatchObject({ private: true });
  expect(await one(held.number)).toEqual([["Held", false, true]]);
  expect(await one(others.number)).toEqual([]);
  expect(await one(held.number, await as())).toEqual([]);
  // Merged, on a board turned off, or not there: none.
  const merged = await post("Merged");
  await prisma.post.update({ where: { id: merged.id }, data: { duplicateOfId: shipped.id } });
  expect(await one(merged.number)).toEqual([]);
  expect(await one(9999)).toEqual([]);
  await prisma.board.update({ where: { id: project.boards[0]!.id }, data: { off: true } });
  expect(await one(shipped.number)).toEqual([]);
});

/** Home's In progress: that status's ideas alone, in Trending's order, as nobody sees them too. */
test("widgetIdeas.list's `status` lists that status's ideas alone, and `limit` the first that many", async () => {
  onPortalHost(project.slug);
  const nobody = createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin" })));
  await post("Dark mode", { voteCount: 5 });
  await post("Offline mode", { status: "IN_PROGRESS", voteCount: 1 });
  await post("Slack alerts", { status: "IN_PROGRESS", voteCount: 3 });
  const hidden = await post("Secret plan", { status: "IN_PROGRESS", voteCount: 9 });
  await prisma.post.update({ where: { id: hidden.id }, data: { visibility: "PRIVATE" } });
  const titles = async (status?: "IN_PROGRESS") => (await nobody.widgetIdeas.list({ project: project.slug, ...(status && { status }) })).ideas.map((idea) => idea.title);

  expect(await titles("IN_PROGRESS")).toEqual(["Slack alerts", "Offline mode"]);
  expect(await titles()).toEqual(["Dark mode", "Slack alerts", "Offline mode"]);
  // Home's sections ask for what they show: the first that many, no more said; never past a page.
  expect(await nobody.widgetIdeas.list({ project: project.slug, limit: 2 })).toMatchObject({ ideas: [{ title: "Dark mode" }, { title: "Slack alerts" }], more: false });
  await expect(nobody.widgetIdeas.list({ project: project.slug, limit: 51 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
});

/** The panel's Feedback search: the ideas with every word typed, in the order and on the list (Mine too) it shows. */
test("widgetIdeas.list's `q` lists the ideas with its words only, Mine too", async () => {
  onPortalHost(project.slug);
  const fan = await signUp("Fan");
  const asFan = createCaller(
    await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", authorization: `Widget ${widgetToken(project.id, fan.id)}` })),
  );
  await post("Dark mode", { voteCount: 5 });
  await post("Dark logo", { voteCount: 1, authorId: fan.id });
  await post("Offline mode", { voteCount: 3 });
  const titles = async (input: { q?: string; mine?: boolean }) => (await asFan.widgetIdeas.list({ project: project.slug, sort: "top", ...input })).ideas.map((idea) => idea.title);

  expect(await titles({ q: "MODE" })).toEqual(["Dark mode", "Offline mode"]);
  expect(await titles({ q: "dark mode" })).toEqual(["Dark mode"]);
  expect(await titles({ q: "dark", mine: true })).toEqual(["Dark logo"]);
  expect(await titles({ q: "  " })).toEqual(["Dark mode", "Offline mode", "Dark logo"]);
  // Words Postgres can't hold: refused as a bad request, not a server error.
  await expect(titles({ q: "dark\0mode" })).rejects.toMatchObject({ code: "BAD_REQUEST" });

  // More matching than the list holds (its first 50): said, so the panel says "50+".
  const list = (q: string) => asFan.widgetIdeas.list({ project: project.slug, q });
  expect((await list("mode")).more).toBe(false);
  // Each with who posted it and when, for the row's line under the title.
  const [dark] = (await asFan.widgetIdeas.list({ project: project.slug, q: "dark logo" })).ideas;
  expect(dark).toMatchObject({ author: { name: "Fan", image: null }, createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
  for (let n = 0; n < 50; n++) {
    await post(`Offline mode ${n}`);
  }
  const many = await list("mode");
  expect([many.more, many.ideas.length]).toEqual([true, 50]);
});

/** A widget guest's token lasts as the portal's reader cookie does (a year): an active guest stays the same guest. */
test("a month after their guest token was made, a widget guest still lists their vote and their held post", async () => {
  await post("Dark mode", { voteCount: 0 });
  onPortalHost(project.slug);
  await prisma.project.update({ where: { id: project.id }, data: { guestsOn: true, moderation: "GUESTS" } });
  const as = async (headers: Record<string, string> = {}) =>
    createCaller(await requestContext(new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", ...headers })));
  const { token } = await (await as()).widgetSession.guest({});
  const guest = await as({ authorization: `Visitor ${token}` });
  await guest.votes.set({ project: project.slug, number: posts, voted: true });
  await guest.posts.create({ project: project.slug, board: "feature-requests", title: "Guest idea" });

  // The clock only (the database's own times are its own): 31 days on.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31 * 86_400_000 });
  onTestFinished(() => void vi.useRealTimers());
  const later = await (await as({ authorization: `Visitor ${token}` })).widgetIdeas.list({ project: project.slug });
  expect(later.guest).toBe(true);
  expect(later.ideas.map((idea) => [idea.title, idea.voted, idea.held])).toEqual(
    expect.arrayContaining([
      ["Dark mode", true, false],
      ["Guest idea", true, true],
    ]),
  );
});
