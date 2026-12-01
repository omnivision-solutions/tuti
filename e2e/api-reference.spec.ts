import { randomUUID } from "node:crypto";

import { checkpoints } from "./checkpoint";
import { APP_URL, portalUrl } from "./env";
import { expect, test } from "./fixtures";
import { apiFor, createProject, newPerson, signUp } from "./helpers";

const SPEC = `
openapi: 3.1.0
info: { title: Acme API, version: "1", description: "Acme's API: the posts on its boards, who wrote them, and what the team decided about each one, for scripts and integrations." }
servers: [{ url: https://api.acme.example/v1 }]
components:
  securitySchemes:
    key: { type: http, scheme: bearer }
  schemas:
    Post:
      type: object
      properties:
        number: { type: integer }
        title: { type: string }
        author:
          type: object
          properties:
            name: { type: string, description: Their display name. }
            team: { type: object, properties: { name: { type: string, description: The team's name. } } }
security: [{ key: [] }]
paths:
  /posts:
    get:
      tags: [Posts]
      summary: List posts
      parameters:
        - { name: board, in: query, description: Only this board's posts., schema: { type: string } }
      responses:
        "200": { description: The posts, content: { application/json: { schema: { type: array, items: { $ref: "#/components/schemas/Post" } } } } }
    post:
      tags: [Posts]
      summary: Create a post
      description: Adds a post to a board. The post starts in the board's **first status**.
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [board, title]
              properties:
                board: { type: string, description: "The board's slug, such as \`ideas\`." }
                title: { type: string, minLength: 3, maxLength: 200, description: What the post asks. }
                status: { type: string, enum: [open, planned], default: open }
            example: { board: ideas, title: Dark mode for the editor }
      responses:
        "201":
          description: The new post
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Post" }
              example: { number: 128, title: Dark mode for the editor }
        "400":
          description: The body isn't valid
          content: { application/json: { schema: { type: object, properties: { error: { type: string } } }, example: { error: Title is required } } }
  /posts/{number}:
    delete:
      tags: [Posts]
      summary: Delete a post
      deprecated: true
      parameters:
        - { name: number, in: path, required: true, description: The post's number., schema: { type: integer, minimum: 1 } }
      responses: { "204": { description: Deleted } }
  /internal/purge:
    post:
      tags: [Internal]
      summary: Purge everything
      responses: { "204": { description: Gone } }
`;

test("a reader opens an API reference's operation: its method, path and fields, the request in three languages and the responses' examples", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  // Two tabs, each with something to read; the reference goes in the second, after its collection.
  for (const [tab, collection, title] of [
    ["Guides", "Getting started", "Welcome"],
    ["API", "Introduction", "Authentication"],
  ] as const) {
    const { slug: tabSlug } = await api("/tabs", { name: tab });
    const { slug: collectionSlug } = await api("/collections", { name: collection, tab: tabSlug });
    const { slug: article } = await api("/articles", { title, body: `About ${title.toLowerCase()}.`, collection: collectionSlug });
    await api(`/articles/${article}/publish`, {});
  }
  await api("/api-references", { name: "Reference", spec: SPEC, tab: "api" });
  // What the team takes off the help center has no page.
  await api("/api-references/reference", { hideGroups: ["Internal"] }, "PATCH");

  const reader = await newPerson(browser, portalUrl(slug));
  await reader.setViewportSize({ width: 1440, height: 900 });
  // The reference's own page: where requests go, how they're signed, and a card per group with a few of its operations.
  await reader.goto("/docs/reference");
  const overview = reader.getByRole("article", { name: "Reference" });
  await expect(overview).toBeVisible();
  await expect(reader).toHaveTitle(/^Reference/);
  await expect(overview.getByText("Version 1 · OpenAPI")).toBeVisible();
  await expect(overview.getByRole("region", { name: "Where requests go" })).toContainText("https://api.acme.example/v1");
  await expect(overview.getByRole("region", { name: "How requests are signed" })).toContainText("Bearer token in the Authorization header");
  // The description keeps an article's measure on a big screen, where the page is wider.
  await reader.setViewportSize({ width: 1728, height: 900 });
  expect((await overview.getByText("Acme's API: the posts").boundingBox())!.width).toBeLessThanOrEqual(46 * 16);
  await reader.setViewportSize({ width: 1440, height: 900 });
  const posts = overview.getByRole("listitem").filter({ has: reader.getByRole("heading", { name: "Posts", level: 3 }) });
  await expect(posts.getByRole("link", { name: "GET List posts" })).toBeVisible();
  await expect(posts.getByRole("link", { name: "POST Create a post" })).toBeVisible();
  await expect(overview.getByText("Internal")).toHaveCount(0);
  await expect(reader.getByRole("navigation", { name: "Docs", exact: true }).getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  await checkpoint(reader, "reference-desktop", { fullPage: false });
  await posts.getByRole("link", { name: "GET List posts" }).click();
  await expect(reader).toHaveURL(/\/docs\/reference\/list-posts$/);
  await expect(reader.getByRole("heading", { name: "List posts", level: 1 })).toBeVisible();
  // Its tab is the open one, and the tree has the tab's collection, then the reference's groups with each operation's method.
  await expect(reader.getByRole("navigation", { name: "Docs tabs" }).getByRole("link", { name: "API", exact: true })).toHaveAttribute("aria-current", "page");
  const tree = reader.getByRole("navigation", { name: "Docs", exact: true });
  await expect(tree.getByRole("link", { name: "Introduction" })).toBeVisible();
  await expect(tree.getByRole("link", { name: "GET List posts", exact: true })).toHaveAttribute("aria-current", "page");
  // A deprecated one says so in its name: the line through it isn't read out.
  await expect(tree.getByRole("link", { name: "DELETE Delete a post (deprecated)", exact: true })).toBeVisible();
  // Its method shown short in its pill, to fit: "del" (in capitals), the word itself only for screen readers.
  await expect(tree.getByRole("link", { name: "DELETE Delete a post (deprecated)", exact: true }).locator("[aria-hidden]")).toHaveText("del");
  await expect(tree.getByText("Purge everything")).toHaveCount(0);
  await tree.getByRole("link", { name: "POST Create a post", exact: true }).click();

  const page = reader.getByRole("article", { name: "Create a post" });
  await expect(page).toBeVisible();
  await expect(reader).toHaveTitle(/^Create a post · Reference/);
  await expect(page.getByText("POST", { exact: true })).toBeVisible();
  await expect(page.getByText("/posts", { exact: true })).toBeVisible();
  // The description's Markdown, rendered.
  await expect(page.locator("strong", { hasText: "first status" })).toBeVisible();
  // How it's signed: the header as a row, its kind under it.
  const signing = page.getByRole("region", { name: "Authorizations" }).getByRole("listitem");
  await expect(signing).toContainText("Authorization");
  await expect(signing).toContainText("Bearer token");
  await expect(signing.getByText("required", { exact: true })).toBeVisible();
  // The body's fields: name, type, limits, required, description, default and allowed values.
  const body = page.getByRole("region", { name: "Body" });
  await expect(body.getByText("application/json · object · required")).toBeVisible();
  const title = body.getByRole("listitem").filter({ hasText: "What the post asks." });
  await expect(title).toContainText("title");
  await expect(title.getByText("string", { exact: true })).toBeVisible();
  await expect(title.getByText("3–200 characters", { exact: true })).toBeVisible();
  await expect(title.getByText("required", { exact: true })).toBeVisible();
  await expect(body.getByRole("listitem").filter({ hasText: "Default:" })).toContainText('One of"open""planned"');
  // Each response is a row that opens to its fields; a field with fields of its own opens too.
  const responses = page.getByRole("region", { name: "Responses" });
  await expect(responses.getByText("The body isn't valid")).toBeVisible();
  await expect(responses.getByText("author", { exact: true })).toBeHidden();
  await responses.getByText("The new post").click();
  await expect(responses.getByText("author", { exact: true })).toBeVisible();
  await responses.locator("summary").filter({ hasText: "2 properties" }).click();
  await expect(responses.getByText("Their display name.")).toBeVisible();
  await expect(responses.locator("summary").filter({ hasText: "2 properties" })).toHaveText(/^Hide\s+2 properties/, { useInnerText: true });
  // A field inside it is still closed, and says so.
  const inner = responses.locator("summary").filter({ hasText: "1 property" });
  await expect(inner).toHaveText(/^Show\s+1 property/, { useInnerText: true });
  await expect(responses.getByText("The team's name.")).toBeHidden();
  await inner.click();
  await expect(inner).toHaveText(/^Hide\s+1 property/, { useInnerText: true });
  await expect(responses.getByText("The team's name.")).toBeVisible();

  // Beside it: the request as cURL, then Python; Copy copies the one shown.
  const request = reader.getByRole("region", { name: "Request example" });
  await expect(request.getByRole("radio", { name: "cURL", exact: true })).toBeChecked();
  await expect(request.getByText("curl 'https://api.acme.example/v1/posts'")).toBeVisible();
  await expect(request.getByText("Authorization: Bearer YOUR_API_KEY")).toBeVisible();
  expect((await request.boundingBox())!.x).toBeGreaterThan((await page.boundingBox())!.x + (await page.boundingBox())!.width);
  // From the top, for the picture.
  await reader.evaluate(() => window.scrollTo(0, 0));
  await checkpoint(reader, "operation-desktop", { fullPage: false });
  await request.getByText("Python", { exact: true }).click();
  await expect(request.getByRole("radio", { name: "Python", exact: true })).toBeChecked();
  await expect(request.getByText("response = requests.post(")).toBeVisible();
  await expect(request.getByText("curl 'https://api.acme.example/v1/posts'")).toBeHidden();
  await reader.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await request.getByRole("button", { name: "Copy code" }).click();
  await expect.poll(() => reader.evaluate(() => navigator.clipboard.readText())).toContain("requests.post(");
  // And each response's example, by status.
  const response = reader.getByRole("region", { name: "Response example" });
  await expect(response.getByText('"number": 128')).toBeVisible();
  await response.getByText("400", { exact: true }).click();
  await expect(response.getByText('"error": "Title is required"')).toBeVisible();
  await expect(response.getByText('"number": 128')).toBeHidden();
  await checkpoint(reader, "operation-python-and-400", { fullPage: false });
  // The docs span the window: the tree at its left padding, and the page (text and examples) at most 61rem, 79rem from
  // 1536px, centred in the room right of the tree.
  const placed = async (width: number) => {
    await reader.setViewportSize({ width, height: 900 });
    const [tree, column, layout] = await Promise.all(
      [reader.locator("[data-docs-layout] > aside").first(), reader.locator("[data-docs-layout] > div").first(), reader.locator("[data-docs-layout]")].map(
        async (element) => (await element.boundingBox())!,
      ),
    );
    expect((await reader.getByRole("navigation", { name: "Docs", exact: true }).boundingBox())!.x).toBe(24);
    const room = [tree.x + tree.width + 24, layout.x + layout.width];
    expect(Math.abs(column.x - room[0]! - (room[1]! - column.x - column.width))).toBeLessThanOrEqual(1);
    return column.width;
  };
  expect(await placed(1440)).toBe(61 * 16);
  expect(await placed(1728)).toBe(79 * 16);
  await reader.setViewportSize({ width: 1440, height: 900 });
  // On a big screen both columns get the extra room: the examples wider than their 26rem, the page wider than at 1440px.
  const narrow = (await page.boundingBox())!.width;
  await reader.setViewportSize({ width: 1728, height: 900 });
  expect((await request.boundingBox())!.width).toBeGreaterThan(30 * 16);
  expect((await page.boundingBox())!.width).toBeGreaterThan(narrow + 100);
  await reader.setViewportSize({ width: 1440, height: 900 });

  // A deprecated operation says so, and its path's parameter is marked.
  await tree.getByRole("link", { name: "DELETE Delete a post (deprecated)", exact: true }).click();
  const deleting = reader.getByRole("article", { name: "Delete a post" });
  await expect(deleting.getByText("Deprecated", { exact: true })).toBeVisible();
  await expect(deleting.getByText("{number}", { exact: true })).toBeVisible();
  const number = deleting.getByRole("region", { name: "Path parameters" }).getByRole("listitem");
  await expect(number.getByText("integer", { exact: true })).toBeVisible();
  await expect(number.getByText("at least 1", { exact: true })).toBeVisible();

  // On a phone the examples come after the page, and the tree is in the menu.
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.goto("/docs/reference/create-a-post");
  await expect(page).toBeVisible();
  await expect(tree).toBeHidden();
  const [content, example] = [(await page.boundingBox())!, (await request.boundingBox())!];
  expect(example.y).toBeGreaterThanOrEqual(content.y + content.height);
  expect(await reader.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(reader, "operation-phone");

  // A hidden operation, and one the reference doesn't have, are not found.
  for (const missing of ["purge-everything", "no-such-operation"]) {
    expect((await reader.goto(`/docs/reference/${missing}`))!.status()).toBe(404);
  }
});

test("a tab holding only an API reference is in the tabs' row and shows it, and an article's tree lists its tab's references", async ({ browser }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  // Guides: an article and a reference; API: a reference alone.
  const { slug: guides } = await api("/tabs", { name: "Guides" });
  const { slug: collection } = await api("/collections", { name: "Getting started", tab: guides });
  const { slug: article } = await api("/articles", { title: "Welcome", body: "About welcome.", collection });
  await api(`/articles/${article}/publish`, {});
  await api("/api-references", { name: "Webhooks", spec: SPEC, tab: guides });
  const { slug: apiTab } = await api("/tabs", { name: "API" });
  await api("/api-references", { name: "Reference", spec: SPEC, tab: apiTab });

  const reader = await newPerson(browser, portalUrl(slug));
  await reader.setViewportSize({ width: 1440, height: 900 });
  await reader.goto(`/docs/${article}`);
  const tree = reader.getByRole("navigation", { name: "Docs", exact: true });
  await expect(tree.getByRole("link", { name: "Welcome" })).toHaveAttribute("aria-current", "page");
  await expect(tree.getByRole("link", { name: "Webhooks" })).toHaveAttribute("href", /\/docs\/webhooks$/);
  await expect(tree.getByRole("link", { name: "Reference" })).toHaveCount(0);
  // The tab with nothing but the reference is in the row, and its address is the reference's page.
  await reader.getByRole("navigation", { name: "Docs tabs" }).getByRole("link", { name: "API", exact: true }).click();
  await expect(reader).toHaveURL(new RegExp(`/docs/${apiTab}$`));
  await expect(reader.getByRole("navigation", { name: "Docs tabs" }).getByRole("link", { name: "API", exact: true })).toHaveAttribute("aria-current", "page");
  const overview = reader.getByRole("article", { name: "Reference" });
  await expect(overview.getByRole("region", { name: "Where requests go" })).toBeVisible();
  await checkpoint(reader, "tab-of-a-reference-desktop", { fullPage: false });
  // On a phone the cards stack and nothing scrolls sideways.
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.reload();
  await expect(overview).toBeVisible();
  expect(await reader.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await checkpoint(reader, "reference-phone");
  await overview.getByRole("link", { name: "POST Create a post" }).click();
  await expect(reader.getByRole("heading", { name: "Create a post", level: 1 })).toBeVisible();
});
