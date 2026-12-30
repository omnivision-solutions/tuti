import { prisma } from "@tuti/db";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { auth } from "@/server/auth/auth";
import { appUrl } from "@/lib/hosts";
import { createApiKey } from "@/test/developers";
import { createConversation } from "@/server/operations/conversations";
import { call } from "@/test/call";
import { actAs, addMember, createProject, onPortal, signUp, type TestUser, withoutEmail } from "@/test/helpers";
import { request as browser } from "@/test/next-headers";

import { GET as rest } from "../v1/[...path]/route";
import { GET, POST } from "./[trpc]/route";

/**
 * A teammate's app session (the mobile app's): its token in the Authorization header with Tuti-Client, on /api/trpc
 * (server/trpc/context.ts), each call naming its project, and the operation run as them. Never the request's cookie,
 * and never on the REST API, which takes project API keys only.
 */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  // Nobody is signed in on the "browser": only what a request sends counts.
  actAs(null);
  browser.written = [];
});

/** The session's token as its cookie has it (signed, percent-encoded): what signing in hands the app. */
const tokenOf = (user: TestUser) => /session_token=([^;]+)/.exec(user.cookie)![1]!;

type Sent = { token?: string | null; cookie?: string; client?: boolean };

/** Calls the router as the app does: `token` as the bearer token with Tuti-Client (unless `client` is false). */
async function app(procedure: string, input: unknown, { token, cookie, client = true }: Sent, method: "GET" | "POST" = "GET") {
  const url = new URL(`${appUrl().origin}/api/trpc/${procedure}`);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify({ json: input }));
  }
  const request = new Request(url, {
    method,
    headers: {
      host: appUrl().host,
      ...(token && { authorization: `Bearer ${token}` }),
      ...(client && { "tuti-client": "mobile" }),
      ...(cookie && { cookie }),
      ...(method === "POST" && { "content-type": "application/json" }),
    },
    ...(method === "POST" && { body: JSON.stringify({ json: input }) }),
  });
  const response = await (method === "GET" ? GET : POST)(request);
  const body = (await response.json()) as { result?: { data: { json: unknown } }; error?: { json: { message: string } } };
  return { status: response.status, data: body.result?.data.json, message: body.error?.json.message, headers: response.headers };
}

const conversation = () => call(createConversation, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { email: "e2e-asker@example.com", body: "The export button does nothing" });
const list = (sent: Sent, slug = project.slug) => app("conversations.list", { project: slug }, sent);

test("a teammate's session reads and answers their project's inbox, as themselves", async () => {
  const { number } = await conversation();
  const member = await addMember(project.id, "MEMBER");

  const listed = await list({ token: tokenOf(member) });
  expect(listed).toMatchObject({ status: 200, data: { conversations: [{ number }] } });
  // No cookie comes back: the session is read, never extended, by the router.
  expect(listed.headers.get("set-cookie")).toBeNull();
  expect(browser.written).toEqual([]);

  // Decoded too: an app may keep the cookie's value either way.
  expect(await app("conversations.get", { project: project.slug, number }, { token: decodeURIComponent(tokenOf(member)) })).toMatchObject({ status: 200, data: { number } });

  // As the person, which a key isn't: marking read is theirs alone, and a reply is written by them.
  const seen = new Date().toISOString();
  expect(await app("conversations.markRead", { project: project.slug, number, seen }, { token: tokenOf(member) }, "POST")).toMatchObject({ status: 200 });
  expect(await prisma.conversationRead.count({ where: { userId: member.id } })).toBe(1);
  expect(await app("conversations.reply", { project: project.slug, number, body: "Fixed in the next release" }, { token: tokenOf(member) }, "POST")).toMatchObject({ status: 200 });
  expect(await prisma.conversationMessage.findFirstOrThrow({ where: { body: "Fixed in the next release" } })).toMatchObject({ authorId: member.id, author: "TEAM" });
});

test("the app's row for a changed conversation, its number searched within a view, is that conversation alone; every other search finds the number's text too", async () => {
  const { number } = await conversation();
  const other = await call(createConversation, { actor: { kind: "user", userId: owner.id }, projectId: project.id }, { email: "e2e-other@example.com", body: `The same as #${number}` });
  const token = tokenOf(owner);
  const found = async (input: object, sent: Sent = { token }) => {
    const { conversations, total } = (await app("conversations.list", { project: project.slug, ...input }, sent)).data as { conversations: { number: number }[]; total: number };
    expect(total).toBe(conversations.length);
    return conversations.map((c) => c.number);
  };
  const row = { q: `#${number}`, limit: 100 };

  expect(await found({ ...row, view: "open" })).toEqual([number]);
  // Its search box, which asks for no view, and the web app's session.
  expect(await found(row)).toEqual([other.number, number]);
  expect(await found({ ...row, view: "open" }, { cookie: owner.cookie, client: false })).toEqual([other.number, number]);

  // Gone from the view, so the app takes its row away; in the one it went to.
  await prisma.conversation.update({ where: { projectId_number: { projectId: project.id, number } }, data: { status: "CLOSED" } });
  expect(await found({ ...row, view: "open" })).toEqual([]);
  expect(await found({ ...row, view: "closed" })).toEqual([number]);
  // A number no conversation can have (past 32 bits) is still a search for text.
  expect(await found({ q: "#9999999999", view: "open" })).toEqual([]);
});

test("a session works only in the projects its teammate is on, checked on every call", async () => {
  await conversation();
  const outsider = await signUp("Otto Outsider");
  const theirs = await createProject(outsider);

  const refused = await list({ token: tokenOf(outsider) });
  expect(refused.status).toBe(404);
  // The same for a project that isn't there, so nothing tells which slugs are taken.
  expect(await list({ token: tokenOf(outsider) }, "no-such-project")).toMatchObject({ status: 404, message: refused.message });
  // Their own works, and shows none of the other's.
  expect(await list({ token: tokenOf(outsider) }, theirs.slug)).toMatchObject({ status: 200, data: { conversations: [] } });

  // Checked on each call: off the team, the same session stops working there.
  const member = await addMember(project.id, "MEMBER");
  expect(await list({ token: tokenOf(member) })).toMatchObject({ status: 200 });
  await prisma.teamMember.delete({ where: { id: member.memberId } });
  expect(await list({ token: tokenOf(member) })).toMatchObject({ status: 404 });
});

test("a session that expired, was signed out, or isn't the app's is refused", async () => {
  const unauthorized = { status: 401, message: "This session isn't valid or has ended: sign in again. (A project API key starts tuti_.)" };
  const token = tokenOf(owner);
  expect(await list({ token })).toMatchObject({ status: 200 });

  // A token nobody signed, the stored token without its signature, and a signature that isn't the server's.
  const [stored, signature] = decodeURIComponent(token).split(".") as [string, string];
  for (const forged of ["nonsense", stored, `${stored}.${signature.replace(/^./, (c) => (c === "A" ? "B" : "A"))}`]) {
    expect(await list({ token: forged })).toMatchObject(unauthorized);
  }

  await prisma.session.updateMany({ where: { userId: owner.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  expect(await list({ token })).toMatchObject(unauthorized);

  const again = await signUp("Olive again");
  await prisma.teamMember.create({ data: { projectId: project.id, userId: again.id, role: "ADMIN" } });
  expect(await list({ token: tokenOf(again) })).toMatchObject({ status: 200 });
  await auth.api.signOut({ headers: new Headers({ host: appUrl().host, cookie: again.cookie }) });
  expect(await list({ token: tokenOf(again) })).toMatchObject(unauthorized);

  // A portal's session is a reader's, even a teammate's on their own project's portal.
  const reader = await addMember(project.id, "ADMIN");
  await onPortal(reader, project);
  expect(await list({ token: tokenOf(reader) })).toMatchObject(unauthorized);
});

test("an address that isn't verified has no session on a server that sends email, as on the web", async () => {
  const unverified = await signUp("Una Unverified", undefined, { verified: false });
  await prisma.teamMember.create({ data: { projectId: project.id, userId: unverified.id, role: "MEMBER" } });
  expect(await list({ token: tokenOf(unverified) })).toMatchObject({ status: 401 });
  expect(await withoutEmail(() => list({ token: tokenOf(unverified) }))).toMatchObject({ status: 200 });
});

test("a token counts only with Tuti-Client, and a cookie never on the app's way: a page in a browser can't use its visitor's", async () => {
  await conversation();
  // The owner's token without Tuti-Client: a proxy's Authorization on a page's request, not a session.
  expect(await list({ token: tokenOf(owner), client: false })).toMatchObject({ status: 401 });
  // The request's own cookie, and the browser's as pages read it, on the app's way: no session.
  actAs(owner);
  expect(await list({ cookie: owner.cookie })).toMatchObject({ status: 401 });
  // With someone else's cookie beside it, the token alone says who: the outsider's cookie adds nothing.
  const outsider = await signUp("Otto Outsider");
  expect(await list({ token: tokenOf(outsider), cookie: owner.cookie })).toMatchObject({ status: 404 });
});

test("a session acts with its teammate's role, refused where the web app refuses them", async () => {
  const member = await addMember(project.id, "MEMBER");
  const admin = await addMember(project.id, "ADMIN");

  // A member: the settings are owners' and admins', in the app and here.
  expect(await app("project.update", { project: project.slug, name: "Member's name" }, { token: tokenOf(member) }, "POST")).toMatchObject({
    status: 403,
    message: "Only project owners and admins can use project settings",
  });
  // What only owners change (how Autopilot is tuned) is refused an admin.
  expect(await app("codeChangesTuning.update", { project: project.slug }, { token: tokenOf(admin) }, "POST")).toMatchObject({ status: 403, message: "Only project owners can change this" });
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).name).toBe(project.name);

  expect(await app("project.update", { project: project.slug, name: "Admin's name" }, { token: tokenOf(admin) }, "POST")).toMatchObject({ status: 200, data: { name: "Admin's name" } });
});

test("calls are limited per teammate, over their projects and sessions", async () => {
  // A clock that stands still half a minute into a minute: the test and the server count in the same one.
  const window = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  vi.setSystemTime(window.getTime() + 30_000);

  expect(await list({ token: tokenOf(owner) })).toMatchObject({ status: 200 });
  expect(await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).toMatchObject({ apiRateCount: 1, apiRateWindowStart: window });

  await prisma.user.update({ where: { id: owner.id }, data: { apiRateCount: 600 } });
  const limited = await list({ token: tokenOf(owner) });
  expect(limited).toMatchObject({ status: 429, message: "Up to 600 requests a minute per teammate" });
  expect(limited.headers.get("retry-after")).toBe("30");
  expect(await app("account.projects", {}, { token: tokenOf(owner) })).toMatchObject({ status: 429 });
  // Someone else's count is their own.
  const member = await addMember(project.id, "MEMBER");
  expect(await list({ token: tokenOf(member) })).toMatchObject({ status: 200 });

  // The next minute starts a new count.
  vi.setSystemTime(window.getTime() + 60_000);
  expect(await list({ token: tokenOf(owner) })).toMatchObject({ status: 200 });
  expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).apiRateCount).toBe(1);
});

test("the router never extends the app's session: the app's own session read does", async () => {
  // A day from expiring: any read through Better Auth with refresh on would push it out again.
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await prisma.session.updateMany({ where: { userId: owner.id }, data: { expiresAt } });
  expect(await list({ token: tokenOf(owner) })).toMatchObject({ status: 200 });
  expect((await prisma.session.findFirstOrThrow({ where: { userId: owner.id } })).expiresAt).toEqual(expiresAt);
  // And hands out no cookie: an ended session's answer can only clear them.
  await prisma.session.updateMany({ where: { userId: owner.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  expect(await list({ token: tokenOf(owner) })).toMatchObject({ status: 401 });
  expect(browser.written.filter((cookie) => cookie.value !== "")).toEqual([]);
});

test("the REST API takes project API keys only: a session's token there is refused, with or without Tuti-Project", async () => {
  await conversation();
  const restCall = (headers: Record<string, string>) =>
    rest(new Request(`${appUrl().origin}/api/v1/conversations`, { headers: { host: appUrl().host, ...headers } }), { params: Promise.resolve({ path: ["conversations"] }) });
  const sessions: Record<string, string>[] = [{ authorization: `Bearer ${tokenOf(owner)}`, "tuti-project": project.slug }, { authorization: `Bearer ${tokenOf(owner)}` }];
  for (const headers of sessions) {
    const response = await restCall(headers);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
  }
  // A key works as ever, whatever header beside it.
  actAs(owner);
  const key = (await createApiKey(project.slug, "Tests", "READ")).key!;
  actAs(null);
  expect((await restCall({ authorization: `Bearer ${key}`, "tuti-project": "elsewhere" })).status).toBe(200);
});
