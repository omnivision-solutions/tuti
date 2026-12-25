import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { prisma } from "@tuti/db";
import { beforeEach, expect, test } from "vitest";

import { createApiKey } from "@/test/developers";
import { operations, toolName } from "@/server/operations";
import { actAs, createProject, signUp } from "@/test/helpers";

import { DELETE, GET, POST } from "./route";

let owner: Awaited<ReturnType<typeof signUp>>;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Olive Owner");
  project = await createProject(owner);
  actAs(owner);
});

/** The SDK's own MCP client, talking to the route handlers. */
async function connect(scope: "READ" | "WRITE" | null, slug = project.slug) {
  const key = scope && (await createApiKey(slug, `MCP ${scope}`, scope)).key!;
  const handlers: Record<string, (request: Request) => Response | Promise<Response>> = { GET, POST, DELETE };
  const transport = new StreamableHTTPClientTransport(new URL("http://tuti.localhost:3100/api/mcp"), {
    requestInit: key ? { headers: { authorization: `Bearer ${key}` } } : {},
    fetch: (url, init) => {
      const request = new Request(url, init);
      return Promise.resolve(handlers[request.method]!(request));
    },
  });
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

test("read-only keys get the read tools; tools return the same data as the API", async () => {
  const client = await connect("READ");
  const { tools } = await client.listTools();
  const readTools = operations.filter((o) => o.scope === "read").map(toolName);
  expect(tools.map((t) => t.name).sort()).toEqual(readTools.sort());
  // Named too, so a scope change can't drop one from both sides of the check above.
  expect(readTools).toEqual(
    expect.arrayContaining(["project_get", "team_list", "boards_list", "posts_list", "posts_get", "comments_list", "duplicates_list", "articles_search"]),
  );
  expect(tools.find((t) => t.name === "posts_list")).toMatchObject({
    title: "List posts",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { status: { enum: expect.arrayContaining(["planned"]) } } },
  });

  expect(tools.every((t) => t.title)).toBe(true);
  // The instructions describe the whole product, not only feedback, and how things are named.
  expect(client.getInstructions()).toMatch(/changelog[\s\S]*docs[\s\S]*inbox[\s\S]*Code changes[\s\S]*articles[\s\S]*by their slug/);

  // What a tool returns, where its operation says, with each field's description; the SDK's client checks the result against it.
  expect(tools.find((t) => t.name === "team_list")).toMatchObject({
    outputSchema: { type: "object", properties: { team: { type: "array", description: "Everyone on the team, in the order they joined" } } },
  });
  // A role the other release added doesn't fail a client that checks the result: the roles are named, not checked.
  const teamMember = (tools.find((t) => t.name === "team_list")?.outputSchema as unknown as { $defs: Record<string, { properties: Record<string, Record<string, unknown>> }> }).$defs.TeamMember!;
  expect(teamMember.properties.role).toMatchObject({ type: "string", examples: ["owner", "admin", "member"] });
  expect(teamMember.properties.role!.enum).toBeUndefined();
  expect((await client.callTool({ name: "team_list", arguments: {} })).structuredContent).toEqual({ team: [{ name: "Olive Owner", role: "owner" }] });
  // The errors a call can give, last.
  expect(tools.find((t) => t.name === "posts_get")?.description).toMatch(/\n\nErrors: 400 invalid input, 403 not allowed, 404 not found\.$/);

  const result = await client.callTool({ name: "boards_list", arguments: {} });
  expect(result.structuredContent).toEqual({ boards: [{ slug: "feature-requests", name: "Feature requests", posts: 0, postVisibility: "public", off: false }] });
  // Write tools aren't there for this key at all.
  expect(await client.callTool({ name: "posts_create", arguments: { board: "feature-requests", title: "Hi there" } })).toMatchObject({
    isError: true,
    content: [{ type: "text", text: "Unknown tool posts_create" }],
  });
});

test("with a read and write key, an assistant can post, triage and answer", async () => {
  const client = await connect("WRITE");
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual(operations.map(toolName).sort());
  const readOnly = new Set(operations.filter((op) => op.scope === "read").map(toolName));
  for (const tool of tools) {
    expect(tool.annotations?.readOnlyHint, tool.name).toBe(readOnly.has(tool.name));
  }
  expect(tools.map((t) => t.name)).toEqual(
    expect.arrayContaining(["posts_create", "comments_create", "posts_update", "posts_merge"]),
  );

  await client.callTool({ name: "posts_create", arguments: { board: "feature-requests", title: "Dark mode", body: "Please" } });
  expect(await client.callTool({ name: "posts_update", arguments: { number: 1, status: "planned" } })).toMatchObject({
    structuredContent: { number: 1, status: "planned" },
  });
  await client.callTool({ name: "comments_create", arguments: { number: 1, body: "Planned for June." } });

  const post = await prisma.post.findFirstOrThrow({ where: { projectId: project.id }, include: { comments: true } });
  expect(post).toMatchObject({ title: "Dark mode", status: "PLANNED", commentCount: 1 });

  // The same owner's other key resolves the same post number in its own project.
  const other = await createProject(owner);
  const second = await connect("WRITE", other.slug);
  await second.callTool({ name: "posts_create", arguments: { board: "feature-requests", title: "Bigger text" } });
  const firstPost = (client: Client) => client.callTool({ name: "posts_get", arguments: { number: 1 } });
  expect((await firstPost(second)).structuredContent).toMatchObject({ title: "Bigger text", status: "open" });
  expect((await firstPost(client)).structuredContent).toMatchObject({ title: "Dark mode", status: "planned" });
});

test("each key gets its own tools, whichever key listed them before it", async () => {
  const [write, read] = [await connect("WRITE"), await connect("READ")];
  const first = await write.listTools();
  expect(first.tools.some((tool) => !tool.annotations?.readOnlyHint)).toBe(true);
  const { tools } = await read.listTools();
  expect(tools.length).toBeGreaterThan(0);
  expect(tools.filter((tool) => !tool.annotations?.readOnlyHint).map((tool) => tool.name)).toEqual([]);
  expect(await write.listTools()).toEqual(first);
});

test("bad arguments, missing posts and a product switched off come back as tool errors, not crashes", async () => {
  const client = await connect("WRITE");
  expect(await client.callTool({ name: "posts_get", arguments: { number: 99 } })).toMatchObject({
    isError: true,
    content: [{ text: "There's no post #99" }],
  });
  expect(await client.callTool({ name: "posts_create", arguments: { board: "feature-requests", title: "x" } })).toMatchObject({
    isError: true,
    content: [{ text: "title: Title is too short" }],
  });
  // A product switched off (operations/products.ts): its tools stay listed, and calling one says why it's refused.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["FEEDBACK"] } });
  expect((await client.listTools()).tools.map((t) => t.name)).toContain("posts_create");
  expect(await client.callTool({ name: "posts_create", arguments: { board: "feature-requests", title: "Dark mode" } })).toMatchObject({
    isError: true,
    content: [{ text: "Feedback is off in this project" }],
  });
});

test("what only a person does in the apps (Verify all, an import, a phone's registration) isn't a tool: refused, and nothing starts", async () => {
  const client = await connect("WRITE");
  const { tools } = await client.listTools();
  for (const name of ["articles_verifyAll", "imports_start", "devices_register", "devices_remove", "notifications_update", "conversations_markRead", "conversations_upload"]) {
    expect(tools.some((tool) => tool.name === name), name).toBe(false);
  }
  expect(await client.callTool({ name: "articles_verifyAll", arguments: {} })).toMatchObject({ isError: true });
  expect(await prisma.verifyAll.count({ where: { projectId: project.id } })).toBe(0);
});

test("without a valid key there's no MCP at all", async () => {
  await expect(connect(null)).rejects.toThrow();
  const response = await POST(
    new Request("http://tuti.localhost:3100/api/mcp", {
      method: "POST",
      headers: { authorization: `Bearer tuti_${"x".repeat(43)}`, "content-type": "application/json" },
      body: "{}",
    }),
  );
  expect(response.status).toBe(401);
});

test("there's no event stream to hold open: GET is 405", async () => {
  const response = await GET();
  expect(response.status).toBe(405);
  expect(response.headers.get("allow")).toBe("POST, DELETE");
});
