import { prisma } from "@tuti/db";
import { z } from "zod";

import { articleFile } from "../portal-files/article-md";
import { cardFile } from "../portal-files/card";
import { entryFile } from "../portal-files/entry-md";
import type { PortalFile } from "../portal-files/file";
import { askedLanguageLive, mayReadLanguage } from "../portal-files/language";
import { llmsFile } from "../portal-files/llms";
import { llmsFullFile } from "../portal-files/llms-full";
import { operationFile } from "../portal-files/operation-md";
import { postFile } from "../portal-files/post-md";
import { robotsFile } from "../portal-files/robots";
import { rssFile } from "../portal-files/rss";
import { sitemapFile } from "../portal-files/sitemap";
import { defineOperation, OperationError } from "./define";

/**
 * The portal's files for readers, read through the router as a reader, so a private portal's stay private: its site-wide
 * files (robots.txt, the changelog's feed, the sitemap), its files for AI tools (llms.txt, llms-full.txt) and its pages'
 * Markdown. Each is what its page shows (the site-wide ones: what's for everyone, as no feed reader or crawler signs in),
 * in the language its address asks for; the route serves it with the headers it says, or the redirect it says.
 */

const file = z.object({ body: z.string(), headers: z.record(z.string(), z.string()), status: z.literal(308).optional() });

/** The file, for the project as its slug has it. A private portal's is for this reader only: no shared cache may keep it. */
async function read(projectId: string, make: (slug: string) => Promise<PortalFile | null>): Promise<PortalFile> {
  const { slug, portalAccess } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, portalAccess: true } });
  // A language that isn't live is the team's preview only.
  const made = (await mayReadLanguage(slug)) ? await make(slug) : null;
  if (!made) {
    throw new OperationError(404, "not_found", "Not found");
  }
  return portalAccess === "PRIVATE" ? { ...made, headers: { ...made.headers, "cache-control": "private, no-store" } } : made;
}

const picture = z.union([z.enum(["page", "board", "roadmap", "changelog"]), z.object({ votes: z.number() })]);

export const getCardFile = defineOperation({
  name: "portalFiles.card",
  title: "Read a page's link card",
  summary: "What a portal page's link card shows (for its path), for whoever may open the page, and how long caches may keep it.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({ path: z.array(z.string()).max(8) }),
  output: z.object({
    card: z.object({ eyebrow: z.string(), title: z.string(), facts: z.array(z.string()).optional(), picture }),
    cacheControl: z.string(),
  }),
  run: async ({ projectId }, { path }) => {
    const { slug } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } });
    // A language that isn't live is the team's preview only, as every portal file's.
    const found = (await mayReadLanguage(slug)) ? await cardFile(slug, path) : null;
    if (!found) {
      throw new OperationError(404, "not_found", "Not found");
    }
    // The team's preview of a language that isn't live: its words aren't released, so no shared cache may keep them.
    return (await askedLanguageLive(slug)) ? found : { ...found, cacheControl: "private, no-store" };
  },
});

export const getLlmsFile = defineOperation({
  name: "portalFiles.llms",
  title: "Read llms.txt",
  summary: "The portal for AI tools (llmstxt.org): what it is, and links to its docs', changelog's and boards' pages.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({}),
  output: file,
  run: ({ projectId }) => read(projectId, llmsFile),
});

export const getLlmsFullFile = defineOperation({
  name: "portalFiles.llmsFull",
  title: "Read llms-full.txt",
  summary: "Every docs article and API operation llms.txt links, with its full text.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({}),
  output: file,
  run: ({ projectId }) => read(projectId, llmsFullFile),
});

export const getArticleFile = defineOperation({
  name: "portalFiles.article",
  title: "Read an article's Markdown",
  summary: "A published docs article as Markdown, by its slug (at a language's address, its slug there).",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({ slug: z.string() }),
  output: file,
  run: ({ projectId }, { slug }) => read(projectId, (project) => articleFile(project, slug)),
});

export const getOperationFile = defineOperation({
  name: "portalFiles.operation",
  title: "Read an operation's Markdown",
  summary: "An API reference's operation as Markdown, for whoever may read its page.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({ reference: z.string(), operation: z.string() }),
  output: file,
  run: ({ projectId }, { reference, operation }) => read(projectId, (project) => operationFile(project, reference, operation)),
});

export const getEntryFile = defineOperation({
  name: "portalFiles.entry",
  title: "Read an entry's Markdown",
  summary: "A published changelog entry as Markdown: its title, date and content.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({ number: z.string() }),
  output: file,
  run: ({ projectId }, { number }) => read(projectId, (project) => entryFile(project, number)),
});

export const getPostFile = defineOperation({
  name: "portalFiles.post",
  title: "Read a post's Markdown",
  summary: "A post as Markdown, by its board and its path's last part: what its page shows a signed-out visitor.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({ board: z.string(), post: z.string() }),
  output: file,
  run: ({ projectId }, { board, post }) => read(projectId, (project) => postFile(project, board, post)),
});

export const getRobotsFile = defineOperation({
  name: "portalFiles.robots",
  title: "Read robots.txt",
  summary: "The portal's robots.txt: crawlers welcome on a public portal, kept out of a private one.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({}),
  output: file,
  run: ({ projectId }) => read(projectId, robotsFile),
});

export const getRssFile = defineOperation({
  name: "portalFiles.rss",
  title: "Read the changelog's feed",
  summary: "The portal's changelog as an RSS feed, in its address's language.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({}),
  output: file,
  run: ({ projectId }) => read(projectId, rssFile),
});

export const getSitemapFile = defineOperation({
  name: "portalFiles.sitemap",
  title: "Read the sitemap",
  summary: "The portal's sitemap: its pages for everyone, in each live language.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({}),
  output: file,
  run: ({ projectId }) => read(projectId, sitemapFile),
});
