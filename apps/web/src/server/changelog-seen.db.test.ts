import { billingFile } from "@tuti/testkit";
import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { SignJWT } from "jose";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { GET, OPTIONS, POST, PUT } from "@/app/api/widget/seen/route";
import { generateSsoSecret } from "@/server/auth/sso";
import { actAs, asTheApp, createProject, signUp } from "@/test/helpers";

import { hasUnseenAnnouncement } from "./operations/changelog-seen";


afterEach(() => vi.unstubAllEnvs());

let project: Awaited<ReturnType<typeof createProject>>;
let secret: string;

beforeEach(async () => {
  project = await createProject(await signUp());
  secret = generateSsoSecret();
  await prisma.project.update({ where: { id: project.id }, data: { ssoSecret: secret } });
});

/** A sign-in token from the project's own app; `ago` seconds old, valid for 5 minutes from then. */
function ssoToken(sub: string, { key = secret, ago = 0, email }: { key?: string; ago?: number; email?: string } = {}) {
  const issued = Math.floor(Date.now() / 1000) - ago;
  return new SignJWT({ sub, jti: randomUUID(), ...(email && { email }) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(issued)
    .setExpirationTime(issued + 300)
    .sign(new TextEncoder().encode(key));
}

/** The widget script asking what `token`'s person has seen (GET), or saying they've seen up to `at` (POST). */
async function ask(token: string | null, { at, slug = project.slug }: { at?: string; slug?: string } = {}) {
  const init = {
    method: at === undefined ? "GET" : "POST",
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
    body: at === undefined ? undefined : JSON.stringify({ at }),
  };
  const request = new Request(`http://tuti.localhost:3100/api/widget/seen?project=${slug}`, init);
  const response = await (at === undefined ? GET : POST)(request);
  return { status: response.status, headers: response.headers, body: (await response.json()) as { seen?: string | null; latest?: string | null; error?: string; announcement?: object; reactions?: string[]; cardReactions?: string[] } };
}

const rows = () => prisma.changelogSeen.findMany({ orderBy: [{ projectId: "asc" }, { userId: "asc" }] });

test("someone the page signs in: what they've seen is kept and read back, from any device, and never moves back", async () => {
  expect((await ask(await ssoToken("app-user-1"))).body).toEqual({ seen: null, messages: 0, latest: null });

  const response = await ask(await ssoToken("app-user-1"), { at: "2026-10-18T10:00:00.000Z" });
  expect(response.body).toEqual({ seen: "2026-10-18T10:00:00.000Z" });
  // Any site may call it, and the answer is this person's: never cached.
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(OPTIONS().headers.get("access-control-allow-headers")).toContain("authorization");

  // An older time (a device that showed an older list) doesn't move it back.
  expect((await ask(await ssoToken("app-user-1"), { at: "2026-10-01T00:00:00.000Z" })).body).toEqual({ seen: "2026-10-18T10:00:00.000Z" });
  expect((await ask(await ssoToken("app-user-1"))).body).toEqual({ seen: "2026-10-18T10:00:00.000Z", messages: 0, latest: null });
  // Nor does one from the future go past now.
  const future = await ask(await ssoToken("app-user-1"), { at: "2099-01-01T00:00:00.000Z" });
  expect(new Date(future.body.seen!).getTime()).toBeLessThanOrEqual(Date.now());
  expect(new Date(future.body.seen!).getTime()).toBeGreaterThan(Date.now() - 60_000);
  // Two devices at once end on the later time.
  await Promise.all([
    ask(await ssoToken("app-user-2"), { at: "2026-10-18T10:00:00.000Z" }),
    ask(await ssoToken("app-user-2"), { at: "2026-10-19T10:00:00.000Z" }),
  ]);
  expect((await ask(await ssoToken("app-user-2"))).body).toEqual({ seen: "2026-10-19T10:00:00.000Z", messages: 0, latest: null });
});

test("a POST the router refuses for what it says (an `at` that isn't a time) gets that status and its words", async () => {
  const before = await rows();
  const response = await ask(await ssoToken("app-user-1"), { at: "yesterday" });
  expect(response.status).toBe(400);
  expect(response.body.error).toEqual(expect.any(String));
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(await rows()).toEqual(before);
});

test("each person and project has their own; nobody else's changes", async () => {
  await ask(await ssoToken("app-user-1"), { at: "2026-10-18T10:00:00.000Z" });
  expect((await ask(await ssoToken("app-user-2"))).body).toEqual({ seen: null, messages: 0, latest: null });

  // The same person's id in another project's app is someone else.
  const other = await createProject(await signUp());
  const otherSecret = generateSsoSecret();
  await prisma.project.update({ where: { id: other.id }, data: { ssoSecret: otherSecret } });
  expect((await ask(await ssoToken("app-user-1", { key: otherSecret }), { slug: other.slug })).body).toEqual({ seen: null, messages: 0, latest: null });
  await ask(await ssoToken("app-user-1", { key: otherSecret }), { at: "2026-10-19T10:00:00.000Z", slug: other.slug });
  expect((await ask(await ssoToken("app-user-1"))).body).toEqual({ seen: "2026-10-18T10:00:00.000Z", messages: 0, latest: null });
  expect(await prisma.changelogSeen.count({ where: { projectId: { in: [project.id, other.id] } } })).toBe(2);
});

test("expired, forged, reused or missing tokens are refused and change nothing", async () => {
  await ask(await ssoToken("app-user-1"), { at: "2026-10-18T10:00:00.000Z" });
  const before = await rows();

  const used = await ssoToken("app-user-1");
  await ask(used);
  const refused = [
    await ssoToken("app-user-1", { ago: 600 }), // expired 5 minutes ago
    await ssoToken("app-user-1", { key: generateSsoSecret() }), // not signed with this project's secret
    used, // tokens work once
    "not-a-jwt",
    null, // anonymous visitors
  ];
  for (const token of refused) {
    for (const at of [undefined, "2026-10-20T00:00:00.000Z"]) {
      const response = await ask(token, { at });
      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: expect.any(String) });
    }
  }
  // Without SSO set up, or for no such project, nobody is signed in.
  const unset = await createProject(await signUp());
  expect((await ask(await ssoToken("app-user-1"), { slug: unset.slug })).status).toBe(401);
  expect((await ask(await ssoToken("app-user-1"), { slug: "no-such-project" })).status).toBe(401);
  expect(await rows()).toEqual(before);
});

test("on the portal, a signed-in user who views the changelog has seen it: the nav's marker goes, on every device", async () => {
  const ada = await signUp("Ada");
  const announce = (daysAgo: number, number: number, announced = true) =>
    prisma.changelogEntry.create({
      data: { projectId: project.id, number, title: `Entry ${number}`, announced, publishedAt: new Date(Date.now() - daysAgo * 86_400_000) },
    });
  // Nothing announced, or only a long time ago, or quietly: nothing new.
  expect(await hasUnseenAnnouncement(project.id, ada.id, null)).toBe(false);
  await announce(40, 1);
  await announce(1, 2, false);
  expect(await hasUnseenAnnouncement(project.id, ada.id, null)).toBe(false);

  const entry = await announce(5, 3);
  expect(await hasUnseenAnnouncement(project.id, ada.id, null)).toBe(true);
  actAs(ada);
  const seen = (at: string) => asTheApp((caller) => caller.changelog.seen({ project: project.slug, at }));
  expect(await seen(entry.publishedAt!.toISOString())).toEqual({ seenAt: entry.publishedAt!.toISOString() });
  expect(await hasUnseenAnnouncement(project.id, ada.id, null)).toBe(false);
  // A newer announcement is new again.
  await announce(0, 4);
  expect(await hasUnseenAnnouncement(project.id, ada.id, null)).toBe(true);
});

test("with the support inbox on, it also says how many of the team's messages they haven't seen", async () => {
  await ask(await ssoToken("app-user-1"));
  const sam = await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId: project.id, externalId: "app-user-1" } });
  const conversation = await prisma.conversation.create({
    data: { projectId: project.id, number: 1, subject: "Help", origin: "WIDGET", userId: sam.userId },
  });
  await prisma.conversationMessage.createMany({
    data: [
      { projectId: project.id, conversationId: conversation.id, author: "USER", authorId: sam.userId, channel: "WIDGET", body: "Help" },
      { projectId: project.id, conversationId: conversation.id, author: "TEAM", channel: "APP", body: "Seen", seenAt: new Date() },
      // Emailed to them too, but their conversation's (not one by email): still unseen in the widget.
      { projectId: project.id, conversationId: conversation.id, author: "TEAM", channel: "APP", body: "Not yet", emailStatus: "SENT" },
      // The team's note isn't theirs to see, so it isn't unseen either.
      { projectId: project.id, conversationId: conversation.id, author: "TEAM", channel: "APP", body: "Check billing", note: true },
    ],
  });
  expect((await ask(await ssoToken("app-user-1"))).body).toMatchObject({ messages: 0 });
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  expect((await ask(await ssoToken("app-user-1"))).body).toMatchObject({ messages: 1 });
  expect((await ask(await ssoToken("app-user-2"))).body).toMatchObject({ messages: 0 });
  // Messages' tab hidden is Messages off (ST14): none, the inbox on or not.
  await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: ["messages"] } });
  expect((await ask(await ssoToken("app-user-1"))).body).toMatchObject({ messages: 0 });
  await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: [] } });
  // The inbox switched off (operations/products.ts): none to point at, as Messages refuses.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  expect((await ask(await ssoToken("app-user-1"))).body).toMatchObject({ messages: 0 });
});

test("the count has their conversations by email from their address too, as the panel's Messages: a reply that bounced is unseen, one delivered isn't", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const emailed = (number: number, emailStatus: "BOUNCED" | "DELIVERED") =>
    prisma.conversation.create({
      data: {
        projectId: project.id,
        number,
        subject: "Invoice",
        origin: "EMAIL",
        email: "e2e-sam@example.com",
        emailVerified: true,
        messages: { create: { projectId: project.id, author: "TEAM", channel: "APP", body: "Under Billing", emailStatus } },
      },
    });
  await emailed(1, "BOUNCED");
  await emailed(2, "DELIVERED");
  expect((await ask(await ssoToken("app-user-1", { email: "e2e-sam@example.com" }))).body).toMatchObject({ messages: 1 });
  expect((await ask(await ssoToken("app-user-2", { email: "e2e-kim@example.com" }))).body).toMatchObject({ messages: 0 });
});

test("it says when the latest announcement they may read was; on a private portal, only to someone who may read it", async () => {
  vi.stubEnv("BILLING_CONFIG", billingFile());
  const publishedAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Dark mode", publishedAt, announced: true } });
  // Public: anyone may read it (their groups' entries too, see changelog-groups.db.test.ts).
  expect((await ask(await ssoToken("app-user-1"))).body).toMatchObject({ seen: null, messages: 0, latest: publishedAt.toISOString() });
  // The changelog switched off (operations/products.ts): no announcement to light the launcher.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["CHANGELOG"] } });
  expect((await ask(await ssoToken("app-user-1"))).body).toEqual({ seen: null, messages: 0, latest: null });
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: [] } });
  // Private on a plan with private portals: people signed in by its SSO may read it.
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE", plan: "business" } });
  expect((await ask(await ssoToken("app-user-1"))).body).toMatchObject({ seen: null, messages: 0, latest: publishedAt.toISOString() });
  // Without one, only the team may: someone signed in by SSO may not act there (the router's rule for anyone), so they're
  // told nothing, as the panel shows them its locked view.
  await prisma.project.update({ where: { id: project.id }, data: { plan: "pro" } });
  expect((await ask(await ssoToken("app-user-1"))).status).toBe(401);
  // Saying they've seen it there is refused too, with the router's status and words (and what's kept stays as it was).
  const before = await rows();
  const refused = await ask(await ssoToken("app-user-1"), { at: new Date().toISOString() });
  expect({ status: refused.status, said: !!refused.body.error }).toEqual({ status: 403, said: true });
  expect(await rows()).toEqual(before);
});

test("with the popup's entry, it says which reactions this person left on it, and saves one as the state wanted", async () => {
  const entry = await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, slug: "dark-mode", title: "Dark mode", publishedAt: new Date(), announced: true } });
  const url = (query = "") => `http://tuti.localhost:3100/api/widget/seen?project=${project.slug}${query}`;
  const mine = async (sub: string, entrySlug = "dark-mode") =>
    ((await (await GET(new Request(url(`&entry=${entrySlug}`), { headers: { authorization: `Bearer ${await ssoToken(sub)}` } }))).json()) as { reactions?: string[] })
      .reactions;
  const react = async (token: string | null, body: Record<string, unknown>) => {
    const response = await PUT(new Request(url(), { method: "PUT", headers: token ? { authorization: `Bearer ${token}` } : undefined, body: JSON.stringify(body) }));
    return { status: response.status, body: (await response.json()) as { reactions?: Record<string, number>; error?: string } };
  };

  expect(await mine("app-user-1")).toEqual([]);
  const saved = await react(await ssoToken("app-user-1"), { entry: "dark-mode", reaction: "tada", reacted: true });
  expect(saved).toEqual({ status: 200, body: { reactions: { thumbs_up: 0, heart: 0, tada: 1 } } });
  // The state wanted, not a toggle: a repeat (a retry) changes nothing.
  expect((await react(await ssoToken("app-user-1"), { entry: "dark-mode", reaction: "tada", reacted: true })).body.reactions).toEqual({ thumbs_up: 0, heart: 0, tada: 1 });
  expect(await mine("app-user-1")).toEqual(["tada"]);
  // Theirs only: someone else has none, until they react too.
  expect(await mine("app-user-2")).toEqual([]);
  expect((await react(await ssoToken("app-user-2"), { entry: "dark-mode", reaction: "tada", reacted: true })).body.reactions).toMatchObject({ tada: 2 });
  expect((await react(await ssoToken("app-user-1"), { entry: "dark-mode", reaction: "tada", reacted: false })).body.reactions).toMatchObject({ tada: 1 });
  expect(await mine("app-user-1")).toEqual([]);
  // A PUT: a POST is "seen", as before (a release from before reactions refuses a PUT, so a reaction is never taken for it).
  expect(OPTIONS().headers.get("access-control-allow-methods")).toContain("PUT");
  // Without the entry, theirs on the card the answer carries (the popup's for them, changelog-groups.db.test.ts), this one;
  // with it, the same on both.
  await react(await ssoToken("app-user-1"), { entry: "dark-mode", reaction: "heart", reacted: true });
  expect((await ask(await ssoToken("app-user-1"))).body).toMatchObject({ announcement: { slug: "dark-mode" }, cardReactions: ["heart"] });
  expect((await ask(await ssoToken("app-user-1"))).body).not.toHaveProperty("reactions");
  expect(await mine("app-user-1")).toEqual(["heart"]);
  await react(await ssoToken("app-user-1"), { entry: "dark-mode", reaction: "heart", reacted: false });

  // Signed out, or a reaction that isn't one, or an entry that isn't published: refused, and nothing changes.
  const before = await prisma.changelogReaction.findMany({ where: { entryId: entry.id }, orderBy: { userId: "asc" } });
  expect((await react(null, { entry: "dark-mode", reaction: "tada", reacted: true })).status).toBe(401);
  expect((await react(await ssoToken("app-user-3"), { entry: "dark-mode", reaction: "rocket", reacted: true })).status).toBe(400);
  await prisma.changelogEntry.create({ data: { projectId: project.id, number: 2, slug: "draft", title: "Draft" } });
  expect((await react(await ssoToken("app-user-3"), { entry: "draft", reaction: "tada", reacted: true })).status).toBe(404);
  expect(await prisma.changelogReaction.findMany({ where: { entryId: entry.id }, orderBy: { userId: "asc" } })).toEqual(before);
});
