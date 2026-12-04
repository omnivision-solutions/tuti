import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { type SlackFake, startSlackFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { sealSlackToken } from "@/lib/slack";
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

const posted = () => slack.calls.filter((c) => c.method === "chat.postMessage").map((c) => ({ thread: c.body.thread_ts, text: c.body.text }));

test("a status change posts in its thread, once, and a Slack outage neither fails the change nor loses the post", async () => {
  const dark = await fromSlack("Dark <mode> & more", "1733300000.000100");
  await move(dark.number, "under_review");
  await move(dark.number, "planned");
  expect(posted()).toEqual([{ thread: "1733300000.000100", text: expect.stringMatching(/^Planned: <https?:\/\/[^|]+\/dark-mode-more-1\|Dark &lt;mode&gt; &amp; more>$/) }]);
  // The job run again (a retry) posts nothing more.
  const planned = await prisma.postEvent.findFirstOrThrow({ where: { postId: dark.id, to: "PLANNED" } });
  await handlers.slackStatusPosted({ eventId: planned.id, postId: dark.id }, console);
  expect(posted()).toHaveLength(1);

  // Slack down (its call recorded, answered with a 500): the change goes through; the job's retry posts it.
  slack.failing.add("chat.postMessage");
  await expect(move(dark.number, "in_progress")).resolves.toMatchObject({ status: "in_progress" });
  slack.failing.clear();
  const started = await prisma.postEvent.findFirstOrThrow({ where: { postId: dark.id, to: "IN_PROGRESS" } });
  await handlers.slackStatusPosted({ eventId: started.id, postId: dark.id }, console);
  expect(posted().map((p) => p.text.split(":")[0])).toEqual(["Planned", "In progress", "In progress"]);
  // Moved back to Planned while Slack is down, then on to Under review: the Planned move's late retry says nothing.
  slack.failing.add("chat.postMessage");
  await move(dark.number, "planned");
  slack.failing.clear();
  await move(dark.number, "under_review");
  const replanned = await prisma.postEvent.findFirstOrThrow({ where: { postId: dark.id, to: "PLANNED" }, orderBy: { createdAt: "desc" } });
  await handlers.slackStatusPosted({ eventId: replanned.id, postId: dark.id }, console);
  expect(posted()).toHaveLength(4);
});

test("a post that never reached Slack is tried again", async () => {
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
  const planned = await prisma.postEvent.findFirstOrThrow({ where: { postId: dark.id, to: "PLANNED" } });
  await handlers.slackStatusPosted({ eventId: planned.id, postId: dark.id }, console);
  expect(posted()).toHaveLength(1);
});

test("a thread Slack refuses to post in is let go, not tried again", async () => {
  const dark = await fromSlack("Dark mode", "1733300000.000500");
  slack.refusing.set("chat.postMessage", "is_archived");
  await move(dark.number, "planned");
  slack.refusing.clear();
  const planned = await prisma.postEvent.findFirstOrThrow({ where: { postId: dark.id, to: "PLANNED" } });
  await handlers.slackStatusPosted({ eventId: planned.id, postId: dark.id }, console);
  expect(posted()).toHaveLength(1);
});

test("nothing is posted for a post held for approval or sample content", async () => {
  const held = await fromSlack("Held", "1733300000.000600");
  const sample = await fromSlack("Sample", "1733300000.000700");
  await prisma.post.update({ where: { id: held.id }, data: { heldAt: new Date() } });
  await prisma.post.update({ where: { id: sample.id }, data: { sample: true } });
  await move(held.number, "planned");
  await move(sample.number, "planned");
  expect(posted()).toEqual([]);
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

test("nothing is posted once Slack is removed, nor in a thread from another workspace", async () => {
  const elsewhere = await fromSlack("Dark mode", "1733300000.000300", `T-${randomUUID()}`);
  await move(elsewhere.number, "planned");
  const dark = await fromSlack("Export", "1733300000.000400");
  await call(removeSlack, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, {});
  await move(dark.number, "planned");
  expect(posted()).toEqual([]);
});
