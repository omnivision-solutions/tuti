import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { prisma } from "@tuti/db";
import { handlers, postGeneration } from "@tuti/jobs";
import { type SlackFake, startSlackFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { sealSlackToken } from "@/lib/slack";
import { runOperation } from "@/server/operations/define";
import { updatePost } from "@/server/operations/manage";
import { removeSlack } from "@/server/operations/slack";
import { call } from "@/test/call";
import { actAs, callerNow, createProject, signUp, type TestUser } from "@/test/helpers";

// Status changes said in a post's Slack thread (docs/plan.md, Level with UserJot, Slack, SL3).

let slack: SlackFake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let team: string;
let posts = 0;

beforeAll(async () => {
  slack = await startSlackFake();
});
afterAll(() => slack.close());
beforeEach(async () => {
  for (const [name, value] of Object.entries(slack.env)) {
    vi.stubEnv(name, value);
  }
  slack.calls.length = 0;
  slack.failing.clear();
  slack.outside.clear();
  slack.failingIn.clear();
  slack.refusing.clear();
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
  team = `T-${randomUUID()}`;
  // Slack added, its bot token one the fake knows, as Add to Slack leaves it.
  const exchange = await fetch(`${slack.env.SLACK_URL}/api/oauth.v2.access`, {
    method: "POST",
    body: new URLSearchParams({ client_id: slack.env.SLACK_CLIENT_ID, client_secret: slack.env.SLACK_CLIENT_SECRET, code: slack.code({ team: { id: team, name: "Acme" }, user: { id: "U-INSTALLER" } }) }),
  });
  const { access_token: token } = (await exchange.json()) as { access_token: string };
  await prisma.slackInstallation.create({ data: { projectId: project.id, teamId: team, teamName: "Acme", botToken: sealSlackToken(token) } });
});
afterEach(() => vi.unstubAllEnvs());

/** A post Send to Tuti made from a message in `thread` of workspace `teamId`. */
async function fromSlack(title: string, thread: string, teamId = team) {
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: ++posts, title } });
  await prisma.slackThread.create({ data: { projectId: project.id, postId: post.id, teamId, channelId: "C-FEEDBACK", messageTs: thread, threadTs: thread } });
  return post;
}

/** A status menu's change (posts.update through the router). */
const move = async (number: number, status: "planned" | "in_progress" | "under_review") => (await callerNow()).posts.update({ project: project.slug, number, status });

/** The job of the post's latest move, as it was queued, to run again later (a retry). */
async function retryOf(postId: string) {
  const [event, generation] = await Promise.all([prisma.postEvent.findFirstOrThrow({ where: { postId }, orderBy: { createdAt: "desc" } }), postGeneration(postId)]);
  return () => handlers.slackStatusPosted({ eventId: event.id, postId, generation }, console);
}

const posted = () => slack.calls.filter((c) => c.method === "chat.postMessage").map((c) => ({ thread: c.body.thread_ts, text: c.body.text }));

test("a status change posts in its thread, once, and a Slack outage neither fails the change nor loses the post", async () => {
  const dark = await fromSlack("Dark <mode> & more", "1733300000.000100");
  await move(dark.number, "under_review");
  await move(dark.number, "planned");
  expect(posted()).toEqual([{ thread: "1733300000.000100", text: expect.stringMatching(/^Planned: <https?:\/\/[^|]+\/dark-mode-more-1\|Dark &lt;mode&gt; &amp; more>$/) }]);
  // The job run again (a retry) posts nothing more.
  await (await retryOf(dark.id))();
  expect(posted()).toHaveLength(1);

  // Slack down (its call recorded, answered with a 500): the change goes through; the job's retry posts it.
  slack.failing.add("chat.postMessage");
  await expect(move(dark.number, "in_progress")).resolves.toMatchObject({ status: "in_progress" });
  slack.failing.clear();
  await (await retryOf(dark.id))();
  expect(posted().map((p) => p.text.split(":")[0])).toEqual(["Planned", "In progress", "In progress"]);
  // Moved back to Planned while Slack is down, then on to Under review: the Planned move's late retry says nothing.
  slack.failing.add("chat.postMessage");
  await move(dark.number, "planned");
  slack.failing.clear();
  const replanned = await retryOf(dark.id);
  await move(dark.number, "under_review");
  await replanned();
  expect(posted()).toHaveLength(4);
});

test("a post that never reached Slack is tried again, one Slack took but never answered isn't", async () => {
  const dark = await fromSlack("Dark mode", "1733300000.000800");
  // Nothing listening there: the connection is refused.
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address() as AddressInfo;
  await new Promise((resolve) => closed.close(resolve));
  vi.stubEnv("SLACK_URL", `http://127.0.0.1:${port}`);
  await move(dark.number, "planned");
  vi.stubEnv("SLACK_URL", slack.env.SLACK_URL);
  expect(posted()).toEqual([]);
  await (await retryOf(dark.id))();
  expect(posted()).toHaveLength(1);

  // Taken, then the connection closed without an answer: it may have been posted, so it isn't again.
  slack.hangingUp.add("chat.postMessage");
  await move(dark.number, "in_progress");
  slack.hangingUp.clear();
  await (await retryOf(dark.id))();
  expect(posted()).toHaveLength(2);
});

test("a channel the app isn't in is let go, not tried again; Slack failing for now is", async () => {
  const dark = await fromSlack("Dark mode", "1733300000.000500");
  slack.outside.add("C-FEEDBACK");
  await move(dark.number, "planned");
  slack.outside.clear();
  await (await retryOf(dark.id))();
  expect(posted()).toHaveLength(1);

  slack.refusing.set("chat.postMessage", "ratelimited");
  await move(dark.number, "in_progress");
  slack.refusing.clear();
  await (await retryOf(dark.id))();
  expect(posted()).toHaveLength(3);
});

test("a move made while a thread's post is slow is said by its own job; the older one stops", async () => {
  const dark = await fromSlack("Dark mode", "1733300000.001200");
  const merged = await fromSlack("Night theme", "1733300000.001300");
  await prisma.post.update({ where: { id: merged.id }, data: { duplicateOfId: dark.id, status: "CLOSED" } });
  const held = slack.hold("chat.postMessage");
  const planning = move(dark.number, "planned");
  await held.reached;
  await move(dark.number, "in_progress");
  held.release();
  await planning;
  expect(posted().map((p) => p.text.split(":")[0])).toEqual(["Planned", "In progress", "In progress"]);
});

test("Autopilot's move going out by itself posts nothing", async () => {
  const dark = await fromSlack("Dark mode", "1733300000.001400");
  // As the runner applies it, past the router (`quietly`: nobody on the team approved it).
  await runOperation(updatePost, { actor: { kind: "user", userId: owner.id }, projectId: project.id, quietly: true } as Parameters<typeof runOperation>[1], { number: dark.number, status: "in_progress" });
  expect(posted()).toEqual([]);
});

test("nothing is posted for a post held for approval, sample content or a Team only post; a private post's title only in its own thread", async () => {
  const held = await fromSlack("Held", "1733300000.000600");
  const sample = await fromSlack("Sample", "1733300000.000700");
  const teamOnly = await fromSlack("Team only", "1733300000.000900");
  await prisma.post.update({ where: { id: held.id }, data: { heldAt: new Date() } });
  await prisma.post.update({ where: { id: sample.id }, data: { sample: true } });
  await prisma.post.update({ where: { id: teamOnly.id }, data: { visibility: "TEAM" } });
  for (const { number } of [held, sample, teamOnly]) {
    await move(number, "planned");
  }
  expect(posted()).toEqual([]);

  const secret = await fromSlack("Acme's SSO", "1733300000.001000");
  const merged = await fromSlack("SSO", "1733300000.001100");
  await prisma.post.update({ where: { id: secret.id }, data: { visibility: "PRIVATE" } });
  await prisma.post.update({ where: { id: merged.id }, data: { duplicateOfId: secret.id, status: "CLOSED" } });
  await move(secret.number, "planned");
  expect(posted().map((p) => p.thread)).toEqual(["1733300000.001000"]);
});

test("publishing a changelog entry posts Completed in the thread of its post and of posts merged into it", async () => {
  const original = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: ++posts, title: "Dark mode" } });
  const merged = await fromSlack("Night theme", "1733300000.000200");
  await prisma.post.update({ where: { id: merged.id }, data: { duplicateOfId: original.id, status: "CLOSED" } });
  const caller = await callerNow();
  const entry = await caller.changelog.create({ project: project.slug, title: "Dark mode is here", posts: [original.number] });
  await caller.changelog.publish({ project: project.slug, number: entry.number });
  expect(posted()).toEqual([{ thread: "1733300000.000200", text: expect.stringMatching(/^Completed: <[^|]+\|Dark mode>$/) }]);
});

test("two messages of one thread made into posts and merged get one reply, and a retry none more", async () => {
  const dark = await fromSlack("Dark mode", "1733300000.001500");
  // A reply in the same thread, sent to Tuti too.
  const reply = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: ++posts, title: "Dark mode too" } });
  await prisma.slackThread.create({ data: { projectId: project.id, postId: reply.id, teamId: team, channelId: "C-FEEDBACK", messageTs: "1733300000.001600", threadTs: "1733300000.001500" } });
  await prisma.post.update({ where: { id: reply.id }, data: { duplicateOfId: dark.id, status: "CLOSED" } });
  await move(dark.number, "planned");
  await (await retryOf(dark.id))();
  expect(posted()).toEqual([{ thread: "1733300000.001500", text: expect.stringMatching(/^Planned: /) }]);
});

test("a post merged in between retries makes no thread new: each thread gets one reply", async () => {
  const dark = await fromSlack("Dark mode", "1733300000.001700");
  const other = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: ++posts, title: "Night theme" } });
  await prisma.slackThread.create({ data: { projectId: project.id, postId: other.id, teamId: team, channelId: "C-OTHER", messageTs: "1733300000.001800", threadTs: "1733300000.001800" } });
  await prisma.post.update({ where: { id: other.id }, data: { duplicateOfId: dark.id, status: "CLOSED" } });
  // Posted in the first thread; Slack down for the second (its call recorded, answered with a 500).
  slack.failingIn.add("C-OTHER");
  await move(dark.number, "planned");
  slack.failingIn.clear();
  const retry = await retryOf(dark.id);
  // Meanwhile an older post from the first thread is merged in: that thread's oldest row is now another.
  const older = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: ++posts, title: "Dark theme", duplicateOfId: dark.id, status: "CLOSED" } });
  await prisma.slackThread.create({ data: { projectId: project.id, postId: older.id, teamId: team, channelId: "C-FEEDBACK", messageTs: "1733300000.001650", threadTs: "1733300000.001700", createdAt: new Date(0) } });
  await retry();
  const calls = slack.calls.filter((c) => c.method === "chat.postMessage").map((c) => `${c.body.channel} ${c.body.thread_ts}`);
  expect(calls).toEqual(expect.arrayContaining(["C-FEEDBACK 1733300000.001700", "C-OTHER 1733300000.001800"]));
  // The first thread once; the second twice: its failed call, then the retry's.
  expect(calls.filter((c) => c.startsWith("C-FEEDBACK"))).toHaveLength(1);
  expect(calls.filter((c) => c.startsWith("C-OTHER"))).toHaveLength(2);
});

test("nothing is posted once Slack is removed, nor in a thread from another workspace", async () => {
  const elsewhere = await fromSlack("Dark mode", "1733300000.000300", `T-${randomUUID()}`);
  await move(elsewhere.number, "planned");
  const dark = await fromSlack("Export", "1733300000.000400");
  await call(removeSlack, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, {});
  await move(dark.number, "planned");
  expect(posted()).toEqual([]);
});
