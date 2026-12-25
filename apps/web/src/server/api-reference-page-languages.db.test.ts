import { prisma } from "@tuti/db";
import { beforeEach, expect, test } from "vitest";

import { langOf } from "@/lib/api-reference";
import { call } from "@/test/call";
import { createProject, signUp, type TestUser } from "@/test/helpers";
import { request } from "@/test/next-headers";
import { rendered } from "@/test/rendered";
import { operationFile } from "@/server/portal-files/operation-md";
import DocsOperationPage from "@/app/portal/[project]/(site)/help/[slug]/[operation]/page";
import DocsSlugPage from "@/app/portal/[project]/(site)/help/[slug]/page";

import { apiReferencePage } from "./api-reference-queries";
import { createApiReference, updateApiReference } from "./operations/api-references";
import { createTab } from "./operations/docs";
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
  const found = await apiReferencePage(project.slug, "api", "list-posts");
  if (found?.kind !== "reference") throw new Error("No reference page");
  const operation = found.operations[0]!;
  const text = (value: string) => [value, langOf(found.words, value)];
  return { description: text(found.doc.description), group: text(found.groups[0]!.name), title: text(operation.title), slug: operation.slug, says: text(operation.description) };
};

test("at a language's address the spec's words are its translation, a block not yet translated as written; its address and names never change", async () => {
  at("de");
  // Each with its language: one not yet translated is the team's.
  expect(await page()).toEqual({
    description: ["Beiträge verwalten.", "de"],
    group: ["Beiträge", "de"],
    title: ["Beiträge auflisten", "de"],
    slug: "list-posts",
    says: ["Newest first.", "en"],
  });
});

test("a reference's own page has its operations' titles translated, and nothing they say", async () => {
  await prisma.apiReference.updateMany({
    where: { projectId: project.id },
    data: { translations: { de: { words: { "List posts": "Beiträge auflisten", "Newest first.": "Neueste zuerst." }, source: null } } },
  });
  at("de");
  const found = await apiReferencePage(project.slug, "api");
  expect(found).toMatchObject({ kind: "reference", operations: [{ title: "Beiträge auflisten", description: "" }], words: { translated: ["Beiträge auflisten"] } });
});

test("a locked page's words carry the titles' languages, nothing the operations say", async () => {
  await prisma.apiReference.updateMany({
    where: { projectId: project.id },
    data: { translations: { de: { words: { "List posts": "Beiträge auflisten", "Newest first.": "Neueste zuerst." }, source: null } } },
  });
  // Its tab for signed-in readers, showing what's in it with a lock.
  await call(createTab, { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id }, { name: "API" });
  await prisma.docsTab.updateMany({ where: { projectId: project.id }, data: { access: "SIGNED_IN", noAccess: "LOCK" } });
  at("de");
  const found = await apiReferencePage(project.slug, "api");
  expect(found).toMatchObject({ kind: "locked", words: { translated: ["Beiträge auflisten"], language: "de" } });
});

test("a hidden operation's words aren't on a page, translated or not; words being made again show until replaced", async () => {
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const spec = JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Acme API", version: "1" },
    paths: {
      "/posts": { get: { tags: ["Posts"], summary: "List posts", responses: { 200: { description: "OK" } } } },
      "/purge": { delete: { tags: ["Admin"], summary: "Purge", description: "Wipes every post.", responses: { 200: { description: "OK" } } } },
    },
  });
  await call(createApiReference, as, { name: "Internal", spec });
  await call(updateApiReference, as, { slug: "internal", hideGroups: ["Admin"] });
  await prisma.apiReference.updateMany({
    where: { projectId: project.id, slug: "internal" },
    data: { translations: { de: { words: { "Wipes every post.": "Löscht jeden Beitrag.", Purge: "Leeren" }, old: { "List posts": "Beiträge auflisten" }, source: null } } },
  });
  at("de");
  const found = await apiReferencePage(project.slug, "internal");
  if (found?.kind !== "reference") throw new Error("No reference page");
  expect(found.words.translated).toEqual(["Beiträge auflisten"]);
  expect(JSON.stringify(found)).not.toContain("Löscht");
  expect(found.operations.map((operation) => operation.title)).toEqual(["Beiträge auflisten"]);
});

test("at the default language's address, or one with no translation yet, the spec's words are as written", async () => {
  const written = { description: ["Manage posts.", "en"], group: ["Posts", "en"], title: ["List posts", "en"], slug: "list-posts", says: ["Newest first.", "en"] };
  at(null);
  expect(await page()).toEqual(written);
  at("fr");
  expect(await page()).toEqual(written);
});

/** Each element of a rendered page with a `lang`: its language and its words (a rich text's from its document). */
function langs(node: unknown, out: [string, string][] = []): [string, string][] {
  if (Array.isArray(node)) {
    for (const child of node) langs(child, out);
  } else if (node && typeof node === "object" && "props" in node) {
    const props = (node as { props: Record<string, unknown> }).props;
    if (typeof props.lang === "string") out.push([props.lang, words(props.doc ?? props.children)]);
    langs(props.children, out);
  }
  return out;
}
const words = (value: unknown): string =>
  typeof value === "string" ? value : Array.isArray(value) ? value.map(words).join("") : value && typeof value === "object" ? Object.entries(value).map(([key, inner]) => (key === "text" || key === "children" || key === "content" || key === "props" ? words(inner) : "")).join("") : "";

test("an operation's page marks each of the spec's texts with its language: the address's where translated, else the team's", async () => {
  // Another of the team's references, listed in the tree by its name.
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await call(createApiReference, as, { name: "Webhooks", spec: JSON.stringify({ openapi: "3.1.0", info: { title: "Hooks", version: "1" }, paths: { "/hooks": { get: { summary: "List hooks", responses: { 200: { description: "OK" } } } } } }) });
  at("de");
  const page = langs(await rendered(await DocsOperationPage({ params: Promise.resolve({ project: project.slug, slug: "api", operation: "list-posts" }) } as never)));
  const of = (text: string) => [...new Set(page.filter(([, said]) => said === text).map(([lang]) => lang))];
  // Its title (the heading and the tree's entry) and its group, translated; its description and response, not yet.
  expect(of("Beiträge auflisten")).toEqual(["de"]);
  expect(of("Beiträge")).toEqual(["de"]);
  expect(of("Newest first.")).toEqual(["en"]);
  expect(of("OK")).toEqual(["en"]);
  // The team's name for a reference: theirs.
  expect(of("Webhooks")).toEqual(["en"]);
});

test("an operation's page and its .md have all it says in the address's language once translated, the tree the other operations' titles", async () => {
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const spec = JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Acme API", version: "1" },
    paths: {
      "/posts": {
        get: {
          tags: ["Posts"],
          summary: "List posts",
          description: "Newest first.",
          parameters: [{ name: "limit", in: "query", description: "How many to list.", schema: { type: "integer" } }],
          responses: { 200: { description: "OK" }, 404: { description: "No such board." } },
        },
        post: { tags: ["Posts"], summary: "Create a post", description: "Adds one.", responses: { 201: { description: "Created" } } },
      },
    },
  });
  await call(createApiReference, as, { name: "Words", spec });
  await prisma.apiReference.updateMany({
    where: { projectId: project.id, slug: "words" },
    data: { translations: { de: { words: { "Newest first.": "Neueste zuerst.", "How many to list.": "Wie viele aufgelistet werden.", OK: "In Ordnung", "Create a post": "Beitrag erstellen", "Adds one.": "Fügt einen hinzu." }, source: null } } },
  });
  at("de");
  const page = langs(await rendered(await DocsOperationPage({ params: Promise.resolve({ project: project.slug, slug: "words", operation: "list-posts" }) } as never)));
  const of = (text: string) => [...new Set(page.filter(([, said]) => said.includes(text)).map(([lang]) => lang))];
  expect(of("Neueste zuerst.")).toEqual(["de"]);
  expect(of("Wie viele aufgelistet werden.")).toEqual(["de"]);
  expect(of("In Ordnung")).toEqual(["de"]);
  // A response not translated yet: the team's.
  expect(of("No such board.")).toEqual(["en"]);
  // The other operation, in the tree: its title, nothing it says.
  expect(of("Beitrag erstellen")).toEqual(["de"]);
  expect(of("Fügt einen hinzu.")).toEqual([]);
  const markdown = (await operationFile(project.slug, "words", "list-posts"))!.body;
  for (const text of ["Neueste zuerst.", "Wie viele aufgelistet werden.", "In Ordnung", "No such board."]) expect(markdown).toContain(text);
});

test("a group's card shows its description's first line, with that line's language: translated while the rest isn't yet", async () => {
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const spec = JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Acme API", version: "1" },
    tags: [{ name: "Ideas", description: "Ideas people share.\n\nSee the guide." }],
    paths: { "/ideas": { get: { tags: ["Ideas"], summary: "List ideas", responses: { 200: { description: "OK" } } } } },
  });
  await call(createApiReference, as, { name: "Cards", spec });
  await prisma.apiReference.updateMany({
    where: { projectId: project.id, slug: "cards" },
    data: { translations: { de: { words: { "Ideas people share.": "Ideen, die Leute teilen." }, source: null } } },
  });
  at("de");
  const page = langs(await rendered(await DocsSlugPage({ params: Promise.resolve({ project: project.slug, slug: "cards" }) } as never)));
  const card = page.filter(([, said]) => said === "Ideen, die Leute teilen.");
  expect(card.length).toBeGreaterThan(0);
  expect([...new Set(card.map(([lang]) => lang))]).toEqual(["de"]);
});

/** The Markdown address an operation's page links to (Copy page's menu, and the prompt it gives AI tools). */
function markdownUrls(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const child of node) markdownUrls(child, out);
  } else if (node && typeof node === "object" && "props" in node) {
    const props = (node as { props: Record<string, unknown> }).props;
    if (typeof props.markdownUrl === "string") out.push(props.markdownUrl);
    markdownUrls(props.children, out);
  }
  return out;
}

test("an operation's page at a language's address links to its Markdown there, in the words it shows", async () => {
  const page = async () => markdownUrls(await rendered(await DocsOperationPage({ params: Promise.resolve({ project: project.slug, slug: "api", operation: "list-posts" }) } as never)));
  at("de");
  const german = await page();
  expect(german.length).toBeGreaterThan(0);
  for (const url of german) expect(url).toMatch(/\/de\/help\/api\/list-posts\.md$/);
  at(null);
  const english = await page();
  expect(english.length).toBeGreaterThan(0);
  for (const url of english) {
    expect(url).toMatch(/\/help\/api\/list-posts\.md$/);
    expect(url).not.toContain("/de/");
  }
});

test("an operation's .md at a live language's address has the words there, its canonical that language's page", async () => {
  at("de");
  const german = await operationFile(project.slug, "api", "list-posts");
  expect(german!.body).toContain("Beiträge auflisten");
  expect(german!.headers.link).toMatch(/\/de\/help\/api\/list-posts>; rel="canonical"$/);
  at(null);
  const english = await operationFile(project.slug, "api", "list-posts");
  expect(english!.body).toContain("List posts");
  expect(english!.body).not.toContain("Beiträge");
  expect(english!.headers.link).not.toContain("/de/");
});

test("an operation's .md at a language that isn't live yet (the team's preview) is canonical to the default language's page", async () => {
  const as = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  await call(updateLanguages, as, { languages: [{ code: "de", live: false }, { code: "fr", live: true }] });
  at("de");
  const preview = await operationFile(project.slug, "api", "list-posts");
  // Its words there, as its page shows the team; its canonical, the default's.
  expect(preview!.body).toContain("Beiträge auflisten");
  expect(preview!.headers.link).toMatch(/[^/]\/help\/api\/list-posts>; rel="canonical"$/);
  expect(preview!.headers.link).not.toContain("/de/");
});
