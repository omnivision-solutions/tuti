import { randomUUID } from "node:crypto";

import { Prisma, prisma } from "@tuti/db";
import { moveProjectTextCompanies, syncUsers } from "@tuti/jobs";
import { SignJWT } from "jose";
import pg from "pg";
import { beforeEach, expect, test, vi } from "vitest";
import type { z } from "zod";

import { generateSsoSecret, verifySsoToken } from "@/server/auth/sso";
import { call } from "@/test/call";
import { createProject, findSimilarPosts, signUp, type TestUser, untilWaitingOnLock } from "@/test/helpers";

import { widgetToken, widgetTokenUser } from "@/server/auth/widget-session";

import { canActIn } from "../membership";
import { widgetIdeaNews } from "@/test/widget-panel";
import { widgetConversations } from "@/test/widget-messages";
import { createConversation, getConversation } from "./conversations";
import { createComment, createPost } from "./create";
import { createGroup } from "./groups";
import { updatePost } from "./manage";
import { likeComment, setSubscription, setVote, updateProject } from "./more";
import { setCompanyMembers, upsertCompany } from "./companies";
import { deleteUser, getUser, listCompanies, listUsers, MAX_USERS_PER_SYNC, syncUsersOperation } from "./users";

/** The project's users (users.*): what the team's app sends, and what reader groups match. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
});

const team = (projectId = project.id) => ({ actor: { kind: "user" as const, userId: owner.id }, projectId });
const sync = (users: z.input<typeof syncUsersOperation.input>["users"], projectId = project.id) => call(syncUsersOperation, team(projectId), { users });
const get = (user: string) => call(getUser, team(), { user });
const list = (input: z.input<typeof listUsers.input> = {}) => call(listUsers, team(), input);

test("sync adds users by their id in the app, with their name, email (lowercase), avatar and properties", async () => {
  expect(
    await sync([
      { id: "user-1", name: "Ada", email: "Ada@Example.com", avatar: "https://example.com/ada.png", properties: { plan: "pro", seats: 3, beta: true, features: ["sso"] } },
      { id: "user-2", email: "e2e-bea@example.com" },
      { id: "user-3" },
    ]),
  ).toEqual({ created: 3, updated: 0, changelogSkipped: [] });
  expect(await get("user-1")).toMatchObject({
    id: "user-1",
    name: "Ada",
    email: "ada@example.com",
    avatar: "https://example.com/ada.png",
    properties: { plan: "pro", seats: 3, beta: true, features: ["sso"] },
    groups: [],
  });
  // Named after their email, or not at all.
  expect(await get("user-2")).toMatchObject({ name: "e2e-bea", email: "e2e-bea@example.com", avatar: null, properties: {} });
  expect(await get("user-3")).toMatchObject({ name: "Anonymous", email: null });
  await expect(get("user-4")).rejects.toMatchObject({ status: 404 });
});

test("a later sync changes only what it gives: properties named are set, null ones removed, the rest kept", async () => {
  await sync([{ id: "user-1", name: "Ada", email: "e2e-ada@example.com", properties: { plan: "free", seats: 3, trial: true } }]);
  expect(await sync([{ id: "user-1", properties: { plan: "pro", trial: null, features: ["audit"] } }])).toEqual({ created: 0, updated: 1, changelogSkipped: [] });
  expect(await get("user-1")).toMatchObject({ name: "Ada", email: "e2e-ada@example.com", properties: { plan: "pro", seats: 3, features: ["audit"] } });
  await sync([{ id: "user-1", name: "Ada Lovelace", email: null, avatar: null }]);
  expect(await get("user-1")).toMatchObject({ name: "Ada Lovelace", email: null, avatar: null, properties: { plan: "pro", seats: 3, features: ["audit"] } });
});

test("one sync changing something different of each user leaves each with only their own change", async () => {
  await sync([
    { id: "named", name: "Ada", email: "e2e-ada@example.com", avatar: "https://example.com/ada.png", properties: { plan: "free", company: "Acme" } },
    { id: "made-up", email: "e2e-old@example.com", properties: { groups: ["beta"], company: "Acme" } },
    { id: "pictured", name: "Cy", avatar: "https://example.com/cy.png", properties: { company: "Globex" } },
    { id: "kept", name: "Dee", email: "e2e-dee@example.com", properties: { plan: "pro", company: "Acme" } },
  ]);
  // Text an array or a list of values could take for its own punctuation, or for nothing at all.
  const odd = { text: 'a, "b" {c} \\ NULL', null: "NULL", empty: "", list: ['"', "{}", "NULL", ""] };
  expect(
    await sync([
      { id: "pictured", avatar: null, properties: { company: null } },
      { id: "new", name: "NULL", properties: { company: "globex" } },
      { id: "made-up", email: "e2e-new@example.com", properties: { groups: null, company: "Initech" } },
      { id: "named", name: 'Ada "L", {x}', email: null, properties: odd },
      { id: "kept", properties: {} },
    ]),
  ).toEqual({ created: 1, updated: 4, changelogSkipped: [] });
  expect(await get("named")).toMatchObject({ name: 'Ada "L", {x}', email: null, avatar: "https://example.com/ada.png", properties: { plan: "free", company: "Acme", ...odd } });
  // Their name, made up from their address, follows it.
  expect(await get("made-up")).toMatchObject({ name: "e2e-new", email: "e2e-new@example.com", properties: { company: "Initech" } });
  expect((await get("made-up")).properties).not.toHaveProperty("groups");
  expect(await get("pictured")).toMatchObject({ name: "Cy", avatar: null, properties: {} });
  expect(await get("kept")).toMatchObject({ name: "Dee", email: "e2e-dee@example.com", properties: { plan: "pro", company: "Acme" } });
  expect(await get("new")).toMatchObject({ name: "NULL", properties: { company: "globex" } });
  const members = await prisma.companyMember.findMany({
    where: { company: { projectId: project.id } },
    select: { company: { select: { name: true } }, user: { select: { ssoIdentity: { select: { externalId: true } } } } },
  });
  expect(members.map((member) => `${member.user.ssoIdentity!.externalId} at ${member.company.name}`).sort()).toEqual(["kept at Acme", "made-up at Initech", "named at Acme", "new at Globex"]);
});

test("a sync's statements don't grow with the people in it: as many for 50 known ones as for 2", async () => {
  const people = Array.from({ length: 50 }, (_, i) => `u-${i}`);
  await sync(people.map((id, i) => ({ id, email: `e2e-${id}@example.com`, properties: { company: `Company ${i}` } })));
  const statements = async (count: number, round: string) => {
    const query = vi.spyOn(pg.Client.prototype, "query");
    try {
      // Names, addresses, properties, and a company each, new to the project.
      await sync(people.slice(0, count).map((id) => ({ id, name: `${id} ${round}`, email: `e2e-${id}-${round}@example.com`, properties: { round, company: `${id} ${round}` } })));
      return query.mock.calls.length;
    } finally {
      query.mockRestore();
    }
  };
  expect(await statements(50, "second")).toBe(await statements(2, "first"));
});

test("a property a token names __proto__ is dropped from a first sign-in and from a later one", async () => {
  // As a token's claims are parsed: a key of its own, which an object literal wouldn't have.
  const token = { externalId: "user-1", properties: JSON.parse('{ "__proto__": "x", "plan": "pro" }') as Record<string, string> };
  for (const signIn of ["first", "later"]) {
    await syncUsers(project.id, [token]);
    const [saved] = await prisma.$queryRaw<{ properties: string }[]>`SELECT attributes::text AS properties FROM sso_identity WHERE "projectId" = ${project.id}`;
    expect([signIn, saved!.properties]).toEqual([signIn, '{"plan": "pro"}']);
  }
});

test("all or nothing: a user past 50 properties, a bad value or the same id twice refuses the whole sync", async () => {
  const fortyNine = Object.fromEntries(Array.from({ length: 49 }, (_, i) => [`p${i}`, i]));
  await sync([
    { id: "almost", name: "Original", properties: fortyNine },
    { id: "full", properties: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`p${i}`, i])) },
  ]);
  // A change to "almost" and a new user come first; "full" going past 50 undoes both.
  await expect(
    sync([
      { id: "almost", name: "Changed", properties: { extra: 1 } },
      { id: "new", properties: { plan: "pro" } },
      { id: "full", properties: { extra: 1 } },
    ]),
  ).rejects.toMatchObject({ status: 400, message: "“full” would have more than 50 properties" });
  expect(await get("almost")).toMatchObject({ name: "Original", properties: fortyNine });
  // Changing or removing the ones there is fine.
  await sync([{ id: "full", properties: { p0: "changed", p1: null } }]);
  for (const bad of [
    [{ id: "new", properties: { nested: { a: 1 } } }],
    [{ id: "new", properties: { mixed: ["a", 1] } }],
    [{ id: "new", email: "not an email" }],
    [{ id: "new", avatar: "javascript:alert(1)" }],
    [{ id: "" }],
    [{ id: "new" }, { id: "new" }],
    [],
    Array.from({ length: MAX_USERS_PER_SYNC + 1 }, (_, i) => ({ id: `u${i}` })),
  ]) {
    await expect(sync(bad as never)).rejects.toMatchObject({ status: 400 });
  }
  expect((await list()).users.map((user) => user.id)).toEqual(["full", "almost"]);
});

test(`up to ${MAX_USERS_PER_SYNC} users at once, new and known together`, async () => {
  await sync(Array.from({ length: 10 }, (_, i) => ({ id: `u${i}`, properties: { plan: "free" } })));
  const users = Array.from({ length: MAX_USERS_PER_SYNC }, (_, i) => ({ id: `u${i}`, name: `User ${String(i).padStart(4, "0")}`, properties: { plan: "pro", n: i } }));
  expect(await sync(users)).toEqual({ created: MAX_USERS_PER_SYNC - 10, updated: 10, changelogSkipped: [] });
  expect(await prisma.ssoIdentity.count({ where: { projectId: project.id, properties: { path: ["plan"], equals: "pro" } } })).toBe(MAX_USERS_PER_SYNC);
});

test("two syncs at once that both add someone: one user, with both syncs' properties", async () => {
  for (let i = 0; i < 5; i++) {
    const id = `racer-${i}`;
    await Promise.all([sync([{ id, properties: { a: 1 } }]), sync([{ id, properties: { b: 2 } }])]);
    expect(await prisma.ssoIdentity.count({ where: { projectId: project.id, externalId: id } })).toBe(1);
    expect((await get(id)).properties).toEqual({ a: 1, b: 2 });
  }
});

test("new users are added in id order, whatever order a sync gives them in, so two syncs adding the same ones can't deadlock", async () => {
  await sync(["user-c", "user-a", "user-b"].map((id) => ({ id })));
  // In the order the rows were written.
  const written = await prisma.$queryRaw<{ externalId: string }[]>`SELECT "externalId" FROM sso_identity WHERE "projectId" = ${project.id} ORDER BY ctid`;
  expect(written.map((row) => row.externalId)).toEqual(["user-a", "user-b", "user-c"]);
  const ids = Array.from({ length: 50 }, (_, j) => `pair-${String(j).padStart(2, "0")}`);
  await Promise.all([sync(ids.map((id) => ({ id, properties: { a: 1 } }))), sync([...ids].reverse().map((id) => ({ id, properties: { b: 2 } })))]);
  expect((await get(ids[0]!)).properties).toEqual({ a: 1, b: 2 });
});

test("listed by name, with the groups they're in; found by name, email or id, or by group; a page at a time", async () => {
  await call(createGroup, team(), { name: "Pro", conditions: [{ property: "plan", op: "is", value: "pro" }] });
  await sync([
    { id: "user-b", name: "Bea", email: "e2e-bea@acme.example", properties: { plan: "pro" } },
    { id: "user-a", name: "Ada", email: "e2e-ada@other.example", properties: { plan: "free" } },
    { id: "user-c", name: "Cy", email: "e2e-cy@acme.example" },
  ]);
  const { users, nextCursor, total } = await list();
  expect(users.map((user) => [user.id, user.groups])).toEqual([
    ["user-a", []],
    ["user-b", ["pro"]],
    ["user-c", []],
  ]);
  expect([nextCursor, total]).toEqual([null, 3]);
  expect((await list({ q: "ACME.example" })).users.map((user) => user.id)).toEqual(["user-b", "user-c"]);
  expect((await list({ q: "bea" })).users.map((user) => user.id)).toEqual(["user-b"]);
  expect((await list({ q: "user-c" })).users.map((user) => user.id)).toEqual(["user-c"]);
  // Ids match whole: "user" isn't one.
  expect((await list({ q: "user" })).users).toEqual([]);
  // By group: whoever's in it now, by the same rules as reading.
  expect((await list({ group: "pro" })).users.map((user) => user.id)).toEqual(["user-b"]);
  await call(createGroup, team(), { name: "No plan", conditions: [{ property: "plan", op: "is_not_set" }] });
  await call(createGroup, team(), { name: "Acme", conditions: [{ property: "plan", op: "is_none_of", value: ["pro"] }, { property: "plan", op: "is_set" }] });
  expect((await list({ group: "no-plan" })).users.map((user) => user.id)).toEqual(["user-c"]);
  expect((await list({ group: "acme" })).users.map((user) => user.id)).toEqual(["user-a"]);
  expect((await list({ group: "no-plan", q: "bea" })).users).toEqual([]);
  await expect(list({ group: "nobody" })).rejects.toMatchObject({ status: 404 });
  // % and _ in a search are plain text.
  expect((await list({ q: "%" })).users).toEqual([]);
  const first = await list({ limit: 2 });
  expect([first.users.map((user) => user.id), first.nextCursor, first.total]).toEqual([["user-a", "user-b"], "2", 3]);
  expect(await list({ limit: 2, cursor: 2 })).toMatchObject({ users: [{ id: "user-c" }], total: 3 });
  // All of them on every page, past the last too; those a search or group keeps.
  expect(await list({ limit: 2, cursor: 10 })).toMatchObject({ users: [], nextCursor: null, total: 3 });
  expect(await list({ q: "acme.example", limit: 1 })).toMatchObject({ users: [{ id: "user-b" }], total: 2 });
  expect(await list({ q: "nobody" })).toMatchObject({ users: [], total: 0 });
  // Whoever has the id searched for comes first, whatever their name.
  await sync([{ id: "acme", name: "Zed", email: "e2e-zed@zed.example" }]);
  expect((await list({ q: "acme" })).users.map((user) => user.id)).toEqual(["acme", "user-b", "user-c"]);
  // Found by their id however long it is (up to 255 characters).
  const long = "x".repeat(255);
  await sync([{ id: long, name: "Lou" }]);
  expect((await list({ q: long })).users.map((user) => user.id)).toEqual([long]);
});

test("a synced user who signs in through the project's SSO is the same user, and keeps what the API set", async () => {
  const secret = generateSsoSecret();
  await prisma.project.update({ where: { id: project.id }, data: { ssoSecret: secret } });
  await sync([{ id: "user-1", name: "Ada", properties: { plan: "enterprise", seats: 40 } }]);
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ sub: "user-1", jti: randomUUID(), name: "Ada L", properties: { role: "admin" } })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(new TextEncoder().encode(secret));
  const signedIn = await verifySsoToken({ id: project.id, ssoSecret: secret }, token, "SSO");
  expect(signedIn).toEqual({ userId: (await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId: project.id, externalId: "user-1" } })).userId, named: true });
  expect(await get("user-1")).toMatchObject({ name: "Ada L", properties: { plan: "enterprise", seats: 40, role: "admin" } });
});

test("the same id in another project is someone else, and each project lists only its own", async () => {
  const other = await createProject(owner);
  await sync([{ id: "user-1", properties: { plan: "pro" } }]);
  await sync([{ id: "user-1", properties: { plan: "free" } }], other.id);
  expect((await get("user-1")).properties).toEqual({ plan: "pro" });
  expect((await list()).users).toHaveLength(1);
  expect((await call(getUser, team(other.id), { user: "user-1" })).properties).toEqual({ plan: "free" });
});

test("each with their activity, and sorted by it: the most posts, votes or conversations, or the latest seen, first", async () => {
  await sync([
    { id: "user-a", name: "Ada" },
    { id: "user-b", name: "Bea" },
    { id: "user-c", name: "Cy" },
  ]);
  const userOf = async (id: string) =>
    (await prisma.ssoIdentity.findUniqueOrThrow({ where: { projectId_externalId: { projectId: project.id, externalId: id } } })).userId;
  const [ada, bea, cy] = [await userOf("user-a"), await userOf("user-b"), await userOf("user-c")];
  const projectId = project.id;
  const boardId = project.boards[0]!.id;
  // Bea posted twice, and once more, merged away (not counted, though she was seen then).
  const first = await prisma.post.create({ data: { projectId, boardId, authorId: bea, number: 1, title: "One", createdAt: new Date("2026-10-01") } });
  await prisma.post.create({ data: { projectId, boardId, authorId: bea, number: 2, title: "Two", createdAt: new Date("2026-10-02") } });
  await prisma.post.create({ data: { projectId, boardId, authorId: bea, number: 3, title: "One again", duplicateOfId: first.id, createdAt: new Date("2026-10-03") } });
  // Cy voted; Ada wrote in, and once more as spam (not counted).
  await prisma.vote.create({ data: { postId: first.id, userId: cy, projectId, createdAt: new Date("2026-10-20") } });
  for (const [number, spam] of [[1, false], [2, true]] as const) {
    await prisma.conversation.create({
      data: { projectId, number, subject: "Hi", origin: "API", userId: ada, spam, messages: { create: { projectId, author: "USER", channel: "API", body: "Hi", createdAt: new Date(`2026-10-1${number}`) } } },
    });
  }
  const activity = async () => Object.fromEntries((await list()).users.map((user) => [user.id, user.activity]));
  expect(await activity()).toEqual({
    "user-a": { posts: 0, votes: 0, conversations: 1, lastSeenAt: new Date("2026-10-12") },
    "user-b": { posts: 2, votes: 0, conversations: 0, lastSeenAt: new Date("2026-10-03") },
    "user-c": { posts: 0, votes: 1, conversations: 0, lastSeenAt: new Date("2026-10-20") },
  });
  const order = async (sort: "posts" | "votes" | "conversations" | "lastSeen") => (await list({ sort })).users.map((user) => user.id);
  // The most first, then by name.
  expect(await order("posts")).toEqual(["user-b", "user-a", "user-c"]);
  expect(await order("votes")).toEqual(["user-c", "user-a", "user-b"]);
  expect(await order("conversations")).toEqual(["user-a", "user-b", "user-c"]);
  expect(await order("lastSeen")).toEqual(["user-c", "user-a", "user-b"]);
  // In the widget since: seen then.
  await prisma.widgetPresence.create({ data: { projectId, who: bea, lastSeenAt: new Date("2026-10-25") } });
  expect(await order("lastSeen")).toEqual(["user-b", "user-c", "user-a"]);
  expect((await activity())["user-b"]!.lastSeenAt).toEqual(new Date("2026-10-25"));
  // A comment since: seen then too.
  await prisma.comment.create({ data: { projectId, postId: first.id, authorId: ada, body: "Me too", createdAt: new Date("2026-10-28") } });
  expect(await order("lastSeen")).toEqual(["user-a", "user-b", "user-c"]);
});

test("the project picks the properties Users shows as columns: company and plan to start with, each once, up to 10", async () => {
  expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).userColumns).toEqual(["company", "plan"]);
  expect((await call(updateProject, team(), { userColumns: ["mrr", "company", "mrr"] })).userColumns).toEqual(["mrr", "company"]);
  await expect(call(updateProject, team(), { userColumns: Array.from({ length: 11 }, (_, i) => `p${i}`) })).rejects.toMatchObject({ status: 400 });
  expect((await call(updateProject, team(), { userColumns: [] })).userColumns).toEqual([]);
});

test("someone who signs in to the portal another way, with a user's address verified, is that user here too: their activity counts", async () => {
  await sync([{ id: "user-42", name: "Sam", email: "e2e-sam@example.com" }]);
  const projectId = project.id;
  // Signed in another way, with their address (in capitals, as older accounts kept it).
  const portal = await prisma.user.create({ data: { id: randomUUID(), name: "Sam", email: "E2E-Sam@example.com", emailVerified: false } });
  const post = await prisma.post.create({ data: { projectId, boardId: project.boards[0]!.id, authorId: portal.id, number: 1, title: "Dark mode", createdAt: new Date("2026-10-05") } });
  // Their vote for their own post isn't counted (everyone votes for their own); one for someone else's is.
  await prisma.vote.create({ data: { postId: post.id, userId: portal.id, projectId, createdAt: new Date("2026-10-05") } });
  const others = await prisma.post.create({ data: { projectId, boardId: project.boards[0]!.id, authorId: owner.id, number: 2, title: "Exports" } });
  await prisma.vote.create({ data: { postId: others.id, userId: portal.id, projectId, createdAt: new Date("2026-10-06") } });
  // Not while it isn't verified: anyone can type an address.
  expect((await list()).users[0]!.activity).toEqual({ posts: 0, votes: 0, conversations: 0, lastSeenAt: null });
  await prisma.user.update({ where: { id: portal.id }, data: { emailVerified: true, name: "Ada L" } });
  expect((await list()).users[0]!.activity).toEqual({ posts: 1, votes: 1, conversations: 0, lastSeenAt: new Date("2026-10-06") });
  // An email from their address (verified) started a conversation before they were a user: theirs. Someone else
  // on the email (in Cc), writing later, doesn't make them seen then, nor does the team's reply.
  await prisma.conversation.create({
    data: {
      projectId,
      number: 1,
      subject: "Hi",
      origin: "EMAIL",
      email: "e2e-sam@example.com",
      emailVerified: true,
      messages: {
        create: [
          { projectId, author: "USER", channel: "EMAIL", body: "Hi", createdAt: new Date("2026-10-07") },
          { projectId, author: "USER", channel: "EMAIL", body: "Me too", fromAddress: "e2e-cc@example.com", createdAt: new Date("2026-10-09") },
          { projectId, author: "TEAM", authorId: owner.id, channel: "EMAIL", body: "On it", createdAt: new Date("2026-10-10") },
        ],
      },
    },
  });
  expect((await list()).users[0]!.activity).toEqual({ posts: 1, votes: 1, conversations: 1, lastSeenAt: new Date("2026-10-07") });
  // On the team too: one person, whichever account they used.
  await prisma.teamMember.create({ data: { projectId, userId: portal.id, role: "MEMBER" } });
  expect((await list()).users[0]!.activity).toEqual({ posts: 1, votes: 1, conversations: 1, lastSeenAt: new Date("2026-10-07") });
  // Both their accounts voting for one post: one vote.
  const { userId: appUserId } = await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId, externalId: "user-42" }, select: { userId: true } });
  await prisma.vote.create({ data: { postId: others.id, userId: appUserId, projectId, createdAt: new Date("2026-10-06") } });
  expect((await list()).users[0]!.activity).toEqual({ posts: 1, votes: 1, conversations: 1, lastSeenAt: new Date("2026-10-07") });
});

test("what someone did in another project isn't counted here, though they're a user of both with one portal account", async () => {
  const other = await createProject(owner);
  const email = "e2e-sam@example.com";
  await sync([{ id: "user-42", name: "Sam", email }]);
  await sync([{ id: "user-42", name: "Sam", email }], other.id);
  const portal = await prisma.user.create({ data: { id: randomUUID(), name: "Sam", email, emailVerified: true } });
  const [projectId, boardId, at] = [other.id, other.boards[0]!.id, (day: number) => new Date(Date.UTC(2026, 9, day))];
  const seen = async () => [(await list()).users[0]!.activity, (await call(listUsers, team(other.id), {})).users[0]!.activity];
  const nothing = { posts: 0, votes: 0, conversations: 0, lastSeenAt: null };
  await prisma.post.create({ data: { projectId, boardId, authorId: portal.id, number: 1, title: "Dark mode", createdAt: at(1) } });
  expect(await seen()).toEqual([nothing, { ...nothing, posts: 1, lastSeenAt: at(1) }]);
  const others = await prisma.post.create({ data: { projectId, boardId, authorId: owner.id, number: 2, title: "Exports" } });
  await prisma.vote.create({ data: { postId: others.id, userId: portal.id, projectId, createdAt: at(2) } });
  expect(await seen()).toEqual([nothing, { ...nothing, posts: 1, votes: 1, lastSeenAt: at(2) }]);
  await prisma.comment.create({ data: { projectId, postId: others.id, authorId: portal.id, body: "Me too", createdAt: at(3) } });
  expect(await seen()).toEqual([nothing, { ...nothing, posts: 1, votes: 1, lastSeenAt: at(3) }]);
  // With their account, and by email from their address.
  for (const [number, from] of [[4, { userId: portal.id }], [5, { email, emailVerified: true }]] as const) {
    const messages = { create: { projectId, author: "USER" as const, channel: "EMAIL" as const, body: "Hi", createdAt: at(number) } };
    await prisma.conversation.create({ data: { projectId, number, subject: "Hi", origin: "EMAIL", ...from, messages } });
    expect(await seen()).toEqual([nothing, { posts: 1, votes: 1, conversations: number - 3, lastSeenAt: at(number) }]);
  }
  await prisma.widgetPresence.create({ data: { projectId, who: portal.id, lastSeenAt: at(6) } });
  expect(await seen()).toEqual([nothing, { posts: 1, votes: 1, conversations: 2, lastSeenAt: at(6) }]);
});

test("each person's activity is read from their own rows, never the project's, in a project newer than Postgres's statistics too", async () => {
  /** 20 users with three posts each, a vote and a comment on every post, and fifty conversations, half of them without an account if `byEmail`. */
  const fill = async ({ id: projectId, boards }: typeof project, byEmail: boolean) => {
    await sync(Array.from({ length: 20 }, (_, i) => ({ id: `user-${i}`, email: `e2e-${projectId}-${i}@example.com` })), projectId);
    const people = (await prisma.ssoIdentity.findMany({ where: { projectId }, select: { userId: true } })).map((row) => row.userId);
    const posts = await prisma.post.createManyAndReturn({
      data: [...people, ...people, ...people].map((authorId, i) => ({ projectId, boardId: boards[0]!.id, authorId, number: i + 1, title: `Idea ${i}` })),
      select: { id: true },
    });
    const each = posts.flatMap((post) => people.map((userId) => ({ projectId, postId: post.id, userId })));
    await prisma.vote.createMany({ data: each });
    await prisma.comment.createMany({ data: each.map(({ userId, ...at }) => ({ ...at, authorId: userId, body: "Me too" })) });
    const conversations = await prisma.conversation.createManyAndReturn({
      data: Array.from({ length: 1000 }, (_, i) => ({
        projectId,
        number: i + 1,
        subject: "Hi",
        origin: "EMAIL" as const,
        email: `e2e-${projectId}-${i % 20}@example.com`,
        emailVerified: true,
        userId: byEmail && i % 2 ? null : people[i % 20],
      })),
      select: { id: true },
    });
    await prisma.conversationMessage.createMany({ data: conversations.map(({ id }) => ({ projectId, conversationId: id, author: "USER" as const, channel: "API" as const, body: "Hi" })) });
  };
  await fill(await createProject(owner), false);
  // From here on Postgres knows that project alone: its own look at the tables, now and then, stays off.
  for (const table of ["vote", "post", "comment", "conversation", "conversation_message"]) {
    await prisma.$executeRaw`ALTER TABLE ${Prisma.raw(table)} SET (autovacuum_enabled = false)`;
  }
  await prisma.$executeRaw`ANALYZE`;
  await fill(project, true);

  // The list's own queries, as they're sent: each sort's, and the activity of the people shown.
  const queryRaw = vi.spyOn(prisma, "$queryRaw");
  for (const sort of ["posts", "votes", "conversations", "lastSeen"] as const) {
    await list({ sort });
  }
  const sent = queryRaw.mock.calls.flatMap(([strings, ...values]) => ("raw" in strings && strings.join("").includes("sso_identity s") ? [Prisma.sql(strings as TemplateStringsArray, ...values)] : []));
  queryRaw.mockRestore();
  expect(sent).toHaveLength(8);
  for (const query of sent) {
    const [, rows] = await prisma.$transaction([
      // On so few rows Postgres would read every table whole: told not to, unless it has no other way.
      prisma.$executeRaw`SET LOCAL enable_seqscan = off`,
      prisma.$queryRaw<{ "QUERY PLAN": string }[]>`EXPLAIN ${query}`,
    ]);
    const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
    // By the project only to find a conversation, and then by its address too.
    expect(plan).not.toMatch(/\b(vote|post|comment|conversation|conversation_message)_projectId_(?!email_idx)/);
    expect(plan).not.toMatch(/Index Cond: \("userId" IS NULL\)/);
    expect(plan).not.toMatch(/conversation_projectId_email_idx.*\n\s+Index Cond: \("projectId" = [^)]*\)\n/);
    expect(plan).not.toMatch(/Seq Scan on (vote|post|comment|conversation|conversation_message) /);
  }
});

test("the team's names and formats for its users' properties: kept as given, without what says nothing; up to 100", async () => {
  const { propertyFormats } = await call(updateProject, team(), {
    propertyFormats: {
      mrr: { label: "MRR", format: "money", currency: "EUR" },
      seats: { label: "", format: "number", currency: "USD" },
      plan: { label: "", format: "text" },
    },
  });
  // No empty name, no currency but for money, no "text" (what a property is anyway), nothing for plan.
  expect(propertyFormats).toEqual({ mrr: { label: "MRR", format: "money", currency: "EUR" }, seats: { format: "number" } });
  // All at once: what's left out goes.
  expect((await call(updateProject, team(), { propertyFormats: { seats: { label: "Seats" } } })).propertyFormats).toEqual({ seats: { label: "Seats" } });
  const hundred = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`p${i}`, { label: "x" }]));
  await expect(call(updateProject, team(), { propertyFormats: { ...hundred, more: { label: "x" } } })).rejects.toMatchObject({ status: 400 });
  // Counted as kept: one cleared (an empty name, Text) doesn't take a place.
  const saved = await call(updateProject, team(), { propertyFormats: { ...hundred, cleared: { label: "", format: "text" } } });
  expect(Object.keys(saved.propertyFormats as object)).toHaveLength(100);
});

test("project.update writes the formats and its other fields together: a failure after the formats keeps neither", async () => {
  const transaction = prisma.$transaction.bind(prisma) as (fn: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: object) => Promise<unknown>;
  // In its transaction, the second project write (the name, after the formats) fails.
  const spy = vi.spyOn(prisma, "$transaction").mockImplementation(((fn: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: object) =>
    transaction((tx) => {
      let writes = 0;
      const update = (args: Prisma.ProjectUpdateArgs) => (++writes === 2 ? Promise.reject(new Error("The database went away")) : tx.project.update(args));
      return fn(new Proxy(tx, { get: (target, key) => (key === "project" ? { ...target.project, update } : Reflect.get(target, key)) }));
    }, options)) as never);
  try {
    await expect(call(updateProject, team(), { name: "Renamed", propertyFormats: { mrr: { label: "MRR" } } })).rejects.toThrow("The database went away");
  } finally {
    spy.mockRestore();
  }
  const after = await prisma.project.findUniqueOrThrow({ where: { id: project.id } });
  expect([after.name, after.propertyFormats]).toEqual([project.name, {}]);
});

/**
 * companies.list reads the text until the project's text companies are brought across (CO1b), then the records: the
 * same data gives the same companies either way. Moved, the memberships an older release never made are made by the job.
 */
const paths = [
  { from: "the text", moved: false },
  { from: "the records", moved: true },
];
async function moveCompanies(moved: boolean) {
  if (moved) {
    await prisma.companyMember.deleteMany({ where: { company: { projectId: project.id } } });
    await moveProjectTextCompanies(project.id);
  }
}

test.each(paths)("companies, from $from: the users at each, their votes on others' posts and Who's asking's total; a company lists its users", async ({ moved }) => {
  await sync([
    { id: "a", name: "Ada", properties: { company: "Acme", mrr: 1200 } },
    { id: "b", name: "Bea", properties: { company: "Acme", mrr: 300 } },
    { id: "c", name: "Cy", properties: { company: "Globex", mrr: "n/a" } },
    // No company, or not a text one: in none.
    { id: "d", name: "Dee" },
    { id: "e", name: "Eve", properties: { company: 42 } },
  ]);
  await moveCompanies(moved);
  const userOf = async (id: string) => (await prisma.ssoIdentity.findUniqueOrThrow({ where: { projectId_externalId: { projectId: project.id, externalId: id } } })).userId;
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "SSO" } });
  for (const id of ["a", "b"]) {
    await prisma.vote.create({ data: { postId: post.id, userId: await userOf(id), projectId: project.id } });
  }
  // Not counted: Ada's vote for her own post (everyone votes for their own), nor one on a post merged into another.
  const own = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: await userOf("a"), number: 2, title: "Mine" } });
  await prisma.vote.create({ data: { postId: own.id, userId: await userOf("a"), projectId: project.id } });
  const merged = await prisma.post.create({
    data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 3, title: "SSO again", duplicateOfId: post.id },
  });
  await prisma.vote.create({ data: { postId: merged.id, userId: await userOf("b"), projectId: project.id } });
  // Without Who's asking, no total; the most users first.
  expect(await call(listCompanies, team(), {})).toEqual({
    property: null,
    companies: [
      { name: "Acme", domain: null, users: 2, votes: 2, total: null },
      { name: "Globex", domain: null, users: 1, votes: 0, total: null },
    ],
    nextCursor: null,
  });
  // With it, the total of the number over them (a value that isn't a number counts for nothing).
  await call(updateProject, team(), { askingProperty: "mrr" });
  const { companies } = await call(listCompanies, team(), { limit: 1 });
  expect(companies).toEqual([{ name: "Acme", domain: null, users: 2, votes: 2, total: 1500 }]);
  expect((await call(listCompanies, team(), { limit: 1, cursor: 1 })).companies[0]).toEqual({ name: "Globex", domain: null, users: 1, votes: 0, total: null });
  // Numbers that add up past what a float can hold: Infinity, not an error.
  await sync([{ id: "g", name: "Gus", properties: { company: "Huge", mrr: Number.MAX_VALUE } }, { id: "h", name: "Hal", properties: { company: "Huge", mrr: Number.MAX_VALUE } }]);
  expect((await call(listCompanies, team(), {})).companies.find((company) => company.name === "Huge")?.total).toBe(Infinity);
  // Sorted by votes, or by the total (none last).
  await sync([{ id: "z1", name: "Zed", properties: { company: "Zeta", mrr: 99999 } }]);
  const order = async (sort: "users" | "votes" | "total") => (await call(listCompanies, team(), { sort })).companies.map((company) => company.name);
  // Two users each at Acme and Huge, one at Globex and Zeta; by name where they're even.
  expect(await order("users")).toEqual(["Acme", "Huge", "Globex", "Zeta"]);
  // Cy votes three times: Globex has the most votes.
  for (const number of [10, 11, 12]) {
    const idea = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number, title: `Idea ${number}` } });
    await prisma.vote.create({ data: { postId: idea.id, userId: await userOf("c"), projectId: project.id } });
  }
  expect(await order("votes")).toEqual(["Globex", "Acme", "Huge", "Zeta"]);
  expect(await order("total")).toEqual(["Huge", "Zeta", "Acme", "Globex"]);
  // A company's users, by the name companies.list gives.
  expect((await list({ company: "Acme" })).users.map((user) => user.id)).toEqual(["a", "b"]);
  expect((await list({ company: "42" })).users).toEqual([]);
  // Either way, as a text company is matched: trimmed, lowercase; one company, named as most spell it (the oldest
  // record's name, once moved).
  await sync([{ id: "f", name: "Fay", properties: { company: " acme " } }]);
  expect((await list({ company: "Acme " })).users.map((user) => user.id)).toEqual(["a", "b", "f"]);
  expect((await list({ company: "Acme" })).users.map((user) => user.id)).toEqual(["a", "b", "f"]);
  expect((await call(listCompanies, team(), {})).companies.find((company) => company.name.trim().toLowerCase() === "acme")).toMatchObject({ name: "Acme", users: 3 });
});

test("from the records, a company lists its people whatever their text's case, and neither it nor its count has a deleted user", async () => {
  await sync([
    { id: "a", name: "Ada", properties: { company: "Acme" } },
    { id: "b", name: "Bea", properties: { company: "ACME" } },
    { id: "c", name: "Cy", properties: { company: "acme" } },
  ]);
  await moveCompanies(true);
  expect((await call(listCompanies, team(), {})).companies).toEqual([{ name: "Acme", domain: null, users: 3, votes: 0, total: null }]);
  expect((await list({ company: "Acme" })).users.map((user) => user.id)).toEqual(["a", "b", "c"]);
  // By the text a caller holds for one of them, too.
  expect((await list({ company: "ACME" })).users.map((user) => user.id)).toEqual(["a", "b", "c"]);
  // One a release before CO1 deleted kept their membership.
  const { userId } = await prisma.ssoIdentity.findUniqueOrThrow({ where: { projectId_externalId: { projectId: project.id, externalId: "c" } } });
  await prisma.user.update({ where: { id: userId }, data: { deletedAt: new Date() } });
  expect((await call(listCompanies, team(), {})).companies).toEqual([{ name: "Acme", domain: null, users: 2, votes: 0, total: null }]);
  expect((await list({ company: "Acme" })).users.map((user) => user.id)).toEqual(["a", "b"]);
});

test("from the records, someone at a company by several sources, or at two companies of one name, counts once in one row", async () => {
  await sync([
    { id: "a", name: "Ada", properties: { company: "Acme", mrr: 100 } },
    { id: "b", name: "Bea", properties: { mrr: 10 } },
  ]);
  await moveCompanies(true);
  await call(updateProject, team(), { askingProperty: "mrr" });
  // Two companies named Acme (the first taking over Ada's text one); Ada at the first by the API and her text, and at both.
  const { id: acme } = await call(upsertCompany, team(), { externalId: "acme-1", name: "Acme" });
  const { id: other } = await call(upsertCompany, team(), { externalId: "acme-2", name: "Acme" });
  await call(setCompanyMembers, team(), { company: other, users: ["a", "b"] });
  await call(setCompanyMembers, team(), { company: acme, users: ["a"] });
  const ada = (await prisma.ssoIdentity.findFirstOrThrow({ where: { externalId: "a", projectId: project.id } })).userId;
  await prisma.companyMember.create({ data: { companyId: acme, userId: ada, source: "TEXT" } });
  const post = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "SSO" } });
  for (const id of ["a", "b"]) {
    const { userId } = await prisma.ssoIdentity.findFirstOrThrow({ where: { externalId: id, projectId: project.id } });
    await prisma.vote.create({ data: { postId: post.id, userId, projectId: project.id } });
  }
  expect((await call(listCompanies, team(), {})).companies).toEqual([{ name: "Acme", domain: null, users: 2, votes: 2, total: 110 }]);
  expect((await list({ company: "Acme" })).users.map((user) => user.id)).toEqual(["a", "b"]);
});

test("from the records, companies whose names differ only in case are one row, named as the oldest, counting what its users list has", async () => {
  await sync([
    { id: "a", name: "Ada" },
    { id: "b", name: "Bea" },
    { id: "c", name: "Cy" },
    { id: "d", name: "Dee" },
  ]);
  await moveCompanies(true);
  const { id: older } = await call(upsertCompany, team(), { externalId: "acme-1", name: "Acme" });
  const { id: newer } = await call(upsertCompany, team(), { externalId: "acme-2", name: "ACME" });
  await call(setCompanyMembers, team(), { company: older, users: ["a", "b"] });
  await call(setCompanyMembers, team(), { company: newer, users: ["b", "c"] });
  const { companies } = await call(listCompanies, team(), {});
  expect(companies).toEqual([{ name: "Acme", domain: null, users: 3, votes: 0, total: null }]);
  const { users, total } = await list({ company: companies[0]!.name });
  expect([users.map((user) => user.id), total]).toEqual([["a", "b", "c"], 3]);
  // A record named with spaces around it (no writer makes one; compared as the rest): in the same row, and listed.
  const spaced = await prisma.company.create({ data: { projectId: project.id, externalId: "acme-3", name: " Acme " } });
  await call(setCompanyMembers, team(), { company: spaced.id, users: ["d"] });
  expect((await call(listCompanies, team(), {})).companies).toEqual([{ name: "Acme", domain: null, users: 4, votes: 0, total: null }]);
  expect((await list({ company: "Acme" })).users.map((user) => user.id)).toEqual(["a", "b", "c", "d"]);
});

test("from the records, a company's row has the domain of its oldest record with one, and none before the move", async () => {
  await sync([
    { id: "a", name: "Ada", properties: { company: "Acme" } },
    { id: "b", name: "Bea", properties: { company: "Globex" } },
  ]);
  await call(upsertCompany, team(), { name: "Globex", domain: "globex.com" });
  // Before the move, by the text: no domain.
  expect((await call(listCompanies, team(), {})).companies.map((c) => [c.name, c.domain])).toEqual([["Acme", null], ["Globex", null]]);
  await moveCompanies(true);
  // Acme's oldest record (Ada's text one, given an id) has none; the next oldest with one gives it, not the newest.
  await call(upsertCompany, team(), { externalId: "acme-1", name: "Acme" });
  const { id: second } = await call(upsertCompany, team(), { externalId: "acme-2", name: "ACME", domain: "acme.com" });
  const { id: third } = await call(upsertCompany, team(), { externalId: "acme-3", name: "acme", domain: "acme.io" });
  await call(setCompanyMembers, team(), { company: second, users: ["a"] });
  await call(setCompanyMembers, team(), { company: third, users: ["a"] });
  expect((await call(listCompanies, team(), {})).companies.map((c) => [c.name, c.domain])).toEqual([["Acme", "acme.com"], ["Globex", "globex.com"]]);
});

test.each(paths)("from $from, a company's votes count each once, though two of its users are the same person (one address, verified)", async ({ moved }) => {
  // One address per run: the portal account below is made in both.
  const email = `e2e-sam-${moved ? "records" : "text"}@example.com`;
  await sync([
    { id: "sam", name: "Sam", email, properties: { company: "Acme" } },
    { id: "sam-legacy", name: "Sam (old)", email, properties: { company: "Acme" } },
  ]);
  await moveCompanies(moved);
  // Sam on the portal, with the address verified: both users' account.
  const portal = await prisma.user.create({ data: { id: randomUUID(), name: "Sam", email, emailVerified: true } });
  const posts = [];
  for (const number of [1, 2, 3]) {
    const post = await prisma.post.create({ data: { projectId: project.id, boardId: project.boards[0]!.id, authorId: owner.id, number, title: `Idea ${number}` } });
    await prisma.vote.create({ data: { postId: post.id, userId: portal.id, projectId: project.id } });
    posts.push(post);
  }
  expect((await call(listCompanies, team(), {})).companies).toEqual([{ name: "Acme", domain: null, users: 2, votes: 3, total: null }]);
  // Each of their app users voting for one of those too: still that one vote of theirs.
  for (const externalId of ["sam", "sam-legacy"]) {
    const { userId } = await prisma.ssoIdentity.findFirstOrThrow({ where: { projectId: project.id, externalId }, select: { userId: true } });
    await prisma.vote.create({ data: { postId: posts[0]!.id, userId, projectId: project.id } });
  }
  expect((await call(listCompanies, team(), {})).companies).toEqual([{ name: "Acme", domain: null, users: 2, votes: 3, total: null }]);
});

test("delete forgets a user: their details, votes, follows, sessions and changelog subscription go; posts, comments and conversations stay as by Deleted user", async () => {
  // With an "_", which a LIKE would take for any letter: a colleague's address it could match keeps its own.
  const email = "e2e-a_a@example.com";
  const colleague = "e2e-ada@example.com";
  await sync([{ id: "user-1", name: "Ada", email, avatar: "https://example.com/ada.png", properties: { plan: "pro" } }]);
  const { userId: ada } = await prisma.ssoIdentity.findUniqueOrThrow({ where: { projectId_externalId: { projectId: project.id, externalId: "user-1" } } });
  const author = { id: "user-1" };
  // Only API keys write on someone's behalf.
  const key = { actor: { kind: "apiKey" as const, keyId: "key", projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id };
  await call(createPost, key, { board: "feature-requests", title: "Export to CSV", author });
  const others = await call(createPost, team(), { board: "feature-requests", title: "Dark mode" });
  await call(setVote, key, { number: others.number, voted: true, author });
  await call(setSubscription, key, { number: others.number, subscribed: true, author });
  const comment = await call(createComment, team(), { number: others.number, body: "Planned for spring" });
  await call(likeComment, key, { number: others.number, id: comment.id, liked: true, author });
  await call(createComment, key, { number: others.number, body: "Me too, at night", author });
  await call(createConversation, team(), { user: author, body: "The export button does nothing" });
  // Started by email from their address, verified: theirs too.
  await call(createConversation, team(), { email, body: "Writing by email" });
  await prisma.conversation.updateMany({ where: { projectId: project.id, number: 2 }, data: { emailVerified: true, name: "Ada L" } });
  const conversation2 = await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 2 } } });
  for (const [i, fromAddress] of [email.toUpperCase(), colleague].entries()) {
    await prisma.conversationMessage.create({
      data: { projectId: project.id, conversationId: conversation2.id, author: "USER", channel: "EMAIL", body: `From ${fromAddress}`, fromAddress, createdAt: new Date(Date.now() + i * 1000) },
    });
  }
  // From their address, and one their app has since changed.
  for (const sender of [email, "e2e-ada-before@example.com"]) {
    await prisma.inboundEmail.create({
      // With a Reply-To kept for the spam filter's models (maybe another of their addresses), and who else it went to.
      data: { projectId: project.id, recipient: "e2e-support@example.com", sender, replyTo: "e2e-ada-home@example.com", sentTo: ["e2e-support@example.com", "e2e-ada-cc@example.com"], dedupeKey: randomUUID(), size: 1, status: "ADDED", conversationId: conversation2.id },
    });
  }
  await prisma.changelogSubscriber.create({ data: { projectId: project.id, email } });
  const entry = await prisma.changelogEntry.create({ data: { projectId: project.id, number: 1, title: "Dark mode", publishedAt: new Date() } });
  await prisma.changelogReaction.create({ data: { entryId: entry.id, userId: ada, kind: "TADA" } });
  await prisma.changelogSeen.create({ data: { projectId: project.id, userId: ada, seenAt: new Date() } });
  await prisma.emailPreference.create({ data: { projectId: project.id, userId: ada, ownPosts: false } });
  await prisma.emailOptOut.create({ data: { projectId: project.id, userId: ada } });
  await prisma.widgetPresence.create({ data: { projectId: project.id, who: ada, lastSeenAt: new Date() } });
  await prisma.portalHandoff.create({ data: { codeHash: randomUUID(), projectId: project.id, userId: ada, stateHash: "state", expiresAt: new Date(Date.now() + 60_000) } });
  await prisma.importedRecord.create({ data: { projectId: project.id, source: "FEATUREBASE", kind: "contact", externalId: "contact-1", localId: ada } });
  await prisma.account.create({ data: { id: randomUUID(), accountId: randomUUID(), providerId: "credential", userId: ada } });
  await prisma.session.create({ data: { id: randomUUID(), token: randomUUID(), userId: ada, expiresAt: new Date(Date.now() + 60_000) } });
  expect(await canActIn(ada, project.id)).toBe(true);
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const token = widgetToken(project.id, ada);
  // Theirs, and the one by email from their address.
  expect(await widgetConversations(project.slug, { token })).toMatchObject({ conversations: [{ number: 2 }, { number: 1 }] });
  await call(updatePost, team(), { number: 1, status: "planned" });
  expect(await widgetIdeaNews(project.slug, token)).toMatchObject([{ title: "Export to CSV" }]);
  // What the widget's live stream asks of the token, on every check.
  expect(await widgetTokenUser(project.id, token)).toBe(ada);
  // Their post only they see, found as they type in the widget.
  vi.stubEnv("OPENAI_API_KEY", "");
  await prisma.post.updateMany({ where: { projectId: project.id, number: 1 }, data: { visibility: "PRIVATE" } });
  const similar = async () => (await findSimilarPosts(project.slug, "Export to CSV", token)).map((post) => post.title);
  expect(await similar()).toEqual(["Export to CSV"]);
  // Reply-Tos kept for the spam filter's models on conversations that aren't theirs: an email from their address that
  // didn't pass DMARC (unverified, so not theirs above), and a stranger's whose Reply-To is their address.
  const unverified = await prisma.conversation.create({ data: { projectId: project.id, number: 50, subject: "Unproven", origin: "EMAIL", email, emailVerified: false } });
  const strangers = await prisma.conversation.create({ data: { projectId: project.id, number: 51, subject: "Reply to her", origin: "EMAIL", email: "e2e-x@example.com" } });
  const replyTos = [
    { conversationId: unverified.id, sender: email, replyTo: "e2e-ada-home@example.com" },
    // Cc'd to them too, for workflows' Sent to.
    { conversationId: strangers.id, sender: "e2e-x@example.com", replyTo: email, sentTo: ["e2e-support@example.com", email] },
  ];
  for (const row of replyTos) {
    await prisma.inboundEmail.create({ data: { projectId: project.id, recipient: "e2e-support@example.com", dedupeKey: randomUUID(), size: 1, status: "ADDED", ...row } });
  }

  expect(await call(deleteUser, team(), { user: "user-1" })).toEqual({ deleted: "user-1" });
  // Both Reply-Tos gone, and their address from whom the stranger's went to: none may be kept once the address is erased.
  expect(
    await prisma.inboundEmail.findMany({
      where: { conversationId: { in: [unverified.id, strangers.id] } },
      orderBy: { conversationId: unverified.id < strangers.id ? "asc" : "desc" },
      select: { replyTo: true, sentTo: true },
    }),
  ).toEqual([
    { replyTo: null, sentTo: [] },
    { replyTo: null, sentTo: ["e2e-support@example.com"] },
  ]);
  // Not theirs, so out of what follows, which looks at the project's every conversation.
  await prisma.conversation.deleteMany({ where: { id: { in: [unverified.id, strangers.id] } } });

  await expect(get("user-1")).rejects.toMatchObject({ status: 404 });
  const user = await prisma.user.findUniqueOrThrow({ where: { id: ada } });
  expect(user).toMatchObject({ name: "Deleted user", image: null, emailVerified: false, deletedAt: expect.any(Date) });
  expect(user.email).toBe(`deleted-${ada}@users.tuti.invalid`);
  // Their content stays, theirs; their votes go, and the counts follow.
  const posts = await prisma.post.findMany({ where: { projectId: project.id }, orderBy: { number: "asc" }, select: { authorId: true, voteCount: true } });
  expect(posts).toEqual([
    { authorId: ada, voteCount: 0 },
    { authorId: owner.id, voteCount: 1 },
  ]);
  expect(await prisma.comment.findMany({ where: { projectId: project.id, authorId: ada }, select: { body: true } })).toEqual([{ body: "Me too, at night" }]);
  for (const count of [
    prisma.vote.count({ where: { userId: ada } }),
    prisma.postSubscription.count({ where: { userId: ada } }),
    prisma.commentLike.count({ where: { userId: ada } }),
    prisma.session.count({ where: { userId: ada } }),
    prisma.changelogSubscriber.count({ where: { projectId: project.id } }),
    prisma.changelogReaction.count({ where: { userId: ada } }),
    prisma.changelogSeen.count({ where: { userId: ada } }),
    prisma.emailPreference.count({ where: { userId: ada } }),
    prisma.emailOptOut.count({ where: { userId: ada } }),
    prisma.widgetPresence.count({ where: { who: ada } }),
    prisma.portalHandoff.count({ where: { userId: ada } }),
    prisma.account.count({ where: { userId: ada } }),
    prisma.importedRecord.count({ where: { projectId: project.id, localId: ada } }),
    prisma.inboundEmail.count({ where: { conversationId: conversation2.id, sender: { not: "" } } }),
    prisma.inboundEmail.count({ where: { conversationId: conversation2.id, replyTo: { not: null } } }),
    prisma.inboundEmail.count({ where: { conversationId: conversation2.id, NOT: { sentTo: { isEmpty: true } } } }),
  ]) {
    expect(await count).toBe(0);
  }
  // Their conversations stay for the team, without their address.
  for (const number of [1, 2]) {
    expect((await call(getConversation, team(), { number })).user).toEqual({ id: null, name: "Deleted user", email: null, verified: true });
  }
  expect(await prisma.conversation.findMany({ where: { projectId: project.id }, select: { userId: true, email: true, name: true } })).toEqual([
    { userId: ada, email: null, name: null },
    { userId: ada, email: null, name: null },
  ]);
  // Their address is off their messages; the colleague's stays on theirs.
  expect(
    await prisma.conversationMessage.findMany({ where: { conversationId: conversation2.id, channel: "EMAIL" }, orderBy: { createdAt: "asc" }, select: { fromAddress: true } }),
  ).toEqual([{ fromAddress: null }, { fromAddress: colleague }]);
  // A widget token from before acts no more, nor reads their conversations.
  expect(await canActIn(ada, project.id)).toBe(false);
  expect(await widgetConversations(project.slug, { token })).toMatchObject({ error: expect.any(String) });
  expect(await widgetIdeaNews(project.slug, token)).toEqual([]);
  expect(await widgetTokenUser(project.id, token)).toBeNull();
  expect(await similar()).toEqual([]);
  vi.unstubAllEnvs();

  // The same id later is someone new, with nothing of theirs.
  expect(await sync([{ id: "user-1" }])).toEqual({ created: 1, updated: 0, changelogSkipped: [] });
  expect(await get("user-1")).toMatchObject({ name: "Anonymous", email: null, properties: {} });
  const again = await prisma.ssoIdentity.findUniqueOrThrow({ where: { projectId_externalId: { projectId: project.id, externalId: "user-1" } } });
  expect(again.userId).not.toBe(ada);
});

test("delete is 404 for an id there's no user with, here", async () => {
  const other = await createProject(owner);
  await sync([{ id: "theirs" }], other.id);
  await expect(call(deleteUser, team(), { user: "theirs" })).rejects.toMatchObject({ status: 404, message: "There's no user “theirs”" });
  expect(await call(getUser, team(other.id), { user: "theirs" })).toMatchObject({ id: "theirs" });
});

test("delete takes their address off what they wrote in someone else's conversation too (Cc'd on it), and only theirs", async () => {
  const email = "e2e-c_c@example.com";
  // Who a LIKE pattern of theirs would take for them.
  const lookalike = "e2e-ccc@example.com";
  await sync([{ id: "user-2", email }]);
  await call(createConversation, team(), { email: "e2e-bob@example.com", body: "Our invoices are wrong" });
  const bobs = await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 1 } } });
  for (const [i, fromAddress] of [email.toUpperCase(), lookalike].entries()) {
    await prisma.conversationMessage.create({
      data: { projectId: project.id, conversationId: bobs.id, author: "USER", channel: "EMAIL", body: "Replying all", fromAddress, createdAt: new Date(Date.now() + i * 1000) },
    });
    await prisma.inboundEmail.create({
      data: { projectId: project.id, recipient: "e2e-support@example.com", sender: fromAddress.toLowerCase(), dedupeKey: randomUUID(), size: 1, status: "ADDED", conversationId: bobs.id },
    });
  }
  await call(deleteUser, team(), { user: "user-2" });
  // Theirs says Deleted user, not nothing: a message with no address in Bob's conversation would be Bob's.
  expect(
    await prisma.conversationMessage.findMany({ where: { conversationId: bobs.id, fromAddress: { not: null } }, orderBy: { createdAt: "asc" }, select: { fromAddress: true } }),
  ).toEqual([{ fromAddress: "Deleted user" }, { fromAddress: lookalike }]);
  expect((await prisma.inboundEmail.findMany({ where: { conversationId: bobs.id }, select: { sender: true } })).map((row) => row.sender).sort()).toEqual(["", lookalike]);
  // Bob's conversation stays his.
  expect(await prisma.conversation.findUniqueOrThrow({ where: { id: bobs.id }, select: { userId: true, email: true } })).toEqual({ userId: null, email: "e2e-bob@example.com" });
});

test("delete that Postgres aborts for its locks on the first try runs again and finishes", async () => {
  await sync([{ id: "user-3", name: "Cy" }]);
  // Its first transaction is aborted as a deadlock would be; the next goes through.
  const transaction = vi
    .spyOn(prisma, "$transaction")
    .mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("deadlock detected (40P01)", { code: "P2034", clientVersion: "test" }));
  try {
    expect(await call(deleteUser, team(), { user: "user-3" })).toEqual({ deleted: "user-3" });
    expect(transaction).toHaveBeenCalledTimes(2);
  } finally {
    transaction.mockRestore();
  }
  await expect(get("user-3")).rejects.toMatchObject({ status: 404 });
});

test("delete while someone else's vote on a post they voted on is being saved: the count ends as its rows", async () => {
  await sync([{ id: "user-4", name: "Dot" }]);
  const key = { actor: { kind: "apiKey" as const, keyId: "key", projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id };
  const post = await call(createPost, team(), { board: "feature-requests", title: "Dark mode" });
  await call(setVote, key, { number: post.number, voted: true, author: { id: "user-4" } });
  const { id: postId } = await prisma.post.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: post.number } } });
  const reader = await signUp("Rita Reader");

  // A vote being saved, as votes.set does: the post locked first, then the vote inserted and counted.
  let postLocked!: () => void;
  let insert!: () => void;
  const locked = new Promise<void>((resolve) => (postLocked = resolve));
  const goOn = new Promise<void>((resolve) => (insert = resolve));
  const vote = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM post WHERE id = ${postId} FOR NO KEY UPDATE`;
      postLocked();
      await goOn;
      await tx.vote.create({ data: { projectId: project.id, postId, userId: reader.id } });
      await tx.post.update({ where: { id: postId }, data: { voteCount: { increment: 1 } } });
    },
    { timeout: 20_000 },
  );
  await locked;
  const deleted = call(deleteUser, team(), { user: "user-4" });
  await untilWaitingOnLock();
  insert();
  expect((await Promise.allSettled([vote, deleted])).map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
  // The owner's own vote and Rita's.
  expect(await prisma.post.findUniqueOrThrow({ where: { id: postId }, select: { voteCount: true } })).toEqual({ voteCount: await prisma.vote.count({ where: { postId } }) });
  expect(await prisma.vote.count({ where: { postId } })).toBe(2);
});

test("delete leaves what goes by their address alone while it's someone else's too: another user's (a shared mailbox), or a portal account's", async () => {
  const email = "e2e-billing@example.com";
  await sync([
    { id: "user-6", email },
    { id: "user-7", email },
  ]);
  await call(createConversation, team(), { email: "e2e-bob@example.com", body: "Our invoices are wrong" });
  const bobs = await prisma.conversation.findUniqueOrThrow({ where: { projectId_number: { projectId: project.id, number: 1 } } });
  await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: bobs.id, author: "USER", channel: "EMAIL", body: "Replying all", fromAddress: email } });
  await prisma.changelogSubscriber.create({ data: { projectId: project.id, email } });
  // What the mailbox emailed in, filed under the user synced with it last (inbound.ts userWithAddress): user-6 here. In
  // one of them, user-6 also wrote in the widget.
  const user6 = (await prisma.ssoIdentity.findUniqueOrThrow({ where: { projectId_externalId: { projectId: project.id, externalId: "user-6" } } })).userId;
  const [mailbox, mixed] = await Promise.all(
    [2, 3].map((number) => prisma.conversation.create({ data: { projectId: project.id, number, subject: "Invoice", origin: "EMAIL", userId: user6 } })),
  );
  for (const conversation of [mailbox, mixed]) {
    await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: conversation.id, author: "USER", authorId: user6, channel: "EMAIL", body: "Invoice attached" } });
    await prisma.inboundEmail.create({
      data: { projectId: project.id, recipient: "e2e-support@example.com", sender: email, dedupeKey: randomUUID(), size: 1, status: "ADDED", conversationId: conversation.id },
    });
  }
  await prisma.conversationMessage.create({ data: { projectId: project.id, conversationId: mixed.id, author: "USER", authorId: user6, channel: "WIDGET", body: "Also from me" } });
  const kept = async () => [
    await prisma.conversationMessage.count({ where: { conversationId: bobs.id, fromAddress: email } }),
    await prisma.changelogSubscriber.count({ where: { projectId: project.id, email } }),
  ];
  await call(deleteUser, team(), { user: "user-6" });
  expect(await kept()).toEqual([1, 1]);
  // The mailbox's own back with the address, which still answers it; its mail the address's, not Deleted user's.
  const where = (id: string) => ({ where: { id }, select: { userId: true, email: true, emailVerified: true } });
  expect(await prisma.conversation.findUniqueOrThrow(where(mailbox.id))).toEqual({ userId: null, email, emailVerified: true });
  expect(await prisma.inboundEmail.count({ where: { conversationId: mailbox.id, sender: email } })).toBe(1);
  expect(await prisma.conversationMessage.findMany({ where: { conversationId: mailbox.id }, select: { authorId: true } })).toEqual([{ authorId: null }]);
  // The one they wrote in the widget stays theirs, anonymised: user-7, with the same address, never sees it as theirs.
  expect(await prisma.conversation.findUniqueOrThrow(where(mixed.id))).toEqual({ userId: user6, email: null, emailVerified: false });
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  const user7 = (await prisma.ssoIdentity.findUniqueOrThrow({ where: { projectId_externalId: { projectId: project.id, externalId: "user-7" } } })).userId;
  const listed = await widgetConversations(project.slug, { token: widgetToken(project.id, user7) });
  expect("conversations" in listed && listed.conversations.map((c) => c.number)).toEqual([2]);
  // The other one deleted too, with a portal account that verified the address: still someone's.
  await prisma.user.create({ data: { id: randomUUID(), name: "Billing", email: "E2E-Billing@example.com", emailVerified: true } });
  await call(deleteUser, team(), { user: "user-7" });
  expect(await kept()).toEqual([1, 1]);
});

test("the last two users with a shared address deleted at once queue rather than deadlock, and the address goes with the second", async () => {
  const email = "e2e-shared@example.com";
  const ids = ["user-8", "user-9"];
  await sync(ids.map((id) => ({ id, email })));
  await prisma.changelogSubscriber.create({ data: { projectId: project.id, email } });
  // Both identities held, so both deletes wait, then go on at once: locking their own first and then the other's, they
  // would deadlock (and one run again); locking both in one order, one waits for the other.
  let holding!: () => void;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (holding = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const holder = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM sso_identity WHERE "projectId" = ${project.id} AND "externalId" = ANY(${ids}::text[]) ORDER BY "externalId" FOR UPDATE`;
      holding();
      await released;
    },
    { timeout: 20_000 },
  );
  await held;
  const transaction = vi.spyOn(prisma, "$transaction");
  try {
    const deletes = ids.map((user) => call(deleteUser, team(), { user }));
    await untilWaitingOnLock(2);
    release();
    await holder;
    expect((await Promise.allSettled(deletes)).map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    // Each ran once: nothing deadlocked.
    expect(transaction).toHaveBeenCalledTimes(2);
  } finally {
    transaction.mockRestore();
  }
  expect(await prisma.changelogSubscriber.count({ where: { projectId: project.id, email } })).toBe(0);
});

