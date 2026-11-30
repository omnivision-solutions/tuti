import { describe, expect, it } from "vitest";

import { readSpec, settle } from "./settle";
import type { ApiDoc } from "./types";
import { apiDocIn, apiWords, wordBlocks } from "./words";

const spec = `openapi: 3.1.0
info:
  title: Acme
  version: '1'
  description: |
    Manage your posts.

    \`\`\`js
    const posts = await acme.list();

    console.log(posts);
    \`\`\`

        curl https://api.example.com
servers:
  - url: https://api.example.com
    description: Production
tags:
  - name: Posts
    description: Ideas people share.
  - name: Admin
paths:
  /posts:
    get:
      tags: [Posts]
      summary: List posts
      description: Newest first. Use \`limit\` for fewer.
      parameters:
        - name: limit
          in: query
          description: How many to list.
          schema: { type: integer, example: 10 }
      responses:
        '200':
          description: The posts.
          content:
            application/json:
              schema: { type: array, items: { $ref: '#/components/schemas/Post' } }
              example: [{ title: Hello }]
    delete:
      tags: [Admin]
      responses:
        '204': { description: Gone. }
components:
  schemas:
    Post:
      type: object
      description: An idea.
      properties:
        title: { type: string, description: What it's called. }
`;

function read(): { doc: ApiDoc; state: ReturnType<typeof settle>["state"] } {
  const result = readSpec(spec);
  if ("error" in result) throw new Error(result.error);
  return settle(null, result.doc);
}

describe("wordBlocks", () => {
  it("splits Markdown into paragraphs, leaving code blocks (fenced, also with blank lines in them, and indented) out", () => {
    const text = "One.\nStill one.\n\n```js\na();\n\nb();\n```\n\n    indented();\n\nTwo.";
    const blocks = wordBlocks(text);
    expect(blocks.map((block) => block.text).join("")).toBe(text);
    expect(blocks.filter((block) => block.words).map((block) => block.text)).toEqual(["One.\nStill one.", "Two."]);
  });

  it("reads a paragraph or list indented under a list item as the item's words, not code", () => {
    const text = "Steps:\n\n1. Create a key.\n\n    Keep it secret.\n\n    - Never share it.\n\nDone.\n\n    code();";
    const blocks = wordBlocks(text);
    expect(blocks.map((block) => block.text).join("")).toBe(text);
    expect(blocks.filter((block) => block.words).map((block) => block.text)).toEqual(["Steps:", "1. Create a key.", "Keep it secret.", "- Never share it.", "Done."]);
  });

  it("reads a code block indented under a list item as code, and an item's paragraph after a line of text as its own", () => {
    const code = "1. Install the SDK:\n\n       npm install acme # installs it\n\n2. Call it.";
    expect(wordBlocks(code).filter((block) => block.words).map((block) => block.text)).toEqual(["1. Install the SDK:", "2. Call it."]);
    const item = "Steps:\n- Create a key.\n\n    Keep it secret.";
    expect(wordBlocks(item).filter((block) => block.words).map((block) => block.text)).toEqual(["Steps:\n- Create a key.", "Keep it secret."]);
  });

  it("reads long runs of spaces and blank lines whole (a spec is anyone's input: a backtracking pattern would take hours here)", () => {
    const text = `a${" ".repeat(100_000)}b${"\n \n".repeat(50_000)}${" ".repeat(100_000)}`;
    expect(wordBlocks(text).map((block) => block.text).join("")).toBe(text);
  });

  it("finds code under a list item whose paragraph runs over two lines", () => {
    const text = "1. Install the SDK\n   with npm:\n\n           npm install acme\n\n2. Call it.";
    const blocks = wordBlocks(text);
    expect(blocks.map((block) => block.text).join("")).toBe(text);
    expect(blocks.filter((block) => block.words).map((block) => block.text)).toEqual(["1. Install the SDK\n   with npm:", "2. Call it."]);
  });

  it("places every block after a multi-line one on its own line: two fenced blocks with a paragraph between", () => {
    const text = "Intro.\n\n```\na();\nb();\nc();\n```\n\nBetween.\n\n```\nd();\n```\n\nEnd.";
    const blocks = wordBlocks(text);
    expect(blocks.map((block) => block.text).join("")).toBe(text);
    expect(blocks.filter((block) => block.words).map((block) => block.text)).toEqual(["Intro.", "Between.", "End."]);
  });

  it("finds a code block after a paragraph whose continuation line reads the same: the code stays code", () => {
    const text = "Paragraph\n    secret\n\n    secret\n";
    const blocks = wordBlocks(text);
    expect(blocks.map((block) => block.text).join("")).toBe(text);
    expect(blocks.filter((block) => block.words).map((block) => block.text)).toEqual(["Paragraph\n    secret"]);
  });

  it("reads a fence marker inside an indented code block as code, not a fence: what follows is words", () => {
    const text = "Intro.\n\n    ```\n    x();\n\nAfter.";
    expect(wordBlocks(text).filter((block) => block.words).map((block) => block.text)).toEqual(["Intro.", "After."]);
  });

  it("closes a fence only on a marker alone: a ```js inside a fenced example stays code", () => {
    const text = "```md\nText\n```js\nmore();\n```\n\nDone.";
    const blocks = wordBlocks(text);
    expect(blocks.map((block) => block.text).join("")).toBe(text);
    expect(blocks.filter((block) => block.words).map((block) => block.text)).toEqual(["Done."]);
  });

  it("keeps the line breaks as written", () => {
    const text = "One.\r\nStill one.\r\n\r\n```\r\ncode\r\n```\r\nTwo.";
    const blocks = wordBlocks(text);
    expect(blocks.map((block) => block.text).join("")).toBe(text);
    expect(blocks.filter((block) => block.words).map((block) => block.text)).toEqual(["One.\r\nStill one.", "Two."]);
  });

  it("keeps an unclosed fence's rest as code", () => {
    expect(wordBlocks("Text.\n\n```\ncode").filter((block) => block.words).map((block) => block.text)).toEqual(["Text."]);
  });
});

describe("apiWords and apiDocIn", () => {
  it("takes the spec's words, never its paths, names, code or examples, and puts their translations back", () => {
    const { doc, state } = read();
    expect(apiWords(doc, state).sort()).toEqual(
      ["Manage your posts.", "Production", "Posts", "Ideas people share.", "Admin", "List posts", "Newest first. Use `limit` for fewer.", "How many to list.", "The posts.", "Gone.", "An idea.", "What it's called."].sort(),
    );
    const { doc: german, whole } = apiDocIn(doc, { "Manage your posts.": "Verwalte deine Beiträge.", "List posts": "Beiträge auflisten", "What it's called.": "Wie er heißt.", Posts: "Beiträge" });
    // Translated whole: those texts alone are in the other language (the description's code block isn't a block of words).
    expect([...whole].sort()).toEqual(["Beiträge", "Beiträge auflisten", german.description, "Verwalte deine Beiträge.", "Wie er heißt."].sort());
    expect(german.description).toBe(doc.description.replace("Manage your posts.", "Verwalte deine Beiträge."));
    expect(german.description).toContain("const posts = await acme.list();");
    const list = german.operations.find((operation) => operation.key === "GET /posts")!;
    expect([list.title, list.path, list.params[0]!.name, list.params[0]!.example, list.responses[0]!.example]).toEqual(["Beiträge auflisten", "/posts", "limit", 10, [{ title: "Hello" }]]);
    expect(german.groups.find((group) => group.key === "Posts")!.name).toBe("Beiträge");
    expect(german.types[0]!.schema.properties![0]).toMatchObject({ name: "title", description: "Wie er heißt." });
    // One without a summary is titled by its method and path: a name.
    expect(german.operations.find((operation) => operation.key === "DELETE /posts")!.title).toBe("DELETE /posts");
  });

  it("reads a translation only from its own keys: a summary that reads toString stays as written", () => {
    const result = readSpec('{"openapi":"3.1.0","info":{"title":"A","version":"1"},"paths":{"/a":{"get":{"summary":"toString","responses":{"200":{"description":"OK"}}}}}}');
    if ("error" in result) throw new Error(result.error);
    const { doc: german, whole } = apiDocIn(result.doc, JSON.parse('{"OK":"In Ordnung"}'));
    expect(german.operations[0]!.title).toBe("toString");
    expect([...whole]).toEqual(["In Ordnung"]);
  });

  it("leaves what's off the help center out, a signing scheme only hidden operations use too", () => {
    const { doc, state } = read();
    const words = apiWords(doc, { ...state, hiddenGroups: ["Admin"] });
    expect(words).not.toContain("Gone.");
    expect(words).not.toContain("Admin");
    const signed: ApiDoc = {
      ...doc,
      auth: [{ key: "admin", kind: "bearer", name: "Authorization", description: "An admin's key." }],
      operations: doc.operations.map((operation) => (operation.key === "DELETE /posts" ? { ...operation, auth: [["admin"]] } : operation)),
    };
    expect(apiWords(signed, state)).toContain("An admin's key.");
    expect(apiWords(signed, { ...state, hiddenGroups: ["Admin"] })).not.toContain("An admin's key.");
  });

  it("takes no GraphQL names: its fields' titles and its groups are the page's own words", () => {
    const result = readSpec('type Query {\n  "Every post."\n  posts: [String]\n}\n');
    if ("error" in result) throw new Error(result.error);
    const { doc, state } = settle(null, result.doc);
    expect(apiWords(doc, state)).toEqual(["Every post."]);
  });
});
