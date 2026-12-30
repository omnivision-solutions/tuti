import { prisma } from "@tuti/db";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { hashApiKey } from "@/lib/api-keys";
import { createApiKey, revokeApiKey } from "@/test/developers";
import { createPost as createPostOperation } from "@/server/operations/create";
import { call } from "@/test/call";
import { actAs, addMember, callerNow, createProject, signUp, type TestUser } from "@/test/helpers";

import { firstLine } from "@/server/api-reference-queries";
import { matchOperation, operations } from "@/server/operations";
import { groupOf, groups, openApiSpec } from "@/server/operations/openapi";

import { DELETE, GET, PATCH, POST } from "./[...path]/route";
import { GET as getSpec } from "./openapi.json/route";

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
let key: string;

beforeEach(async () => {
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
  key = (await createApiKey(project.slug, "Tests", "READ")).key!;
});

/** Calls the API like a client would. */
async function api(path: string, apiKey: string | null = key) {
  const url = new URL(`http://tuti.localhost:3100/api/v1${path}`);
  const response = await GET(
    new Request(url, { headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {} }),
    { params: Promise.resolve({ path: url.pathname.split("/").slice(3) }) },
  );
  return { status: response.status, body: await response.json(), headers: response.headers };
}

/** A write request with a JSON body. */
async function send(method: "PATCH" | "POST" | "DELETE", path: string, body: unknown, apiKey = key) {
  const url = new URL(`http://tuti.localhost:3100/api/v1${path}`);
  const handler = { PATCH, POST, DELETE }[method];
  const response = await handler(
    new Request(url, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ path: url.pathname.split("/").slice(3) }) },
  );
  return { status: response.status, body: await response.json() };
}

async function post(title: string, fields: { votes?: number; status?: "PLANNED"; createdAt?: Date; board?: string } = {}) {
  const board = await prisma.board.findFirstOrThrow({ where: { projectId: project.id, slug: fields.board ?? "feature-requests" } });
  const { postCount: number } = await prisma.project.update({
    where: { id: project.id },
    data: { postCount: { increment: 1 } },
    select: { postCount: true },
  });
  return prisma.post.create({
    data: {
      projectId: project.id,
      boardId: board.id,
      authorId: owner.id,
      number,
      title,
      body: `About ${title}`,
      voteCount: fields.votes ?? 0,
      status: fields.status ?? "OPEN",
      createdAt: fields.createdAt,
    },
  });
}

describe("keys", () => {
  test("requests need a valid, unrevoked key; keys are stored hashed and record their use", async () => {
    expect(await api("/posts", null)).toMatchObject({ status: 401, body: { error: { code: "unauthorized" } } });
    expect(await api("/posts", `tuti_${"x".repeat(43)}`)).toMatchObject({ status: 401 });
    expect(await api("/posts", "Basic abc")).toMatchObject({ status: 401 });

    const stored = await prisma.apiKey.findFirstOrThrow({ where: { projectId: project.id } });
    expect(stored.keyHash).toBe(hashApiKey(key));
    expect(JSON.stringify(stored)).not.toContain(key);
    expect(stored.lastUsedAt).toBeNull();

    expect((await api("/posts")).status).toBe(200);
    expect((await prisma.apiKey.findUniqueOrThrow({ where: { id: stored.id } })).lastUsedAt).not.toBeNull();

    expect(await revokeApiKey(project.slug, stored.id)).toEqual({});
    expect(await api("/posts")).toMatchObject({
      status: 401,
      body: { error: { message: "This API key isn't valid or was revoked" } },
    });
  });

  test("a key only sees its own project", async () => {
    const other = await createProject(owner);
    const otherKey = (await createApiKey(other.slug, "Other", "READ")).key!;
    await post("Dark mode");
    expect((await api("/posts")).body.posts).toHaveLength(1);
    expect((await api("/posts", otherKey)).body.posts).toEqual([]);
    expect(await api("/posts/1", otherKey)).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
  });

  test("a key's project is its own: a `project` the request sends, in its query or its body, is ignored", async () => {
    const other = await createProject(owner);
    for (const query of [`?project=${other.slug}`, "?project=", "?project=no-such-project"]) {
      expect(await api(`/project${query}`)).toMatchObject({ status: 200, body: { slug: project.slug } });
    }
    const writeKey = (await createApiKey(project.slug, "Write", "WRITE")).key!;
    expect(await send("PATCH", `/project?project=${other.slug}`, { name: "Renamed by a key", project: other.slug }, writeKey)).toMatchObject({ status: 200, body: { slug: project.slug, name: "Renamed by a key" } });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: other.id }, select: { name: true } })).name).not.toBe("Renamed by a key");
  });

  test("600 requests a minute per key, then 429 with Retry-After", async () => {
    // Half way through a minute, the clock held there: the limit counts by the clock's minute, which can't turn during the test.
    const window = Math.floor(Date.now() / 60_000) * 60_000;
    vi.useFakeTimers({ toFake: ["Date"], now: window + 30_000 });
    onTestFinished(() => void vi.useRealTimers());
    await prisma.apiKey.updateMany({ where: { projectId: project.id }, data: { rateWindowStart: new Date(window), rateCount: 600 } });
    const limited = await api("/boards");
    expect(limited).toMatchObject({ status: 429, body: { error: { code: "rate_limited" } } });
    expect(limited.headers.get("retry-after")).toBe("30");
  });

  test("only owners and admins create keys; names are required; keys are shown once", async () => {
    expect(await createApiKey(project.slug, "  ", "READ")).toEqual({ error: "Give the key a name" });
    expect(await createApiKey(project.slug, "x", "ADMIN")).toMatchObject({ error: expect.any(String) });
    const member = await addMember(project.id, "MEMBER");
    actAs(member);
    expect(await createApiKey(project.slug, "Mine", "READ")).toEqual({
      error: "Only project owners and admins can use project settings",
    });
  });

  test("a project has up to 25 working keys: a 26th is refused (409); a revoked one frees its place", async () => {
    const working = await prisma.apiKey.count({ where: { projectId: project.id, revokedAt: null } });
    await prisma.apiKey.createMany({
      data: Array.from({ length: 25 - working }, (_, n) => ({ projectId: project.id, name: `Key ${n}`, scope: "READ" as const, keyHash: `hash-${n}`, prefix: "tuti_x", createdById: owner.id })),
    });
    const refused = (await callerNow()).apiKeys.create({ project: project.slug, name: "One more", scope: "READ" });
    await expect(refused).rejects.toMatchObject({ message: "A project can have up to 25 keys. Revoke one you don't use.", code: "CONFLICT" });
    expect(await prisma.apiKey.count({ where: { projectId: project.id, revokedAt: null } })).toBe(25);
    const { id } = await prisma.apiKey.findFirstOrThrow({ where: { projectId: project.id, name: "Key 0" } });
    expect(await revokeApiKey(project.slug, id)).toEqual({});
    expect(await createApiKey(project.slug, "One more", "READ")).toEqual({ key: expect.stringMatching(/^tuti_/) });
  });
});

describe("reading", () => {
  test("boards, with how many posts each has (merged duplicates left out)", async () => {
    const dark = await post("Dark mode");
    const night = await post("Night theme");
    await prisma.post.update({ where: { id: night.id }, data: { duplicateOfId: dark.id } });
    expect(await api("/boards")).toEqual({
      status: 200,
      body: { boards: [{ slug: "feature-requests", name: "Feature requests", posts: 1, postVisibility: "public", off: false }] },
      headers: expect.anything(),
    });
  });

  test("posts: most voted or newest first, filtered, a page at a time", async () => {
    await post("Old and popular", { votes: 10, createdAt: new Date("2026-01-01") });
    await post("New", { votes: 1, createdAt: new Date("2026-06-01"), status: "PLANNED" });
    await post("Middle", { votes: 5, createdAt: new Date("2026-03-01") });

    const top = await api("/posts?limit=2");
    expect(top.body.posts.map((p: { title: string }) => p.title)).toEqual(["Old and popular", "Middle"]);
    expect(top.body.nextCursor).toBe("2");
    expect((await api("/posts?limit=2&cursor=2")).body).toMatchObject({ posts: [{ title: "New" }], nextCursor: null });

    expect((await api("/posts?sort=new")).body.posts.map((p: { title: string }) => p.title)).toEqual([
      "New",
      "Middle",
      "Old and popular",
    ]);
    expect((await api("/posts?status=planned")).body.posts).toEqual([
      {
        number: 2,
        title: "New",
        status: "planned",
        board: "feature-requests",
        votes: 1,
        comments: 0,
        author: { name: "Olive Owner" },
        visibility: "public",
        createdAt: "2026-06-01T00:00:00.000Z",
        url: `http://${project.slug}.localhost:3100/feedback/feature-requests/new-2`,
      },
    ]);
    expect((await api("/posts?board=nope")).body.posts).toEqual([]);
  });

  test("bad input and unknown endpoints get clear errors", async () => {
    expect(await api("/posts?limit=1000")).toMatchObject({
      status: 400,
      body: { error: { code: "invalid_input", message: expect.stringContaining("limit") } },
    });
    expect(await api("/posts?status=done")).toMatchObject({ status: 400 });
    expect(await api("/posts/abc")).toMatchObject({ status: 400 });
    expect(await api("/nothing")).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
  });

  test("a post, with its text and document, and its comments (team comments marked)", async () => {
    const dark = await post("Dark mode");
    const ada = await signUp("Ada");
    await prisma.comment.createMany({
      data: [
        { projectId: project.id, postId: dark.id, authorId: ada.id, body: "Please!" },
        { projectId: project.id, postId: dark.id, authorId: owner.id, body: "On it" },
      ],
    });
    expect((await api("/posts/1")).body).toMatchObject({
      number: 1,
      title: "Dark mode",
      body: "About Dark mode",
      content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "About Dark mode" }] }] },
      mergedInto: null,
    });
    expect((await api("/posts/1/comments")).body.comments).toEqual([
      expect.objectContaining({ author: { name: "Ada", team: false }, body: "Please!" }),
      expect.objectContaining({ author: { name: "Olive Owner", team: true }, body: "On it" }),
    ]);
    expect((await api("/posts/2")).status).toBe(404);
  });
});

describe("changing", () => {
  let writeKey: string;
  beforeEach(async () => {
    writeKey = (await createApiKey(project.slug, "Writer", "WRITE")).key!;
  });

  test("read-only keys can't change anything", async () => {
    await post("Dark mode");
    expect(await send("PATCH", "/posts/1", { status: "planned" })).toMatchObject({
      status: 403,
      body: { error: { code: "forbidden" } },
    });
    expect((await prisma.post.findFirstOrThrow({ where: { projectId: project.id } })).status).toBe("OPEN");
  });

  test("a post's status and board", async () => {
    await post("Dark mode");
    await prisma.board.create({ data: { projectId: project.id, slug: "bugs", name: "Bugs" } });
    expect(await send("PATCH", "/posts/1", { status: "in_progress", board: "bugs" }, writeKey)).toMatchObject({
      status: 200,
      body: { number: 1, status: "in_progress", board: "bugs" },
    });
    expect(await send("PATCH", "/posts/1", { board: "nope" }, writeKey)).toMatchObject({
      status: 404,
      body: { error: { message: "Board not found" } },
    });
    expect(await send("PATCH", "/posts/1", {}, writeKey)).toMatchObject({
      status: 400,
      body: { error: { message: "input: Send a status, a board, an owner, an ETA or a visibility" } },
    });
    expect(await send("PATCH", "/posts/1", "not json", writeKey)).toMatchObject({ status: 400, body: { error: { code: "invalid_json" } } });
  });

  test("merging moves votes over once, and can't be repeated or loop", async () => {
    const dark = await post("Dark mode");
    const night = await post("Night theme");
    const ada = await signUp("Ada");
    await prisma.vote.createMany({
      data: [
        { projectId: project.id, postId: dark.id, userId: ada.id },
        { projectId: project.id, postId: night.id, userId: ada.id },
        { projectId: project.id, postId: night.id, userId: owner.id },
      ],
    });
    // A JSON body's numbers must be numbers (true would otherwise count as 1).
    for (const into of [true, "1"]) {
      expect((await send("POST", "/posts/2/merge", { into }, writeKey)).status).toBe(400);
    }
    expect(await send("POST", "/posts/2/merge", { into: 1 }, writeKey)).toEqual({ status: 200, body: { merged: 2, into: 1 } });
    expect((await prisma.post.findUniqueOrThrow({ where: { id: dark.id } })).voteCount).toBe(2);
    expect((await api("/posts/2")).body.mergedInto).toBe(1);

    expect(await send("POST", "/posts/2/merge", { into: 1 }, writeKey)).toMatchObject({
      status: 409,
      body: { error: { code: "already_merged", message: "This post was already merged" } },
    });
    // Into itself, directly or through earlier merges: merging #1 into #2 would go to #2's original, #1 itself.
    for (const into of [1, 2]) {
      expect(await send("POST", "/posts/1/merge", { into }, writeKey)).toMatchObject({
        status: 409,
        body: { error: { code: "merge_into_itself", message: "Can't merge a post into itself" } },
      });
    }
  });
});

describe("creating", () => {
  let writeKey: string;
  beforeEach(async () => {
    writeKey = (await createApiKey(project.slug, "Writer", "WRITE")).key!;
  });

  test("a post as the key's creator, from plain text or a document", async () => {
    expect(await send("POST", "/posts", { board: "feature-requests", title: "Dark mode", body: "Please" }, writeKey)).toMatchObject({
      status: 200,
      body: { number: 1, title: "Dark mode", votes: 1, author: { name: "Olive Owner" } },
    });
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Rich", marks: [{ type: "bold" }] }] }] };
    await send("POST", "/posts", { board: "feature-requests", title: "Export", content: doc }, writeKey);
    expect((await api("/posts/2")).body).toMatchObject({ body: "Rich", content: doc });
  });

  test("on behalf of someone from the project's app, who is the same person each time (as with SSO)", async () => {
    const sam = { id: "user-42", name: "Sam", email: "e2e-sam@example.com" };
    await send("POST", "/posts", { board: "feature-requests", title: "Dark mode", author: sam }, writeKey);
    // Later calls may send only the id: the name stays.
    await send("POST", "/posts/1/comments", { body: "Also on mobile", author: { id: "user-42" } }, writeKey);

    const identities = await prisma.ssoIdentity.findMany({ where: { projectId: project.id }, include: { user: true } });
    expect(identities).toEqual([expect.objectContaining({ externalId: "user-42", email: "e2e-sam@example.com" })]);
    expect(identities[0]!.user.name).toBe("Sam");
    expect((await api("/posts/1")).body.author).toEqual({ name: "Sam" });
    expect((await api("/posts/1/comments")).body.comments).toEqual([
      expect.objectContaining({ author: { name: "Sam", team: false }, body: "Also on mobile" }),
    ]);
  });

  test("someone's name and email change only with a key whose creator is an owner or admin, as with users.sync", async () => {
    await send("POST", "/posts", { board: "feature-requests", title: "Dark mode", author: { id: "user-42", name: "Sam", email: "e2e-sam@example.com" } }, writeKey);
    const admin = await addMember(project.id, "ADMIN");
    actAs(admin);
    const memberKey = (await createApiKey(project.slug, "Member's", "WRITE")).key!;
    await prisma.teamMember.update({ where: { id: admin.memberId }, data: { role: "MEMBER" } });

    const other = { id: "user-42", name: "Someone else", email: "e2e-other@example.com" };
    expect((await send("POST", "/posts", { board: "feature-requests", title: "Export", author: other }, memberKey)).status).toBe(200);
    expect((await send("POST", "/conversations", { user: other, body: "Hello" }, memberKey)).status).toBe(200);
    // Someone new is still created with what's given.
    await send("POST", "/posts", { board: "feature-requests", title: "Import", author: { id: "user-7", name: "Kim" } }, memberKey);

    const people = await prisma.ssoIdentity.findMany({ where: { projectId: project.id }, include: { user: true }, orderBy: { externalId: "asc" } });
    expect(people.map((person) => [person.externalId, person.user.name, person.email])).toEqual([
      ["user-42", "Sam", "e2e-sam@example.com"],
      ["user-7", "Kim", null],
    ]);
    // The owner's key still changes them.
    await send("POST", "/posts", { board: "feature-requests", title: "Search", author: other }, writeKey);
    expect(await prisma.ssoIdentity.findFirst({ where: { projectId: project.id, externalId: "user-42" }, include: { user: true } })).toMatchObject({
      email: "e2e-other@example.com",
      user: { name: "Someone else" },
    });
  });

  test("comments as the key's creator show as the team", async () => {
    await post("Dark mode");
    expect(await send("POST", "/posts/1/comments", { body: "On it" }, writeKey)).toMatchObject({
      status: 200,
      body: { author: { name: "Olive Owner", team: true }, body: "On it" },
    });
  });

  test("refusals: read-only keys, unknown boards, short titles, empty or misplaced comments", async () => {
    expect((await send("POST", "/posts", { board: "feature-requests", title: "Dark mode" })).status).toBe(403);
    expect(await send("POST", "/posts", { board: "nope", title: "Dark mode" }, writeKey)).toMatchObject({ status: 404 });
    expect(await send("POST", "/posts", { board: "feature-requests", title: "x" }, writeKey)).toMatchObject({
      status: 400,
      body: { error: { message: "title: Title is too short" } },
    });
    const dark = await post("Dark mode");
    const night = await post("Night theme");
    expect(await send("POST", "/posts/1/comments", { body: "  " }, writeKey)).toMatchObject({
      status: 400,
      body: { error: { message: "Write something first" } },
    });
    await prisma.post.update({ where: { id: night.id }, data: { duplicateOfId: dark.id } });
    expect(await send("POST", "/posts/2/comments", { body: "Hi" }, writeKey)).toMatchObject({
      status: 409,
      body: { error: { code: "merged" } },
    });
    expect(await prisma.comment.count({ where: { projectId: project.id } })).toBe(0);
  });

  test("people in the app can't write on someone else's behalf", async () => {
    await expect(
      call(
        createPostOperation,
        { actor: { kind: "user", userId: owner.id }, projectId: project.id },
        { board: "feature-requests", title: "Dark mode", author: { id: "user-42" } },
      ),
    ).rejects.toThrow("Only API keys can write on someone's behalf");
  });
});

describe("OpenAPI", () => {
  test("the public spec describes every operation, at the path that runs it", async () => {
    const response = getSpec();
    expect(response.status).toBe(200);
    const spec = await response.json();
    expect(spec).toMatchObject({ openapi: "3.1.0", servers: [{ url: "http://tuti.localhost:3100/api/v1" }] });
    // Kept after the first request: the next one gets all of it too, as it would be built now.
    expect(await getSpec().text()).toBe(JSON.stringify(openApiSpec("http://tuti.localhost:3100/api/v1")));

    const described = Object.entries(spec.paths as Record<string, Record<string, { operationId: string }>>).flatMap(
      ([path, methods]) => Object.entries(methods).map(([method, op]) => ({ path, method, name: op.operationId })),
    );
    expect(described.map((d) => d.name).sort()).toEqual(operations.map((o) => o.name).sort());
    for (const { path, method, name } of described) {
      expect(matchOperation(method.toUpperCase(), path.replace("{number}", "7"))?.operation.name).toBe(name);
    }

    const create = spec.paths["/posts"].post;
    expect(create.requestBody.content["application/json"].schema).toMatchObject({
      required: ["board", "title"],
      properties: { author: { type: "object", required: ["id"] } },
    });
    // posts.update needs a status or a board, as its refine says.
    expect(spec.paths["/posts/{number}"].patch.requestBody.content["application/json"].schema.anyOf).toEqual([
      { required: ["status"] },
      { required: ["board"] },
      { required: ["owner"] },
      { required: ["eta"] },
      { required: ["visibility"] },
    ]);
    // The operation's title in `summary`, its whole text in `description` (and what key it needs).
    expect(spec.paths["/project"].get).toMatchObject({
      summary: "Get the project",
      description: expect.stringMatching(/^Get the project the key belongs to, with its portal URL/),
    });
    expect(create.summary).toBe("Create a post");
    expect(create.description).toMatch(/\n\nNeeds a read \+ write key\.$/);
    expect(spec.paths["/code-change-actions/{id}/stop"].post.summary).toBe("Stop a scheduled action");
    // Ten groups by product area, in order, each saying what it's for; an operation is in its name's first part's.
    expect(spec.tags.map((tag: { name: string }) => tag.name)).toEqual([
      "Feedback", "Changelog", "Docs", "API references", "Inbox", "Autopilot", "Users", "Portal", "Project", "Billing",
    ]);
    for (const tag of spec.tags as { description: string }[]) {
      expect(tag.description).toMatch(/^[A-Z].{20,130}\.$/);
    }
    expect(spec.paths["/posts"].get.tags).toEqual(["Feedback"]);
    expect(spec.paths["/code-change-actions/{id}/stop"].post.tags).toEqual(["Autopilot"]);
    expect(spec.paths["/portal/readers"].get.tags).toEqual(["Users"]);
    // The mobile app refuses a server whose reply takes no requestId, reading it from this spec in exactly this shape
    // (apps/mobile src/lib/sign-in.ts `replyTakesRequestId`): changing the shape would make every app refuse this server.
    // It also knows a Tuti server by the spec's title, even where a proxy blocks /api/auth/ok.
    expect(spec.info.title).toBe("Tuti API");
    // And it refuses one below the app's own calls it needs (`MOBILE_CALLS`): 2 serves account.projects and the live
    // stream with Tuti-Client.
    expect(spec.info["x-tuti-mobile"]).toBe(2);
    const reply = spec.paths["/conversations/{number}/messages"].post;
    expect(reply.operationId).toBe("conversations.reply");
    expect(reply.requestBody.content["application/json"].schema.properties).toHaveProperty("requestId");
    // The overview: getting a key, signing requests (keys only: the mobile app's session isn't the API's), errors, paging and rate limits.
    expect(spec.info.description.match(/^## .+/gm)).toEqual(["## Getting a key", "## Authentication", "## Errors", "## Paging", "## Rate limits"]);
    expect(spec.info.description).toContain("Up to 600 requests a minute per key");
    expect(spec.info.description).not.toContain("Tuti-Project");
    // Only the apps' (a person's, on /api/trpc), which no key may call: not in the API.
    for (const path of ["/devices", "/devices/{deviceId}", "/conversations/{number}/read", "/inbox/uploads", "/docs/verify-all"]) {
      expect(spec.paths[path], path).toBeUndefined();
    }
    expect(spec.paths["/notifications"]?.patch).toBeUndefined();
    expect(spec.paths["/imports"]?.post).toBeUndefined();
    // Written as plain text: rendered as the Markdown a description is, the words come back as written.
    const words = (name: string) => operations.find((operation) => operation.name === name)!.summary;
    const shown = async (path: string, method: string) => firstLine(spec.paths[path][method].description);
    expect(await shown("/site/verify", "post")).toBe(words("site.verify"));
    expect(await shown("/groups", "get")).toBe(words("groups.list").replace(/`/g, ""));
    expect(spec.paths["/posts/{number}"].get.parameters).toEqual([
      { name: "number", in: "path", required: true, schema: expect.objectContaining({ type: "integer" }) },
    ]);
  });
});

describe("operations' titles and groups", () => {
  test("every operation is in a group, with a short title of its own there", () => {
    const byGroup = new Map<string, string[]>();
    for (const operation of operations) {
      const group = groupOf(operation);
      expect(group, `${operation.name}: add its first part to a group in openapi.ts`).toBeDefined();
      // Headings: short, plain text, a sentence's start without its end.
      expect(operation.title.length, operation.name).toBeLessThanOrEqual(30);
      expect(operation.title, operation.name).toMatch(/^[A-Z][^`*_<>]*[^.\s]$/);
      byGroup.set(group!, [...(byGroup.get(group!) ?? []), operation.title]);
    }
    for (const [group, titles] of byGroup) {
      expect(new Set(titles).size, group).toBe(titles.length);
    }
    expect([...byGroup.keys()].sort()).toEqual(groups.map((group) => group.name).sort());
  });
});

describe("GitHub links", () => {
  test("links show on the post and can be removed; nobody adds them by hand", async () => {
    const writeKey = (await createApiKey(project.slug, "Writer", "WRITE")).key!;
    await post("Dark mode");
    expect((await send("POST", "/posts/1/links", { url: "https://github.com/acme/app/pull/42" }, writeKey)).status).toBe(404);
    const postId = (await prisma.post.findFirstOrThrow({ where: { projectId: project.id, number: 1 } })).id;
    const link = await prisma.postLink.create({
      data: { projectId: project.id, postId, kind: "PULL_REQUEST", repo: "acme/app", number: 42, url: "https://github.com/acme/app/pull/42", source: "REFERENCE" },
    });
    expect((await api("/posts/1")).body.links).toEqual([expect.objectContaining({ id: link.id, kind: "pull_request", number: 42 })]);

    expect((await send("DELETE", `/posts/1/links/${link.id}`, undefined, key)).status).toBe(403);
    expect(await send("DELETE", `/posts/1/links/${link.id}`, undefined, writeKey)).toEqual({ status: 200, body: { removed: link.id } });
    expect((await send("DELETE", `/posts/1/links/${link.id}`, undefined, writeKey)).status).toBe(404);
    expect((await api("/posts/1")).body.links).toEqual([]);
  });
});

describe("project, team, votes and duplicates", () => {
  test("the project and its team (names and roles only)", async () => {
    await createProject(owner); // another project of the same owner isn't included
    expect((await api("/project")).body).toEqual({
      slug: project.slug,
      name: project.name,
      // Nothing picked after "Create project" (project.update's `uses`).
      uses: [],
      portalUrl: `http://${project.slug}.localhost:3100`,
      // Every product on until it's switched off.
      products: { INBOX: true, FEEDBACK: true, CHANGELOG: true, HELP_CENTER: true },
    });
    expect((await api("/team")).body).toEqual({ team: [{ name: "Olive Owner", role: "owner" }] });
  });

  test("votes are idempotent, can be taken back, and can be cast for someone from the app", async () => {
    const writeKey = (await createApiKey(project.slug, "Writer", "WRITE")).key!;
    await post("Dark mode");
    const vote = (voted: boolean, author?: object) =>
      send("POST", "/posts/1/vote", { voted, ...(author && { author }) }, writeKey);

    expect(await vote(true, { id: "user-42", name: "Sam" })).toMatchObject({ status: 200, body: { voted: true, votes: 1 } });
    expect((await vote(true, { id: "user-42" })).body.votes).toBe(1); // again: still one vote
    expect((await vote(true)).body.votes).toBe(2); // the key's creator
    expect((await vote(false, { id: "user-42" })).body.votes).toBe(1);
    expect((await vote(false, { id: "user-42" })).body.votes).toBe(1); // already taken back
    expect((await send("POST", "/posts/1/vote", { voted: "yes" }, writeKey)).status).toBe(400);
  });

  test("possible duplicates: listed for the team, dismissed for good", async () => {
    const writeKey = (await createApiKey(project.slug, "Writer", "WRITE")).key!;
    const dark = await post("Dark mode");
    const night = await post("Night theme");
    const suggestion = await prisma.duplicateSuggestion.create({
      data: { projectId: project.id, postId: night.id, originalId: dark.id, similarity: 0.93 },
    });
    expect((await api("/duplicates")).body).toEqual({
      duplicates: [
        { id: suggestion.id, similarity: 0.93, post: { number: 2, title: "Night theme" }, original: { number: 1, title: "Dark mode" } },
      ],
    });
    expect(await send("POST", `/duplicates/${suggestion.id}/dismiss`, {}, writeKey)).toEqual({
      status: 200,
      body: { dismissed: suggestion.id },
    });
    expect((await api("/duplicates")).body.duplicates).toEqual([]);
    expect((await send("POST", "/duplicates/nope/dismiss", {}, writeKey)).status).toBe(404);
  });
});
