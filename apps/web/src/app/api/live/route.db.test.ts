import { prisma } from "@tuti/db";
import { log } from "@tuti/shared";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";

import { auth } from "@/server/auth/auth";
import { appUrl } from "@/lib/hosts";
import { createApiKey } from "@/test/developers";
import { widgetToken } from "@/server/auth/widget-session";
import { heardUntil, KEEPALIVE_MS, listening, notifyInboxNow } from "@/server/live";
import { createConversation, getConversation, replyToConversation, updateConversation } from "@/server/operations/conversations";
import type { WidgetAuth } from "@/server/widget-person";
import { call } from "@/test/call";
import { actAs, addMember, createProject, signUp, type TestUser } from "@/test/helpers";
import { request as browser } from "@/test/next-headers";
import { widgetHere, widgetStartConversation } from "@/test/widget-messages";

import { GET } from "./route";

/**
 * The team's live stream (/api/live): the web app's pages with their cookie; the mobile app with its session as
 * /api/trpc takes it (Authorization: Bearer with Tuti-Client), the project in the query of both; never a cookie on the
 * app's way.
 */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(null);
  browser.written = [];
  // Already listening, so a stream hears only real changes, not the listener's first "anything may have changed".
  await listening();
});

/** The session's token as its cookie has it: what signing in hands the app. */
const tokenOf = (user: TestUser) => /session_token=([^;]+)/.exec(user.cookie)![1]!;

const asOwner = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });

/** Opens the stream; `next()` is its next event or comment as sent (null once it ended). Closed after the test. */
async function open({
  token,
  slug = project.slug,
  query,
  cookie,
  router = !!token,
  headers = {},
}: {
  token?: string;
  slug?: string | null;
  query?: string;
  cookie?: string;
  router?: boolean | string;
  headers?: Record<string, string>;
}) {
  const client = new AbortController();
  onTestFinished(() => client.abort());
  // The app's way (`router`: its Tuti-Client, the project in the query) unless the query's given.
  const asked = query ?? (router !== false && slug ? `?project=${slug}` : "");
  const response = await GET(
    new Request(`${appUrl().origin}/api/live${asked}`, {
      headers: { host: appUrl().host, ...(token && { authorization: token }), ...(cookie && { cookie }), ...(router !== false && { "tuti-client": router === true ? "mobile" : router }), ...headers },
      signal: client.signal,
    }),
  );
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const decoder = new TextDecoder();
  let buffered = "";
  const next = async (): Promise<string | null> => {
    while (!buffered.includes("\n\n")) {
      reader ??= response.body!.getReader();
      const { done, value } = await reader.read();
      if (done) {
        return null;
      }
      buffered += decoder.decode(value, { stream: true });
    }
    const end = buffered.indexOf("\n\n");
    const event = buffered.slice(0, end);
    buffered = buffered.slice(end + 2);
    return event;
  };
  return { status: response.status, response, next };
}

const ready = "retry: 3000\nevent: ready\ndata: {}";
const changed = (number: number) => `event: change\ndata: {"conversation":${number}}`;

test("the app's session opens its project's stream and hears which conversation changed, with no cookie back", async () => {
  const member = await addMember(project.id, "MEMBER");
  const stream = await open({ token: `Bearer ${tokenOf(member)}` });
  expect(stream.status).toBe(200);
  expect(stream.response.headers.get("content-type")).toBe("text/event-stream");
  expect(stream.response.headers.get("set-cookie")).toBeNull();
  expect(browser.written).toEqual([]);
  expect(await stream.next()).toBe(ready);

  // Started, answered, closed: each names its conversation.
  const { number } = await call(createConversation, asOwner(), { email: "e2e-asker@example.com", body: "The export button does nothing" });
  expect(await stream.next()).toBe(changed(number));
  await call(replyToConversation, asOwner(), { number, body: "On it" });
  expect(await stream.next()).toBe(changed(number));
  await call(updateConversation, asOwner(), { number, status: "closed" });
  expect(await stream.next()).toBe(changed(number));
  // Not another project's.
  const other = await createProject(owner);
  const { number: elsewhere } = await call(createConversation, { actor: { kind: "user", userId: owner.id }, projectId: other.id }, { email: "e2e-elsewhere@example.com", body: "Elsewhere" });
  const second = await call(createConversation, asOwner(), { email: "e2e-second@example.com", body: "Me too" });
  expect(second.number).not.toBe(elsewhere);
  expect(await stream.next()).toBe(changed(second.number));
});

test("the app's router way is refused as the router refuses: another team's project, no project, no session, a cookie in place of the token", async () => {
  const outsider = await signUp("Otto Outsider");
  const refusal = async (sent: Parameters<typeof open>[0]) => {
    const { status, response } = await open({ router: true, slug: null, ...sent });
    return { status, body: await response.json() };
  };
  const forbidden = { status: 403, body: { error: { code: "forbidden", message: "You're not on the team of a project with that slug" } } };
  expect(await refusal({ token: `Bearer ${tokenOf(outsider)}`, query: `?project=${project.slug}` })).toEqual(forbidden);
  expect(await refusal({ token: `Bearer ${tokenOf(owner)}` })).toEqual(forbidden);
  expect(await refusal({ token: "Bearer nonsense", query: `?project=${project.slug}` })).toMatchObject({ status: 401, body: { error: { code: "unauthorized" } } });
  // The owner's cookie, on the request and as next/headers reads it, is never the session on the app's way.
  actAs(owner);
  expect(await refusal({ cookie: owner.cookie, query: `?project=${project.slug}` })).toMatchObject({ status: 401, body: { error: { code: "unauthorized" } } });
});

test("the app's router way past the teammate's rate limit: 429 rate_limited, saying when to come back (Retry-After)", async () => {
  // Half way through a minute, the clock held there: the limit's window (the minute, as authenticateSession counts it)
  // can't roll over during the test, and 30 seconds are left in it.
  const window = Math.floor(Date.now() / 60_000) * 60_000;
  vi.useFakeTimers({ toFake: ["Date"], now: window + 30_000 });
  onTestFinished(() => void vi.useRealTimers());
  await prisma.user.update({ where: { id: owner.id }, data: { apiRateCount: 10_000, apiRateWindowStart: new Date(window) } });
  const { status, response } = await open({ token: `Bearer ${tokenOf(owner)}`, router: true, slug: null, query: `?project=${project.slug}` });
  expect(status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("30");
  expect(await response.json()).toMatchObject({ error: { code: "rate_limited", message: "Up to 600 requests a minute per teammate" } });
});

test("an empty Tuti-Client is no header, as the router reads it: the web's way, its 404 for someone off the team", async () => {
  const outsider = await signUp("Otto Outsider");
  actAs(outsider);
  expect((await open({ router: "", cookie: outsider.cookie, slug: null, query: `?project=${project.slug}` })).status).toBe(404);
});

test("the web app's cookie stream names the conversation too, and still answers 404 signed out", async () => {
  actAs(owner);
  const stream = await open({ query: `?project=${project.slug}`, slug: null });
  expect(stream.status).toBe(200);
  expect(await stream.next()).toBe(ready);
  const { number } = await call(createConversation, asOwner(), { email: "e2e-asker@example.com", body: "Hello" });
  expect(await stream.next()).toBe(changed(number));

  actAs(null);
  expect((await open({ query: `?project=${project.slug}`, slug: null })).status).toBe(404);
});

test("a page's first stream hears that nothing changed since the page was read, and only when the server knows it: not after a change, a dropped listener, too many changes to keep, or on another server", async () => {
  actAs(owner);
  const elsewhere = await createProject(owner);
  /** A stream opened by a page read at `heard`, and how its `ready` says the page is. */
  const opened = async (heard: string | undefined, slug = project.slug) => {
    const stream = await open({ query: `?project=${slug}${heard ? `&heard=${heard}` : ""}`, slug: null });
    const said = await stream.next();
    return { ...stream, current: said === ready ? false : said === ready.replace("{}", '{"current":true}') ? true : said };
  };
  const change = (projectId: string) => notifyInboxNow({ projectId, conversationId: "any", number: 7, userId: null, visitorHash: null });

  const read = heardUntil();
  const quiet = await opened(read);
  expect(quiet.current).toBe(true);
  // One from another server, and a page from before pages said (or the listener wasn't listening as it was read).
  expect((await opened("0b0e1d0c-7c57-4ea4-8f0c-6a1a2f6f7c11")).current).toBe(false);
  expect((await opened(undefined)).current).toBe(false);

  // Another project's change isn't the page's; its own is, for a page read before it, not one read after.
  const other = await opened(undefined, elsewhere.slug);
  await change(elsewhere.id);
  expect(await other.next()).toBe(changed(7));
  expect((await opened(read)).current).toBe(true);
  await change(project.id);
  expect(await quiet.next()).toBe(changed(7));
  expect((await opened(read)).current).toBe(false);
  const later = heardUntil();
  expect((await opened(later)).current).toBe(true);

  // It keeps the last thousand changes, everyone's: one more, none of them the page's, and it can't tell any more.
  await prisma.$executeRaw`SELECT pg_notify('tuti_inbox', json_build_object('projectId', ${elsewhere.id}::text, 'conversationId', i)::text) FROM generate_series(1, 999) i`;
  for (let i = 0; i < 999; i++) {
    await other.next();
  }
  expect((await opened(later)).current).toBe(true);
  await change(elsewhere.id);
  expect(await other.next()).toBe(changed(7));
  expect((await opened(later)).current).toBe(false);

  // The listener's connection drops: unknown while it's gone, and once it's back for a page read before.
  const before = heardUntil();
  expect((await opened(before)).current).toBe(true);
  await prisma.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query = 'LISTEN "tuti_inbox"'`;
  await vi.waitFor(() => expect(heardUntil()).toBeUndefined());
  expect((await opened(before)).current).toBe(false);
  expect(await quiet.next()).toBe("event: change\ndata: {}");
  expect((await opened(before)).current).toBe(false);
  expect((await opened(heardUntil())).current).toBe(true);
});

test("someone opening the widget's Messages tells the team which conversations show them online, all of theirs in this project and nobody else's", async () => {
  const elsewhere = await createProject(owner);
  await prisma.project.updateMany({ where: { id: { in: [project.id, elsewhere.id] } }, data: { supportInbox: true } });
  await call(createConversation, asOwner(), { email: "e2e-other@example.com", body: "Me too" });
  // Sam's one account writes in both projects.
  const [sam, quinn] = [await signUp("Sam"), await signUp("Quinn")];
  const [here, there] = [{ token: widgetToken(project.id, sam.id) }, { token: widgetToken(elsewhere.id, sam.id) }];
  const start = async (slug: string, auth: WidgetAuth, email?: string) => (await widgetStartConversation(slug, auth, "Help", email)) as { number: number; visitor?: string };
  const [first, second] = [(await start(project.slug, here)).number, (await start(project.slug, here)).number];
  await call(updateConversation, asOwner(), { number: first, status: "closed" });
  const { number: abroad } = await start(elsewhere.slug, there);
  const kim = await start(project.slug, {}, "e2e-kim@example.com");

  const app = await open({ token: `Bearer ${tokenOf(owner)}` });
  const appElsewhere = await open({ token: `Bearer ${tokenOf(owner)}`, slug: elsewhere.slug });
  actAs(owner);
  const web = await open({ query: `?project=${project.slug}`, slug: null });
  actAs(null);
  for (const stream of [app, appElsewhere, web]) {
    expect(await stream.next()).toBe(ready);
  }

  // Never wrote: no conversation shows it, so the app isn't told (the web's Users list still shows when they were last seen).
  await widgetHere(project.slug, { token: widgetToken(project.id, quinn.id) });
  expect(await web.next()).toBe('event: change\ndata: {"online":[]}');
  // Sam: each conversation of theirs says so, the closed one too.
  await widgetHere(project.slug, here);
  expect([await app.next(), await app.next()].sort()).toEqual([changed(first), changed(second)]);
  expect(await web.next()).toMatch(new RegExp(`^event: change\ndata: {"online":\\[(${first},${second}|${second},${first})\\]}$`));
  for (const number of [first, second]) {
    expect((await call(getConversation, asOwner(), { number })).onlineUntil).not.toBeNull();
  }
  // Signed out, by their visitor token.
  await widgetHere(project.slug, { visitor: kim.visitor });
  expect(await app.next()).toBe(changed(kim.number));
  expect(await web.next()).toBe(`event: change\ndata: {"online":[${kim.number}]}`);
  // The first thing the other project's stream hears.
  await widgetHere(elsewhere.slug, there);
  expect(await appElsewhere.next()).toBe(changed(abroad));
});

test("someone with many conversations coming online is any change: past three to the app, which fetches a row each, and past what a NOTIFY holds to the web", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const app = await open({ token: `Bearer ${tokenOf(owner)}` });
  actAs(owner);
  const web = await open({ query: `?project=${project.slug}`, slug: null });
  actAs(null);
  expect([await app.next(), await web.next()]).toEqual([ready, ready]);
  let number = 0;
  const arrives = async (conversations: number) => {
    const { id: userId } = await signUp("Sam");
    await prisma.conversation.createMany({
      data: Array.from({ length: conversations }, () => ({ projectId: project.id, number: ++number, subject: "Help", origin: "WIDGET" as const, userId })),
    });
    await widgetHere(project.slug, { token: widgetToken(project.id, userId) });
  };
  const anything = "event: change\ndata: {}";
  await arrives(4);
  expect(await app.next()).toBe(anything);
  expect(await web.next()).toContain('{"online":[');
  // 501 numbers are near a NOTIFY's 8,000 bytes on a project with millions.
  await arrives(501);
  expect([await app.next(), await web.next()]).toEqual([anything, anything]);
});

test("the web app's stream stays open with Inbox off: every project page listens to it, and a refused one would poll the page instead", async () => {
  actAs(owner);
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  const stream = await open({ query: `?project=${project.slug}`, slug: null });
  expect(stream.status).toBe(200);
  expect(await stream.next()).toBe(ready);
});

test("the web app behind a self-hoster's sign-in proxy keeps its cookie stream: the proxy's Authorization isn't the app's", async () => {
  actAs(owner);
  for (const token of ["Basic b3duZXI6cGFzc3dvcmQ=", "Bearer eyJhbGciOiJSUzI1NiJ9.e30.c2lnbmF0dXJl"]) {
    const stream = await open({ token, router: false, query: `?project=${project.slug}` });
    expect(stream.status).toBe(200);
    expect(await stream.next()).toBe(ready);
  }
});

test("an app build from before Tuti-Client (its session as /api/v1 took it, the slug in Tuti-Project) is refused: it polls instead", async () => {
  const { status, response } = await open({ token: `Bearer ${tokenOf(owner)}`, router: false, headers: { "tuti-project": project.slug } });
  expect(status).toBe(401);
  expect(await response.json()).toMatchObject({ error: { code: "unauthorized" } });
});

test("the app's stream ends once its session ends or its teammate leaves the team, and doesn't open again", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => void vi.useRealTimers());
  const member = await addMember(project.id, "MEMBER");
  const token = `Bearer ${tokenOf(member)}`;

  const removed = await open({ token });
  expect(await removed.next()).toBe(ready);
  await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
  expect(await removed.next()).toBe(": ping");
  await prisma.teamMember.delete({ where: { id: member.memberId } });
  await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
  expect(await removed.next()).toBeNull();
  expect((await open({ token })).status).toBe(403);

  const signedOut = await open({ token: `Bearer ${tokenOf(owner)}` });
  expect(await signedOut.next()).toBe(ready);
  await auth.api.signOut({ headers: new Headers({ host: appUrl().host, cookie: owner.cookie }) });
  await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
  expect(await signedOut.next()).toBeNull();
  expect((await open({ token: `Bearer ${tokenOf(owner)}` })).status).toBe(401);
});

test("the web app's cookie stream: another project's refused, and it ends once its teammate leaves the team", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => void vi.useRealTimers());
  const member = await addMember(project.id, "MEMBER");
  const elsewhere = await createProject(owner);
  actAs(member);
  expect((await open({ query: `?project=${elsewhere.slug}`, slug: null })).status).toBe(404);

  const stream = await open({ query: `?project=${project.slug}`, slug: null });
  expect(await stream.next()).toBe(ready);
  await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
  expect(await stream.next()).toBe(": ping");
  await prisma.teamMember.delete({ where: { id: member.memberId } });
  await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
  expect(await stream.next()).toBeNull();
  expect((await open({ query: `?project=${project.slug}`, slug: null })).status).toBe(404);
});

test("a new slug doesn't end an open stream: its keepalive checks the project it opened on", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => void vi.useRealTimers());
  const member = await addMember(project.id, "MEMBER");
  const app = await open({ token: `Bearer ${tokenOf(member)}` });
  actAs(owner);
  const web = await open({ query: `?project=${project.slug}`, slug: null });
  expect(await app.next()).toBe(ready);
  expect(await web.next()).toBe(ready);
  await prisma.project.update({ where: { id: project.id }, data: { slug: `${project.slug}-renamed` } });
  await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
  expect(await app.next()).toBe(": ping");
  expect(await web.next()).toBe(": ping");
});

test("a keepalive's check that fails (the database unreachable) keeps the stream open; a refusal ends it", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => void vi.useRealTimers());
  onTestFinished(() => void vi.restoreAllMocks());
  vi.spyOn(log, "error").mockImplementation(() => {});
  const member = await addMember(project.id, "MEMBER");
  const stream = await open({ token: `Bearer ${tokenOf(member)}` });
  expect(await stream.next()).toBe(ready);

  // Reading their membership fails inside the router: not a refusal, so the stream stays.
  vi.spyOn(prisma.teamMember, "findUnique").mockRejectedValueOnce(new Error("connection reset"));
  await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
  expect(await stream.next()).toBe(": ping");

  // The router refuses them (off the team): it ends.
  await prisma.teamMember.delete({ where: { id: member.memberId } });
  await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
  expect(await stream.next()).toBeNull();
});
