import { type ArticleListing, prisma, type ReadAccess } from "@tuti/db";
import { projectSender } from "@tuti/jobs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { SIGNED_OUT } from "@/lib/read-access";
import { createProject, signUp } from "@/test/helpers";

import { articleEnd, docsContents } from "./docs-queries";
import { supportContact } from "./operations/docs-escalate";

/** The end of an article on the portal: previous and next in reading order, of what this reader may open and is listed. */

let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  project = await createProject(await signUp("Owner"));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function collection(slug: string, order: number, tabId?: string) {
  return prisma.collection.create({ data: { projectId: project.id, slug, name: slug, order, tabId } });
}

async function tab(slug: string, order: number) {
  return prisma.docsTab.create({ data: { projectId: project.id, slug, name: slug, order } });
}

let order = 0;
async function article(
  title: string,
  collectionId: string | null,
  data: { listing?: ArticleListing; access?: ReadAccess; noAccess?: "LOCK" } = {},
) {
  await prisma.article.create({
    data: { projectId: project.id, collectionId, slug: title.toLowerCase().replaceAll(" ", "-"), title, body: title, publishedAt: new Date(), order: order++, ...data },
  });
}

/** `tab`: the article's (its collection's top-level one's, as the page has it), null for none. */
const end = async (slug: string, tab: string | null = null) => {
  const result = articleEnd(slug, tab, await docsContents(project.slug, { reader: SIGNED_OUT }));
  return { previous: result.previous?.slug ?? null, next: result.next?.slug ?? null };
};

test("previous and next in reading order, into the next collection and then the articles in none; only listed ones this reader may open", async () => {
  const start = await collection("getting-started", 0);
  const billing = await collection("billing", 1);
  await article("Welcome", start.id);
  await article("Install", start.id);
  // Not for this reader (locked or hidden from them), or not in the lists: skipped.
  await article("Pro setup", start.id, { access: "SIGNED_IN", noAccess: "LOCK" });
  await article("Secret", start.id, { access: "SIGNED_IN" });
  await article("Unlisted", start.id, { listing: "UNLISTED" });
  await article("Hidden", start.id, { listing: "HIDDEN" });
  await article("Ai only", start.id, { listing: "AI_ONLY" });
  await article("Plans", billing.id);
  await article("Glossary", null);

  expect(await end("welcome")).toMatchObject({ previous: null, next: "install" });
  expect(await end("install")).toMatchObject({ previous: "welcome", next: "plans" });
  expect(await end("plans")).toMatchObject({ previous: "install", next: "glossary" });
  expect(await end("glossary")).toMatchObject({ previous: "plans", next: null });
  // An unlisted article is in no order.
  expect(await end("unlisted")).toMatchObject({ previous: null, next: null });
});

test("tabs are separate sets of docs: previous and next stay in the article's tab", async () => {
  const guides = await tab("guides", 0);
  const api = await tab("api", 1);
  const start = await collection("getting-started", 0, guides.id);
  const endpoints = await collection("endpoints", 0, api.id);
  await article("Welcome", start.id);
  await article("Auth v1", start.id);
  // The articles in no collection come under the first tab, after its collections.
  await article("Glossary", null);
  await article("Listing", endpoints.id);
  await article("Paging", endpoints.id);

  expect(await end("glossary")).toMatchObject({ previous: "auth-v1", next: null });
  expect(await end("listing", "api")).toMatchObject({ previous: null, next: "paging" });
});

test("“Contact us” is where the project answers messages: Messages in the widget, and its email address, the team's own once forwarding works", async () => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "mail.tuti.example");
  expect(await supportContact(project.slug)).toBeNull();
  // Every project sending email gets a support address (its sign-in links, say): not one it answers until the inbox is on or email comes in.
  await projectSender(project.id, "SIGN_IN");
  expect(await prisma.mailSubdomain.count({ where: { projectId: project.id } })).toBe(1);
  expect(await supportContact(project.slug)).toBeNull();
  // An email refused or ignored there (spam, a bounce) doesn't make it one; one that started a conversation does.
  const email = (dedupeKey: string, status: "ADDED" | "IGNORED" | "REFUSED", conversationId?: string) =>
    prisma.inboundEmail.create({ data: { projectId: project.id, recipient: "support@acme.mail.tuti.example", sender: "e2e-kim@example.com", dedupeKey, size: 1, status, conversationId } });
  await email("spam", "IGNORED");
  await email("flood", "REFUSED");
  expect(await supportContact(project.slug)).toBeNull();
  const conversation = await prisma.conversation.create({ data: { projectId: project.id, number: 1, subject: "Help", status: "OPEN", origin: "EMAIL", lastMessageAt: new Date() } });
  await email("question", "ADDED", conversation.id);
  expect(await supportContact(project.slug)).toEqual({ messages: false, email: `support@${project.slug}.mail.tuti.example` });
  await prisma.inboundEmail.deleteMany({ where: { projectId: project.id } });
  await prisma.mailSubdomain.deleteMany({ where: { projectId: project.id } });
  // Messages in the widget, unless the team hid them there.
  await prisma.project.update({ where: { id: project.id }, data: { supportInbox: true } });
  expect(await supportContact(project.slug)).toEqual({ messages: true, email: null });
  await prisma.project.update({ where: { id: project.id }, data: { widgetHidden: ["messages"] } });
  expect(await supportContact(project.slug)).toBeNull();
  // The project's support address (Settings → Inbox › Email).
  await prisma.mailSubdomain.create({ data: { projectId: project.id, subdomain: "acme" } });
  expect(await supportContact(project.slug)).toEqual({ messages: false, email: "support@acme.mail.tuti.example" });
  // On the host itself, once the server sends from it (Email providers, EP7).
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true");
  expect(await supportContact(project.slug)).toEqual({ messages: false, email: "acme@mail.tuti.example" });
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "");
  // The team's own address, once an email forwarded from it has come through.
  await prisma.emailDomain.create({ data: { projectId: project.id, domain: "acme.example", address: "help@acme.example", dkimTokens: [] } });
  expect(await supportContact(project.slug)).toEqual({ messages: false, email: "support@acme.mail.tuti.example" });
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { receivedAt: new Date() } });
  expect(await supportContact(project.slug)).toEqual({ messages: false, email: "help@acme.example" });
  // A server that doesn't receive email: no address.
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "");
  expect(await supportContact(project.slug)).toBeNull();
});
