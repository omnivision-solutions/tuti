import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { type FakeSlackInstall, type SlackFake, startSlackFake } from "@tuti/testkit";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

import IntegrationsSettingsPage from "@/app/app/(workspace)/[project]/settings/(admin)/integrations/page";
import { SlackAction } from "@/components/slack-connection";
import { openSlackToken } from "@/lib/slack";
import { getSlackStatus, lockSlackInstalls, removeSlack } from "@/server/operations/slack";
import { call } from "@/test/call";
import { actAs, addMember, createProject, signUp, type TestUser, untilWaitingOnLock } from "@/test/helpers";

import { GET as install } from "./install/route";
import { GET as oauth } from "./oauth/route";

let slack: SlackFake;
let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeAll(async () => {
  slack = await startSlackFake();
});
afterAll(() => slack.close());
beforeEach(async () => {
  for (const [name, value] of Object.entries(slack.env)) {
    vi.stubEnv(name, value);
  }
  ACME = workspace();
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});
afterEach(() => vi.unstubAllEnvs());

const APP = "http://tuti.localhost:3100";
const location = (response: Response) => response.headers.get("location") ?? "";
/** A request from one of the app's own pages, as Add to Slack is. */
const FROM_APP = { headers: { "sec-fetch-site": "same-origin" } };

/** Add to Slack's state, as the signed-in person starts it for `slug`. */
async function start(slug: string) {
  const started = location(await install(new Request(`${APP}/api/slack/install?project=${slug}`, FROM_APP)));
  expect(started).toMatch(new RegExp(`^${slack.env.SLACK_URL}/oauth/v2/authorize\\?`));
  return new URL(started).searchParams.get("state")!;
}

/** Slack's authorize page coming back to the Redirect URL with a code for `who`: where the person lands. */
const finish = async (state: string, who: FakeSlackInstall) =>
  location(await oauth(new Request(`${APP}/api/slack/oauth?code=${slack.code(who)}&state=${encodeURIComponent(state)}`)));

/** Adds Slack to `slug` as the signed-in person, installed by `who` on Slack's side: where they land. */
const addSlack = async (slug: string, who: FakeSlackInstall) => finish(await start(slug), who);

/** A workspace of its own (tests share the file's database), installed by a member who isn't its admin. */
const workspace = (): FakeSlackInstall => ({ team: { id: `T-${randomUUID()}`, name: "Acme" }, user: { id: "U-MEMBER" } });
let ACME: FakeSlackInstall;
const integrations = (slug: string, result: string) => `${APP}/app/${slug}/settings/integrations?slack=${result}`;
const status = (projectId: string, user: TestUser) => call(getSlackStatus, { actor: { kind: "user", userId: user.id }, projectId }, {});

/**
 * What Settings → Integrations shows for `slug`, as the signed-in person: its text (each element's own strings) and the
 * Slack card's action's props (null: none, where the server has no Slack app).
 */
async function integrationsPage(slug: string) {
  const texts: string[] = [];
  let slackAction: unknown = null;
  const walk = (node: unknown) => {
    if (typeof node === "string") {
      texts.push(node);
    } else if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === "object") {
      const element = node as { type?: unknown; props?: { children?: unknown } };
      if (element.type === SlackAction) {
        slackAction = element.props;
      }
      walk(element.props?.children);
    }
  };
  walk(await IntegrationsSettingsPage({ params: Promise.resolve({ project: slug }), searchParams: Promise.resolve({}) } as never));
  return { texts, slackAction };
}

/** A second project, with its own owner, signed in as them. */
async function otherProject() {
  const otherOwner = await signUp("Oscar Other");
  const other = await createProject(otherOwner);
  actAs(otherOwner);
  return { other, otherOwner };
}

describe("Add to Slack", () => {
  test("connects the workspace, keeping the bot's token encrypted", async () => {
    expect(await addSlack(project.slug, ACME)).toBe(integrations(project.slug, "connected"));
    const row = await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: project.id } });
    expect(row).toMatchObject({ teamId: ACME.team!.id, teamName: "Acme", enterpriseInstall: false, disconnectedAt: null });
    expect(row.botToken).not.toContain("xoxb");
    expect(openSlackToken(row.botToken!)).toMatch(/^xoxb-fake-/);
    expect(await status(project.id, owner)).toEqual({ workspace: "Acme", disconnected: false });
    // The card's line: what Slack does here, now that it's added.
    expect((await integrationsPage(project.slug)).texts).toEqual(expect.arrayContaining(["Slack · Acme", "Turn messages into posts"]));
  });

  test("a state another admin started, or none of ours, connects nothing", async () => {
    const state = await start(project.slug);
    const admin = await addMember(project.id, "ADMIN");
    actAs(admin);
    expect(await finish(state, ACME)).toBe(integrations(project.slug, "expired"));
    expect(await finish("not-a-state", ACME)).toBe(`${APP}/app`);
    expect(await prisma.slackInstallation.count({ where: { projectId: project.id } })).toBe(0);
  });

  test("only the app's own pages start it: another site, a portal or a link from a chat or mail app goes nowhere", async () => {
    for (const site of ["cross-site", "same-site", "none", undefined]) {
      const fromElsewhere: RequestInit = { headers: site ? { "sec-fetch-site": site } : {} };
      expect(location(await install(new Request(`${APP}/api/slack/install?project=${project.slug}`, fromElsewhere)))).toBe(`${APP}/app`);
    }
  });

  test("Slack not confirming the install (no code, one it doesn't know, or not answering) keeps nothing; cancelling on Slack goes back as it was", async () => {
    const back = (query: string, state: string) => oauth(new Request(`${APP}/api/slack/oauth?${query}&state=${encodeURIComponent(state)}`)).then(location);
    expect(await back("", await start(project.slug))).toBe(integrations(project.slug, "unconfirmed"));
    expect(await back("code=not-a-code", await start(project.slug))).toBe(integrations(project.slug, "unconfirmed"));
    const state = await start(project.slug);
    slack.failing.add("oauth.v2.access");
    expect(await finish(state, ACME)).toBe(integrations(project.slug, "unconfirmed"));
    slack.failing.clear();
    expect(await back("error=access_denied", await start(project.slug))).toBe(`${APP}/app/${project.slug}/settings/integrations`);
    expect(await prisma.slackInstallation.count({ where: { projectId: project.id } })).toBe(0);
  });

  test("a project connected to one workspace can't add another: refused, the first stays, and the unused token is revoked", async () => {
    await addSlack(project.slug, ACME);
    const before = await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: project.id } });
    const calls = slack.calls.length;
    expect(await addSlack(project.slug, workspace())).toBe(integrations(project.slug, "otherWorkspace"));
    expect(await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ teamId: ACME.team!.id, botToken: before.botToken });
    const revoked = slack.calls.slice(calls).filter((c) => c.method === "auth.revoke");
    expect(revoked).toHaveLength(1);
    expect(revoked[0]!.token).not.toBe(openSlackToken(before.botToken!));
    // Slack no longer takes it.
    const checked = await fetch(`${slack.env.SLACK_URL}/api/auth.test`, { method: "POST", headers: { authorization: `Bearer ${revoked[0]!.token}` } });
    expect(await checked.json()).toMatchObject({ ok: false });
    expect(await status(project.id, owner)).toEqual({ workspace: "Acme", disconnected: false });
  });

  test("a project connected to one workspace adding one another project holds: refused, and the token, maybe that project's, isn't revoked", async () => {
    // Project A holds W2; project B, connected to W1, finishes an install from W2 (by W2's admin, so it gets past "taken").
    const w2 = workspace();
    await addSlack(project.slug, w2);
    const held = await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: project.id } });
    const { other } = await otherProject();
    await addSlack(other.slug, ACME);
    const calls = slack.calls.length;
    expect(await addSlack(other.slug, { ...w2, user: { id: "U-ADMIN", admin: true } })).toBe(integrations(other.slug, "otherWorkspace"));
    expect(slack.calls.slice(calls).map((c) => c.method)).not.toContain("auth.revoke");
    expect(await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ teamId: w2.team!.id, botToken: held.botToken });
    expect(await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: other.id } })).toMatchObject({ teamId: ACME.team!.id });
    expect(await status(project.id, owner)).toEqual({ workspace: "Acme", disconnected: false });
  });

  test("another project's install from the same workspace is refused, without naming the project that has it", async () => {
    await addSlack(project.slug, ACME);
    const { other } = await otherProject();
    const landed = await addSlack(other.slug, { ...ACME, user: { id: "U-OTHER" } });
    expect(landed).toBe(integrations(other.slug, "taken"));
    expect(landed).not.toContain(project.slug);
    // The admin check asked Slack about the person who installed, with the new install's token.
    expect(slack.calls.at(-1)).toMatchObject({ method: "users.info", body: { user: "U-OTHER" }, token: expect.stringMatching(/^xoxb-fake-/) });
    expect(await prisma.slackInstallation.findUnique({ where: { teamId: ACME.team!.id }, select: { projectId: true } })).toEqual({ projectId: project.id });
    expect(await prisma.slackInstallation.count({ where: { projectId: other.id } })).toBe(0);
    // Slack not answering the admin check isn't a "no": the admin is told to try again, and nothing moves.
    slack.failing.add("users.info");
    onTestFinished(() => slack.failing.clear());
    expect(await addSlack(other.slug, { ...ACME, user: { id: "U-ADMIN", admin: true } })).toBe(integrations(other.slug, "unconfirmed"));
    slack.failing.clear();
    // Nor is Slack refusing it (HTTP 200, ok: false): only the person's roles say no.
    for (const error of ["internal_error", "missing_scope"]) {
      slack.refusing.set("users.info", error);
      onTestFinished(() => slack.refusing.clear());
      expect(await addSlack(other.slug, { ...ACME, user: { id: "U-ADMIN", admin: true } })).toBe(integrations(other.slug, "unconfirmed"));
    }
    expect(await prisma.slackInstallation.findUnique({ where: { teamId: ACME.team!.id }, select: { projectId: true } })).toEqual({ projectId: project.id });
  });

  test("the workspace's admin or owner moves it to their project: the old project's token is deleted, and it says Slack was disconnected", async () => {
    for (const roles of [{ admin: true }, { owner: true }]) {
      ACME = workspace();
      actAs(owner);
      await addSlack(project.slug, ACME);
      const { other, otherOwner } = await otherProject();
      const calls = slack.calls.length;
      expect(await addSlack(other.slug, { ...ACME, user: { id: "U-ADMIN", ...roles } })).toBe(integrations(other.slug, "connected"));
      // Not revoked: the new project may hold the same token.
      expect(slack.calls.slice(calls).map((c) => c.method)).not.toContain("auth.revoke");
      expect(await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ teamId: null, botToken: null, disconnectedAt: expect.any(Date) });
      expect(await status(project.id, owner)).toEqual({ workspace: null, disconnected: true });
      expect(await status(other.id, otherOwner)).toEqual({ workspace: "Acme", disconnected: false });
      // The old project's card says so, with Add to Slack.
      actAs(owner);
      expect(await integrationsPage(project.slug)).toMatchObject({
        texts: expect.arrayContaining(["Slack was disconnected: a Slack admin added it to another project"]),
        slackAction: { projectSlug: project.slug, workspace: null },
      });
    }
  });

  test("an organisation-wide install is moved only by the organisation's admin or owner, not a workspace admin", async () => {
    const grid: FakeSlackInstall = { team: null, enterprise: { id: `E-${randomUUID()}`, name: "Grid" }, user: { id: "U-ORG" } };
    expect(await addSlack(project.slug, grid)).toBe(integrations(project.slug, "connected"));
    expect(await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ teamId: grid.enterprise!.id, enterpriseId: grid.enterprise!.id, enterpriseInstall: true });
    const { other } = await otherProject();
    expect(await addSlack(other.slug, { ...grid, user: { id: "U-WS-ADMIN", admin: true, owner: true } })).toBe(integrations(other.slug, "taken"));
    expect(await addSlack(other.slug, { ...grid, user: { id: "U-ORG-ADMIN", orgAdmin: true } })).toBe(integrations(other.slug, "connected"));
    expect(await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ teamId: null, botToken: null });
  });
});

test("Remove revokes the token with Slack and deletes it, and the workspace is free for another project", async () => {
  await addSlack(project.slug, ACME);
  const token = openSlackToken((await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: project.id } })).botToken!);
  const actor = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  expect(await call(removeSlack, actor, {})).toEqual({});
  expect(slack.calls.at(-1)).toMatchObject({ method: "auth.revoke", token });
  expect(await prisma.slackInstallation.count({ where: { projectId: project.id } })).toBe(0);
  expect(await status(project.id, owner)).toEqual({ workspace: null, disconnected: false });
  await expect(call(removeSlack, actor, {})).rejects.toMatchObject({ status: 409 });
  const { other } = await otherProject();
  expect(await addSlack(other.slug, ACME)).toBe(integrations(other.slug, "connected"));
});

test("Settings → Integrations: an integration the server has no app for says it isn't set up, naming no variable", async () => {
  vi.stubEnv("GITHUB_APP_SLUG", "");
  const notSetUp = ({ texts }: { texts: string[] }) => texts.filter((text) => text === "Not set up on this server.").length;
  const variable = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\.env/;
  // GitHub has no app here; Slack has, with Add to Slack.
  const page = await integrationsPage(project.slug);
  expect(page).toMatchObject({ slackAction: { projectSlug: project.slug, workspace: null } });
  expect(notSetUp(page)).toBe(1);
  // Nothing listed as coming: only what the server can connect.
  expect(page.texts).not.toContain("Coming soon");
  expect(page.texts.join(" ")).not.toMatch(variable);
  for (const name of ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "SLACK_SIGNING_SECRET"]) {
    vi.stubEnv(name, "");
    const without = await integrationsPage(project.slug);
    expect(without).toMatchObject({ slackAction: null, texts: expect.arrayContaining(["Slack"]) });
    expect(notSetUp(without)).toBe(2);
    expect(without.texts.join(" ")).not.toMatch(variable);
    vi.stubEnv(name, slack.env[name as keyof SlackFake["env"]]);
  }
});

test("Remove while a Slack admin's move is landing: the move wins, Remove says Slack isn't connected and revokes nothing", async () => {
  await addSlack(project.slug, ACME);
  const { other, otherOwner } = await otherProject();
  const state = await start(other.slug);
  const calls = slack.calls.length;
  // The project's install held (as a move or Remove holds it), so the move and then Remove queue behind it, in that order.
  let locked!: () => void;
  let release!: () => void;
  const isLocked = new Promise<void>((resolve) => (locked = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const holding = prisma.$transaction(async (tx) => {
    await lockSlackInstalls(tx, null, [project.id]);
    locked();
    await released;
  });
  await isLocked;
  const moving = finish(state, { ...ACME, user: { id: "U-ADMIN", admin: true } });
  await untilWaitingOnLock(1);
  const removing = call(removeSlack, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, {}).catch((error: unknown) => error);
  await untilWaitingOnLock(2);
  release();
  await holding;
  expect(await moving).toBe(integrations(other.slug, "connected"));
  expect(await removing).toMatchObject({ status: 409 });
  // The moved install's token is the new project's, and never revoked.
  expect(slack.calls.slice(calls).map((c) => c.method)).not.toContain("auth.revoke");
  expect(await status(other.id, otherOwner)).toEqual({ workspace: "Acme", disconnected: false });
  expect(await status(project.id, owner)).toEqual({ workspace: null, disconnected: true });
});

test("an install of the workspace while Remove revokes its token waits, and gets a token Slack hasn't revoked", async () => {
  await addSlack(project.slug, ACME);
  const removedToken = openSlackToken((await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: project.id } })).botToken!);
  const { other, otherOwner } = await otherProject();
  const state = await start(other.slug);
  // Slack held mid-revoke: Remove holds the workspace's lock through it.
  const revoking = slack.hold("auth.revoke");
  const removing = call(removeSlack, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, {});
  await revoking.reached;
  // A Slack admin adds it to another project meanwhile: their install waits on the workspace.
  const installing = finish(state, { ...ACME, user: { id: "U-ADMIN", admin: true } });
  await untilWaitingOnLock(1);
  revoking.release();
  expect(await removing).toEqual({});
  expect(await installing).toBe(integrations(other.slug, "connected"));
  // Its token, checked with Slack after the revoke, is a live one, and the only one revoked is the removed install's.
  const token = openSlackToken((await prisma.slackInstallation.findUniqueOrThrow({ where: { projectId: other.id } })).botToken!);
  const revoke = slack.calls.findLastIndex((c) => c.method === "auth.revoke");
  expect(slack.calls[revoke]).toMatchObject({ token: removedToken });
  expect(slack.calls.findLastIndex((c) => c.method === "auth.test" && c.token === token)).toBeGreaterThan(revoke);
  expect(slack.calls.filter((c) => c.method === "auth.revoke" && c.token === token)).toEqual([]);
  expect(await status(other.id, otherOwner)).toEqual({ workspace: "Acme", disconnected: false });
});

test("Slack failing to revoke the token still removes it here", async () => {
  await addSlack(project.slug, ACME);
  const actor = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  slack.refusing.set("auth.revoke", "internal_error");
  onTestFinished(() => slack.refusing.clear());
  expect(await call(removeSlack, actor, {})).toEqual({});
  expect(await prisma.slackInstallation.count({ where: { projectId: project.id } })).toBe(0);
  await addSlack(project.slug, ACME);
  slack.refusing.clear();
  slack.failing.add("auth.revoke");
  onTestFinished(() => slack.failing.clear());
  expect(await call(removeSlack, actor, {})).toEqual({});
  expect(await prisma.slackInstallation.count({ where: { projectId: project.id } })).toBe(0);
});
