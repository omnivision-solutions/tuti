import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { SignJWT } from "jose";
import { startS3Fake } from "@tuti/testkit";
import sharp from "sharp";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { auth } from "@/server/auth/auth";
import { newVisitor } from "@/server/auth/visitor-session";
import { createComment, createPost } from "@/server/operations/create";
import { updatePost } from "@/server/operations/manage";
import { setVote } from "@/server/operations/more";
import { call } from "@/test/call";
import { HANDOFF_STATE_COOKIE, randomSecret } from "@/server/auth/portal-handoff";
import { actAs, createProject, redirectTarget, signUp, type TestUser } from "@/test/helpers";
import { continueToPortal } from "@/test/portal-handoff";
import { mailbox } from "@/test/mailbox";
import { request } from "@/test/next-headers";
import { widgetSignIn } from "@/test/widget-panel";
import { appUrl } from "@/lib/hosts";

/** Guests (docs/plan.md, Guest posting and voting; server/guests.ts). The hold for approval has its own tests (moderation.db.test.ts). */

const s3 = await startS3Fake();
afterAll(() => s3.close());

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
const log = { info: () => {}, warn: () => {} };

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
});
afterEach(() => {
  request.headers = {};
  request.cookie = "";
  vi.unstubAllEnvs();
});

/** A guest's calls through /api/trpc's context: on the portal by its reader cookie, in the widget by its visitor token. */
async function guest(by: { cookie: string } | { visitor: string }, site = "same-origin") {
  const [{ createCaller }, { requestContext }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context")]);
  const headers = new Headers({
    ...request.headers,
    host: `${project.slug}.localhost:3100`,
    "sec-fetch-site": site,
    ...("cookie" in by ? { cookie: `tuti_reader=${by.cookie}` } : { authorization: `Visitor ${by.visitor}` }),
  });
  const caller = createCaller(await requestContext(headers));
  const slug = project.slug;
  return {
    post: (title: string, details?: { name?: string; email?: string }) => caller.posts.create({ project: slug, board: "feature-requests", title, guest: details }),
    vote: (number: number, voted = true) => caller.votes.set({ project: slug, number, voted }),
    comment: (number: number, body: string) => caller.comments.create({ project: slug, number, body }),
    upload: (size = 1000) => caller.uploads.create({ project: slug, type: "image/png", size }),
    finish: (mediaId: string) => caller.uploads.finish({ project: slug, mediaId }),
    status: (mediaId: string) => caller.uploads.status({ project: slug, mediaId }),
  };
}

/** A browser's request to Better Auth on the app's host: a POST with `body`, or a GET of `link`, with that host's cookies (none: none). */
function authRequest(target: string | URL, { cookie, body }: { cookie?: string; body?: object } = {}) {
  const url = typeof target === "string" ? new URL(`/api/auth/${target}`, appUrl()) : target;
  const headers = { host: appUrl().host, origin: appUrl().origin, ...(cookie && { cookie }), ...(body && { "content-type": "application/json" }) };
  return auth.handler(new Request(url, body ? { method: "POST", headers, body: JSON.stringify(body) } : { headers }));
}

/** The cookies a response set, as a browser sends them back. */
const cookiesFrom = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

/** The verification link in the latest email to `email`. */
async function verificationLink(email: string) {
  const message = await mailbox.latestTo(email);
  return new URL(/https?:\/\/\S+\/api\/auth\/verify-email\?[^\s)"<]+/.exec(message.text)![0].replaceAll("&amp;", "&"));
}

/**
 * `account` continues to the project's portal ("Continue as", server/auth/portal-handoff.ts), as a team's portal signs
 * people in: confirmed on the app, then the callback on the portal's host, with its state cookie and the guest's reader cookie.
 */
async function continueAs(account: TestUser, cookie: string) {
  actAs(account);
  const state = randomSecret();
  const url = new URL(await redirectTarget(continueToPortal(project.slug, state, "/")));
  const host = `${project.slug}.localhost:3100`;
  const response = await auth.handler(
    new Request(`http://${host}${url.pathname}${url.search}`, { headers: { host, cookie: `${HANDOFF_STATE_COOKIE}=${state}; tuti_reader=${cookie}` } }),
  );
  expect(response.headers.getSetCookie().some((c) => c.includes("session_token"))).toBe(true);
}

const guestsIn = () => prisma.user.findMany({ where: { guestProjectId: project.id }, select: { id: true, name: true, email: true, guestEmail: true } });
const as = (userId: string) => ({ actor: { kind: "user" as const, userId }, projectId: project.id });

test("with guests off, as a project starts: posting, voting, commenting and uploading are refused, and nothing is made", async () => {
  const author = await signUp("Author");
  const post = await call(createPost, as(author.id), { board: "feature-requests", title: "Dark mode" });
  for (const by of [{ cookie: randomUUID() }, { visitor: newVisitor(project.id).token }]) {
    const visitor = await guest(by);
    for (const act of [() => visitor.post("Spam"), () => visitor.vote(post.number), () => visitor.comment(post.number, "Spam"), () => visitor.upload()]) {
      await expect(act()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
  }
  expect(await guestsIn()).toEqual([]);
  expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(1);
});

describe("with guests on", () => {
  // Nothing held, so another guest sees their posts: what's held is moderation.db.test.ts's.
  beforeEach(async () => {
    await prisma.project.update({ where: { id: project.id }, data: { guestsOn: true, moderation: "OFF" } });
    for (const [name, value] of Object.entries(s3.env)) {
      vi.stubEnv(name, value);
    }
  });

  test("the portal's cookie and the widget's visitor token each find the same guest again, with what they typed kept apart from their account email", async () => {
    const cookie = randomUUID();
    const visitor = newVisitor(project.id).token;
    const first = await (await guest({ cookie })).post("Dark mode", { name: "Sam", email: "e2e-sam@example.com" });
    await (await guest({ cookie })).vote(first.number);
    await (await guest({ cookie })).comment(first.number, "Please!");
    await (await guest({ visitor })).vote(first.number);
    await (await guest({ visitor })).comment(first.number, "Me too");

    const guests = await guestsIn();
    expect(guests).toHaveLength(2);
    const portalGuest = guests.find((g) => g.name === "Sam")!;
    // The typed address in its own column; their User.email a placeholder nothing sends to.
    expect(portalGuest).toMatchObject({ guestEmail: "e2e-sam@example.com", email: expect.stringMatching(/^guest-.*@users\.tuti\.invalid$/) });
    const post = await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: first.number }, select: { authorId: true, voteCount: true, comments: { select: { authorId: true, asReader: true } } } });
    expect(post.authorId).toBe(portalGuest.id);
    // The author's own vote, and the widget guest's; the portal guest's second vote changed nothing.
    expect(post.voteCount).toBe(2);
    expect(new Set(post.comments.map((c) => c.authorId))).toEqual(new Set(guests.map((g) => g.id)));
    expect(post.comments.every((c) => c.asReader)).toBe(true);
  });

  test("a guest's post from another site's page is refused: the reader cookie came with it, not the guest's own page", async () => {
    await expect((await guest({ cookie: randomUUID() }, "cross-site")).post("Spam")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await guestsIn()).toEqual([]);
    expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(0);
  });

  test("a guest is refused on a private portal", async () => {
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    await expect((await guest({ cookie: randomUUID() })).post("Dark mode")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await guestsIn()).toEqual([]);
  });

  test("a guest's posts are limited an hour, and so are everyone's from one address", async () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "x-test-ip");
    request.headers = { "x-test-ip": "203.0.113.7" };
    const one = await guest({ cookie: randomUUID() });
    for (let n = 0; n < 5; n++) {
      await one.post(`Idea ${n}`);
    }
    await expect(one.post("One more")).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    // Another guest from the same address gets the address's rest, then nothing.
    const another = await guest({ cookie: randomUUID() });
    for (let n = 0; n < 5; n++) {
      await another.post(`Other idea ${n}`);
    }
    await expect(another.post("One more")).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    // A third from that address, within their own limit, is refused by the address's.
    await expect((await guest({ cookie: randomUUID() })).post("First")).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    // And isn't made: made-up cookies past the limit leave nothing behind.
    expect(await guestsIn()).toHaveLength(2);
    // An hour on, the guest may post again.
    await prisma.guestAction.updateMany({ where: { projectId: project.id }, data: { createdAt: new Date(Date.now() - 61 * 60_000) } });
    await expect(one.post("Next hour")).resolves.toMatchObject({ title: "Next hour" });
    // The hourly cleanup clears what counts for nothing now, and only that.
    expect(await handlers.cleanupMedia({}, log)).toMatchObject({ guestActions: 10 });
    expect(await prisma.guestAction.count({ where: { projectId: project.id } })).toBe(1);
  });

  test("a guest uploads an image as themselves, found again to finish it, up to their limit an hour", async () => {
    const cookie = randomUUID();
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#3a7" } }).png().toBuffer();
    const started = await (await guest({ cookie })).upload(png.length);
    const put = await fetch(started.uploadUrl, { method: "PUT", body: new Uint8Array(png), headers: { "content-type": started.contentType } });
    expect(put.ok).toBe(true);
    await (await guest({ cookie })).finish(started.mediaId);
    expect(await (await guest({ cookie })).status(started.mediaId)).toMatchObject({ src: expect.any(String) });
    const [one] = await guestsIn();
    expect(await prisma.media.findUniqueOrThrow({ where: { id: started.mediaId }, select: { uploaderId: true } })).toEqual({ uploaderId: one!.id });
    // Another browser's guest can't finish it.
    await expect((await guest({ cookie: randomUUID() })).finish(started.mediaId)).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    for (let n = 1; n < 10; n++) {
      await (await guest({ cookie })).upload();
    }
    await expect((await guest({ cookie })).upload()).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });

  test("continuing to a team's portal as an account, from the guest's browser there, hands the guest over", async () => {
    const cookie = randomUUID();
    const own = await (await guest({ cookie })).post("Dark mode");
    const account = await signUp("Sam");
    await continueAs(account, cookie);
    expect(await guestsIn()).toEqual([]);
    expect(await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: own.number }, select: { authorId: true } })).toEqual({ authorId: account.id });
  });

  test("a guest isn't handed to an account that may not act in their project", async () => {
    const cookie = randomUUID();
    const own = await (await guest({ cookie })).post("Dark mode");
    const [left] = await guestsIn();
    // Made private since: the account isn't one of its readers.
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    const account = await signUp("Sam");
    await auth.api.signInEmail({ body: { email: account.email, password: "correct horse battery staple" }, headers: new Headers({ host: appUrl().host, cookie: `tuti_reader=${cookie}` }) });
    expect(await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: own.number }, select: { authorId: true } })).toEqual({ authorId: left!.id });
  });

  // On the app's host: where Tuti's own portal is mounted, so its reader cookie comes with a password sign-in.
  test("signing in from the guest's browser hands their posts, votes and comments to the account", async () => {
    const cookie = randomUUID();
    const author = await signUp("Author");
    const theirs = await call(createPost, as(author.id), { board: "feature-requests", title: "Calendar sync" });
    const before = await guest({ cookie });
    const own = await before.post("Dark mode");
    await before.vote(theirs.number);
    await before.comment(theirs.number, "Please!");
    const { mediaId } = await before.upload();
    const account = await signUp("Sam");
    // The account voted for the post already: one vote stays.
    await call(setVote, as(account.id), { number: theirs.number, voted: true });

    await auth.api.signInEmail({
      body: { email: account.email, password: "correct horse battery staple" },
      headers: new Headers({ host: appUrl().host, cookie: `tuti_reader=${cookie}` }),
    });

    expect(await guestsIn()).toEqual([]);
    expect(await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: own.number }, select: { authorId: true, voteCount: true } })).toEqual({ authorId: account.id, voteCount: 1 });
    const voted = await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: theirs.number }, select: { voteCount: true, votes: { select: { userId: true } }, comments: { select: { authorId: true } } } });
    expect(voted.voteCount).toBe(2);
    expect(new Set(voted.votes.map((v) => v.userId))).toEqual(new Set([author.id, account.id]));
    expect(voted.comments).toEqual([{ authorId: account.id }]);
    expect(await prisma.media.findUniqueOrThrow({ where: { id: mediaId }, select: { uploaderId: true } })).toEqual({ uploaderId: account.id });
  });

  test("signing in to the widget hands over the guest that browser was there: by the widget's reader cookie, or its visitor token", async () => {
    const secret = "s".repeat(32);
    await prisma.project.update({ where: { id: project.id }, data: { ssoSecret: secret } });
    const identify = async (sub: string) => {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ sub, jti: randomUUID(), name: "Ada" }).setProtectedHeader({ alg: "HS256" }).setIssuedAt(now).setExpirationTime(now + 300).sign(new TextEncoder().encode(secret));
    };
    const authorOf = async (number: number) => (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number }, select: { authorId: true } })).authorId;
    const author = await signUp("Author");
    const theirs = await call(createPost, as(author.id), { board: "feature-requests", title: "Calendar sync" });

    // The widget's calls carry its own (partitioned) reader cookie, and no visitor token.
    const cookie = randomUUID();
    const own = await (await guest({ cookie })).post("Dark mode");
    await (await guest({ cookie })).vote(theirs.number);
    // Another browser signing in, with its own cookie, takes nothing.
    request.cookie = `tuti_reader=${randomUUID()}`;
    await widgetSignIn(project.slug, await identify("app-user-0"));
    expect(await guestsIn()).toHaveLength(1);

    request.cookie = `tuti_reader=${cookie}`;
    const signedIn = (await widgetSignIn(project.slug, await identify("app-user-1"))) as { id: string };
    expect(await guestsIn()).toEqual([]);
    expect(await authorOf(own.number)).toBe(signedIn.id);
    expect(await prisma.vote.count({ where: { postId: (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: theirs.number } })).id, userId: signedIn.id } })).toBe(1);

    // Where the widget sends its visitor token, by that.
    request.cookie = "";
    const visitor = newVisitor(project.id).token;
    const byToken = await (await guest({ visitor })).post("Calendar export");
    request.headers = { authorization: `Visitor ${visitor}` };
    const again = (await widgetSignIn(project.slug, await identify("app-user-2"))) as { id: string };
    expect(await authorOf(byToken.number)).toBe(again.id);
  });

  // A team's portal: sign-up and its verification link on the app's host (its own cookies), then "Continue as" to the
  // portal, whose host alone has the guest's reader cookie.
  test("signing up from the guest's browser hands them over on the portal, after its verification link opens in that browser", async () => {
    const cookie = randomUUID();
    const own = await (await guest({ cookie })).post("Dark mode");
    const email = `e2e-${randomUUID()}@example.com`;
    const signedUp = await authRequest("sign-up/email", { body: { email, name: "Sam", password: "correct horse battery staple" } });
    expect(signedUp.ok).toBe(true);

    const opened = await authRequest(await verificationLink(email), { cookie: cookiesFrom(signedUp) });
    const account = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
    await continueAs({ id: account.id, email, cookie: cookiesFrom(opened) }, cookie);
    expect(await guestsIn()).toEqual([]);
    expect(await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: own.number }, select: { authorId: true } })).toEqual({ authorId: account.id });
  });

  test("a verification link someone else made, opened in a guest's browser, hands over nothing, on the way back to the portal too", async () => {
    // Someone signs up in their browser and sends their verification link on.
    const email = `e2e-${randomUUID()}@example.com`;
    await authRequest("sign-up/email", { body: { email, name: "Mallory", password: "correct horse battery staple" } });
    const link = await verificationLink(email);
    const mine = randomUUID();
    await (await guest({ cookie: mine })).post("Dark mode");

    // Opened in the guest's browser, which has no sign-up of theirs on the app's host.
    const opened = await authRequest(link);
    expect(opened.headers.getSetCookie().some((c) => c.includes("session_token"))).toBe(true);
    const account = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
    await continueAs({ id: account.id, email, cookie: cookiesFrom(opened) }, mine);
    expect(await guestsIn()).toHaveLength(1);
    expect(await prisma.post.count({ where: { authorId: account.id } })).toBe(0);
  });

  test("a hand-over that fails leaves the guest a guest and the sign-in signed in", async () => {
    const cookie = randomUUID();
    await (await guest({ cookie })).post("Dark mode");
    const account = await signUp("Sam");
    const findMany = vi.spyOn(prisma.user, "findMany").mockRejectedValueOnce(new Error("The database went away"));
    try {
      const { headers } = await auth.api.signInEmail({
        body: { email: account.email, password: "correct horse battery staple" },
        headers: new Headers({ host: appUrl().host, cookie: `tuti_reader=${cookie}` }),
        returnHeaders: true,
      });
      expect(headers.getSetCookie().some((c) => c.includes("session_token"))).toBe(true);
      expect(findMany).toHaveBeenCalled();
    } finally {
      findMany.mockRestore();
    }
    expect(await guestsIn()).toHaveLength(1);
  });

  test("an address a guest typed moves nothing: whoever signs up or in with it gets none of the guest's activity", async () => {
    const own = await (await guest({ cookie: randomUUID() })).post("Dark mode", { email: "e2e-typed@example.com" });
    // Signed up with the typed address, then signed in from another browser (no guest cookie).
    const account = await signUp("Typed", "e2e-typed@example.com");
    await auth.api.signInEmail({ body: { email: account.email, password: "correct horse battery staple" }, headers: new Headers({ host: appUrl().host }) });

    const [left] = await guestsIn();
    expect(await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: own.number }, select: { authorId: true } })).toEqual({ authorId: left!.id });
    expect(await prisma.post.count({ where: { authorId: account.id } })).toBe(0);
    expect(await prisma.vote.count({ where: { userId: account.id } })).toBe(0);
  });

  test("nothing is emailed to a guest's typed address when their post is commented on or completed", async () => {
    const typed = `e2e-${randomUUID()}@example.com`;
    const own = await (await guest({ cookie: randomUUID() })).post("Dark mode", { email: typed });
    // A verified voter, who does hear: so the emails went out.
    const voter = await signUp("Voter");
    await call(setVote, as(voter.id), { number: own.number, voted: true });

    await call(createComment, as(owner.id), { number: own.number, body: "On it" });
    await prisma.comment.updateMany({ where: { projectId: project.id }, data: { authorEmailDueAt: new Date(Date.now() - 1000) } });
    await handlers.commentEmailsDue({}, log);
    await call(updatePost, as(owner.id), { number: own.number, status: "completed" });

    expect(mailbox.emails.filter((e) => e.to.includes(voter.email))).not.toEqual([]);
    expect(mailbox.emails.filter((e) => e.to.includes(typed))).toEqual([]);
  });

  test("guests are removed with their project", async () => {
    await (await guest({ cookie: randomUUID() })).post("Dark mode");
    const [one] = await guestsIn();
    await prisma.project.delete({ where: { id: project.id } });
    expect(await prisma.user.count({ where: { id: one!.id } })).toBe(0);
  });

  test("a guest going finds their messages by an index: the lookup their foreign key makes, once for every guest of a project", async () => {
    // Sequential scans off, so the plan shows the index can serve it (it leaves out messages by nobody known).
    const [, plan] = await prisma.$transaction([
      prisma.$executeRaw`SET LOCAL enable_seqscan = off`,
      prisma.$queryRaw<{ "QUERY PLAN": string }[]>`EXPLAIN UPDATE ONLY conversation_message SET "authorId" = NULL WHERE ${"guest"} = "authorId"`,
    ]);
    expect(plan.map((row) => row["QUERY PLAN"]).join("\n")).toContain("conversation_message_authorId_idx");
  });
});
