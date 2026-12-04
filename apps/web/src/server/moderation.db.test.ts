import { randomUUID } from "node:crypto";

import { type Moderation, prisma } from "@tuti/db";
import { COMMENT_BATCH_MINUTES, handlers, inboxDueToken } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { configFile, type ModelFake, startModelFake, startWebhookReceiver, type WebhookReceiver } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { POST as inboxDueRoute } from "@/app/api/inbox/due/route";
import { runDueWriting } from "@/server/moderation";
import { feedbackSettings } from "@/server/operations/boards";
import { createComment, createPost } from "@/server/operations/create";
import { approveComment, approvePost, mergePost, rejectComment, rejectPost } from "@/server/operations/manage";
import { updatePortal } from "@/server/operations/portal";
import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";
import { request } from "@/test/next-headers";

import { SPAM_HOLD_MS } from "./spam-models";

// What the request leaves to `after` (the spam filter's model check): kept here to run by hand, as Next.js would once
// the request has answered.
const later = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: (task: () => unknown) => void later.push(task) }));
// The Inbox's minute failing, for the inbox-due endpoint's test: only it, whatever else runs beside it.
const inboxFails = vi.hoisted(() => ({ on: false }));
vi.mock("@/server/spam-models", async (original) => {
  const real = await original<typeof import("@/server/spam-models")>();
  return { ...real, runDueInbox: (...args: Parameters<typeof real.runDueInbox>) => (inboxFails.on ? Promise.reject(new Error("The database went away")) : real.runDueInbox(...args)) };
});
const answered = async () => {
  for (const task of later.splice(0)) {
    await task();
  }
};

/**
 * The hold for approval (docs/plan.md, Guest posting and voting, GM3; server/moderation.ts): what's held as it's written,
 * by the project's setting, or a guest's by the spam filter, and the team's approve and reject. What a held one is kept out of is
 * held-items.db.test.ts's.
 */

let model: ModelFake;
let hooks: WebhookReceiver;
beforeAll(async () => {
  [model, hooks] = await Promise.all([startModelFake(), startWebhookReceiver()]);
});
afterAll(async () => {
  await Promise.all([model.close(), hooks.close()]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  later.length = 0;
  model.decisions.length = 0;
  inboxFails.on = false;
  request.cookie = "";
});

let owner: TestUser;
let teammate: TestUser;
let carol: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
beforeEach(async () => {
  vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true");
  [owner, teammate, carol] = await Promise.all([signUp("Owner"), signUp("Teammate"), signUp("Carol")]);
  project = await createProject(owner);
  await prisma.teamMember.create({ data: { projectId: project.id, userId: teammate.id, role: "MEMBER" } });
  await prisma.webhook.create({ data: { projectId: project.id, url: hooks.url, secret: "whsec_x", events: ["post.created", "comment.created"], createdById: owner.id } });
});

const as = (user: { id: string }) => ({ actor: { kind: "user" as const, userId: user.id }, projectId: project.id });
const team = () => as(owner);
const moderate = (moderation: Moderation, moderateComments = false) => prisma.project.update({ where: { id: project.id }, data: { moderation, moderateComments } });
const heldAt = async (number: number) => (await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number } }, select: { heldAt: true } })).heldAt;
const post = (user: { id: string }, title = "Dark mode") => call(createPost, as(user), { board: "feature-requests", title });
const comment = async (user: { id: string }, number: number, body = "Me too") => {
  const { id } = await call(createComment, as(user), { number, body });
  return prisma.comment.findUniqueOrThrow({ where: { id }, select: { id: true, heldAt: true, authorEmailDueAt: true } });
};
/** How many times the project's webhooks were told `event` about something saying `text`. */
const told = (event: string, text: string) =>
  hooks.received.filter((r) => r.body.includes(project.slug) && r.body.includes(text) && (JSON.parse(r.body) as { type: string }).type === event).length;

/** A guest on the portal, by their reader cookie, through /api/trpc's context. */
async function guestCaller() {
  const [{ createCaller }, { requestContext }] = await Promise.all([import("@/server/trpc/server"), import("@/server/trpc/context")]);
  const headers = new Headers({ host: `${project.slug}.localhost:3100`, "sec-fetch-site": "same-origin", cookie: `tuti_reader=${randomUUID()}` });
  return createCaller(await requestContext(headers));
}

test("a guest's post, with guests on, is held under the default setting", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { guestsOn: true } });
  const guest = await guestCaller();
  const created = await guest.posts.create({ project: project.slug, board: "feature-requests", title: "Dark mode", guest: { name: "Sam" } });
  expect(await heldAt(created.number)).toBeInstanceOf(Date);
});

test("someone signed in outside the team is held only when everyone outside the team is; the team never is", async () => {
  const guestsOnly = await post(carol);
  expect(await heldAt(guestsOnly.number)).toBeNull();
  await moderate("EVERYONE_OUTSIDE_TEAM");
  expect(await heldAt((await post(carol)).number)).toBeInstanceOf(Date);
  expect(await heldAt((await post(teammate)).number)).toBeNull();
  expect(await heldAt((await post(owner)).number)).toBeNull();
});

test("comments are held only with comments too", async () => {
  const { number } = await post(owner);
  await moderate("EVERYONE_OUTSIDE_TEAM");
  expect((await comment(carol, number)).heldAt).toBeNull();
  await moderate("EVERYONE_OUTSIDE_TEAM", true);
  expect((await comment(carol, number)).heldAt).toBeInstanceOf(Date);
  expect((await comment(teammate, number)).heldAt).toBeNull();
});

test("held as it's written: nothing is counted, sent to webhooks, embedded or due to be emailed", async () => {
  const embedded = vi.spyOn(handlers, "postCreated");
  const { number } = await post(owner);
  await moderate("EVERYONE_OUTSIDE_TEAM", true);
  const held = await post(carol, "Calendar sync");
  // The post-created job (embedding, duplicates) ran for the owner's post, never for the held one.
  const ran = (n: number) => embedded.mock.calls.filter(([input]) => input.postId === postIds.get(n)).length;
  const postIds = new Map((await prisma.post.findMany({ where: { projectId: project.id }, select: { id: true, number: true } })).map((p) => [p.number, p.id]));
  expect([ran(number), ran(held.number)]).toEqual([1, 0]);
  const remark = await comment(carol, number);
  expect(told("post.created", "Calendar sync")).toBe(0);
  expect(told("comment.created", "Me too")).toBe(0);
  expect(remark.authorEmailDueAt).toBeNull();
  expect(await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number } }, select: { commentCount: true } })).toEqual({ commentCount: 0 });
  // Approved, it runs.
  await call(approvePost, team(), { number: held.number });
  expect(ran(held.number)).toBe(1);
});

/** A guest's posts and comments, by a fresh reader cookie. */
async function asGuest() {
  const caller = await guestCaller();
  return {
    post: async (title: string) => (await caller.posts.create({ project: project.slug, board: "feature-requests", title })).number,
    comment: async (number: number, body: string) => {
      const { id } = await caller.comments.create({ project: project.slug, number, body });
      return prisma.comment.findUniqueOrThrow({ where: { id }, select: { id: true, heldAt: true, spamCheckDueAt: true } });
    },
  };
}

describe("the spam filter, on guests' posts and comments", () => {
  beforeEach(() => prisma.project.update({ where: { id: project.id }, data: { guestsOn: true, moderation: "OFF" } }));
  const withModel = async (requestsPerDay = 200) => {
    vi.stubEnv("OPENAI_API_KEY", model.env.OPENAI_API_KEY!);
    vi.stubEnv("OPENAI_BASE_URL", model.env.OPENAI_BASE_URL!);
    vi.stubEnv("TUTI_CONFIG", configFile({ spam: { decisions: { model: "acme/decider" }, requestsPerDay } }));
    await prisma.project.update({ where: { id: project.id }, data: { spamGuidance: "SEO pitches are spam" } });
  };
  const due = async (number: number) =>
    (await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number } }, select: { spamCheckDueAt: true } })).spamCheckDueAt;

  test("its rules hold a guest's post or comment they match, whatever the setting; never someone signed in", async () => {
    await prisma.spamRule.create({ data: { projectId: project.id, field: "subject_or_body", matcher: "contains", value: "casino" } });
    // Carol, signed in, marked as spam in the Inbox once.
    await prisma.spamRule.create({ data: { projectId: project.id, field: "sender_address", matcher: "is", value: carol.email.toLowerCase() } });
    const guest = await asGuest();
    expect(await heldAt(await guest.post("Best casino bonus"))).toBeInstanceOf(Date);
    expect(told("post.created", "casino")).toBe(0);
    expect((await guest.comment((await post(owner)).number, "Visit my casino")).heldAt).toBeInstanceOf(Date);
    // A comment is judged by what it says, never by its post's title.
    const teams = await post(teammate, "Casino night for the team");
    expect((await guest.comment(teams.number, "Count me in")).heldAt).toBeNull();
    // Someone signed in is held only by the setting.
    expect(await heldAt((await post(carol, "Casino payments")).number)).toBeNull();
  });

  test("its model is asked once the request has answered: spam stays held, anything else is published as new", async () => {
    await withModel();
    const guest = await asGuest();
    const spam = await guest.post("We will rank your site first");
    const fine = await guest.post("Calendar sync");
    // Answered without asking: both held till the model has.
    expect([await heldAt(spam), await heldAt(fine)]).toEqual([expect.any(Date), expect.any(Date)]);
    expect(model.decisions).toHaveLength(0);
    model.decide({ spam: 0.98 });
    model.decide({ spam: 0.1 });
    await answered();
    expect(model.decisions.map((d) => JSON.stringify(d))).toEqual([expect.stringContaining("We will rank your site first"), expect.stringContaining("Calendar sync")]);
    expect([await heldAt(spam), await due(spam)]).toEqual([expect.any(Date), null]);
    expect(told("post.created", "We will rank")).toBe(0);
    expect(await heldAt(fine)).toBeNull();
    expect(told("post.created", "Calendar sync")).toBe(1);
  });

  test("a guest's comment only the model can judge is held till it has: spam stays held, anything else is published as new", async () => {
    await withModel();
    const { number } = await post(carol);
    const guest = await asGuest();
    const [spam, fine] = [await guest.comment(number, "Buy followers at our site"), await guest.comment(number, "Me too")];
    expect([spam, fine].map((c) => [c.heldAt, c.spamCheckDueAt])).toEqual([[expect.any(Date), expect.any(Date)], [expect.any(Date), expect.any(Date)]]);
    expect(model.decisions).toHaveLength(0);
    model.decide({ spam: 0.98 });
    model.decide({ spam: 0.1 });
    await answered();
    const row = (id: string) => prisma.comment.findUniqueOrThrow({ where: { id }, select: { heldAt: true, spamCheckDueAt: true, authorEmailDueAt: true } });
    expect(await row(spam.id)).toEqual({ heldAt: expect.any(Date), spamCheckDueAt: null, authorEmailDueAt: null });
    expect(told("comment.created", "Buy followers")).toBe(0);
    // Published as a new comment: counted, sent to webhooks, and due to Carol.
    expect(await row(fine.id)).toEqual({ heldAt: null, spamCheckDueAt: null, authorEmailDueAt: expect.any(Date) });
    expect(told("comment.created", "Me too")).toBe(1);
    expect(await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number } }, select: { commentCount: true } })).toEqual({ commentCount: 1 });
  });

  test("a post or comment the model never answered is published by the inbox-due job once due, asking nothing", async () => {
    await withModel();
    const { number: carols } = await post(carol, "Dark mode");
    const guest = await asGuest();
    const number = await guest.post("Calendar sync");
    const remark = await guest.comment(carols, "Me too");
    later.length = 0;
    expect(await runDueWriting()).toBe(0);
    expect(await runDueWriting(new Date(Date.now() + SPAM_HOLD_MS + 1000))).toBe(2);
    expect([await heldAt(number), await due(number)]).toEqual([null, null]);
    expect(await prisma.comment.findUniqueOrThrow({ where: { id: remark.id }, select: { heldAt: true, spamCheckDueAt: true } })).toEqual({ heldAt: null, spamCheckDueAt: null });
    expect([told("post.created", "Calendar sync"), told("comment.created", "Me too")]).toEqual([1, 1]);
    expect(model.decisions).toHaveLength(0);
  });

  test("the inbox-due endpoint publishes them, and still reports one job's work when the other's fails", async () => {
    await withModel();
    const number = await (await asGuest()).post("Calendar sync");
    later.length = 0;
    await prisma.post.updateMany({ where: { projectId: project.id, number }, data: { spamCheckDueAt: new Date(Date.now() - 1000) } });
    const minute = async () => {
      const response = await inboxDueRoute(new Request("http://tuti.localhost:3100/api/inbox/due", { method: "POST", headers: { authorization: `Bearer ${inboxDueToken()}` } }));
      return [response.status, await response.json()];
    };
    // The Inbox's work fails: the posts' still runs, and the answer says which failed.
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});
    inboxFails.on = true;
    expect(await minute()).toEqual([200, { checked: 1, failed: ["inbox"] }]);
    inboxFails.on = false;
    expect(logged).toHaveBeenCalledWith("The inbox-due minute's work failed", expect.objectContaining({ job: "inbox" }));
    expect(await heldAt(number)).toBeNull();
    expect(told("post.created", "Calendar sync")).toBe(1);
    expect(await minute()).toEqual([200, { checked: 0 }]);
  });

  test("its model's checks use half the day's cap at most: the rest is the Inbox's", async () => {
    await withModel(4);
    const guest = await asGuest();
    for (const title of ["One", "Two"]) {
      model.decide({ spam: 0.98 });
      const number = await guest.post(`We will rank your site first ${title}`);
      await answered();
      expect(await heldAt(number)).toBeInstanceOf(Date);
    }
    // Not asked: published, as when the model is down.
    const third = await guest.post("We will rank your site first Three");
    await answered();
    expect(await heldAt(third)).toBeNull();
    expect(await prisma.aiUsage.count({ where: { projectId: project.id, feature: "spam" } })).toBe(2);
  });
});

test("approving a post publishes it as a new one once, approved twice at once", async () => {
  vi.stubEnv("OPENAI_API_KEY", model.env.OPENAI_API_KEY!);
  vi.stubEnv("OPENAI_BASE_URL", model.env.OPENAI_BASE_URL!);
  await moderate("EVERYONE_OUTSIDE_TEAM");
  const { number } = await post(carol);
  const before = new Date();
  await Promise.all([call(approvePost, team(), { number }), call(approvePost, as(teammate), { number })]);
  expect(await heldAt(number)).toBeNull();
  // Dated now, as if posted now.
  const { createdAt } = await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number } }, select: { createdAt: true } });
  expect(createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect(told("post.created", "Dark mode")).toBe(1);
  expect(await prisma.postEmbedding.count({ where: { post: { number, projectId: project.id } } })).toBe(1);
  // Already published: rejecting it now is refused, and it stays.
  await expect(call(rejectPost, team(), { number })).rejects.toMatchObject({ status: 409, code: "not_held" });
});

test("approving a comment publishes it once, approved twice at once: counted, sent to webhooks and emailed to the post's author", async () => {
  // Carol's idea, published before the hold; Dave's comment on it held.
  const { number } = await post(carol);
  const dave = await signUp("Dave");
  await moderate("EVERYONE_OUTSIDE_TEAM", true);
  const remark = await comment(dave, number, "Me too");
  const before = Date.now();
  await Promise.all([call(approveComment, team(), { number, id: remark.id }), call(approveComment, as(teammate), { number, id: remark.id })]);
  expect(told("comment.created", "Me too")).toBe(1);
  // Due to Carol with any others a few minutes on, as a new comment is.
  const { authorEmailDueAt } = await prisma.comment.findUniqueOrThrow({ where: { id: remark.id }, select: { authorEmailDueAt: true } });
  expect(authorEmailDueAt!.getTime()).toBeGreaterThanOrEqual(before + COMMENT_BATCH_MINUTES * 60_000);
  expect((await prisma.comment.findUniqueOrThrow({ where: { id: remark.id }, select: { createdAt: true } })).createdAt.getTime()).toBeGreaterThanOrEqual(before);
  expect(await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number } }, select: { commentCount: true } })).toEqual({ commentCount: 1 });
  // Due with the others by then, as a new comment's is: the cron sends it once the batch's wait is over.
  await prisma.comment.update({ where: { id: remark.id }, data: { authorEmailDueAt: new Date(Date.now() - 1000) } });
  await handlers.commentEmailsDue({}, { info: () => {}, warn: () => {} });
  expect(mailbox.emails.filter((email) => email.to.includes(carol.email) && email.subject.startsWith("New comment"))).toHaveLength(1);
});

test("rejecting deletes a held post or comment", async () => {
  const { number } = await post(owner);
  await moderate("EVERYONE_OUTSIDE_TEAM", true);
  const held = await post(carol, "Calendar sync");
  const remark = await comment(carol, number);
  expect(await call(rejectPost, team(), { number: held.number })).toEqual({ deleted: held.number });
  expect(await call(rejectComment, team(), { number, id: remark.id })).toEqual({ deleted: remark.id });
  expect(await prisma.post.count({ where: { projectId: project.id, number: held.number } })).toBe(0);
  expect(await prisma.comment.count({ where: { id: remark.id } })).toBe(0);
  expect(told("post.created", "Calendar sync") + told("comment.created", "Me too")).toBe(0);
  // Only a held one: a published comment stays, and one that isn't there is said so.
  const published = await comment(owner, number, "Thanks!");
  await expect(call(rejectComment, team(), { number, id: published.id })).rejects.toMatchObject({ status: 409, code: "not_held" });
  await expect(call(rejectComment, team(), { number, id: remark.id })).rejects.toMatchObject({ status: 404 });
  expect(await prisma.comment.count({ where: { id: published.id } })).toBe(1);
});

test("feedback.settings saves guests and every hold, and leaves out what it isn't given", async () => {
  expect(await call(feedbackSettings, team(), {})).toEqual({ guests: false, moderation: "guests", holdComments: false });
  expect(await call(feedbackSettings, team(), { guests: true, moderation: "everyone_outside_team", holdComments: true })).toEqual({
    guests: true,
    moderation: "everyone_outside_team",
    holdComments: true,
  });
  expect(await call(feedbackSettings, team(), { moderation: "off" })).toEqual({ guests: true, moderation: "off", holdComments: true });
  expect(await call(feedbackSettings, team(), { guests: false, moderation: "guests" })).toEqual({ guests: false, moderation: "guests", holdComments: true });
});

test("guests aren't turned on for a private portal", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  await expect(call(feedbackSettings, team(), { guests: true })).rejects.toMatchObject({ status: 409, code: "private_portal" });
  expect(await prisma.project.findUniqueOrThrow({ where: { id: project.id }, select: { guestsOn: true } })).toEqual({ guestsOn: false });
  expect(await call(feedbackSettings, team(), { guests: false, moderation: "everyone_outside_team" })).toMatchObject({ guests: false, moderation: "everyone_outside_team" });
});

test("making the portal private turns guests off, so making it public again doesn't bring them back", async () => {
  await call(feedbackSettings, team(), { guests: true });
  await call(updatePortal, team(), { access: "private" });
  await call(updatePortal, team(), { access: "public" });
  expect(await call(feedbackSettings, team(), {})).toMatchObject({ guests: false });
});

test("the team's API key is never held: its own posts, or those it writes for someone from the app", async () => {
  await moderate("EVERYONE_OUTSIDE_TEAM", true);
  await prisma.spamRule.create({ data: { projectId: project.id, field: "subject_or_body", matcher: "contains", value: "casino" } });
  const key = { actor: { kind: "apiKey" as const, keyId: "matrix", projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id };
  const author = { id: "app-user-1", name: "Sam" };
  const imported = await call(createPost, key, { board: "feature-requests", title: "Casino theme", author });
  expect(await heldAt(imported.number)).toBeNull();
  const { id } = await call(createComment, key, { number: imported.number, body: "Casino night", author });
  expect(await prisma.comment.findUniqueOrThrow({ where: { id }, select: { heldAt: true } })).toEqual({ heldAt: null });
});

test("nothing is merged into a held post, so rejecting it never takes another post's votes and comments with it", async () => {
  const published = await post(owner, "Calendar sync");
  await moderate("EVERYONE_OUTSIDE_TEAM");
  const held = await post(carol);
  await expect(call(mergePost, team(), { number: published.number, into: held.number })).rejects.toMatchObject({ status: 409, code: "merge_into_held" });
  await call(approvePost, team(), { number: held.number });
  await expect(call(mergePost, team(), { number: published.number, into: held.number })).resolves.toMatchObject({ into: held.number });
});

test("a comment approved on a post still held, or a merged held post approved, tells nobody", async () => {
  await moderate("EVERYONE_OUTSIDE_TEAM", true);
  const held = await post(carol, "Calendar sync");
  const original = await post(owner, "Calendar export");
  // A held comment of Dave's on Carol's held post (from before it was held: nobody else sees it now), approved while the post waits.
  const dave = await signUp("Dave");
  const { id: postId } = await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: held.number } } });
  const remark = await prisma.comment.create({ data: { projectId: project.id, postId, authorId: dave.id, body: "Me too", heldAt: new Date() } });
  await call(approveComment, team(), { number: held.number, id: remark.id });
  expect(told("comment.created", "Me too")).toBe(0);
  expect(await prisma.comment.findUniqueOrThrow({ where: { id: remark.id }, select: { heldAt: true, authorEmailDueAt: true } })).toEqual({ heldAt: null, authorEmailDueAt: null });
  // Merged while held, then approved: its original's now, so no new post to tell of.
  await call(mergePost, team(), { number: held.number, into: original.number });
  await call(approvePost, team(), { number: held.number });
  expect(told("post.created", "Calendar sync")).toBe(0);
});

test("a comment approved while its post is approved too is told of once the post is published", async () => {
  await moderate("EVERYONE_OUTSIDE_TEAM", true);
  const held = await post(carol, "Calendar sync");
  const dave = await signUp("Dave");
  const { id: postId } = await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: held.number } } });
  const remark = await prisma.comment.create({ data: { projectId: project.id, postId, authorId: dave.id, body: "Me too", heldAt: new Date() } });
  // The comment's approval reads its post while it's held; the post's approval commits before the comment's is written.
  const read = prisma.post.findUnique.bind(prisma.post);
  vi.spyOn(prisma.post, "findUnique").mockImplementationOnce((async (args: Parameters<typeof read>[0]) => {
    const found = await read(args);
    await call(approvePost, team(), { number: held.number });
    return found;
  }) as unknown as typeof prisma.post.findUnique);
  await call(approveComment, team(), { number: held.number, id: remark.id });
  expect(told("post.created", "Calendar sync")).toBe(1);
  expect(told("comment.created", "Me too")).toBe(1);
});
