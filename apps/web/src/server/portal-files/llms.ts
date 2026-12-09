import { toMarkdown } from "@tuti/content";
import { prisma, type Product } from "@tuti/db";

import type { PortalFile } from "./file";

import { visibleEntry } from "@/lib/reader-groups";
import { portalAddress } from "@/server/custom-domains";
import { portalLanguage } from "@/lib/portal-request";
import { formatDate } from "@/lib/format";
import { boardPath, changelogPath } from "@/lib/post-urls";
import { SIGNED_OUT } from "@/lib/read-access";
import { firstLine, shownOperations } from "@/server/api-reference-queries";
import { articleHref, type DocsArticleLink, type DocsCollection, type DocsReferenceLink, docsContents, docsTabPath } from "@/server/docs-queries";
import { PORTAL_BOARDS } from "@/server/post-visibility";
import { entryLanguageAsked, inLanguage } from "@/server/changelog-queries";

const text = (value: string, href?: string) => ({ type: "text", text: value, ...(href && { marks: [{ type: "link", attrs: { href } }] }) });
const heading = (level: number, value: string, href?: string) => ({ type: "heading", attrs: { level }, content: [text(value, href)] });
const paragraph = (value: string) => ({ type: "paragraph", content: [text(value)] });
type Link = { name: string; url: string; note?: string | null };
const linkParagraph = (item: Link) => ({ type: "paragraph", content: [text(item.name, item.url), ...(item.note ? [text(`: ${item.note}`)] : [])] });
const list = (items: object[]) => ({ type: "bulletList", content: items });
const links = (items: Link[]) => list(items.map((item) => ({ type: "listItem", content: [linkParagraph(item)] })));
/** How many changelog entries it links, the newest. */
const LLMS_ENTRIES = 50;
/** Headings go to ####; collections deeper than that are list items. */
const DEEPEST_HEADING = 4;

/**
 * The portal for AI tools (llmstxt.org): what it is, then links to every docs
 * article's Markdown and every API reference's page with its operations' Markdown (by tab, if the docs have them, under links to the tabs' and collections' pages;
 * collections nest as headings to ####, then as lists), the changelog and its newest entries' Markdown, and the
 * feedback boards. Built as
 * a document so names and titles are escaped like any Markdown we serve.
 */
export async function llmsFile(slug: string): Promise<PortalFile | null> {
  const project = await prisma.project.findUnique({
    where: { slug },
    select: {
      name: true,
      productsOff: true,
      // The newest published entries; sample content (server/sample-content.ts) is left out, as search engines leave it.
      // ponytail: the latest 50; the changelog's pages list the rest, should an agent want older ones.
      // For everyone only (an entry for some groups is on its page alone).
      changelogEntries: {
        where: { publishedAt: { not: null }, sample: false, ...visibleEntry(SIGNED_OUT) },
        orderBy: [{ publishedAt: "desc" }, { number: "desc" }],
        take: LLMS_ENTRIES,
        select: { id: true, number: true, slug: true, title: true, body: true, content: true, publishedAt: true },
      },
      boards: { where: PORTAL_BOARDS, orderBy: { createdAt: "asc" }, select: { slug: true, name: true, description: true } },
    },
  });
  if (!project) {
    return null;
  }
  // Under a language's prefix (/de/llms.txt) its links are that language's addresses (docs/plan.md, Languages).
  const portal = `${await portalAddress(slug)}${(await portalLanguage()).prefix}`;
  // Each entry's title in that language where it's translated there, else the default language's (docs/plan.md L17).
  const entries = await inLanguage(project.changelogEntries, await entryLanguageAsked());
  // For AI tools, like search engines: what's for everyone (nothing for signed-in readers or some groups only),
  // and not the articles whose team blocked search indexing.
  const docs = await docsContents(slug, { reader: SIGNED_OUT, indexable: true, locks: false });
  const { collections, uncollected, tabs, references } = docs;
  // An API reference's page with its description's first line, and under it a line per operation on the help center
  // linking its Markdown, with its method, path and its description's first line.
  const shown = await shownOperations(slug, references.map((reference) => reference.slug));
  const lines = new Map(
    await Promise.all(
      [...shown].map(async ([referenceSlug, { doc, operations }]) => {
        const items = await Promise.all(
          operations.map(async (operation) => {
            const line = await firstLine(operation.description);
            const url = `${portal}/help/${referenceSlug}/${operation.slug}.md`;
            return { type: "listItem", content: [linkParagraph({ name: operation.title, url, note: `${operation.kind} ${operation.path}${line && `. ${line}`}` })] };
          }),
        );
        return [referenceSlug, { note: await firstLine(doc.description), items }] as const;
      }),
    ),
  );
  const referenceLinks = (references: DocsReferenceLink[]) =>
    references.length > 0
      ? [
          list(
            references.map((reference) => {
              const { note, items = [] } = lines.get(reference.slug) ?? {};
              return {
                type: "listItem",
                content: [linkParagraph({ name: reference.name, url: `${portal}/help/${reference.slug}`, note }), ...(items.length > 0 ? [list(items)] : [])],
              };
            }),
          ),
        ]
      : [];
  // Its title and Markdown at this address (in its language here where it's translated there).
  const articleItem = (article: DocsArticleLink) => ({
    type: "listItem",
    content: [linkParagraph({ name: article.title, url: `${portal}${articleHref(article)}.md` })],
  });
  const articleLinks = (articles: DocsArticleLink[]) => list(articles.map(articleItem));
  // Past the deepest heading: an item linking its page, with its articles and the collections in it nested under it.
  // A sample collection (server/sample-content.ts) holding the team's pages: those, without its own name, text or link.
  const collectionItems = (collection: DocsCollection): object[] => {
    const items = [...collection.articles.map(articleItem), ...collection.collections.flatMap(collectionItems)];
    if (collection.sample) {
      return items;
    }
    return [
      {
        type: "listItem",
        content: [linkParagraph({ name: collection.name, url: `${portal}/help/${collection.slug}`, note: collection.description }), ...(items.length > 0 ? [list(items)] : [])],
      },
    ];
  };
  // A collection's heading, its articles, then the collections in it a level down (or, from the deepest heading, listed with its articles).
  const collectionBlocks = (collection: DocsCollection, level: number): object[] => {
    const listed = level < DEEPEST_HEADING ? [] : collection.collections;
    const items = [...collection.articles.map(articleItem), ...listed.flatMap(collectionItems)];
    // A sample collection holding the team's pages: they take its place, at its level (its articles under a heading of
    // their own, not the one before), without its name, text or link.
    if (collection.sample) {
      return [
        ...(collection.articles.length > 0 ? [heading(level, "More articles"), articleLinks(collection.articles)] : []),
        ...collection.collections.flatMap((child) => collectionBlocks(child, level)),
      ];
    }
    return [
      heading(level, collection.name, `${portal}/help/${collection.slug}`),
      ...(collection.description ? [paragraph(collection.description)] : []),
      ...(items.length > 0 ? [list(items)] : []),
      ...(level < DEEPEST_HEADING ? collection.collections.flatMap((child) => collectionBlocks(child, level + 1)) : []),
    ];
  };

  // Only the products that are on (docs/plan.md ST37): an off one's pages are missing.
  const on = (product: Product) => !project.productsOff.includes(product);
  const docsBlocks = [
    { type: "paragraph", content: [text("Every help center article's full text: "), text("llms-full.txt", `${portal}/llms-full.txt`)] },
    ...(tabs.length > 0
      ? // A tab's heading, then its collections a level down; the first has the articles in none.
        tabs.flatMap((tab) => [
          heading(2, tab.name, `${portal}${docsTabPath(docs, tab.slug)}`),
          ...referenceLinks(tab.references),
          ...tab.collections.flatMap((collection) => collectionBlocks(collection, 3)),
          ...(tab.uncollected.length > 0 ? [heading(3, "More articles"), articleLinks(tab.uncollected)] : []),
        ])
      : [
          // Under a heading of their own: llms.txt's links are the lists under one.
          ...(references.length > 0 ? [heading(2, "API references"), ...referenceLinks(references)] : []),
          ...collections.flatMap((collection) => collectionBlocks(collection, 2)),
          ...(uncollected.length > 0 ? [heading(2, collections.length > 0 ? "More articles" : "Help center"), articleLinks(uncollected)] : []),
        ]),
  ];
  const changelogBlocks = [
    heading(2, "Changelog"),
    links([
      { name: "Changelog", url: `${portal}/changelog`, note: `What's new, improved and fixed in ${project.name}` },
      ...entries.map((entry) => ({ name: entry.title, url: `${portal}${changelogPath(entry)}.md`, note: formatDate(entry.publishedAt!) })),
    ]),
  ];
  const feedbackBlocks = [
    heading(2, "Feedback"),
    links([
      ...project.boards.map((board) => ({ name: board.name, url: `${portal}${boardPath(board)}`, note: board.description })),
      { name: "Roadmap", url: `${portal}/roadmap`, note: "What's planned, being built and done" },
    ]),
  ];
  const parts = [on("HELP_CENTER") && "help center", on("CHANGELOG") && "changelog", on("FEEDBACK") && "feedback"].filter((part): part is string => !!part);
  const what = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
  const content = [
    heading(1, project.name),
    ...(what ? [{ type: "blockquote", content: [paragraph(`${what[0]!.toUpperCase()}${what.slice(1)} for ${project.name}.`)] }] : []),
    ...(on("HELP_CENTER") ? docsBlocks : []),
    ...(on("CHANGELOG") ? changelogBlocks : []),
    ...(on("FEEDBACK") ? feedbackBlocks : []),
  ];
  return {
    body: `${toMarkdown({ type: "doc", content })}\n`,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" },
  };
}
