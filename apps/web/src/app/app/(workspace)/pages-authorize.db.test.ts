import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { type Product, prisma } from "@tuti/db";
import { isValidElement } from "react";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { PRODUCT_SETTINGS } from "@/lib/settings-pages";
import { call } from "@/test/call";
import { actAs, addMember, createProject, signUp, type TestUser } from "@/test/helpers";
import { createApiReference } from "@/server/operations/api-references";
import { updateLanguages } from "@/server/operations/languages";

import FeedbackPage from "./[project]/feedback/page";
import AdminSettingsLayout from "./[project]/settings/(admin)/layout";

/**
 * Every page under /app checks who's asking itself, before it loads anything: a request can render a page without the
 * layouts above it, so a layout's check (signed in, on the team, an admin) never stands in for the page's own.
 */

type Page = (props: unknown) => unknown;

/** Owners' and admins' only: under their layouts, and Setup. */
const adminOnly = (file: string) => /^\[project\]\/(customize\/|settings\/\(admin\)\/|setup\/)/.test(file);

const pages = readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith("page.tsx"))
  .sort();
// Loaded with the test file: the first test to open a page would otherwise load it, and all it imports, in its own time.
await Promise.all(pages.map((file) => import(`./${file}`)));

let project: Awaited<ReturnType<typeof createProject>>;
let outsider: TestUser;
let member: TestUser;
let owner: TestUser;

/** One of each record the pages open, so a page that doesn't check would find it. */
let records: { post: { id: string; number: number }; article: { id: string; slug: string }; change: { id: string }; workflow: { id: string }; entry: number; conversation: number; collection: string; tab: string; reference: string; user: string; company: string };

beforeAll(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  outsider = await signUp("Outsider");
  await createProject(outsider);
  member = await addMember(project.id, "MEMBER");

  const projectId = project.id;
  const post = await prisma.post.create({ data: { projectId, boardId: project.boards[0]!.id, authorId: owner.id, number: 1, title: "Dark mode" } });
  const tab = await prisma.docsTab.create({ data: { projectId, slug: "guides", name: "Guides" } });
  const collection = await prisma.collection.create({ data: { projectId, tabId: tab.id, slug: "billing", name: "Billing" } });
  const article = await prisma.article.create({ data: { projectId, collectionId: collection.id, slug: "plans", title: "Plans", body: "" } });
  const change = await prisma.codeChange.create({
    data: {
      projectId,
      repoId: 1,
      repo: "acme/app",
      number: 1,
      url: "https://github.com/acme/app/pull/1",
      title: "Dark mode",
      author: "octo",
      mergedAt: new Date(),
      state: "READY",
      actions: {
        create: [
          { kind: "MOVES_FORWARD", postId: post.id, probability: 0.9 },
          { kind: "ARTICLE_EDIT", articleId: article.id, probability: 0.9 },
        ],
      },
    },
  });
  await prisma.changelogEntry.create({ data: { projectId, number: 1, title: "Dark mode", body: "" } });
  await prisma.conversation.create({ data: { projectId, number: 1, subject: "Help", status: "OPEN", origin: "API", lastMessageAt: new Date() } });
  const customer = await signUp("Customer");
  await prisma.ssoIdentity.create({ data: { projectId, externalId: "user-1", userId: customer.id, email: customer.email } });
  await prisma.company.create({ data: { projectId, name: "Acme" } });
  const reference = await call(
    createApiReference,
    { actor: { kind: "user", userId: owner.id }, projectId },
    { name: "API", spec: JSON.stringify({ openapi: "3.1.0", info: { title: "API", version: "1" }, paths: { "/posts": { get: { summary: "List posts", responses: { 200: { description: "OK" } } } } } }) },
  );
  const workflow = await prisma.workflow.create({ data: { projectId, name: "Enterprise first", trigger: "conversation_started", position: 0, actions: [{ kind: "mark_priority" }] } });
  // Another language, for its page in Settings → Languages.
  await call(updateLanguages, { actor: { kind: "user", userId: owner.id }, projectId }, { languages: [{ code: "de", newPages: "manual" }] });
  records = { post, article, change, workflow, entry: 1, conversation: 1, collection: collection.slug, tab: tab.slug, reference: reference.slug, user: "user-1", company: "Acme" };
});

// AI and Autopilot on, so their pages get as far as their checks. Nothing here gets past one to call it.
beforeEach(() => vi.stubEnv("OPENAI_API_KEY", "sk-or-placeholder"));

/** The params for the page in `file`: the project's, and its records', so a page that doesn't check would find them. */
function props(file: string) {
  const { post, article, change, workflow } = records;
  const id = file.includes("/feedback/[id]/") ? post.id : file.includes("/articles/[id]/") ? article.id : file.includes("/workflows/[id]/") ? workflow.id : change.id;
  const number = file.includes("/changelog/") ? records.entry : file.includes("/inbox/") ? records.conversation : post.number;
  return {
    params: Promise.resolve({ project: project.slug, id, number: String(number), slug: article.slug, collection: records.collection, tab: records.tab, reference: records.reference, user: records.user, company: records.company, language: "de" }),
    searchParams: Promise.resolve({}),
  };
}

/** The page, and a server component it hands everything to (it may check there), as far as the first thing it shows. */
async function render(file: string, page: Page): Promise<unknown> {
  let node = await page(props(file));
  while (isValidElement(node) && typeof node.type === "function" && node.type.constructor.name === "AsyncFunction") {
    node = await (node.type as Page)(node.props);
  }
  return node;
}

/** What the page did: "refused" for not found or a redirect, "shown" if it showed anything; it failing otherwise fails the test. */
async function outcome(file: string) {
  const { default: page } = (await import(`./${file}`)) as { default: Page };
  const thrown = await render(file, page).then(
    () => "shown" as const,
    (error: unknown) => error,
  );
  if (thrown === "shown") {
    return thrown;
  }
  const digest = (thrown as { digest?: unknown }).digest;
  if (typeof digest === "string" && /^NEXT_(HTTP_ERROR_FALLBACK;404|REDIRECT;)/.test(digest)) {
    return digest.startsWith("NEXT_REDIRECT;") ? `redirect ${digest.split(";")[2]}` : "refused";
  }
  throw thrown;
}

/** Refused: not found, or sent elsewhere (a page that only redirects; where it sends you checks for itself). */
const refused = (result: string) => result === "refused" || result.startsWith("redirect ");

describe("signed out", () => {
  test.each(pages)("%s", async (file) => {
    actAs(null);
    expect(refused(await outcome(file))).toBe(true);
  });
});

describe("signed in, on another team", () => {
  test.each(pages.filter((file) => file.startsWith("[project]/")))("%s", async (file) => {
    actAs(outsider);
    expect(refused(await outcome(file))).toBe(true);
  });
});

describe("a member, on an admins' page", () => {
  test.each(pages.filter(adminOnly))("%s", async (file) => {
    actAs(member);
    expect(refused(await outcome(file))).toBe(true);
  });
});

// Without this, a page given a record that isn't there would be "not found" for anyone, checked or not.
describe("the records are real: the owner sees each page that opens one", () => {
  test.each(pages.filter((file) => /\[(?!project\])/.test(file)))("%s", async (file) => {
    actAs(owner);
    const shown = await outcome(file);
    // Those that only redirect send the owner on to the record's own page.
    expect([
      "shown",
      `redirect /app/${project.slug}/code-changes/activity/${records.change.id}`,
      `redirect /app/${project.slug}/help-center/${records.article.slug}?history`,
      // Autopilot's old addresses (no record: the path is the new one's).
      `redirect /app/${project.slug}/code-changes`,
    ]).toContain(shown);
  });
});

test("Feedback shows the team's posts to the team, is not found for anyone else, and sends someone signed out to sign in", async () => {
  actAs(member);
  await expect(FeedbackPage(props("[project]/feedback/page.tsx") as never)).resolves.toBeTruthy();
  actAs(outsider);
  await expect(FeedbackPage(props("[project]/feedback/page.tsx") as never)).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  // As every page reading through serverCaller(): the sign-in page.
  actAs(null);
  await expect(FeedbackPage(props("[project]/feedback/page.tsx") as never)).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/app\/auth\/sign-in;/) });
});

test("Settings' layout (settings.access) shows its page to owners and admins, and is not found for anyone else", async () => {
  const layout = () => AdminSettingsLayout({ children: "page", params: Promise.resolve({ project: project.slug }) } as never);
  for (const who of [owner, await addMember(project.id, "ADMIN")]) {
    actAs(who);
    await expect(layout()).resolves.toBe("page");
  }
  for (const who of [member, outsider]) {
    actAs(who);
    await expect(layout()).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  }
  actAs(null);
  await expect(layout()).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;/) });
});

test("a Code changes page opened by a mangled, over-long id is not found, not the error page", async () => {
  actAs(owner);
  const long = "x".repeat(400);
  for (const file of ["[project]/code-changes/activity/[id]/page.tsx", "[project]/code-changes/feedback/[id]/page.tsx"]) {
    const { default: page } = (await import(`./${file}`)) as { default: Page };
    const thrown = await render(file, (input) => page({ ...(input as object), params: Promise.resolve({ project: project.slug, id: long }) })).then(
      () => null,
      (error: { digest?: string }) => error.digest,
    );
    // The activity page: not found; a post's review with nothing on it: back to Code changes' list, saying so.
    expect(thrown).toMatch(/^NEXT_(HTTP_ERROR_FALLBACK;404|REDIRECT;replace;\/app\/[^/]+\/code-changes\?gone=post)/);
  }
});

/** Each product's sections in the app, by their layouts' folders: its pages, then its Settings pages' route group. */
const PRODUCT_SECTIONS: Record<Product, string[]> = {
  INBOX: ["inbox", "settings/(admin)/(inbox)"],
  FEEDBACK: ["feedback", "p", "settings/(admin)/(feedback)"],
  CHANGELOG: ["changelog", "settings/(admin)/(changelog)"],
  HELP_CENTER: ["help-center", "settings/(admin)/(help-center)"],
};

// docs/plan.md, ST39: an off product's pages, opened by their address, are the app's 404 (not its operations' refusals).
test.each(Object.entries(PRODUCT_SECTIONS) as [Product, string[]][])("%s off: its pages and Settings pages are not found; on, they show", async (product, sections) => {
  // Each Settings page that goes from the menu with it (PRODUCT_SETTINGS) is in its route group, under the same check.
  for (const page of PRODUCT_SETTINGS[product]) {
    expect(existsSync(join(import.meta.dirname, "[project]", sections.at(-1)!, page, "page.tsx")), page).toBe(true);
  }
  const own = await createProject(owner);
  const switchOff = (off: Product[]) => prisma.project.update({ where: { id: own.id }, data: { productsOff: off } });
  actAs(owner);
  for (const section of sections) {
    const file = `[project]/${section}/layout.tsx`;
    const { default: layout } = (await import(`./${file}`)) as { default: (props: unknown) => Promise<unknown> };
    const open = () => layout({ children: "page", params: Promise.resolve({ project: own.slug }) });
    await switchOff([product]);
    await expect(open(), section).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    // Only its own: every other product off leaves it.
    await switchOff((Object.keys(PRODUCT_SECTIONS) as Product[]).filter((other) => other !== product));
    await expect(open(), section).resolves.toBeTruthy();
  }
});
