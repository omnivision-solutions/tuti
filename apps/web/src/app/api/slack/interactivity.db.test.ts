import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { upsertProjectUser } from "@tuti/jobs";
import { type FakeSlackInstall, type SlackFake, signSlackRequest, startSlackFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { sealSlackToken } from "@/lib/slack";
import { createProject, signUp, type TestUser } from "@/test/helpers";

import { POST as interactivity } from "./interactivity/route";

let slack: SlackFake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let team: string;

beforeAll(async () => {
  slack = await startSlackFake();
});
afterAll(() => slack.close());
beforeEach(async () => {
  for (const [name, value] of Object.entries(slack.env)) {
    vi.stubEnv(name, value);
  }
  slack.calls.length = 0;
  slack.responses.length = 0;
  slack.users.clear();
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  team = `T-${randomUUID()}`;
  await install(project.id, { team: { id: team, name: "Acme" }, user: { id: "U-INSTALLER" } });
  slack.users.set("U-OLIVE", { email: owner.email.toUpperCase(), name: "Olive Owner" });
});
afterEach(() => vi.unstubAllEnvs());

/** Slack added to `projectId` (its bot token one the fake knows), as Add to Slack leaves it. */
async function install(projectId: string, who: FakeSlackInstall) {
  const exchange = await fetch(`${slack.env.SLACK_URL}/api/oauth.v2.access`, {
    method: "POST",
    body: new URLSearchParams({ client_id: slack.env.SLACK_CLIENT_ID, client_secret: slack.env.SLACK_CLIENT_SECRET, code: slack.code(who) }),
  });
  const { access_token: token } = (await exchange.json()) as { access_token: string };
  const id = (who.team ?? who.enterprise)!.id;
  await prisma.slackInstallation.create({ data: { projectId, teamId: id, teamName: "Acme", enterpriseInstall: !who.team, botToken: sealSlackToken(token) } });
}

/** What Slack sends the Request URL: the payload, form-encoded, signed (`timestamp`: when, in seconds). */
async function send(payload: object, { secret = slack.env.SLACK_SIGNING_SECRET, timestamp }: { secret?: string; timestamp?: number } = {}) {
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const headers = { "content-type": "application/x-www-form-urlencoded", ...signSlackRequest(secret, body, timestamp) };
  return interactivity(new Request("http://tuti.localhost:3100/api/slack/interactivity", { method: "POST", body, headers }));
}

type Message = { ts: string; thread_ts?: string; user?: string; text?: string };
const MESSAGE: Message = { ts: "1733300000.000100", user: "U-CUSTOMER", text: "Dark mode please\nThe dashboard is too bright at night." };

/** "Send to Tuti" on `message`, run by `user` from workspace `from` (an organisation's id too, for an org-wide install). */
const shortcut = (user = "U-OLIVE", from: { team?: string; enterprise?: string } = { team }, message = MESSAGE) => ({
  type: "message_action",
  callback_id: "send_to_tuti",
  trigger_id: `trigger-${randomUUID()}`,
  response_url: slack.responseUrl,
  team: from.team ? { id: from.team } : null,
  enterprise: from.enterprise ? { id: from.enterprise } : null,
  user: { id: user },
  channel: { id: "C-FEEDBACK" },
  message,
});

const viewsOpened = () => slack.calls.filter((c) => c.method === "views.open");

/** The form views.open was last given. */
const lastForm = () => JSON.parse(viewsOpened().at(-1)!.body.view!) as { private_metadata: string; blocks: { block_id: string; element: Record<string, unknown> }[] };

/** The form's submission, with what it was opened with (`metadata`) and what was picked. */
const submission = (metadata: string, fields: { title: string; board: string; details?: string }, user = "U-OLIVE") => ({
  type: "view_submission",
  team: { id: team },
  user: { id: user },
  view: {
    callback_id: "send_to_tuti",
    private_metadata: metadata,
    state: {
      values: {
        title: { title: { value: fields.title } },
        board: { board: { selected_option: { value: fields.board } } },
        details: { details: { value: fields.details ?? null } },
      },
    },
  },
});

describe("Send to Tuti", () => {
  test("a message becomes a post on the picked board, as its author, linked to the message, once", async () => {
    // Held for approval from anyone outside the team, but a teammate sent it.
    await prisma.project.update({ where: { id: project.id }, data: { moderation: "EVERYONE_OUTSIDE_TEAM" } });
    await prisma.board.create({ data: { projectId: project.id, slug: "bugs", name: "Bugs" } });
    slack.users.set("U-CUSTOMER", { email: "e2e-casey@example.com", name: "Casey Customer" });
    expect((await send(shortcut())).status).toBe(200);
    const form = lastForm();
    expect(form.blocks.find((b) => b.block_id === "title")!.element.initial_value).toBe("Dark mode please");
    expect(form.blocks.find((b) => b.block_id === "details")!.element.initial_value).toBe(MESSAGE.text);

    const submit = () => send(submission(form.private_metadata, { title: "Dark mode", board: "bugs", details: "Too bright at night" }));
    const shown = async (response: Response) => {
      const answer = (await response.json()) as { response_action: string; view: { blocks: { text: { text: string } }[] } };
      expect(answer.response_action).toBe("update");
      return answer.view.blocks[0]!.text.text;
    };
    expect(await shown(await submit())).toMatch(/^Posted: <https?:\/\/[^|]+\/feedback\/bugs\/dark-mode-1\|Dark mode>$/);
    // Sent again (Slack retrying, or submitted twice): nothing more is made, and the form says where it is.
    expect(await shown(await submit())).toMatch(/^Already on Tuti: <[^|]+\|Dark mode>$/);
    // Sent to Tuti again later: no form, just where it is.
    await send(shortcut());
    expect(viewsOpened()).toHaveLength(1);
    expect(slack.responses.at(-1)).toMatchObject({ response_type: "ephemeral", text: expect.stringMatching(/^Already on Tuti: <[^|]+\|Dark mode>$/) });

    const posts = await prisma.post.findMany({ where: { projectId: project.id }, include: { board: true, author: true, slackThread: true } });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ title: "Dark mode", body: "Too bright at night", heldAt: null, board: { slug: "bugs" }, author: { name: "Casey Customer" } });
    expect(posts[0]!.slackThread).toMatchObject({ teamId: team, channelId: "C-FEEDBACK", messageTs: MESSAGE.ts, threadTs: MESSAGE.ts });
    expect(await prisma.ssoIdentity.findFirst({ where: { projectId: project.id, userId: posts[0]!.authorId } })).toMatchObject({ externalId: `slack:${team}:U-CUSTOMER`, email: "e2e-casey@example.com" });
  });

  test("the message's author: a teammate or the project's user by their Slack email (never an imported lead's), else their own person; a bot's message the teammate's", async () => {
    const userWith = (externalId: string, email: string) => upsertProjectUser(project.id, externalId, { email });
    const customer = await userWith("app-casey", "e2e-casey@example.com");
    const lead = await userWith("lead-lee", "e2e-lee@example.com");
    await prisma.importedRecord.create({ data: { projectId: project.id, source: "FEATUREBASE", kind: "lead", externalId: "lee", localId: lead } });
    slack.users.set("U-TEAMMATE", { email: owner.email });
    slack.users.set("U-CASEY", { email: "e2e-casey@example.com" });
    slack.users.set("U-LEE", { email: "e2e-lee@example.com", name: "Lee" });
    // From a shared channel's other organisation, or a guest, with the customer's address: not taken for them.
    slack.users.set("U-OUTSIDE", { email: "e2e-casey@example.com", name: "Otto", external: true });
    slack.users.set("U-GUEST", { email: "e2e-casey@example.com", name: "Gus", guest: true });
    slack.users.set("U-BOT", { name: "Deploy bot", bot: true });
    const authorOf = async (n: number, user?: string) => {
      await send(shortcut("U-OLIVE", { team }, { ts: `1733300000.00020${n}`, user, text: `Message ${n}` }));
      await send(submission(lastForm().private_metadata, { title: `Message ${n}`, board: "feature-requests" }));
      return (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, title: `Message ${n}` }, select: { authorId: true } })).authorId;
    };
    expect(await authorOf(1, "U-TEAMMATE")).toBe(owner.id);
    expect(await authorOf(2, "U-CASEY")).toBe(customer);
    const notLead = await authorOf(3, "U-LEE");
    expect(notLead).not.toBe(lead);
    expect(await prisma.ssoIdentity.findFirst({ where: { userId: notLead } })).toMatchObject({ externalId: `slack:${team}:U-LEE` });
    expect(await authorOf(4, "U-OUTSIDE")).not.toBe(customer);
    expect(await authorOf(5)).toBe(owner.id);
    expect(await authorOf(7, "U-GUEST")).not.toBe(customer);
    expect(await authorOf(8, "U-BOT")).toBe(owner.id);
    // Someone Slack says nothing about: a person of their own, by their Slack id.
    expect(await prisma.ssoIdentity.findFirst({ where: { userId: await authorOf(6, "U-UNKNOWN") } })).toMatchObject({ externalId: `slack:${team}:U-UNKNOWN`, email: null });
  });

  test("a reply is linked to its thread, and the form shows the message as people read it", async () => {
    const reply = { ts: "1733300000.000300", thread_ts: "1733300000.000100", user: "U-OLIVE", text: "Q&amp;A page &lt; 2s, see <https://example.com/qa|the page> cc <@UDANA|dana> <@USAM> <#C1|general> by <!date^1733300000^{date_short}|Dec 4> <!here|here> in <#C2|> and <#C3> ping <!subteam^S1> <!subteam^S2|@design>" };
    await send(shortcut("U-OLIVE", { team }, reply));
    const form = lastForm();
    expect(form.blocks.find((b) => b.block_id === "details")!.element.initial_value).toBe("Q&A page < 2s, see the page cc @dana @someone #general by Dec 4 @here in #channel and #channel ping @team @design");
    await send(submission(form.private_metadata, { title: "Faster Q&A", board: "feature-requests" }));
    expect(await prisma.slackThread.findFirstOrThrow({ where: { projectId: project.id } })).toMatchObject({ messageTs: reply.ts, threadTs: reply.thread_ts });
  });

  test("from a private channel, Posted asks to add the app there for status updates; from a DM, where no app can be added, it doesn't", async () => {
    const posted = async (i: number, channel: { id: string; name: string }) => {
      await send({ ...shortcut("U-OLIVE", { team }, { ...MESSAGE, ts: `1733300000.00090${i}` }), channel });
      const answer = (await (await send(submission(lastForm().private_metadata, { title: `Private ${i}`, board: "feature-requests" }))).json()) as { view: { blocks: { text: { text: string } }[] } };
      return answer.view.blocks[0]!.text.text;
    };
    expect(await posted(0, { id: "C-SECRET", name: "privategroup" })).toMatch(/^Posted: <[^|]+\|Private 0>\nAdd the Tuti app to this conversation to get status updates in the thread\.$/);
    expect(await posted(1, { id: "D-OLIVE", name: "directmessage" })).toMatch(/^Posted: <[^|]+\|Private 1>$/);
    expect(await posted(2, { id: "G-GROUP", name: "mpdm-olive--sam-1" })).toMatch(/^Posted: <[^|]+\|Private 2>$/);
  });

  test("a Slack user not on the team, or a guest with a teammate's address, is told they can't, and no form opens", async () => {
    slack.users.set("U-STRANGER", { email: "e2e-stranger@example.com" });
    slack.users.set("U-GUEST", { email: owner.email, guest: true });
    slack.users.set("U-EXTERNAL", { email: owner.email, external: true });
    for (const user of ["U-STRANGER", "U-GUEST", "U-EXTERNAL"]) {
      const before = slack.responses.length;
      expect((await send(shortcut(user))).status).toBe(200);
      expect(slack.responses.slice(before)).toEqual([{ response_type: "ephemeral", text: "Only the team on Tuti can send messages to it." }]);
    }
    expect(viewsOpened()).toHaveLength(0);
    // Nor does a submission from them make anything.
    await send(shortcut());
    const answer = await (await send(submission(lastForm().private_metadata, { title: "Dark mode", board: "feature-requests" }, "U-STRANGER"))).json();
    expect(answer).toMatchObject({ response_action: "errors" });
    expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(0);
  });

  test("with Feedback off the shortcut says so at once, and no form opens", async () => {
    await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["FEEDBACK"] } });
    const opened = viewsOpened().length;
    expect((await send(shortcut())).status).toBe(200);
    expect(viewsOpened().length).toBe(opened);
    expect(slack.responses.at(-1)).toMatchObject({ response_type: "ephemeral", text: "Feedback is off in this project" });
  });

  test("a submission the post can't be made from says why on its field, and makes nothing", async () => {
    await send(shortcut());
    const { private_metadata: metadata } = lastForm();
    const errorsFor = async (fields: { title: string; board: string }) => ((await (await send(submission(metadata, fields))).json()) as { errors: object }).errors;
    expect(await errorsFor({ title: "Hi", board: "feature-requests" })).toEqual({ title: "Title is too short" });
    // The board deleted since the form opened.
    expect(await errorsFor({ title: "Dark mode", board: "gone" })).toEqual({ board: "Board not found" });
    // Feedback switched off since the form opened (operations/products.ts).
    await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["FEEDBACK"] } });
    expect(await errorsFor({ title: "Dark mode", board: "feature-requests" })).toEqual({ details: "Feedback is off in this project" });
    await prisma.project.update({ where: { id: project.id }, data: { productsOff: [] } });
    expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(0);
    expect(await prisma.slackThread.count({ where: { projectId: project.id } })).toBe(0);
    expect(await prisma.ssoIdentity.count({ where: { projectId: project.id } })).toBe(0);
    // The form itself not opening: said, not silent.
    slack.refusing.set("views.open", "internal_error");
    await send(shortcut());
    expect(slack.responses.at(-1)).toMatchObject({ response_type: "ephemeral", text: "Slack didn't answer. Try again." });
    slack.refusing.clear();
  });

  test("a teammate's address counts only verified, or as the project's invite was sent to it", async () => {
    const unverified = await signUp("Uma Unverified", undefined, { verified: false });
    await prisma.teamMember.create({ data: { projectId: project.id, userId: unverified.id, role: "MEMBER" } });
    slack.users.set("U-UMA", { email: unverified.email });
    await send(shortcut("U-UMA"));
    expect(viewsOpened()).toHaveLength(0);
    expect(slack.responses.at(-1)).toMatchObject({ text: "Only the team on Tuti can send messages to it." });
    await prisma.invitation.create({
      data: { projectId: project.id, email: unverified.email.toUpperCase(), tokenHash: randomUUID(), createdById: owner.id, expiresAt: new Date(), acceptedAt: new Date(), acceptedById: unverified.id },
    });
    await send(shortcut("U-UMA"));
    expect(viewsOpened()).toHaveLength(1);
  });

  test("a form open while a Slack admin moves the workspace to another project posts in neither", async () => {
    await send(shortcut());
    const { private_metadata: metadata } = lastForm();
    const other = await createProject(await signUp("Oscar Other"));
    await prisma.slackInstallation.update({ where: { projectId: project.id }, data: { teamId: null, botToken: null, disconnectedAt: new Date() } });
    await install(other.id, { team: { id: team, name: "Acme" }, user: { id: "U-INSTALLER" } });
    const answer = (await (await send(submission(metadata, { title: "Dark mode", board: "feature-requests" }))).json()) as { view: { blocks: { text: { text: string } }[] } };
    expect(answer.view.blocks[0]!.text.text).toBe("Slack was moved to another project since this form opened. Nothing was posted.");
    expect(await prisma.post.count({ where: { projectId: { in: [project.id, other.id] } } })).toBe(0);
  });

  test("Slack failing for now to answer who someone is decides nothing: the same form asks to try again, and nothing is made", async () => {
    await send(shortcut());
    const { private_metadata: metadata } = lastForm();
    const submitted = async () => (await (await send(submission(metadata, { title: "Dark mode", board: "feature-requests" }))).json()) as object;
    // A field error, not a new view: the form keeps what was typed, to send again.
    const TRY_AGAIN = { response_action: "errors", errors: { title: "Slack didn't answer. Try again." } };
    for (const fail of [() => slack.refusing.set("users.info", "internal_error"), () => slack.refusing.set("users.info", "ratelimited"), () => slack.failing.add("users.info")]) {
      fail();
      expect(await submitted()).toEqual(TRY_AGAIN);
      // Nor does the form open on it.
      await send(shortcut());
      expect(slack.responses.at(-1)).toMatchObject({ text: "Slack didn't answer. Try again." });
      slack.refusing.clear();
      slack.failing.clear();
    }
    // The message's author, whom Slack doesn't answer about for now.
    slack.users.set("U-CUSTOMER", { refused: "internal_error" });
    expect(await submitted()).toEqual(TRY_AGAIN);
    expect(viewsOpened()).toHaveLength(1);
    expect(await prisma.post.count({ where: { projectId: project.id } })).toBe(0);
    expect(await prisma.ssoIdentity.count({ where: { projectId: project.id } })).toBe(0);
  });

  test("an author Slack won't show (user_not_visible) is their own Slack person; a sender Slack won't show is refused", async () => {
    slack.users.set("U-CUSTOMER", { refused: "user_not_visible" });
    await send(shortcut());
    const { private_metadata: metadata } = lastForm();
    await send(submission(metadata, { title: "Dark mode", board: "feature-requests" }));
    const post = await prisma.post.findFirstOrThrow({ where: { projectId: project.id }, select: { authorId: true } });
    expect(await prisma.ssoIdentity.findFirst({ where: { userId: post.authorId } })).toMatchObject({ externalId: `slack:${team}:U-CUSTOMER` });
    slack.users.set("U-OLIVE", { refused: "account_inactive" });
    await send(shortcut("U-OLIVE", { team }, { ...MESSAGE, ts: "1733300000.000900" }));
    expect(slack.responses.at(-1)).toMatchObject({ text: "Only the team on Tuti can send messages to it." });
  });

  test("a response URL that isn't Slack's gets nothing", async () => {
    // The fake itself under another name: another origin, so nothing is posted to it.
    const elsewhere = slack.responseUrl.replace("127.0.0.1", "localhost");
    expect((await send({ ...shortcut("U-STRANGER"), response_url: elsewhere })).status).toBe(200);
    expect(slack.responses).toEqual([]);
  });

  test("a request with a bad signature or an old time is refused", async () => {
    expect((await send(shortcut(), { secret: "another-secret" })).status).toBe(401);
    // Signed six minutes before the clock reads now.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-04T12:06:00Z") });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    expect((await send(shortcut(), { timestamp: Date.parse("2026-12-04T12:00:00Z") / 1000 })).status).toBe(401);
    expect(viewsOpened()).toHaveLength(0);
  });

  test("a request from another workspace acts only there: none without an install, and its own project's team otherwise", async () => {
    expect((await send(shortcut("U-OLIVE", { team: `T-${randomUUID()}` }))).status).toBe(404);
    // Another project's workspace: Olive isn't on that project's team.
    const other = await createProject(await signUp("Oscar Other"));
    const elsewhere = `T-${randomUUID()}`;
    await install(other.id, { team: { id: elsewhere, name: "Elsewhere" }, user: { id: "U-INSTALLER" } });
    await send(shortcut("U-OLIVE", { team: elsewhere }));
    expect(slack.responses.at(-1)).toMatchObject({ text: "Only the team on Tuti can send messages to it." });
    expect(viewsOpened()).toHaveLength(0);
  });

  test("a workspace's own install wins over an organisation-wide one covering it on another project", async () => {
    const organisation = `E-${randomUUID()}`;
    const other = await createProject(await signUp("Oscar Other"));
    // The organisation's install first, then the workspace's (rows come back in either order).
    await prisma.slackInstallation.delete({ where: { projectId: project.id } });
    await install(other.id, { team: null, enterprise: { id: organisation, name: "Acme Org" }, user: { id: "U-INSTALLER" } });
    await install(project.id, { team: { id: team, name: "Acme" }, user: { id: "U-INSTALLER" } });
    // Olive is on this project's team (the workspace's install), not the organisation's project.
    await send(shortcut("U-OLIVE", { team, enterprise: organisation }));
    expect(viewsOpened()).toHaveLength(1);
    // A workspace with no install of its own: the organisation's.
    await send(shortcut("U-OLIVE", { team: `T-${randomUUID()}`, enterprise: organisation }));
    expect(viewsOpened()).toHaveLength(1);
    expect(slack.responses.at(-1)).toMatchObject({ text: "Only the team on Tuti can send messages to it." });
  });
});
