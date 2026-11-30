import { prisma } from "@tuti/db";
import { beforeEach, expect, test } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";

import { apiReferencePage } from "./api-reference-queries";
import { createApiReference } from "./operations/api-references";
import { updateLanguages } from "./operations/languages";

/** The API reference pages in the address's language (docs/plan.md, Languages, L18): the spec's words as translated. */

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;
beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  request.headers = {};
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await call(updateLanguages, as, { languages: [{ code: "de", live: true }, { code: "fr", live: true }] });
  const spec = JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Acme API", version: "1", description: "Manage posts." },
    paths: { "/posts": { get: { tags: ["Posts"], summary: "List posts", description: "Newest first.", responses: { 200: { description: "OK" } } } } },
  });
  await call(createApiReference, as, { name: "API", spec });
  // As the translate job leaves them: German's, one block not yet translated.
  await prisma.apiReference.updateMany({
    where: { projectId: project.id },
    data: { translations: { de: { words: { "Manage posts.": "Beiträge verwalten.", "List posts": "Beiträge auflisten", Posts: "Beiträge" }, source: null } } },
  });
});

/** A page's request at `language`'s address, as proxy.ts sends it on (null: the default language's). */
const at = (language: string | null) =>
  (request.headers = language ? { "x-tuti-language": language, "x-tuti-language-prefix": `/${language}`, "x-tuti-language-default": "en" } : { "x-tuti-language": "en", "x-tuti-language-default": "en" });

const page = async () => {
  const found = await apiReferencePage(project.slug, "api");
  if (found?.kind !== "reference") throw new Error("No reference page");
  const operation = found.operations[0]!;
  return { lang: found.wordsLanguage, description: found.doc.description, group: found.groups[0]!.name, title: operation.title, slug: operation.slug, says: operation.description };
};

test("at a language's address the spec's words are its translation, a block not yet translated as written; its address and names never change", async () => {
  at("de");
  expect(await page()).toEqual({ lang: "de", description: "Beiträge verwalten.", group: "Beiträge", title: "Beiträge auflisten", slug: "list-posts", says: "Newest first." });
});

test("at the default language's address, or one with no translation yet, the spec's words are as written", async () => {
  const written = { lang: "en", description: "Manage posts.", group: "Posts", title: "List posts", slug: "list-posts", says: "Newest first." };
  at(null);
  expect(await page()).toEqual(written);
  at("fr");
  expect(await page()).toEqual(written);
});
