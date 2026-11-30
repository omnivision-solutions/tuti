import { randomUUID } from "node:crypto";

import { expect, test } from "./fixtures";

import { checkpoints } from "./checkpoint";
import { query } from "./db";
import { APP_URL, portalUrl } from "./env";
import { apiFor, createProject, newPerson, signUp } from "./helpers";

/**
 * An API reference in the reader's language (docs/plan.md, Languages, L18): at a language's address its words are as
 * translated (here as the translate job leaves them, written before the language is added, so nothing asks the model), each
 * with that language's `lang`; its path, parameters' names and code never change, and the default language's address has
 * the spec as written.
 */
test("a reader reads an API reference's operation in German at its German address, its path and names as they are", async ({ browser }, testInfo) => {
  const checkpoint = checkpoints(testInfo);
  const slug = `e2e-${randomUUID().slice(0, 8)}`;
  const team = await signUp(browser, APP_URL, "Tess Team");
  await createProject(team, "Acme", slug);
  const api = await apiFor(team, slug);
  const spec = {
    openapi: "3.1.0",
    info: { title: "Acme API", version: "1", description: "Manage the posts people share." },
    tags: [{ name: "Posts", description: "Ideas people share." }],
    paths: {
      "/posts": {
        get: {
          tags: ["Posts"],
          summary: "List posts",
          description: "Newest first.",
          parameters: [{ name: "limit", in: "query", description: "How many to list.", schema: { type: "integer" } }],
          responses: { 200: { description: "The posts." } },
        },
      },
    },
  };
  await api("/api-references", { name: "API reference", spec: JSON.stringify(spec) });
  const words = {
    "Manage the posts people share.": "Verwalte die Beiträge, die Leute teilen.",
    Posts: "Beiträge",
    "Ideas people share.": "Ideen, die Leute teilen.",
    "List posts": "Beiträge auflisten",
    "Newest first.": "Neueste zuerst.",
    "How many to list.": "Wie viele aufgelistet werden.",
    "The posts.": "Die Beiträge.",
  };
  await query(`UPDATE api_reference SET translations = $1::jsonb WHERE slug = 'api-reference' AND "projectId" = (SELECT id FROM project WHERE slug = $2)`, [
    JSON.stringify({ de: { words, source: null } }),
    slug,
  ]);
  await api("/languages", { languages: [{ code: "de", live: true, newPages: "manual" }] }, "PATCH");

  const reader = await newPerson(browser, portalUrl(slug));
  await reader.setViewportSize({ width: 1280, height: 900 });
  await reader.goto("/de/docs/api-reference/list-posts");
  const title = reader.getByRole("heading", { name: "Beiträge auflisten", level: 1 });
  await expect(title).toBeVisible();
  await expect(title).toHaveAttribute("lang", "de");
  await expect(reader.getByText("Neueste zuerst.")).toBeVisible();
  await expect(reader.getByText("Wie viele aufgelistet werden.")).toBeVisible();
  // Its path and its parameter's name as the spec has them.
  await expect(reader.locator("main code", { hasText: /^limit$/ }).first()).toBeVisible();
  await expect(reader.getByRole("main").getByText("/posts", { exact: true }).first()).toBeVisible();
  await checkpoint(reader, "operation-in-german");

  // The reference's own page: its description and the group's card.
  await reader.goto("/de/docs/api-reference");
  await expect(reader.getByText("Verwalte die Beiträge, die Leute teilen.")).toBeVisible();
  await expect(reader.getByRole("heading", { name: "Beiträge", level: 3 })).toHaveAttribute("lang", "de");

  // On a phone too.
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.goto("/de/docs/api-reference/list-posts");
  await expect(reader.getByRole("heading", { name: "Beiträge auflisten", level: 1 })).toBeVisible();
  await checkpoint(reader, "operation-in-german-phone");

  // The default language's address: the spec as written.
  await reader.setViewportSize({ width: 1280, height: 900 });
  await reader.goto("/docs/api-reference/list-posts");
  await expect(reader.getByRole("heading", { name: "List posts", level: 1 })).toHaveAttribute("lang", "en");
  await expect(reader.getByText("Newest first.")).toBeVisible();
});
