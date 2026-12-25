import { isDeepStrictEqual } from "node:util";

import { type Doc, keyed, sameOrder, sameSection, storedArticle, toPlainText } from "@tuti/content";
import { type ArticleListing, type NoAccess, Prisma, prisma } from "@tuti/db";
import {
  ARTICLE_REVISIONS_KEPT,
  DELETED_ARTICLE_DAYS,
  changedSections,
  dismissTakenOut,
  docOf,
  editsInChanges,
  enqueue,
  keepsEdit,
  lockProject,
  mergeSections,
  newestText,
  sameDoc,
  type TaggedEdit,
  withSectionsOf,
  claimDocsSlug,
  claimLanguageSlug,
  languageSlugRefused,
  restoreLanguageSlugs,
  docsSlugsTaken,
  freeDocsSlug,
  RESERVED_ARTICLE_SLUGS,
  markersIn,
  recordRevision,
  versions,
  revisionsPast,
  settleWaitingEdits,
  editName,
  queueLabels,
} from "@tuti/jobs";
import { articleVersionsKept, collectionName, LANGUAGE_CODES, LANGUAGES, log, MAX_ARTICLE_LENGTH } from "@tuti/shared";
import { z } from "zod";

import { inArticleOrder } from "@/lib/article-order";
import { type Listing, LISTINGS } from "@/lib/article-listing";
import { ancestry, height, MAX_COLLECTION_DEPTH } from "@/lib/collection-tree";
import { lucideIcon } from "@/lib/lucide-icons";
import { portalAddress } from "@/server/custom-domains";
import { type Access, ACCESSES, fromNoAccess, fromReadAccess, type Level, NO_ACCESSES, toNoAccess, toReadAccess, type WithoutAccess } from "@/lib/read-access";
import { claimsOf, levelSelect, MAX_READER_GROUPS, readerGroup } from "@/lib/reader-groups";

import { attachMedia, displayDoc, readContent } from "../content";
import { ARTICLE_ID, ARTICLE_REF, articleSeenAs, currentVersions, inTreeOrder, listedArticle, readableArticle, readingOrder } from "../docs-queries";
import { searchFor } from "../docs-search";
import { apiLanguage, languageField } from "./docs-ask";
import { actorReader } from "../portal-access";
import { isTeam } from "./changelog";
import { saving } from "./create";
import { actingUserId, type Actor, defineOperation, OperationError } from "./define";
import { requireArticleRoom, requirePlan } from "./plan";
import { projectSlug } from "./read";

/** The docs (Phase 10): articles the team writes, grouped in collections, published on the portal's /help. */

export { MAX_ARTICLE_LENGTH };
/**
 * Revisions kept per article; older ones go as new ones come. Every save is a deliberate click
 * (the editor doesn't autosave), so each is kept rather than merged with the last.
 */
export { ARTICLE_REVISIONS_KEPT, freeDocsSlug, recordRevision };

export const MAX_ARTICLE_TITLE = 120;
export const MAX_ARTICLE_DESCRIPTION = 300;
export const MAX_KEYWORDS = 20;
export const MAX_KEYWORD = 60;

const toListing = (listing: Listing) => listing.toUpperCase() as ArticleListing;
/** Listings whose page and .md anyone may read (see servedArticle). */
const SERVED: ArticleListing[] = ["EVERYWHERE", "UNLISTED"];

const slug = z.string().trim().min(1).max(80);
/** An article's slug, as an operation's path names it. */
const articleSlug = slug.describe("The article's slug: the end of its address, /help/<slug>").meta({ examples: ["getting-started"] });
/**
 * An article as the team's operations on a live one name it: its default-language slug, or its ID, which stays the same
 * whatever its slug in any language (articles.get with a `language` gives the translation's slug, which these don't take).
 */
const articleRef = slug
  .describe(ARTICLE_REF)
  .meta({ examples: ["getting-started", "a_7k2m9x4p"] });
const collectionSlug = slug.describe("The collection's slug").meta({ examples: ["basics"] });
const tabSlug = slug.describe("The tab's slug: the end of its address, /help/<slug>").meta({ examples: ["guides"] });
/** Rich content: the editor's JSON document. */
const docExample = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Create a board, then share your portal." }] }] };
const articleFields = {
  title: z.string().trim().min(3, "Title is too short").max(MAX_ARTICLE_TITLE).describe(`Its title, 3 to ${MAX_ARTICLE_TITLE} characters`).meta({ examples: ["Getting started"] }),
  body: z
    .string()
    .max(MAX_ARTICLE_LENGTH)
    .optional()
    .describe("Its text as plain text: blank lines between paragraphs. Ignored when `content` is sent")
    .meta({ examples: ["Create a board, then share your portal."] }),
  content: z.unknown().optional().describe("Its text as rich content: the editor's JSON document (the article profile), as articles.get returns it"),
  collection: slug.nullable().optional().describe("The slug of the collection it's in, or null for none").meta({ examples: ["basics"] }),
  showUpdatedDate: z.boolean().optional().describe("Show “Updated <date>” on the portal when it's edited after it was published (default true)"),
  listing: z
    .enum(LISTINGS)
    .optional()
    .describe(
      "Where it's served once published: `everywhere` (the default); `unlisted` (readable at its link, in no list or search; Tuti AI cites it); `hidden` (nowhere public); `ai_only` (only a source for Tuti AI, named without a link)",
    ),
  description: z
    .string()
    .trim()
    .max(MAX_ARTICLE_DESCRIPTION, `The description is up to ${MAX_ARTICLE_DESCRIPTION} characters`)
    .optional()
    .describe(`The meta description, also its summary: under its title on its page, in search engines' results and in link previews (up to ${MAX_ARTICLE_DESCRIPTION} characters; empty: nothing under the title, and search results and previews use the text)`),
  keywords: z
    .array(z.string().trim().min(1).max(MAX_KEYWORD, `Keywords are up to ${MAX_KEYWORD} characters`))
    .max(MAX_KEYWORDS, `Up to ${MAX_KEYWORDS} keywords`)
    .transform((keywords) => keywords.filter((k, i) => keywords.findIndex((other) => other.toLowerCase() === k.toLowerCase()) === i))
    .optional()
    .describe(
      `Words readers search for that the text doesn't have (up to ${MAX_KEYWORDS}, each up to ${MAX_KEYWORD} characters; the same word twice, in any case, is kept once): searched like the text by docs search, and Tuti AI finds the article by them. Replaces the ones it has`,
    )
    .meta({ examples: [["invite", "teammates"]] }),
  noindex: z
    .boolean()
    .optional()
    .describe(
      "Block search indexing: search engines are asked not to list it, and it's left out of the sitemap, llms.txt and llms-full.txt (readers still find it in the docs and their search)",
    ),
};

/** A slug the team picks for an article or an API reference (see customDocsSlug). */
export const customSlug = z
  .string()
  .trim()
  .min(1, "Enter a slug")
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, digits and hyphens");

/** "Who can read" on tabs.*, collections.* and articles.* (see accessChange). */
const accessFields = {
  access: z
    .enum(ACCESSES)
    .optional()
    .describe(
      "Who may read it, and so what's in it, on top of the levels above it: `inherit` (the default: what the level above allows; for a tab, everyone who may read the portal), `signed_in` (anyone signed in on the portal) or `groups` (readers in one of `groups`, besides the team; with none, only the team). The team reads everything",
    ),
  groups: z
    .array(readerGroup)
    .max(MAX_READER_GROUPS, `Up to ${MAX_READER_GROUPS} groups`)
    .transform((groups) => [...new Set(groups)])
    .optional()
    .describe(
      `With \`access: "groups"\`, the keys of the project's reader groups (see groups.list), up to ${MAX_READER_GROUPS}; left out, the ones it has. Without \`access\`, sending groups alone means they make it \`groups\` (some) or \`inherit\` (none)`,
    )
    .meta({ examples: [["customers"]] }),
  noAccess: z
    .enum(NO_ACCESSES)
    .optional()
    .describe(
      "What people it isn't for see of it: `inherit` (the default: what the level above says; with nothing above saying, as for a tab, `hide`: hidden), `lock` (its title or name, listed with a lock; its page asks them to sign in or says they don't have access, never its content, and nothing in it) or `hide` (nothing: not listed, and its link is not found)",
    ),
};

/** "Who can read" as an article, collection or tab returns it (accessView). */
const accessOutput = {
  access: z.enum(ACCESSES).describe("Who may read it, on top of the levels above it: `inherit`, `signed_in` or `groups` (readers in one of `groups`)").meta({ examples: ["inherit"] }),
  groups: z.array(z.string()).describe("With `groups` access, the keys of the reader groups that may read it").meta({ examples: [[]] }),
  noAccess: z.enum(NO_ACCESSES).describe("What people it isn't for see of it: `inherit`, `lock` (listed with a lock) or `hide`").meta({ examples: ["inherit"] }),
};

const isoTime = (what: string) => z.string().describe(`${what} (ISO 8601)`).meta({ examples: ["2026-11-02T09:30:00.000Z"] });

/** A collection as an article or a version names it. */
const collectionRef = z
  .object({
    slug: z.string().describe("The collection's slug").meta({ examples: ["basics"] }),
    name: z.string().describe("The collection's name").meta({ examples: ["Basics"] }),
  })
  .nullable();

/** articleView's result. */
const articleOutput = z
  .object({
    id: z
      .string()
      .describe("Its ID: made once and never changed, so embeds and `articles.get` can refer to it whatever its slug becomes (the team's operations on an article, articles.restore too, take it in place of its default-language slug)")
      .meta({ examples: ["a_7k2m9x4p"] }),
    slug: z
      .string()
      .describe("Its slug: the end of its address, /help/<slug>. A draft's follows its title unless the team set it; a published one keeps it")
      .meta({ examples: ["getting-started"] }),
    title: z.string().describe("Its title").meta({ examples: ["Getting started"] }),
    status: z.enum(["published", "draft"]).describe("`published` on the portal, or a `draft` only the team sees").meta({ examples: ["published"] }),
    publishedAt: z.string().nullable().describe("When it was published (ISO 8601); null for a draft").meta({ examples: ["2026-11-02T09:30:00.000Z"] }),
    showUpdatedDate: z.boolean().describe("Whether the portal shows “Updated <date>” once it's edited after it was published").meta({ examples: [true] }),
    listing: z
      .enum(LISTINGS)
      .describe("Where it's served once published: `everywhere`, `unlisted` (at its link only), `hidden` (nowhere public) or `ai_only` (only a source for Tuti AI)")
      .meta({ examples: ["everywhere"] }),
    deletedAt: z.string().optional().describe("When it was deleted (ISO 8601): only in the list of deleted articles").meta({ examples: ["2026-11-10T08:00:00.000Z"] }),
    collection: collectionRef.describe("The collection it's in, or null for none").meta({ examples: [{ slug: "basics", name: "Basics" }] }),
    order: z.number().int().describe("Its place among the articles in its collection (or in none), 0 first: readers list them by this, then by title").meta({ examples: [0] }),
    body: z.string().describe("Its text as plain text").meta({ examples: ["Create a board, then share your portal."] }),
    content: z.record(z.string(), z.unknown()).describe("Its text as rich content: the editor's JSON document").meta({ examples: [docExample] }),
    url: z.string().describe("Its page on the portal (in `language`, where articles.get was asked for one)").meta({ examples: ["https://help.example.com/help/getting-started"] }),
    language: z
      .string()
      .optional()
      .describe("Only from articles.get with a `language`: that language, where it's translated into it (current), and then its `title`, `body`, `content` and `slug` are its translation's")
      .meta({ examples: ["de"] }),
    access: accessOutput.access.optional().describe("Only for the team: who may read it (changes at once, like the listing): `inherit`, `signed_in` or `groups`"),
    groups: accessOutput.groups.optional().describe("Only for the team: with `groups` access, the keys of the reader groups that may read it"),
    noAccess: accessOutput.noAccess.optional().describe("Only for the team: what people it isn't for see of it: `inherit`, `lock` or `hide`"),
    customSlug: z.boolean().optional().describe("Only for the team: whether the team set its slug (else it comes from the title)").meta({ examples: [false] }),
    description: z.string().optional().describe("Only for the team: its meta description, also its summary under its title on its page and in search results and link previews (empty: nothing under the title; search results and previews use the text)").meta({ examples: [""] }),
    keywords: z.array(z.string()).optional().describe("Only for the team: words docs search and Tuti AI find it by besides its text").meta({ examples: [["onboarding"]] }),
    noindex: z.boolean().optional().describe("Only for the team: whether search engines are asked not to list it").meta({ examples: [false] }),
    changes: z
      .object({
        title: z.string().describe("The title saved").meta({ examples: ["Getting started"] }),
        body: z.string().describe("The text saved, as plain text").meta({ examples: ["Create a board, invite your team, then share your portal."] }),
        content: z.record(z.string(), z.unknown()).describe("The text saved, as rich content").meta({ examples: [docExample] }),
        collection: collectionRef.describe("The collection saved, or null for none").meta({ examples: [{ slug: "basics", name: "Basics" }] }),
        savedAt: isoTime("When they were last saved: send it as `savedAt` to publish or discard only these"),
      })
      .nullable()
      .optional()
      .describe(
        "Only for the team: a published article's saved changes that readers don't see yet (title, text, collection), until articles.publishChanges or articles.discardChanges; null when there are none",
      )
      .meta({ examples: [null] }),
    createdAt: isoTime("When it was written"),
    updatedAt: isoTime("When it was last changed"),
  })
  .meta({ id: "Article", description: "A docs article. The team gets who can read it, its settings and its unpublished changes too" });

/**
 * What an operation's `access`, `groups` and `noAccess` change (undefined: none was sent): the
 * access, links to the groups (undefined: keep the ones it has; none unless it's `groups`), and
 * what the rest see. Unknown groups, or groups with another access, are refused. Call it with the
 * project locked.
 */
async function accessChange(tx: Prisma.TransactionClient, projectId: string, input: { access?: Access; groups?: string[]; noAccess?: WithoutAccess }) {
  const access = input.access ?? (input.groups === undefined ? undefined : input.groups.length > 0 ? "groups" : "inherit");
  const noAccess = input.noAccess && toNoAccess(input.noAccess);
  if (access === undefined) {
    return noAccess && { access: undefined, groups: undefined, noAccess };
  }
  if (access !== "groups" && input.groups?.length) {
    throw new OperationError(400, "invalid_input", "Groups go with access “groups”");
  }
  // Content for reader groups needs a plan with private portals, where plans are sold; taking it off them always works.
  if (access === "groups") {
    await requirePlan(projectId, "privatePortal");
  }
  return {
    access: toReadAccess(access),
    groups: access !== "groups" ? [] : input.groups === undefined ? undefined : await groupLinks(tx, projectId, input.groups),
    noAccess,
  };
}

/** "Who can read" for the API, from `levelSelect`: its access, its groups' keys, and what the rest see of it. */
const accessView = (level: Level & { noAccess: NoAccess }) => ({
  access: fromReadAccess(level.access),
  groups: claimsOf(level),
  noAccess: fromNoAccess(level.noAccess),
});

const collectionFields = {
  name: collectionName.describe("Its name, up to 60 characters; its slug follows it").meta({ examples: ["Getting started"] }),
  description: z.string().trim().max(300).describe("A line under its name, up to 300 characters").meta({ examples: ["The basics, in five minutes."] }),
  /** See checkIcon. */
  icon: z
    .string()
    .trim()
    .transform((name) => name || null)
    .nullable()
    .describe("Names a Lucide icon (kebab-case, as on lucide.dev, e.g. `credit-card`), shown next to its name; null for none")
    .meta({ examples: ["rocket"] }),
};

/** collectionView's result. */
const collectionOutput = z
  .object({
    slug: z.string().describe("Its slug, from its name").meta({ examples: ["getting-started"] }),
    name: z.string().describe("Its name").meta({ examples: ["Getting started"] }),
    description: z.string().describe("The line under its name; empty for none").meta({ examples: ["The basics, in five minutes."] }),
    icon: z.string().nullable().describe("Its Lucide icon's name, or null for none").meta({ examples: ["rocket"] }),
    ...accessOutput,
    parent: z.string().nullable().describe("The slug of the collection it's in, or null at the top level").meta({ examples: [null] }),
    tab: z
      .string()
      .nullable()
      .describe("The slug of the tab it's in (a collection in another is in its top-level one's), or null if the docs have no tabs")
      .meta({ examples: ["guides"] }),
    order: z.number().int().describe("Its place among its siblings, 0 first: readers list collections in this order").meta({ examples: [0] }),
    articles: z.number().int().describe("How many articles are in it, drafts included (not those in the collections in it)").meta({ examples: [4] }),
  })
  .meta({ id: "Collection", description: "A docs collection: articles grouped under a name, in a tab or in another collection" });

/**
 * Refuses an icon the installed Lucide doesn't have, unless it's the one the collection has
 * (`current`): one Lucide dropped since stays, so it doesn't block saving the collection's other fields.
 */
function checkIcon(icon: string | null | undefined, current: string | null = null) {
  if (icon && icon !== current && !lucideIcon(icon)) {
    throw new OperationError(400, "invalid_input", `No icon named “${icon}”`);
  }
}

const articleSelect = {
  id: true,
  publicId: true,
  slug: true,
  title: true,
  body: true,
  content: true,
  publishedAt: true,
  deletedAt: true,
  showUpdatedDate: true,
  listing: true,
  ...levelSelect,
  customSlug: true,
  description: true,
  keywords: true,
  noindex: true,
  order: true,
  createdAt: true,
  updatedAt: true,
  collection: { select: { slug: true, name: true } },
  changes: { select: { title: true, body: true, content: true, updatedAt: true, collection: { select: { slug: true, name: true } } } },
} as const;
type ArticleRow = Prisma.ArticleGetPayload<{ select: typeof articleSelect }>;

/** `team`: the caller is on the project's team, so it sees the article's unpublished changes. */
/** The project's portal address, for article links. */
const portalOf = async (projectId: string) => portalAddress(await projectSlug(projectId));

function articleView({ changes, ...article }: ArticleRow, portal: string, team: boolean) {
  return {
    id: article.publicId,
    slug: article.slug,
    title: article.title,
    status: article.publishedAt ? ("published" as const) : ("draft" as const),
    publishedAt: article.publishedAt?.toISOString() ?? null,
    showUpdatedDate: article.showUpdatedDate,
    listing: article.listing.toLowerCase() as Listing,
    /** Only in the list of deleted articles. */
    ...(article.deletedAt && { deletedAt: article.deletedAt.toISOString() }),
    collection: article.collection,
    /** Its place among the articles in its collection (or in none): readers list them by this, then by title. */
    order: article.order,
    body: article.body,
    content: displayDoc(article),
    url: `${portal}/help/${article.slug}`,
    /**
     * Only for the team: who can read it (`access`, `groups`; changed at once, like the listing), its
     * settings (`customSlug`: the team set its slug; `description`, `keywords`, `noindex`), and a
     * published article's saved changes that readers don't see yet (null if there are none), until
     * articles.publishChanges or articles.discardChanges.
     */
    ...(team && {
      ...accessView(article),
      customSlug: article.customSlug,
      description: article.description,
      keywords: article.keywords,
      noindex: article.noindex,
      changes: changes && {
        title: changes.title,
        body: changes.body,
        content: displayDoc(changes),
        collection: changes.collection,
        savedAt: changes.updatedAt.toISOString(),
      },
    }),
    createdAt: article.createdAt.toISOString(),
    updatedAt: article.updatedAt.toISOString(),
  };
}

/** A live (not deleted) article. */
const findArticle = (projectId: string, slug: string) =>
  prisma.article.findFirst({ where: { projectId, slug, deletedAt: null }, select: articleSelect });

/**
 * A live article by its ID or slug: an ID (a shape no slug has) by its ID; a slug as the current one,
 * else the article that had it before (its redirect).
 */
/** What picks an article among those a ref names: whether it has a page. */
const candidateSelect = { id: true, listing: true, publishedAt: true } as const;
type Candidate = Prisma.ArticleGetPayload<{ select: typeof candidateSelect }>;

/**
 * The first live article `ref` names that `accept` takes, looked up in order, each step only if the ones before found
 * none: by ID; else its slug, then an old one. In `language`, in its page's order there (/de/help/<ref>, articleNamed):
 * its slug there, its default-language slug, an old slug there, another language's slug (in Settings order), another
 * language's old slug (newest first), and last an old default-language one (which the page reaches after those, movedPage).
 */
async function articleByRef(
  projectId: string,
  ref: string,
  language: string | undefined,
  accept: (candidate: Candidate) => boolean | Promise<boolean>,
  still: Prisma.ArticleWhereInput = {},
): Promise<ArticleRow | null> {
  const live = { projectId, deletedAt: null } as const;
  const where = (filter: Prisma.ArticleWhereInput) => () => prisma.article.findMany({ where: { ...live, ...filter }, select: candidateSelect });
  // ponytail: up to this many articles share a slug across the other languages, as articleNamed's.
  const take = 20;
  const lookups: (() => Promise<Candidate[]>)[] = ARTICLE_ID.test(ref)
    ? [where({ publicId: ref })]
    : [
        ...(language ? [where({ translations: { some: { language, slug: ref } } })] : []),
        where({ slug: ref }),
        ...(language ? [where({ oldSlugs: { some: { language, slug: ref } } })] : []),
        ...(language
          ? [
              () =>
                prisma.articleTranslation
                  .findMany({ where: { projectId, slug: ref, article: live }, orderBy: [{ projectLanguage: { createdAt: "asc" } }, { id: "asc" }], take, select: { article: { select: candidateSelect } } })
                  .then((rows) => rows.map((row) => row.article)),
              () =>
                prisma.articleOldSlug
                  .findMany({ where: { projectId, slug: ref, article: live }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take, select: { article: { select: candidateSelect } } })
                  .then((rows) => rows.flatMap((row) => (row.article ? [row.article] : []))),
            ]
          : []),
        where({ redirects: { some: { projectId, slug: ref } } }),
      ];
  for (const lookup of lookups) {
    for (const found of await lookup()) {
      if (await accept(found)) {
        // Read again with what made it acceptable (`still`): changed between the two reads, it's missing.
        return prisma.article.findFirst({ where: { ...live, ...still, id: found.id }, select: articleSelect });
      }
    }
  }
  return null;
}

/** A live article the team names by its default-language slug or its ID (articleRef). */
export async function teamArticle(projectId: string, slug: string) {
  const article = ARTICLE_ID.test(slug)
    ? await prisma.article.findFirst({ where: { projectId, publicId: slug, deletedAt: null }, select: articleSelect })
    : await findArticle(projectId, slug);
  if (!article) {
    throw new OperationError(404, "not_found", `There's no article “${slug}”`);
  }
  return article;
}

/**
 * The id for a collection slug (null for none, undefined to leave it), only from this project.
 * Read with the project locked, so the collection can't be deleted before the article is saved.
 */
async function collectionId(tx: Prisma.TransactionClient, projectId: string, slug: string | null | undefined) {
  if (slug === undefined || slug === null) {
    return slug;
  }
  const collection = await tx.collection.findUnique({ where: { projectId_slug: { projectId, slug } }, select: { id: true } });
  if (!collection) {
    throw new OperationError(400, "invalid_input", `There's no collection “${slug}”`);
  }
  return collection.id;
}

/** Where an article moving into collection `collectionId` (null: none) goes: last. */
async function lastArticle(tx: Prisma.TransactionClient, projectId: string, collectionId: string | null) {
  const last = await tx.article.aggregate({ where: { projectId, collectionId, deletedAt: null }, _max: { order: true } });
  return (last._max.order ?? -1) + 1;
}

/** Numbers the rows 0, 1, … in the order of `ids`, in one statement. */
async function renumber(tx: Prisma.TransactionClient, table: "article" | "collection" | "docs_tab" | "api_reference", ids: string[]) {
  await tx.$executeRaw`
    UPDATE ${Prisma.raw(`"${table}"`)} t SET "order" = n.place - 1
    FROM unnest(${ids}::text[]) WITH ORDINALITY AS n(id, place)
    WHERE t.id = n.id`;
}

/** `id` at `position` (0 first; past the end or undefined, last) among `siblings`, the others in their order. */
function placed(siblings: { id: string }[], id: string, position: number | undefined) {
  const ids = siblings.map((sibling) => sibling.id).filter((sibling) => sibling !== id);
  ids.splice(Math.min(position ?? ids.length, ids.length), 0, id);
  return ids;
}

/**
 * `slug`, as the team picked it for an article or an API reference (`page`, when it has one): unlike
 * freeDocsSlug, never another one. Refused when it's reserved (an article's) or a tab, collection, API
 * reference or other live article has it. Like freeDocsSlug, call it with the project locked; redirects
 * follow the same way.
 */
export async function customDocsSlug(
  tx: Prisma.TransactionClient,
  projectId: string,
  slug: string,
  page?: { id: string; slug: string },
  kind: "article" | "reference" = "article",
) {
  if (kind === "article" && RESERVED_ARTICLE_SLUGS.includes(slug)) {
    throw new OperationError(400, "invalid_input", `“${slug}” is reserved; pick another`);
  }
  const [taken] = await docsSlugsTaken(tx, projectId, slug, page, { languages: kind === "article" ? "current" : "all" });
  if (taken) {
    throw new OperationError(409, "conflict", `That address is taken by ${taken.kind} “${taken.name}”`);
  }
  return claimDocsSlug(tx, projectId, slug, kind, page);
}

/** Embeds a published article's sections for search, in the background. Never fails the save: search still matches its words. */
export async function indexArticle(articleId: string) {
  try {
    await enqueue("articleChanged", { articleId });
  } catch (error) {
    log.error("Embedding an article for search failed", { articleId, error });
  }
}

async function articleText(input: { body?: string; content?: unknown }, projectId: string) {
  const text = await readContent("article", input, { projectId, maxLength: MAX_ARTICLE_LENGTH });
  if (text.error !== undefined) {
    throw new OperationError(400, "invalid_content", text.error);
  }
  return text;
}

type ArticleText = Awaited<ReturnType<typeof articleText>>;

/** Who a save is by: the person, or the API key's creator. */
const authorOf = (actor: Actor) => actingUserId(actor);

/** Deleted articles after this can still be restored. */
export const restorableSince = () => new Date(Date.now() - DELETED_ARTICLE_DAYS * 24 * 60 * 60 * 1000);

const versionSelect = { title: true, body: true, content: true, collectionId: true } as const;
type Version = Prisma.ArticleRevisionGetPayload<{ select: typeof versionSelect }>;

const newestFirst: Prisma.ArticleRevisionOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];

/** A live (not deleted) article, read again under the project's lock: it may have been retitled, published or deleted since. */
async function lockedArticle(tx: Prisma.TransactionClient, article: { id: string; slug: string }) {
  const current = await tx.article.findFirst({
    where: { id: article.id, deletedAt: null },
    select: { slug: true, customSlug: true, title: true, publishedAt: true, collectionId: true },
  });
  if (!current) {
    throw new OperationError(404, "not_found", `There's no article “${article.slug}”`);
  }
  return current;
}

/**
 * Keeps changes to a published article as unpublished ones, on top of those saved before (the last
 * save wins), so readers keep the published version. Changes that bring it back to the published
 * version are none.
 */
async function keepChanges(tx: Prisma.TransactionClient, articleId: string, changes: Partial<Version>) {
  const { live, saved } = await versions(tx, articleId);
  const next = { ...saved, ...changes };
  const data = { ...next, content: next.content ?? Prisma.DbNull };
  await tx.articleChanges.upsert({ where: { articleId }, create: { articleId, ...data }, update: data });
  // Compared as stored (JSON keys in Postgres' order).
  const kept = await tx.articleChanges.findUniqueOrThrow({ where: { articleId }, select: versionSelect });
  if (isDeepStrictEqual(kept, live)) {
    await tx.articleChanges.delete({ where: { articleId } });
  }
}

/**
 * Saves a new text into a published article's unpublished changes, by `authorId` (null: Autopilot), and records it as
 * a revision: Tuti AI's edits taken out by section (Dismiss, Undo). Call it with the project locked.
 */
export async function keepText(tx: Prisma.TransactionClient, articleId: string, doc: Doc, authorId: string | null) {
  await keepChanges(tx, articleId, { body: toPlainText(doc), content: doc as Prisma.JsonValue });
  await recordRevision(tx, articleId, authorId);
}

/**
 * Refuses a text going live with "[Screenshot: …]" lines in it (a docs agent's draft or edit asks for a picture there,
 * as changelog drafts do; articles.takeScreenshots fills them): readers would see the line. Read under the project's
 * lock, as the text that goes live is.
 */
function refuseScreenshotLines(text: { body: string; content: unknown }) {
  // Anywhere, not only a line of its own a run can fill: one in a step or a sentence would go out just the same.
  const left = markersIn(displayDoc(text), "screenshot");
  if (left.length > 0) {
    throw new OperationError(
      409,
      "markers",
      `Replace or remove ${left.length === 1 ? "the screenshot line" : `the ${left.length} screenshot lines`} in its text first: ${left.join(" ")}`,
    );
  }
}

/**
 * Makes an article's unpublished changes its text: live (`published`, the portal's "Updated" date
 * moves), or its draft's as it's unpublished or deleted, so nothing saved is lost or goes live.
 * Search sections follow once the caller enqueues the article (indexArticle).
 */
async function applyChanges(tx: Prisma.TransactionClient, articleId: string, published: boolean, restoring = false) {
  const changes = await tx.articleChanges.findUnique({ where: { articleId }, select: versionSelect });
  if (!changes) {
    return;
  }
  // Putting back what readers saw a moment ago (Autopilot's Undo) isn't a new text going live.
  if (published && !restoring) {
    refuseScreenshotLines(changes);
  }
  const article = await tx.article.findUniqueOrThrow({ where: { id: articleId }, select: { projectId: true, collectionId: true } });
  await tx.article.update({
    where: { id: articleId },
    data: {
      ...changes,
      content: changes.content ?? Prisma.DbNull,
      ...(published && { revisedAt: new Date() }),
      ...(changes.collectionId !== article.collectionId && { order: await lastArticle(tx, article.projectId, changes.collectionId) }),
    },
  });
  await tx.articleChanges.delete({ where: { articleId } });
}

/**
 * Saves changes to a live article and records them as a revision. Call it with the project locked
 * (lockProject). A draft's text changes at once, and its slug follows its title (unless the team set
 * it). A published one keeps its slug, and its title, text and collection wait as unpublished changes
 * (unless `publish`, which makes them live with any saved before); its listing, who can read it,
 * "Updated" setting and settings (a slug the team sets, `newSlug`; description, keywords, noindex) change at once.
 */
async function saveChanges(
  tx: Prisma.TransactionClient,
  projectId: string,
  article: { id: string; slug: string },
  authorId: string | null,
  changes: {
    title?: string;
    text?: ArticleText;
    collectionId?: string | null;
    showUpdatedDate?: boolean;
    listing?: ArticleListing;
    access?: Awaited<ReturnType<typeof accessChange>>;
    /** A slug the team sets; null: back to one from the title (only a draft's then changes). */
    newSlug?: string | null;
    description?: string;
    keywords?: string[];
    noindex?: boolean;
    /** The text the editor sent, when `text` is it merged onto a newer version (kept on the revision: sentContent). */
    sent?: Doc;
  },
  publish = false,
  /** Publishing text that was live a moment ago (articles.update's `restoring`): never refused for the plan's limit. */
  restoring = false,
) {
  const current = await lockedArticle(tx, article);
  const { title, text, collectionId, showUpdatedDate, listing, access, newSlug, description, keywords, noindex } = changes;
  const version = {
    ...(title !== undefined && { title }),
    ...(text && { body: text.text, content: text.doc }),
    ...(collectionId !== undefined && { collectionId }),
  };
  const data: Prisma.ArticleUncheckedUpdateInput = {
    ...(showUpdatedDate !== undefined && { showUpdatedDate }),
    ...(listing !== undefined && { listing }),
    ...(access && { access: access.access, noAccess: access.noAccess, ...(access.groups && { groups: { deleteMany: {}, create: access.groups } }) }),
    ...(description !== undefined && { description }),
    ...(keywords !== undefined && { keywords }),
    ...(noindex !== undefined && { noindex }),
  };
  const page = { id: article.id, slug: current.slug };
  if (newSlug) {
    Object.assign(data, { customSlug: true, slug: await customDocsSlug(tx, projectId, newSlug, page) });
  } else if (newSlug === null) {
    data.customSlug = false;
  }
  if (current.publishedAt) {
    if (Object.keys(version).length > 0) {
      await keepChanges(tx, article.id, version);
    }
    // Tuti AI's edits waiting in the changes go live with them: approved. Only while the plan has room for the
    // project's published articles (a project past it, after a downgrade, saves but publishes nothing).
    if (publish && (await tx.articleChanges.count({ where: { articleId: article.id } }))) {
      if (!restoring) {
        await requireArticleRoom(tx, projectId);
      }
      await settleWaitingEdits(tx, article.id, "APPLIED", authorId);
      await applyChanges(tx, article.id, true, restoring);
    }
  } else {
    const retitled = title !== undefined && title !== current.title;
    const moved = collectionId !== undefined && collectionId !== current.collectionId;
    // Its slug follows its title, unless the team set it (now, or before and not turned off).
    const followsTitle = newSlug === null ? current.customSlug || retitled : newSlug === undefined && !current.customSlug && retitled;
    Object.assign(
      data,
      version,
      followsTitle && { slug: await freeDocsSlug(tx, projectId, title ?? current.title, "article", page) },
      moved && { order: await lastArticle(tx, projectId, collectionId) },
    );
  }
  // Only when something on the article changes: its updatedAt is the sitemap's lastmod.
  if (Object.keys(data).length > 0) {
    await tx.article.update({ where: { id: article.id }, data });
  }
  if (text) {
    await attachMedia(tx, projectId, text.mediaIds);
  }
  await recordRevision(tx, article.id, authorId, changes.sent);
  return tx.article.findUniqueOrThrow({ where: { id: article.id }, select: articleSelect });
}

/**
 * The text a save writes (`text`, made on version `revision`), checked against what was saved since. Someone else's
 * text saved since: refused (409). Only Tuti AI's edits (tagged revisions) since, or saves that didn't change the
 * text (its title, its collection), and the edits changed other sections than `text` did: `text` applied by section
 * onto the newest. The same section: refused, saying so (the editor keeps its text and shows the newest beside it).
 * With `seen` (the newest version shown after such a refusal, still the newest): `text` applied by section onto it,
 * winning in the sections both changed, and the edits it writes over dismissed. No `revision` for a new text while
 * edits wait in the changes: refused. Call it with the project locked.
 */
async function textOnNewest(
  tx: Prisma.TransactionClient,
  articleId: string,
  text: ArticleText | undefined,
  {
    revision,
    seen,
    own: claimedOwn,
    by,
    fields = {},
    publish = false,
    edited,
  }: { revision: string | undefined; seen: string | undefined; own?: string; by: string | null; fields?: Fields; publish?: boolean; edited?: string[] },
): Promise<{ text: ArticleText | undefined; merged: boolean; fields: Fields }> {
  if (revision === undefined) {
    // No version it was made on (an editor on an article saved before revisions existed), having seen the newest after
    // the refusal below: it goes in whole, and the edits it writes over are dismissed.
    if (text && seen !== undefined && seen === (await tx.articleRevision.findFirst({ where: { articleId }, orderBy: newestFirst, select: { id: true } }))?.id) {
      await dismissTakenOut(tx, articleId, text.doc, by, { reason: "Replaced in the editor" });
      return { text, merged: false, fields };
    }
    // A new text, or publishing (Tuti AI's edits would go live as approved by someone who didn't say they saw them).
    if ((text || publish) && (await editsInChanges(articleId, tx)).length > 0) {
      throw new OperationError(
        409,
        "revision_required",
        "Tuti AI's edits wait in this article's unpublished changes: save with the version your text was made on (`revision`, from articles.revisions), so they aren't overwritten",
      );
    }
    return { text, merged: false, fields };
  }
  const newest = await tx.articleRevision.findFirst({ where: { articleId }, orderBy: newestFirst, select: { id: true } });
  if (newest?.id === revision) {
    // Made on the newest: the saver had Tuti AI's edits in front of them, so a change to one's sections is a
    // teammate's edit on top of it, as V3 has it: the edit keeps waiting ("Its article has a teammate's unpublished
    // edit"), and Approve publishes them together. Only a save that saw the newest after a refusal (below) replaces one.
    return { text, merged: false, fields };
  }
  const changed = new OperationError(409, "changed", "The article was saved again since. Reload it to see the changes.");
  const oursWin = seen !== undefined && seen === newest?.id;
  const on = await tx.articleRevision.findFirst({ where: { id: revision, articleId }, select: { body: true, content: true, createdAt: true, id: true, title: true, collectionId: true } });
  const saved = await tx.article.findUniqueOrThrow({
    where: { id: articleId },
    select: { publishedAt: true, title: true, collectionId: true, body: true, content: true, changes: { select: { title: true, collectionId: true, body: true, content: true } } },
  });
  // Publishing (a published article: on a draft it's ignored) goes only through a version the saver saw: made on the
  // newest, or having seen it after a refusal.
  if (publish && saved.publishedAt && !oursWin) {
    throw changed;
  }
  const latest = saved.changes ?? saved;
  if (!on) {
    // The version it was made on is gone (pruned): having seen the newest after the refusal, it goes in whole, and the
    // edits it writes over are dismissed; else refused, to show the newest.
    if (oursWin && text) {
      await dismissTakenOut(tx, articleId, text.doc, by, { reason: "Replaced in the editor" });
      return { text, merged: false, fields };
    }
    throw changed;
  }
  // `own` only as it says: a revision of this article, saved by this saver, after the version the save was made on. Any
  // other (a teammate's, or made up) is ignored, so it can't skip the checks on someone else's changes.
  const ownRow =
    claimedOwn && by
      ? await tx.articleRevision.findFirst({
          where: { id: claimedOwn, articleId, authorId: by, OR: [{ createdAt: { gt: on.createdAt } }, { createdAt: on.createdAt, id: { gt: on.id } }] },
          select: { title: true, collectionId: true, body: true, content: true, createdAt: true, id: true, sentContent: true },
        })
      : null;
  // The title and collection. The editor's save after its own (`own`), or one that saw the newest: as sent, and only if
  // sent (the editor sends those its user changed since it opened or last saved; a change back to how it opened counts),
  // but after `own` someone else's different change to it is refused. Otherwise three ways against the version it was
  // made on: sent as at that version, the newest stays (a teammate's rename since kept); changed by both differently,
  // refused.
  const placed: Fields = {};
  for (const field of ["title", "collectionId"] as const) {
    const sent = fields[field];
    if (sent === undefined) {
      continue;
    }
    if (!oursWin && ownRow) {
      if (latest[field] !== ownRow[field] && latest[field] !== sent) {
        throw changed;
      }
    } else if (!oursWin) {
      if (sent === on[field]) {
        continue;
      }
      if (latest[field] !== on[field] && latest[field] !== sent) {
        throw changed;
      }
    }
    Object.assign(placed, { [field]: sent });
  }
  const autopilotChanged = new OperationError(
    409,
    "autopilot_changed",
    "Tuti AI changed the same part of the article since you opened it. Your text is kept: compare it with the newest version, then save again.",
  );
  if (edited && text) {
    // The editor's save: it says which sections its user changed (`edited`, by key) since it last had the text. Only
    // those replace the newest's, the rest staying as they are now (whoever changed them); one someone changed since the
    // editor had it is refused, unless the save saw the newest after a refusal (then it's theirs). How each section was
    // is read here, never taken from the save: after its own save that merged (`own`), the text it sent then (kept on
    // that revision), else the version it was made on. Others' sections that save merged in aren't in the editor's
    // text, so writing over them is a conflict. (An `own` with no text kept: the version it was made on, with the
    // sections the saver's own saves since wrote.)
    let then = storedArticle(docOf(on));
    if (ownRow?.sentContent) {
      then = storedArticle(ownRow.sentContent as Doc);
    } else if (ownRow) {
      const ownSaves = await tx.articleRevision.findMany({
        where: {
          articleId,
          AND: [
            { OR: [{ createdAt: { gt: on.createdAt } }, { createdAt: on.createdAt, id: { gt: on.id } }] },
            { OR: [{ createdAt: { lt: ownRow.createdAt } }, { createdAt: ownRow.createdAt, id: { lte: ownRow.id } }] },
          ],
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { authorId: true, codeChangeActionId: true, body: true, content: true },
      });
      let previous = then;
      for (const one of ownSaves) {
        const doc = storedArticle(docOf(one));
        if (one.authorId === by && one.codeChangeActionId === null) {
          const own = changedSections(previous, doc);
          const had = new Map(keyed(then));
          // One that moved sections around: in its order (its own sections as it wrote them, the rest as the editor had them).
          then = sameOrder(previous, doc)
            ? withSectionsOf(then, doc, own)
            : { type: "doc", content: keyed(doc).flatMap(([key, blocks]) => (own.has(key) || !had.has(key) ? blocks : had.get(key)!)) };
        }
        previous = doc;
      }
    }
    const now = storedArticle(docOf(latest));
    // Refused, saying who changed the sections that clash: the last change to each since the version it was made on,
    // Autopilot's (its edit, or the base one recorded as it landed, by nobody) unless someone saved one of them. A save
    // by nobody that no edit is based on is someone's (an API key whose creator has since gone).
    const refused = async (clashing: Set<string>) => {
      const revisions = await tx.articleRevision.findMany({
        where: { articleId, OR: [{ createdAt: { gt: on.createdAt } }, { createdAt: on.createdAt, id: { gt: on.id } }] },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, authorId: true, codeChangeActionId: true, basedOnId: true, body: true, content: true },
      });
      const autopilots = new Map<string, boolean>();
      let previous = storedArticle(docOf(on));
      for (const one of revisions) {
        const doc = storedArticle(docOf(one));
        const autopilot = one.codeChangeActionId !== null || (one.authorId === null && revisions.some((edit) => edit.codeChangeActionId && edit.basedOnId === one.id));
        changedSections(previous, doc).forEach((key) => clashing.has(key) && autopilots.set(key, autopilot));
        previous = doc;
      }
      return [...autopilots.values()].every(Boolean) && autopilots.size > 0 ? autopilotChanged : changed;
    };
    let merged: Doc;
    if (!sameOrder(then, text.doc)) {
      // Sections moved around: no merge by section keeps that, so the text goes in whole, refused if anything changed
      // since (unless it saw the newest).
      if (!oursWin && !sameDoc(then, now)) {
        throw await refused(changedSections(then, now));
      }
      merged = text.doc;
    } else {
      const [atThen, atNow, atText] = [new Map(keyed(then)), new Map(keyed(now)), new Map(keyed(text.doc))];
      const clashing = edited.filter((key) => !sameSection(atNow.get(key), atThen.get(key)) && !sameSection(atNow.get(key), atText.get(key)));
      if (!oursWin && clashing.length > 0) {
        throw await refused(new Set(clashing));
      }
      merged = withSectionsOf(now, text.doc, new Set(edited));
    }
    // Edits it writes over are dismissed: any, after it saw the newest; else only those that landed since the version it
    // last had (`own`, else the one it was made on: none, as the check above refuses that, a guard). One it had in its
    // text stays waiting under its change, a teammate's edit on top of it, as V3 has it (and as a save made on the
    // newest does).
    const had = ownRow ?? on;
    const edits = await editsInChanges(articleId, tx);
    const unseen = edits.filter((edit) => edit.createdAt > had.createdAt || (edit.createdAt.getTime() === had.createdAt.getTime() && edit.revisionId > had.id));
    await dismissTakenOut(tx, articleId, merged, by, { reason: "Replaced in the editor", edits: oursWin ? edits : unseen });
    return { text: { ...text, doc: merged, text: toPlainText(merged) }, merged: !sameDoc(merged, text.doc), fields: placed };
  }
  // Otherwise (an API caller), by version: every save since must be one of Tuti AI's edits (or the base it recorded as
  // it landed, by nobody), or one that left the text as it was; anyone else's text is the usual 409.
  if (!oursWin) {
    const since = await tx.articleRevision.findMany({
      where: { articleId, OR: [{ createdAt: { gt: on.createdAt } }, { createdAt: on.createdAt, id: { gt: on.id } }] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, codeChangeActionId: true, basedOnId: true, authorId: true, body: true, content: true },
    });
    let before = docOf(on);
    for (const one of since) {
      const doc = docOf(one);
      const autopilots = one.codeChangeActionId !== null || (one.authorId === null && since.some((edit) => edit.codeChangeActionId && edit.basedOnId === one.id));
      if (!autopilots && !sameDoc(doc, before)) {
        throw changed;
      }
      before = doc;
    }
  }
  if (!text) {
    return { text, merged: false, fields: placed };
  }
  const now = docOf(latest);
  // Having seen the newest, text that moves sections around (no merge by section keeps that) goes in whole.
  const merged = mergeSections(docOf(on), text.doc, now, { oursWin }) ?? (oursWin ? text.doc : null);
  if (!merged) {
    throw autopilotChanged;
  }
  if (oursWin) {
    await dismissTakenOut(tx, articleId, merged, by, { reason: "Replaced in the editor" });
  }
  return { text: { ...text, doc: merged, text: toPlainText(merged) }, merged: !sameDoc(merged, text.doc), fields: placed };
}

/** A save's title and collection (null: none), as `textOnNewest` merges them with what was saved since. */
type Fields = { title?: string; collectionId?: string | null };

/** What Restore says first when a version takes out edits waiting in the changes, naming them. */
export const takesOutMessage = (taken: { number: number | null }[]) => {
  const numbers = taken.map(editName);
  return `Restoring this version takes out ${numbers.length === 1 ? `${numbers[0]}'s edit, which waits` : `the edits of ${numbers.join(", ")}, which wait`} in the unpublished changes: ${numbers.length === 1 ? "it's" : "they're"} dismissed if you restore it`;
};

/** The edits waiting in article `slug`'s changes that restoring its version `revision` would take out, for Restore to confirm by name. */
export async function restoreTakesOut(projectId: string, slug: string, revision: string): Promise<TaggedEdit[]> {
  const found = await prisma.articleRevision.findFirst({
    // As articles.restore finds it: a deleted article's versions too.
    where: { id: revision, article: { projectId, slug, OR: [{ deletedAt: null }, { deletedAt: { gte: restorableSince() } }] } },
    select: { articleId: true, body: true, content: true },
  });
  if (!found) {
    return [];
  }
  // The newest text and the edits in it read together, under the project's lock (as an edit lands under it): one
  // landing between the two reads can't be judged against the text before it.
  return prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    const now = await newestText(found.articleId, tx);
    return (await editsInChanges(found.articleId, tx)).filter((edit) => !keepsEdit(edit, docOf(found), now, { any: true }));
  });
}

/**
 * An article's revisions its project's plan hides from its team: past its newest articleVersionsKept, but not those
 * Tuti AI's edits still use (revisionsPast). They stay stored until the plan is back or they're past articleVersionsStored.
 */
async function hiddenRevisions(articleId: string) {
  const { project } = await prisma.article.findUniqueOrThrow({ where: { id: articleId }, select: { project: { select: { plan: true } } } });
  return revisionsPast(prisma, articleId, articleVersionsKept(project.plan));
}

/** An article's revisions its team sees, newest (the current version) first. */
export async function articleRevisions(articleId: string) {
  return prisma.articleRevision.findMany({
    where: { articleId, id: { notIn: await hiddenRevisions(articleId) } },
    orderBy: newestFirst,
    select: {
      id: true,
      title: true,
      body: true,
      content: true,
      createdAt: true,
      collection: { select: { slug: true, name: true } },
      author: { select: { name: true } },
    },
  });
}

export const listArticles = defineOperation({
  name: "articles.list",
  title: "List articles",
  summary: "List docs articles, a page at a time: published ones by title, or for the team its drafts or the deleted articles it can still restore",
  method: "GET",
  path: "/articles",
  scope: "read",
  access: "anyone",
  input: z.object({
    status: z
      .enum(["published", "draft", "deleted"])
      .default("published")
      .describe(
        `\`published\` (the default): by title, those listed everywhere (the team sees every listing); \`draft\`: the team's drafts, latest edited first; \`deleted\`: those the team can still restore (for ${DELETED_ARTICLE_DAYS} days), latest deleted first. Only the team sees drafts and deleted ones`,
      ),
    limit: z.coerce.number().int().min(1).max(100).default(50).describe("How many to return, 1 to 100 (default 50)"),
    cursor: z.coerce.number().int().min(0).default(0).describe("Where to start: the `nextCursor` of the page before"),
  }),
  output: z
    .object({
      articles: z.array(articleOutput).describe("The articles on this page"),
      nextCursor: z.string().nullable().describe("Send it as `cursor` for the next page; null when there are no more").meta({ examples: ["20"] }),
    })
    .describe("A page of articles"),
  example: { status: "published", limit: 20 },
  run: async ({ actor, projectId }, input) => {
    const team = await isTeam(actor, projectId);
    if (input.status !== "published" && !team) {
      throw new OperationError(403, "forbidden", `Only the project's team sees ${input.status === "draft" ? "drafts" : "deleted articles"}`);
    }
    const query: Record<typeof input.status, Pick<Prisma.ArticleFindManyArgs, "where" | "orderBy">> = {
      // Like the portal's lists, but the team sees unlisted, hidden and AI-only ones too.
      // Not the ones for readers the caller isn't (signed-in readers, some groups), by the article, its collections or its tab.
      published: {
        where: team ? { publishedAt: { not: null }, deletedAt: null } : { ...listedArticle, ...(await readableArticle(projectId, await actorReader(actor, projectId))) },
        orderBy: [{ title: "asc" }, { slug: "asc" }],
      },
      draft: { where: { publishedAt: null, deletedAt: null }, orderBy: [{ updatedAt: "desc" }, { slug: "asc" }] },
      deleted: { where: { deletedAt: { gte: restorableSince() } }, orderBy: [{ deletedAt: "desc" }, { slug: "asc" }] },
    };
    const articles = await prisma.article.findMany({
      where: { projectId, ...query[input.status].where },
      orderBy: query[input.status].orderBy,
      skip: input.cursor,
      take: input.limit + 1,
      select: articleSelect,
    });
    const portal = await portalOf(projectId);
    return {
      articles: articles.slice(0, input.limit).map((article) => articleView(article, portal, team)),
      nextCursor: articles.length > input.limit ? String(input.cursor + input.limit) : null,
    };
  },
});

export const getArticle = defineOperation({
  name: "articles.get",
  title: "Get an article",
  summary:
    "Get a docs article by its ID or its slug (an old slug too). Drafts, hidden and AI-only articles only for the team, which also gets its unpublished `changes`",
  method: "GET",
  path: "/articles/{slug}",
  scope: "read",
  access: "anyone",
  input: z.object({
    slug: slug
      .describe("The article's ID (`a_…`, from its `id`), or its slug: the end of its address, /help/<slug>, or one it had before; with `language`, its slug in that language too")
      .meta({ examples: ["a_7k2m9x4p", "getting-started"] }),
    language: languageField.describe(
      "One of the portal's languages (its code): the article in it where it's translated (its current version there, marked with `language`), else the default language's; its `url` at its page there either way. Without it, the default language's",
    ),
  }),
  output: articleOutput.describe("The article"),
  run: async ({ actor, projectId }, input) => {
    // Checked first: a language the portal doesn't serve is refused whatever the slug.
    const language = await apiLanguage(projectId, input.language);
    const team = await isTeam(actor, projectId);
    // As its page decides (articleNamed): the first candidate with a page (not a draft, hidden or AI only) that the reader
    // reads or is shown with a lock; one hidden from them is passed over, as if it weren't there (the page shows the next).
    // A locked one is missing here: the API gives no locked view.
    const reader = team ? null : await actorReader(actor, projectId);
    const seen = new Map<string, "read" | "locked" | null>();
    // Still served as it's read in full: unpublished or hidden meanwhile, it's missing, never its draft text to a reader.
    const stillServed: Prisma.ArticleWhereInput = team ? {} : { publishedAt: { not: null }, listing: { in: SERVED } };
    const article = await articleByRef(projectId, input.slug, language?.code, async (candidate) => {
      if (team) {
        return true;
      }
      if (!candidate.publishedAt || !SERVED.includes(candidate.listing)) {
        return false;
      }
      seen.set(candidate.id, await articleSeenAs(projectId, candidate.id, reader));
      return seen.get(candidate.id) !== null;
    }, stillServed);
    if (!article || (!team && seen.get(article.id) !== "read")) {
      throw new OperationError(404, "not_found", `There's no article “${input.slug}”`);
    }
    const portal = await portalOf(projectId);
    const view = articleView(article, portal, team);
    if (!language) {
      return view;
    }
    // Its version there while it's current (as its page there reads); else the default language's, at its page there.
    const version = (await currentVersions([article], [language.code])).get(article.id)?.[0];
    // A version not named yet is served at the default language's slug.
    const own = version?.slug ?? article.slug;
    return version
      ? {
          ...view,
          slug: own,
          title: version.title,
          body: version.body,
          content: displayDoc(version),
          url: `${portal}${language.prefix}/help/${own}`,
          language: version.language,
        }
      : { ...view, url: `${portal}${language.prefix}/help/${article.slug}` };
  },
});

export const searchArticles = defineOperation({
  name: "articles.search",
  title: "Search articles",
  summary: "Search the published docs articles: best matches first, at most `limit`, each with the passage that matched",
  method: "GET",
  path: "/search/articles",
  scope: "read",
  access: "anyone",
  input: z.object({
    q: z
      .string()
      .trim()
      .min(1, "Type something to search for")
      .max(200)
      .describe("What to search for, up to 200 characters. Each word also matches the words it starts (\"sig\" finds \"signing\"), so it works as someone types"),
    limit: z.coerce.number().int().min(1).max(20).default(10).describe("How many results at most, 1 to 20 (default 10)"),
    language: languageField,
  }),
  output: z
    .object({
      results: z
        .array(
          z.object({
            slug: z
              .string()
              .describe("The article's slug; one found by its translation (marked with its `language`), its slug in that language (the end of `url`)")
              .meta({ examples: ["invite-your-team"] }),
            title: z.string().describe("The article's title").meta({ examples: ["Invite your team"] }),
            snippet: z.string().describe("The passage that matched").meta({ examples: ["Owners and admins invite teammates from the Team page."] }),
            url: z.string().describe("The article's page on the portal (in `language`, where one was asked for)").meta({ examples: ["https://help.example.com/help/invite-your-team"] }),
            language: z.string().optional().describe("The language its title and snippet are in, where it was found by its translation; none for the default language's").meta({ examples: ["de"] }),
          }),
        )
        .describe("The articles found, best matches first"),
    })
    .describe("What the search found"),
  example: { q: "invite my team", limit: 5 },
  run: async ({ actor, projectId }, input) => {
    const language = await apiLanguage(projectId, input.language);
    const page = { language: language?.code ?? null, prefix: language?.prefix ?? "" } as const;
    const [results, portal] = await Promise.all([searchFor(projectId, input.q, input.limit, await actorReader(actor, projectId), { page, ownSlugs: true }), portalOf(projectId)]);
    return { results: results.map(({ lang, ...result }) => ({ ...result, url: `${portal}${page.prefix}/help/${result.slug}`, ...(lang && { language: lang }) })) };
  },
});

export const createArticle = defineOperation({
  name: "articles.create",
  title: "Create an article",
  summary: "Write a docs article: a draft until it's published (articles.publish). Who can read it once it's published is on top of its collection and tab",
  method: "POST",
  path: "/articles",
  scope: "write",
  access: "team",
  errors: [402, 409],
  input: z.object({
    ...articleFields,
    ...accessFields,
    slug: customSlug
      .optional()
      .describe(
        "The end of its address (/help/<slug>) instead of one from the title: lowercase letters, digits and hyphens. Refused (409) if it's taken; never changed when the title is (articles.update's `newSlug` changes it)",
      )
      .meta({ examples: ["getting-started"] }),
  }),
  output: articleOutput.describe("The article, as a draft"),
  example: { title: "Getting started", body: "Create a board, then share your portal.", collection: "basics" },
  run: async ({ actor, projectId }, input) => {
    // Before anything is written: a lookup failing after would fail a request that did its work.
    const portal = await portalOf(projectId);
    const text = await articleText(input, projectId);
    const article = await saving(() =>
      prisma.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        const collection = await collectionId(tx, projectId, input.collection);
        const access = await accessChange(tx, projectId, input);
        const created = await tx.article.create({
          data: {
            projectId,
            ...(input.slug
              ? { slug: await customDocsSlug(tx, projectId, input.slug), customSlug: true }
              : { slug: await freeDocsSlug(tx, projectId, input.title, "article") }),
            title: input.title,
            body: text.text,
            content: text.doc,
            collectionId: collection ?? null,
            order: await lastArticle(tx, projectId, collection ?? null),
            showUpdatedDate: input.showUpdatedDate,
            listing: input.listing && toListing(input.listing),
            ...(access && { access: access.access, noAccess: access.noAccess, groups: { create: access.groups ?? [] } }),
            description: input.description,
            keywords: input.keywords,
            noindex: input.noindex,
            createdById: authorOf(actor),
          },
          select: articleSelect,
        });
        await attachMedia(tx, projectId, text.mediaIds);
        await recordRevision(tx, created.id, authorOf(actor));
        return created;
      }),
    );
    return articleView(article, portal, true);
  },
});

const updateInput = z.object({
  slug: articleRef,
  ...articleFields,
  ...accessFields,
  title: articleFields.title.optional(),
  listing: articleFields.listing.describe(
    "Where it's served: `everywhere`, `unlisted` (readable at its link, in no list or search; Tuti AI cites it), `hidden` (nowhere public) or `ai_only` (only a source for Tuti AI). Changes at once, on a published article too",
  ),
  newSlug: customSlug
    .nullable()
    .optional()
    .describe(
      "Sets a new end of its address, by you (as `slug` in articles.create), on a published article too: the old address redirects. Null goes back to one from the title: a draft's follows it again; a published one keeps the one it has",
    )
    .meta({ examples: ["invite-your-team"] }),
  publish: z
    .boolean()
    .optional()
    .describe("On a published article: make the changes live at once, with any saved before, instead of keeping them unpublished (refused, 402, past the plan's limit; saving alone always works). Ignored on a draft"),
  revision: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The version (its id from articles.revisions) the change was made on. Someone's text saved since: a 409, except that a text made before Tuti AI's edits saved since is applied by section onto the newest when they changed other sections (the same section: a 409). A title or collection sent as it was at that version keeps the newest; one changed since by someone else too is a 409. With `publish: true` on a published article it must be the newest (else a 409): publishing goes only through a version you saw. Required for a new text, or to publish, while Tuti AI's edits wait in the article's unpublished changes (without it, a 409), so they're never overwritten or published unseen",
    )
    .meta({ examples: ["cm3x9a1b2c3d4e5f6g7h8i9j0"] }),
  seen: z
    .string()
    .min(1)
    .optional()
    .describe(
      "After such a 409: the newest version you were shown (still the newest). The text is applied by section onto it, yours where you both changed a section (merged by hand), and Tuti AI's edits it writes over are dismissed",
    ),
  own: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The version an earlier save of this same text left (its `revision` in that save's result), when that save merged it onto Tuti AI's edits: it's the saver's own, not someone else's, so later edits are layered onto it by section",
    ),
  edited: z
    .array(z.string().max(2_000))
    .max(1_000)
    .optional()
    .describe(
      "The editor's: the sections of the text its user changed since the version it last had (`own`, else `revision`), by key (a heading's text and how often it came before). Only those replace the newest text's; one someone changed since that version is a 409 (unless `seen` is the newest), and so is text that moves sections around. Without it, the text is merged by version",
    ),
});

export const updateArticle = defineOperation({
  name: "articles.update",
  title: "Update an article",
  summary:
    "Change a docs article; each save is kept as a version (articles.revisions). On a published one, title, text and collection wait as unpublished `changes` until articles.publishChanges or `publish: true` (refused, 402 `article_limit`, past the plan's limit); the rest, settings included, change at once",
  method: "PATCH",
  path: "/articles/{slug}",
  scope: "write",
  access: "team",
  errors: [402, 409],
  input: updateInput,
  output: articleOutput
    .extend({
      revision: z
        .string()
        .nullable()
        .describe("The version this save left newest (its id from articles.revisions): send it as `revision` with the next save of this text")
        .meta({ examples: ["cm3x9a1b2c3d4e5f6g7h8i9j1"] }),
      merged: z
        .boolean()
        .describe("Whether the text was applied by section onto a newer version than `revision` said (changes saved since, Tuti AI's edits or someone's): the text saved isn't the one sent")
        .meta({ examples: [false] }),
      newVersion: z
        .boolean()
        .describe("Whether it made a new version: not when the text, title and collection it leaves are the newest's as they were (nothing changed)")
        .meta({ examples: [true] }),
    })
    .describe("The article as saved, with the version it left"),
  example: { body: "Owners and admins invite from the Team page.", publish: true, revision: "cm3x9a1b2c3d4e5f6g7h8i9j0" },
  run: saveArticle,
});

/**
 * articles.update. `restoring`: the text going live is what readers saw a moment ago, put back (Autopilot's Undo), so the
 * plan's limit on published articles doesn't keep the text it takes out live.
 */
export async function saveArticle(
  { actor, projectId }: { actor: Actor; projectId: string },
  input: z.infer<typeof updateInput>,
  { restoring = false } = {},
) {
  // Looked up before writing, like articles.create.
  const portal = await portalOf(projectId);
  const article = await teamArticle(projectId, input.slug);
  const given = input.body !== undefined || input.content !== undefined ? await articleText(input, projectId) : undefined;
  const updated = await saving(() =>
    prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const sent = { title: input.title, collectionId: await collectionId(tx, projectId, input.collection) };
      const { text, merged, fields } = await textOnNewest(tx, article.id, given, {
        revision: input.revision,
        seen: input.seen,
        own: input.own,
        by: authorOf(actor),
        fields: sent,
        publish: input.publish ?? false,
        edited: input.edited,
      });
      const before = await tx.articleRevision.findFirst({ where: { articleId: article.id }, orderBy: newestFirst, select: { id: true } });
      const saved = await saveChanges(
        tx,
        projectId,
        article,
        authorOf(actor),
        {
          title: fields.title,
          text,
          collectionId: fields.collectionId,
          showUpdatedDate: input.showUpdatedDate,
          listing: input.listing && toListing(input.listing),
          access: await accessChange(tx, projectId, input),
          newSlug: input.newSlug,
          description: input.description,
          keywords: input.keywords,
          noindex: input.noindex,
          ...(merged && input.edited && given && { sent: given.doc }),
        },
        input.publish,
        restoring,
      );
      // The version saved, read under the same lock: what the next save of this text is made on.
      const revision = await tx.articleRevision.findFirst({ where: { articleId: article.id }, orderBy: newestFirst, select: { id: true } });
      return { saved, revision, merged, newVersion: revision?.id !== before?.id };
    }),
  );
  // Keywords are embedded with the text (the job skips an article whose embedded text is the same).
  if (updated.saved.publishedAt && (input.publish || input.keywords !== undefined)) {
    await indexArticle(updated.saved.id);
  }
  return {
    ...articleView(updated.saved, portal, true),
    /** The version this save left newest (its id from articles.revisions). */
    revision: updated.revision?.id ?? null,
    /** Whether the text was applied by section onto a newer version than `revision` said (changes saved since, Tuti AI's edits or someone's): the text saved isn't the one sent. */
    merged: updated.merged,
    /**
     * Whether it made a new version: not when the text, title and collection it leaves are the newest's as they were
     * (nothing changed, so a review of the newest, or its email's Approve, still holds; an editor goes on as it was).
     */
    newVersion: updated.newVersion,
  };
}

export const listRevisions = defineOperation({
  name: "articles.revisions",
  title: "List an article's versions",
  summary: `List a docs article's saved versions, newest (the current one) first: the latest ${ARTICLE_REVISIONS_KEPT}, or on tuti.so as many as the project's plan includes`,
  method: "GET",
  path: "/articles/{slug}/revisions",
  scope: "read",
  access: "team",
  input: z.object({ slug: articleRef }),
  output: z
    .object({
      revisions: z
        .array(
          z.object({
            id: z.string().describe("The version's id: for articles.restore, and `revision` in articles.update and articles.publish").meta({ examples: ["cm3x9a1b2c3d4e5f6g7h8i9j0"] }),
            title: z.string().describe("Its title then").meta({ examples: ["Getting started"] }),
            body: z.string().describe("Its text then, as plain text").meta({ examples: ["Create a board, then share your portal."] }),
            collection: collectionRef.describe("Its collection then, or null for none").meta({ examples: [{ slug: "basics", name: "Basics" }] }),
            author: z
              .object({ name: z.string().describe("Their name").meta({ examples: ["Ada Admin"] }) })
              .nullable()
              .describe("Who saved it; null for Tuti AI, or someone no longer there")
              .meta({ examples: [{ name: "Ada Admin" }] }),
            createdAt: isoTime("When it was saved"),
            current: z.boolean().describe("Whether it's the current version: the first one").meta({ examples: [true] }),
          }),
        )
        .describe("The versions, newest first"),
    })
    .describe("The article's saved versions"),
  run: async ({ projectId }, input) => {
    const article = await teamArticle(projectId, input.slug);
    const revisions = await articleRevisions(article.id);
    return {
      revisions: revisions.map((revision, index) => ({
        id: revision.id,
        title: revision.title,
        body: revision.body,
        collection: revision.collection,
        author: revision.author,
        createdAt: revision.createdAt.toISOString(),
        current: index === 0,
      })),
    };
  },
});

export const restoreArticle = defineOperation({
  name: "articles.restore",
  title: "Restore an article",
  summary:
    "Restore a deleted docs article, or bring back one of its versions. A version that takes out Tuti AI's edits waiting in the article's unpublished changes is refused (409 `edits_waiting`, naming them) unless `dismissEdits` lists them",
  method: "POST",
  path: "/articles/{slug}/restore",
  scope: "write",
  access: "team",
  errors: [409],
  input: z.object({
    slug: articleRef,
    revision: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe(
        `The version to bring back (its id from articles.revisions): it becomes the current one, saved as a new version (on a published article, as unpublished \`changes\`, like any save). Left out, the article most recently deleted with this slug (in the last ${DELETED_ARTICLE_DAYS} days) comes back as a draft, under the same slug unless a tab, a collection or another article has taken it (then the next free one)`,
      )
      .meta({ examples: ["cm3x9a1b2c3d4e5f6g7h8i9j0"] }),
    // (As many as can wait on one article, generously: a bound, not a limit anyone meets.)
    dismissEdits: z
      .array(z.string().min(1).max(100))
      .max(1_000)
      .optional()
      .describe(
        "Tuti AI's edits to dismiss with it, by their update ids as given in the 409 naming them: those waiting in the article's unpublished changes that the version takes out. They're dismissed with it. One it takes out that isn't listed (landed since, say) is a 409 naming them again",
      ),
  }),
  output: articleOutput.describe("The article restored"),
  run: async ({ actor, projectId }, input) => {
    // Looked up before writing, like articles.create.
    const portal = await portalOf(projectId);
    // By its slug, or by its ID (an article keeps it, deleted too).
    const named = ARTICLE_ID.test(input.slug) ? { publicId: input.slug } : { slug: input.slug };
    const restorable = { projectId, ...named, OR: [{ deletedAt: null }, { deletedAt: { gte: restorableSince() } }] };
    let article: { id: string; slug: string; deletedAt: Date | null } | null;
    let version: (Prisma.ArticleRevisionGetPayload<{ select: typeof versionSelect }> & { text: ArticleText }) | undefined;
    if (input.revision !== undefined) {
      const revision = await prisma.articleRevision.findFirst({
        where: { id: input.revision, article: restorable },
        select: { ...versionSelect, article: { select: { id: true, slug: true, deletedAt: true } } },
      });
      // One the project's plan hides (articleRevisions) is refused like one that isn't there.
      if (!revision || (await hiddenRevisions(revision.article.id)).includes(input.revision)) {
        throw new OperationError(404, "not_found", `“${input.slug}” has no version “${input.revision}”`);
      }
      article = revision.article;
      // Checked like any save: it must still fit the article profile, and its images must still be there.
      version = { ...revision, text: await articleText({ content: revision.content ?? undefined, body: revision.body }, projectId) };
    } else {
      if (await prisma.article.findFirst({ where: { projectId, ...named, deletedAt: null }, select: { id: true } })) {
        throw new OperationError(400, "invalid_input", `“${input.slug}” isn't deleted; say which \`revision\` to restore`);
      }
      article = await prisma.article.findFirst({
        where: { ...restorable, deletedAt: { not: null } },
        orderBy: { deletedAt: "desc" },
        select: { id: true, slug: true, deletedAt: true },
      });
      if (!article) {
        throw new OperationError(404, "not_found", `There's no deleted article “${input.slug}”`);
      }
    }
    const { id, deletedAt } = article;

    const restored = await saving(() =>
      prisma.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        // Read again under the lock: a restore at the same time may have brought it back already.
        const deleted = deletedAt && (await tx.article.findFirst({ where: { id, deletedAt: { not: null } }, select: { slug: true } }));
        if (deleted) {
          // Back as a draft (deleting unpublished it), under its slug unless a tab, a collection or another article has it now.
          await tx.article.update({
            where: { id },
            data: { deletedAt: null, slug: await freeDocsSlug(tx, projectId, deleted.slug, "article", { id, slug: deleted.slug }) },
          });
          // Its slugs in the other languages too.
          await restoreLanguageSlugs(tx, projectId, id);
        }
        // Tuti AI's edits waiting in the changes that the version takes out: said first (a 409), then dismissed with it.
        const edits = version ? await editsInChanges(id, tx) : [];
        const now = version ? await newestText(id, tx) : null;
        const taken = version && now ? edits.filter((edit) => !keepsEdit(edit, version.text.doc, now, { any: true })) : [];
        const confirmed = new Set(input.dismissEdits);
        if (taken.some((edit) => !confirmed.has(edit.actionId))) {
          // (The API's callers get their ids, for `dismissEdits`.)
          throw new OperationError(409, "edits_waiting", `${takesOutMessage(taken)} (dismissEdits: ${taken.map((edit) => edit.actionId).join(", ")})`);
        }
        if (version) {
          await dismissTakenOut(tx, id, version.text.doc, authorOf(actor), { edits, any: true });
        }
        return saveChanges(
          tx,
          projectId,
          article,
          authorOf(actor),
          version ? { title: version.title, text: version.text, collectionId: version.collectionId } : {},
        );
      }),
    );
    return articleView(restored, portal, true);
  },
});

/**
 * What restoring article `slug`'s version `revision` would take out: the edits waiting in its unpublished changes, named,
 * for Restore to confirm (then sent as articles.restore's `dismissEdits`). None: nothing in the way.
 */
export const getRestoreTakesOut = defineOperation({
  name: "articles.restoreTakesOut",
  title: "Read what a restore takes out",
  summary: "The Tuti AI edits restoring an article's version would take out, named, for Restore to confirm.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ slug: articleSlug, revision: z.string().trim().min(1).max(100) }),
  errors: [404],
  output: z.object({ message: z.string().nullable(), edits: z.array(z.string()) }),
  run: async ({ projectId }, { slug, revision }) => {
    // As articles.restore finds it (a deleted article's versions too): another project's, or none, is a 404.
    const found = await prisma.articleRevision.count({ where: { id: revision, article: { projectId, slug, OR: [{ deletedAt: null }, { deletedAt: { gte: restorableSince() } }] } } });
    if (found === 0) {
      throw new OperationError(404, "not_found", `“${slug}” has no version “${revision}”`);
    }
    const taken = await restoreTakesOut(projectId, slug, revision);
    return { message: taken.length > 0 ? takesOutMessage(taken) : null, edits: taken.map((edit) => edit.actionId) };
  },
});

export const publishArticle = defineOperation({
  name: "articles.publish",
  title: "Publish an article",
  summary:
    "Publish a docs article on the portal: it goes live for readers, search and Tuti AI. Refused (402 `article_limit`) where the project's plan has a limit on published articles and it would go past it",
  method: "POST",
  path: "/articles/{slug}/publish",
  scope: "write",
  access: "team",
  errors: [402, 409],
  input: z.object({
    slug: articleRef,
    edits: z
      .array(z.string().min(1).max(100))
      .max(500)
      .optional()
      .describe(
        "Required while Tuti AI's edits wait in the draft, which go live with it (409 `edits_required` without it): the ids of those you reviewed (codeChanges.target's `actions`). One waiting that isn't among them is a 409 `changed`; one gone since is fine",
      ),
    revision: z
      .string()
      .min(1)
      .max(100)
      .nullable()
      .optional()
      .describe(
        "Optional: the draft's newest version id from articles.revisions, as reviewed, or null if none exists. It publishes the draft only if it's still that version: a later save, including its first revision, is refused with 409 `changed`. Left out, there's no check",
      )
      .meta({ examples: ["cm3x9a1b2c3d4e5f6g7h8i9j0"] }),
  }),
  output: articleOutput.describe("The article, published"),
  run: async ({ actor, projectId }, input) => {
    // Looked up before writing, like articles.create.
    const portal = await portalOf(projectId);
    const article = await teamArticle(projectId, input.slug);
    // Only the first publish sets the date. Locked, so a draft's slug can't change as it's published.
    await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      // Tuti AI's edits waiting in the draft go live with it: only those the page showed (one landing since refuses it,
      // and the page reloads to show it; one gone since doesn't matter, nothing unseen goes live). The team's own saves,
      // moves and restores don't. Only a draft going live: one published already changes nothing here.
      const draft = (await tx.article.findUniqueOrThrow({ where: { id: article.id }, select: { publishedAt: true } })).publishedAt === null;
      const waiting = draft ? await editsInChanges(article.id, tx) : [];
      if (waiting.length > 0) {
        if (input.edits === undefined) {
          throw new OperationError(
            409,
            "edits_required",
            "Tuti AI's edits wait in this draft and would go live with it: publish with the ids of those you reviewed (`edits`, from codeChanges.target's `actions`)",
          );
        }
        if (waiting.some((edit) => !input.edits!.includes(edit.actionId))) {
          throw new OperationError(409, "changed", "The article changed since. Reload the page to review it.");
        }
      }
      // Like publishing saved changes: no save can slip between this revision check and publishing under the lock.
      if (draft) {
        await checkSavedAt(tx, article.id, undefined, input.revision);
        refuseScreenshotLines(await tx.article.findUniqueOrThrow({ where: { id: article.id }, select: { body: true, content: true } }));
      }
      const { count } = await tx.article.updateMany({ where: { id: article.id, publishedAt: null, deletedAt: null }, data: { publishedAt: new Date() } });
      // Tuti AI's edits still waiting from before it was unpublished are in the text going live: approved. Counted
      // with it, the project's published articles must fit its plan (else nothing is written).
      if (count > 0) {
        await requireArticleRoom(tx, projectId);
        await settleWaitingEdits(tx, article.id, "APPLIED", authorOf(actor));
      }
    });
    await indexArticle(article.id);
    return articleView(await teamArticle(projectId, input.slug), portal, true);
  },
});

const changesInput = z.object({
  slug: articleRef,
  savedAt: z.iso
    .datetime()
    .optional()
    .describe(
      "Only if the changes are still the ones saved then (their `changes.savedAt`), e.g. the ones the team reviewed: someone may have saved more since. Otherwise it's a 409 `changed`",
    )
    .meta({ examples: ["2026-11-02T09:30:00.000Z"] }),
  revision: z
    .string()
    .min(1)
    .max(100)
    .nullable()
    .optional()
    .describe("Only if the article's newest version (its id from articles.revisions) is still this one, the one reviewed. Otherwise it's a 409 `changed`"),
});

/**
 * Checks `savedAt` against the article's changes, and `revision` against its newest version. Call it with the project
 * locked, so no save (nor an Autopilot edit landing) slips in after it.
 */
async function checkSavedAt(tx: Prisma.TransactionClient, articleId: string, savedAt: string | undefined, revision?: string | null) {
  if (revision !== undefined && ((await tx.articleRevision.findFirst({ where: { articleId }, orderBy: newestFirst, select: { id: true } }))?.id ?? null) !== revision) {
    throw new OperationError(409, "changed", "The article changed since. Reload the page to review it.");
  }
  if (savedAt === undefined) {
    return;
  }
  const changes = await tx.articleChanges.findUnique({ where: { articleId }, select: { updatedAt: true } });
  if (changes && changes.updatedAt.getTime() !== new Date(savedAt).getTime()) {
    throw new OperationError(409, "changed", "The changes were saved again since. Reload the page to review them.");
  }
}

export const publishChanges = defineOperation({
  name: "articles.publishChanges",
  title: "Publish an article's changes",
  summary:
    "Publish a docs article's unpublished `changes` (articles.update): readers, search and Tuti AI's answers get them, and Tuti AI's edits waiting in them are approved. Refused (402 `article_limit`) while the project has more published articles than its plan allows: unpublish some first",
  method: "POST",
  path: "/articles/{slug}/publish-changes",
  scope: "write",
  access: "team",
  errors: [402, 409],
  input: changesInput,
  output: articleOutput.describe("The article, its changes live; without changes, nothing is done"),
  run: (context, input) => publishArticleChanges(context, input),
});

/**
 * articles.publishChanges, with `check` run in its transaction under the project's lock before anything is published
 * (Autopilot's approval that nothing else in the changes waits for someone: a Stop takes the same lock).
 */
export async function publishArticleChanges(
  { actor, projectId }: { actor: Actor; projectId: string },
  input: z.infer<typeof changesInput>,
  check?: (tx: Prisma.TransactionClient, articleId: string) => Promise<void>,
) {
  // Looked up before writing, like articles.create.
  const portal = await portalOf(projectId);
  const article = await teamArticle(projectId, input.slug);
  // One transaction, locked like a save: the changes saved last are the ones that go live.
  const published = await prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    await lockedArticle(tx, article);
    await checkSavedAt(tx, article.id, input.savedAt, input.revision);
    await check?.(tx, article.id);
    if (await tx.articleChanges.count({ where: { articleId: article.id } })) {
      // Going live only while the project's published articles fit its plan: Autopilot's edit waits, saying so.
      await requireArticleRoom(tx, projectId);
      await settleWaitingEdits(tx, article.id, "APPLIED", authorOf(actor));
    }
    await applyChanges(tx, article.id, true);
    await recordRevision(tx, article.id, authorOf(actor));
    return tx.article.findUniqueOrThrow({ where: { id: article.id }, select: articleSelect });
  });
  if (published.publishedAt) {
    await indexArticle(article.id);
  }
  return articleView(published, portal, true);
}

export const discardChanges = defineOperation({
  name: "articles.discardChanges",
  title: "Discard an article's changes",
  summary:
    "Drop a docs article's unpublished `changes`: it's back to the published version (saved as a new version, so the changes stay in articles.revisions), and Tuti AI's edits waiting in them are dismissed. Without changes it does nothing",
  method: "POST",
  path: "/articles/{slug}/discard-changes",
  scope: "write",
  access: "team",
  errors: [409],
  input: changesInput,
  output: articleOutput.describe("The article, back to its published version"),
  run: async ({ actor, projectId }, input) => {
    // Looked up before writing, like articles.create.
    const portal = await portalOf(projectId);
    const article = await teamArticle(projectId, input.slug);
    const discarded = await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      await lockedArticle(tx, article);
      await checkSavedAt(tx, article.id, input.savedAt, input.revision);
      if (await tx.articleChanges.count({ where: { articleId: article.id } })) {
        await settleWaitingEdits(tx, article.id, "DISMISSED", authorOf(actor));
      }
      await tx.articleChanges.deleteMany({ where: { articleId: article.id } });
      await recordRevision(tx, article.id, authorOf(actor));
      return tx.article.findUniqueOrThrow({ where: { id: article.id }, select: articleSelect });
    });
    return articleView(discarded, portal, true);
  },
});

export const unpublishArticle = defineOperation({
  name: "articles.unpublish",
  title: "Unpublish an article",
  summary: "Take a docs article off the portal, and out of search and Tuti AI: it's back to a draft, with its unpublished changes as the draft's text",
  method: "POST",
  path: "/articles/{slug}/unpublish",
  scope: "write",
  access: "team",
  input: z.object({ slug: articleRef }),
  output: articleOutput.describe("The article, now a draft"),
  run: async ({ projectId }, input) => {
    // Looked up before writing, like articles.create.
    const portal = await portalOf(projectId);
    const article = await teamArticle(projectId, input.slug);
    // Its chunks go with it, so search and Tuti AI stop using it at once. Its unpublished
    // changes become the draft's text (it's what was saved last; nothing of it goes live).
    await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      await lockedArticle(tx, article);
      await applyChanges(tx, article.id, false);
      await tx.article.update({ where: { id: article.id }, data: { publishedAt: null } });
      await tx.articleChunk.deleteMany({ where: { articleId: article.id } });
    });
    return articleView(await teamArticle(projectId, input.slug), portal, true);
  },
});

export const deleteArticle = defineOperation({
  name: "articles.delete",
  title: "Delete an article",
  summary: `Delete a docs article; the team can restore it (with articles.restore) for ${DELETED_ARTICLE_DAYS} days`,
  method: "DELETE",
  path: "/articles/{slug}",
  scope: "write",
  access: "team",
  input: z.object({ slug: articleRef }),
  output: z.object({ deleted: z.string().describe("The deleted article's slug").meta({ examples: ["getting-started"] }) }).describe("The article deleted"),
  run: async ({ projectId }, input) => {
    const article = await teamArticle(projectId, input.slug);
    // Unpublished as it's deleted (a deleted article is never published), so it leaves the portal and search at once.
    // Like unpublishing, its unpublished changes become its text: restored, it's the draft as last saved.
    await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      await lockedArticle(tx, article);
      await applyChanges(tx, article.id, false);
      await tx.article.updateMany({ where: { id: article.id, deletedAt: null }, data: { deletedAt: new Date(), publishedAt: null } });
      await tx.articleChunk.deleteMany({ where: { articleId: article.id } });
    });
    return { deleted: article.slug };
  },
});


const position = z.number().int().min(0).max(10_000);

export const reorderArticle = defineOperation({
  name: "articles.reorder",
  title: "Move an article",
  summary: "Move a docs article within its collection, or into another; the others keep their order around it. Readers list articles in this order",
  method: "POST",
  path: "/articles/{slug}/reorder",
  scope: "write",
  access: "team",
  input: z.object({
    slug: articleRef,
    collection: slug
      .nullable()
      .optional()
      .describe(
        "The collection to move it into (its slug), null for none; left out, the one it's in. A move to another collection goes live at once, on a published article too (its unpublished changes move with it), and is kept as a version",
      )
      .meta({ examples: ["basics"] }),
    position: position.optional().describe("Its place there, 0 first; left out, last").meta({ examples: [0] }),
  }),
  output: articleOutput.describe("The article, moved"),
  example: { collection: "basics", position: 0 },
  run: async ({ actor, projectId }, input) => {
    // Looked up before writing, like articles.create.
    const portal = await portalOf(projectId);
    const article = await teamArticle(projectId, input.slug);
    // One transaction under the project's lock: moves at the same time renumber one after the other, never over each other.
    const moved = await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const current = await lockedArticle(tx, article);
      const target = input.collection === undefined ? current.collectionId : ((await collectionId(tx, projectId, input.collection)) ?? null);
      if (target !== current.collectionId) {
        await tx.article.update({ where: { id: article.id }, data: { collectionId: target } });
        // Publishing the changes later mustn't move it back.
        if ((await tx.articleChanges.count({ where: { articleId: article.id } })) > 0) {
          await keepChanges(tx, article.id, { collectionId: target });
        }
        await recordRevision(tx, article.id, authorOf(actor));
      }
      const siblings = inArticleOrder(
        await tx.article.findMany({ where: { projectId, collectionId: target, deletedAt: null }, select: { id: true, order: true, title: true } }),
      );
      await renumber(tx, "article", placed(siblings, article.id, input.position));
      return tx.article.findUniqueOrThrow({ where: { id: article.id }, select: articleSelect });
    });
    return articleView(moved, portal, true);
  },
});

/** The project said again in the count: without it, Prisma counts every project's articles first (as tabSelect its collections). */
const collectionSelect = (projectId: string) => ({
  id: true,
  slug: true,
  name: true,
  description: true,
  order: true,
  parentId: true,
  parent: { select: { slug: true } },
  tab: { select: { slug: true } },
  ...levelSelect,
  icon: true,
  _count: { select: { articles: { where: { projectId, deletedAt: null } } } },
}) as const;
type CollectionRow = Prisma.CollectionGetPayload<{ select: ReturnType<typeof collectionSelect> }>;
/** Collection `row` for the API; `tree` is every collection in its project (for its tab, its top-level one's). */
const collectionView = (row: CollectionRow, tree: CollectionRow[]) => ({
  slug: row.slug,
  name: row.name,
  description: row.description,
  /** Its Lucide icon's name, or null for none. */
  icon: row.icon,
  /**
   * Who can read it (`access`), and with `groups` the reader groups (keys); on top of its tab and the
   * collections it's in, which can only narrow it.
   */
  ...accessView(row),
  /** The collection it's in (its slug), or null at the top level. */
  parent: row.parent?.slug ?? null,
  /** The tab it's in (a collection in another is in its top-level one's), or null if the docs have no tabs. */
  tab: ancestry(tree, row.id).at(-1)?.tab?.slug ?? null,
  order: row.order,
  articles: row._count.articles,
});

/** Collection `id` for the API. */
async function collectionIn(tx: Prisma.TransactionClient, projectId: string, id: string) {
  const tree = await tx.collection.findMany({ where: { projectId }, select: collectionSelect(projectId) });
  return collectionView(tree.find((c) => c.id === id)!, tree);
}

const siblingOrder: Prisma.CollectionOrderByWithRelationInput[] = [{ order: "asc" }, { name: "asc" }];
const tabOrder: Prisma.DocsTabOrderByWithRelationInput[] = [{ order: "asc" }, { name: "asc" }];

/** Collection `slug`, read under the project's lock (it may have been renamed or deleted since the caller looked). */
async function lockedCollection(tx: Prisma.TransactionClient, projectId: string, slug: string) {
  const collection = await tx.collection.findUnique({
    where: { projectId_slug: { projectId, slug } },
    select: { id: true, name: true, icon: true, parentId: true, tabId: true },
  });
  if (!collection) {
    throw new OperationError(404, "not_found", `There's no collection “${slug}”`);
  }
  return collection;
}

/** The project's collections, for parentFor and the way up to a top-level one. Read them with the project locked. */
const treeOf = (tx: Prisma.TransactionClient, projectId: string) =>
  tx.collection.findMany({ where: { projectId }, select: { id: true, slug: true, parentId: true, tabId: true } });

/**
 * The id of collection `slug` (null: the top level) for `collection` (undefined: a new one) to go
 * in, from `tree` (treeOf): not the collection itself or one inside it (no loops), and the
 * collection, with the ones in it, no more than MAX_COLLECTION_DEPTH levels deep there.
 */
function parentFor(tree: Awaited<ReturnType<typeof treeOf>>, collection: { id: string } | undefined, slug: string | null) {
  if (slug === null) {
    return null;
  }
  const parent = tree.find((c) => c.slug === slug);
  if (!parent) {
    throw new OperationError(400, "invalid_input", `There's no collection “${slug}”`);
  }
  const up = ancestry(tree, parent.id);
  if (collection && up.some((c) => c.id === collection.id)) {
    throw new OperationError(400, "invalid_input", "A collection can't go inside itself or one inside it");
  }
  if (up.length + (collection ? height(tree, collection.id) : 1) > MAX_COLLECTION_DEPTH) {
    throw new OperationError(400, "invalid_input", `Collections go ${MAX_COLLECTION_DEPTH} levels deep at most`);
  }
  return parent.id;
}

/** Links to the project's groups with these keys, for a tab, collection or article; one that isn't there is refused. Call it with the project locked. */
export async function groupLinks(tx: Prisma.TransactionClient, projectId: string, keys: string[]) {
  const groups = await tx.readerGroup.findMany({ where: { projectId, key: { in: keys } }, select: { id: true, key: true } });
  const missing = keys.find((key) => !groups.some((group) => group.key === key));
  if (missing !== undefined) {
    throw new OperationError(400, "invalid_input", `There's no group “${missing}”: add it in Settings → User data first`);
  }
  return groups.map((group) => ({ groupId: group.id }));
}

/** The collections in `parentId`, or at the top level (`parentId` null) in tab `tabId`. */
const siblingsWhere = (projectId: string, parentId: string | null, tabId: string | null): Prisma.CollectionWhereInput =>
  parentId === null ? { projectId, parentId, tabId } : { projectId, parentId };

/**
 * Puts collection `id` in `parentId` (or at the top level of tab `tabId`, when `parentId`
 * is null) at `position` among the collections there (see `placed`). Call it with the project locked.
 */
async function placeCollection(
  tx: Prisma.TransactionClient,
  projectId: string,
  id: string,
  { parentId, tabId }: { parentId: string | null; tabId: string | null },
  at?: number,
) {
  const place = { parentId, tabId: parentId === null ? tabId : null };
  await tx.collection.update({ where: { id }, data: place });
  const siblings = await tx.collection.findMany({ where: siblingsWhere(projectId, place.parentId, place.tabId), orderBy: siblingOrder, select: { id: true } });
  await renumber(tx, "collection", placed(siblings, id, at));
}

/** The project's tabs in order. Read with the project locked when the answer decides where something goes. */
const tabsOf = (tx: Prisma.TransactionClient, projectId: string) =>
  tx.docsTab.findMany({ where: { projectId }, orderBy: tabOrder, select: { id: true, slug: true, name: true } });

/**
 * The tab a collection at the top level goes in: tab `slug` if one is named (only at the
 * top level: one inside another is in its parent's), else `fallback`, else the first one (null when
 * the docs have none). Call it with the project locked.
 */
export async function tabFor(
  tx: Prisma.TransactionClient,
  projectId: string,
  { slug, parentId, fallback }: { slug: string | undefined; parentId: string | null; fallback?: string | null },
) {
  if (parentId !== null) {
    if (slug !== undefined) {
      throw new OperationError(400, "invalid_input", "A collection inside another is in that one's tab, so it can't have its own");
    }
    return null;
  }
  const tabs = await tabsOf(tx, projectId);
  if (slug !== undefined) {
    const tab = tabs.find((s) => s.slug === slug);
    if (!tab) {
      throw new OperationError(400, "invalid_input", `There's no tab “${slug}”`, "tab");
    }
    return tab.id;
  }
  return tabs.find((s) => s.id === fallback)?.id ?? tabs[0]?.id ?? null;
}

/**
 * Where collection `collection` goes for `parent` (null: the top level; undefined: where it is) and
 * `tab`: at the top level, the named tab, else the one it's in (or its top-level one's, coming
 * out of it). Call it with the project locked.
 */
async function placeFor(
  tx: Prisma.TransactionClient,
  projectId: string,
  collection: Awaited<ReturnType<typeof lockedCollection>>,
  input: { parent?: string | null; tab?: string },
) {
  const tree = await treeOf(tx, projectId);
  const parentId = input.parent === undefined ? collection.parentId : parentFor(tree, collection, input.parent);
  const fallback = ancestry(tree, collection.id).at(-1)?.tabId ?? null;
  return { parentId, tabId: await tabFor(tx, projectId, { slug: input.tab, parentId, fallback }) };
}

export const listCollections = defineOperation({
  name: "collections.list",
  title: "List collections",
  summary: "List the docs' collections in order: by tab, each top-level one, then the ones in it",
  method: "GET",
  path: "/collections",
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({ collections: z.array(collectionOutput).describe("Every collection, in order") }).describe("The docs' collections"),
  run: async ({ projectId }) => {
    const collections = await prisma.collection.findMany({ where: { projectId }, orderBy: readingOrder, select: collectionSelect(projectId) });
    return { collections: inTreeOrder(collections).map((c) => collectionView(c, collections)) };
  },
});

const collectionInput = z.object({
  ...collectionFields,
  ...accessFields,
  description: collectionFields.description.default(""),
  icon: collectionFields.icon.default(null),
  parent: slug
    .nullable()
    .optional()
    .describe(`The collection to put it in (its slug; ${MAX_COLLECTION_DEPTH} levels deep at most), or null for the top level (the default)`)
    .meta({ examples: ["guides"] }),
  tab: slug
    .optional()
    .describe("At the top level, the tab to put it in (its slug); left out, the first one, if the docs have tabs. One in another collection is in that one's tab")
    .meta({ examples: ["guides"] }),
});

/** Adds collection `input` after the others where it goes, under the project's lock (the caller's): its id and slug. */
async function insertCollection(tx: Prisma.TransactionClient, projectId: string, input: z.output<typeof collectionInput>) {
  const parentId = parentFor(await treeOf(tx, projectId), undefined, input.parent ?? null);
  const tabId = await tabFor(tx, projectId, { slug: input.tab, parentId });
  const last = await tx.collection.aggregate({ where: siblingsWhere(projectId, parentId, tabId), _max: { order: true } });
  const access = await accessChange(tx, projectId, input);
  return tx.collection.create({
    data: {
      projectId,
      parentId,
      tabId,
      slug: await freeDocsSlug(tx, projectId, input.name, "collection"),
      name: input.name,
      description: input.description,
      ...(access && { access: access.access, noAccess: access.noAccess, groups: { create: access.groups ?? [] } }),
      icon: input.icon,
      order: (last._max.order ?? -1) + 1,
    },
    select: { id: true, slug: true, updatedAt: true },
  });
}

export const createCollection = defineOperation({
  name: "collections.create",
  title: "Create a collection",
  summary:
    "Add a docs collection, at the top level of a tab or in another collection, after the others there; its slug comes from the name. Who can read it is on top of its tab and the collections it's in, and goes for what's in it",
  method: "POST",
  path: "/collections",
  scope: "write",
  access: "team",
  errors: [402],
  input: collectionInput,
  output: collectionOutput.describe("The collection"),
  example: { name: "Getting started", description: "The basics, in five minutes.", icon: "rocket" },
  run: async ({ projectId }, input) => {
    const saved = await prisma.$transaction(async (tx) => {
      checkIcon(input.icon);
      await lockProject(tx, projectId);
      const { id } = await insertCollection(tx, projectId, input);
      return collectionIn(tx, projectId, id);
    });
    // Its name and description in the project's other languages (docs/plan.md L13).
    await queueLabels(projectId);
    return saved;
  },
});

/**
 * A new article's collection (Autopilot's, docs/plan.md D5): the project's oldest named `name` (in any case), else one
 * made as collections.create makes it, with `icon` if Lucide has it. Found or made under the project's lock, so
 * approvals at once make one; `created` says this call made it. Null for a name collections.create refuses.
 */
export async function collectionNamed(projectId: string, name: string, icon: string | null) {
  const input = collectionInput.safeParse({ name, icon: icon && lucideIcon(icon) ? icon : null });
  if (!input.success) {
    return null;
  }
  return prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    const same = await tx.collection.findFirst({
      where: { projectId, name: { equals: input.data.name, mode: "insensitive" } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, slug: true, updatedAt: true },
    });
    return same ? { ...same, created: false } : { ...(await insertCollection(tx, projectId, input.data)), created: true };
  });
}

export const updateCollection = defineOperation({
  name: "collections.update",
  title: "Update a collection",
  summary:
    "Change a docs collection: rename it (its slug follows the name), change its description or icon, move it, or set who can read it, as in collections.create. To move it to a place among its siblings, see collections.reorder",
  method: "PATCH",
  path: "/collections/{slug}",
  scope: "write",
  access: "team",
  errors: [402],
  input: z.object({
    slug: collectionSlug,
    name: collectionFields.name.optional(),
    description: collectionFields.description.optional(),
    ...accessFields,
    icon: collectionFields.icon.optional().describe("A Lucide icon's name (kebab-case, as on lucide.dev), shown next to its name; null removes it"),
    parent: slug
      .nullable()
      .optional()
      .describe(`Another collection to move it into (its slug; ${MAX_COLLECTION_DEPTH} levels deep at most), or null for the top level; it goes last there`)
      .meta({ examples: ["guides"] }),
    tab: slug.optional().describe("At the top level, the tab to move it to (its slug)").meta({ examples: ["guides"] }),
    order: position.optional().describe("Its order number among its siblings, 0 first").meta({ examples: [0] }),
  }),
  output: collectionOutput.describe("The collection, changed"),
  example: { name: "Basics", parent: null },
  run: async ({ projectId }, input) => {
    const saved = await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const collection = await lockedCollection(tx, projectId, input.slug);
      const { id } = collection;
      checkIcon(input.icon, collection.icon);
      if (input.parent !== undefined || input.tab !== undefined) {
        const place = await placeFor(tx, projectId, collection, input);
        if (place.parentId !== collection.parentId || place.tabId !== collection.tabId) {
          await placeCollection(tx, projectId, id, place);
        }
      }
      const access = await accessChange(tx, projectId, input);
      await tx.collection.update({
        where: { id },
        data: {
          ...(input.name !== undefined && { name: input.name, slug: await freeDocsSlug(tx, projectId, input.name, "collection", { id, slug: input.slug }) }),
          ...(input.description !== undefined && { description: input.description }),
          ...(access && { access: access.access, noAccess: access.noAccess, ...(access.groups && { groups: { deleteMany: {}, create: access.groups } }) }),
          ...(input.icon !== undefined && { icon: input.icon }),
          ...(input.order !== undefined && { order: input.order }),
        },
      });
      return collectionIn(tx, projectId, id);
    });
    if (input.name !== undefined || input.description !== undefined) {
      await queueLabels(projectId);
    }
    return saved;
  },
});

export const reorderCollection = defineOperation({
  name: "collections.reorder",
  title: "Move a collection",
  summary: "Move a docs collection among its siblings, into another collection or to another tab; the others keep their order around it. Readers list collections in this order",
  method: "POST",
  path: "/collections/{slug}/reorder",
  scope: "write",
  access: "team",
  input: z.object({
    slug: collectionSlug,
    parent: slug
      .nullable()
      .optional()
      .describe(`The collection to move it into (its slug; ${MAX_COLLECTION_DEPTH} levels deep at most, and not one inside it), or null for the top level; left out, where it is`)
      .meta({ examples: ["guides"] }),
    tab: slug
      .optional()
      .describe("At the top level, the tab to move it to (its slug); left out, the one it's in, or was in through its parent")
      .meta({ examples: ["guides"] }),
    position: position.optional().describe("Its place there, 0 first; left out, last").meta({ examples: [0] }),
  }),
  output: collectionOutput.describe("The collection, moved"),
  example: { parent: null, position: 0 },
  run: async ({ projectId }, input) =>
    prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const collection = await lockedCollection(tx, projectId, input.slug);
      await placeCollection(tx, projectId, collection.id, await placeFor(tx, projectId, collection, input), input.position);
      return collectionIn(tx, projectId, collection.id);
    }),
});

export const deleteCollection = defineOperation({
  name: "collections.delete",
  title: "Delete a collection",
  summary: "Delete a docs collection; the collections in it move up a level, in its place, and its articles stay, without a collection",
  method: "DELETE",
  path: "/collections/{slug}",
  scope: "write",
  access: "team",
  input: z.object({ slug: collectionSlug }),
  output: z.object({ deleted: z.string().describe("The deleted collection's slug").meta({ examples: ["basics"] }) }).describe("The collection deleted"),
  run: async ({ projectId }, input) => {
    // Locked, so an article or collection being saved into it lands first (and is let go) or finds it gone.
    await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const collection = await lockedCollection(tx, projectId, input.slug);
      const children = await tx.collection.findMany({ where: { parentId: collection.id }, orderBy: siblingOrder, select: { id: true } });
      if (children.length > 0) {
        const siblings = await tx.collection.findMany({
          where: siblingsWhere(projectId, collection.parentId, collection.tabId),
          orderBy: siblingOrder,
          select: { id: true },
        });
        // Up a level: into the one it was in, or at the top level in its tab.
        await tx.collection.updateMany({ where: { parentId: collection.id }, data: { parentId: collection.parentId, tabId: collection.tabId } });
        await renumber(
          tx,
          "collection",
          siblings.flatMap((sibling) => (sibling.id === collection.id ? children : [sibling])).map((sibling) => sibling.id),
        );
      }
      // Its articles go last among those in no collection, in their order (the delete then lets them go).
      const articlesIn = (collectionId: string | null) =>
        tx.article.findMany({ where: { projectId, collectionId, deletedAt: null }, select: { id: true, order: true, title: true } }).then(inArticleOrder);
      const inIt = await articlesIn(collection.id);
      if (inIt.length > 0) {
        await renumber(tx, "article", [...(await articlesIn(null)), ...inIt].map((article) => article.id));
      }
      await tx.collection.delete({ where: { id: collection.id } });
    });
    return { deleted: input.slug };
  },
});

export const tabSelect = (projectId: string) => ({
  id: true,
  slug: true,
  name: true,
  order: true,
  ...levelSelect,
  landing: true,
  landingArticle: { select: { slug: true, deletedAt: true } },
  landingCollection: { select: { slug: true } },
  _count: { select: { collections: { where: { projectId } } } },
}) as const;
type TabRow = Prisma.DocsTabGetPayload<{ select: ReturnType<typeof tabSelect> }>;
export const tabView = ({ slug, name, order, landing, landingArticle, landingCollection, _count, ...level }: TabRow) => ({
  slug,
  name,
  order,
  /** Who can read it (`access`), and with `groups` the reader groups (keys): its collections and, on the first, the articles in none. */
  ...accessView(level),
  /** Its top-level collections (each with the ones in it). */
  collections: _count.collections,
  /** What its path shows: an `overview`, its `first` article, or a `page` the team picked (landingPage). */
  landing: landing.toLowerCase() as DocsLanding,
  /** With `page`: the article's or collection's slug (null once it's deleted). */
  landingPage: (landingArticle && !landingArticle.deletedAt ? landingArticle.slug : null) ?? landingCollection?.slug ?? null,
});
const tabName = z.string().trim().min(1, "Name is required").max(40).describe("Its name, up to 40 characters; its slug follows it").meta({ examples: ["Guides"] });

export const LANDINGS = ["overview", "first", "page"] as const;
export type DocsLanding = (typeof LANDINGS)[number];

/** tabView's result. */
export const tabOutput = z
  .object({
    slug: z.string().describe("Its slug, from its name: the end of its address, /help/<slug>").meta({ examples: ["guides"] }),
    name: z.string().describe("Its name").meta({ examples: ["Guides"] }),
    order: z.number().int().describe("Its place among the tabs, 0 first: readers see the first one when they open the docs").meta({ examples: [0] }),
    ...accessOutput,
    collections: z.number().int().describe("How many top-level collections it has (each with the ones in it)").meta({ examples: [3] }),
    landing: z
      .enum(LANDINGS)
      .describe("What its path shows: an `overview` (search and a card per top-level collection), its `first` article in reading order, or a `page` the team picked")
      .meta({ examples: ["overview"] }),
    landingPage: z
      .string()
      .nullable()
      .describe("With `page`: the slug of the article or collection it shows (null once it's deleted)")
      .meta({ examples: [null] }),
  })
  .meta({ id: "DocsTab", description: "A docs tab: a section of the docs with its own collections, shown across the top" });

/**
 * The landing page `slug` may be for `tab` (`first`: the docs' first tab, which has the articles in
 * no collection): a (live) article or a collection in it. Read under the project's lock.
 */
async function landingPageIn(tx: Prisma.TransactionClient, projectId: string, tab: { id: string; first: boolean }, slug: string) {
  const tree = await treeOf(tx, projectId);
  const inTab = (collectionId: string | null) => (collectionId === null ? tab.first : ancestry(tree, collectionId).at(-1)?.tabId === tab.id);
  const article = await tx.article.findFirst({ where: { projectId, slug, deletedAt: null }, select: { id: true, collectionId: true } });
  if (article && inTab(article.collectionId)) {
    return { landingArticleId: article.id, landingCollectionId: null };
  }
  const collection = tree.find((c) => c.slug === slug);
  if (collection && inTab(collection.id)) {
    return { landingArticleId: null, landingCollectionId: collection.id };
  }
  throw new OperationError(400, "invalid_input", `There's no article or collection “${slug}” in this tab`);
}

/** Tab `slug`, read under the project's lock. */
async function lockedTab(tx: Prisma.TransactionClient, projectId: string, slug: string) {
  const tab = await tx.docsTab.findUnique({ where: { projectId_slug: { projectId, slug } }, select: { id: true, name: true } });
  if (!tab) {
    throw new OperationError(404, "not_found", `There's no tab “${slug}”`);
  }
  return tab;
}

export const listTabs = defineOperation({
  name: "tabs.list",
  title: "List tabs",
  summary: "List the docs' tabs in order, with what each one's path shows (see tabs.update). Without tabs, the docs are one page",
  method: "GET",
  path: "/tabs",
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({ tabs: z.array(tabOutput).describe("The tabs, in order; empty when the docs have none") }).describe("The docs' tabs"),
  run: async ({ projectId }) => ({
    tabs: (await prisma.docsTab.findMany({ where: { projectId }, orderBy: tabOrder, select: tabSelect(projectId) })).map(tabView),
  }),
});

export const createTab = defineOperation({
  name: "tabs.create",
  title: "Create a tab",
  summary:
    "Add a docs tab, after the others; its slug comes from the name. The first one takes every top-level collection: once there are tabs, each top-level collection is in one. Who can read the first tab goes for the articles in no collection too",
  method: "POST",
  path: "/tabs",
  scope: "write",
  access: "team",
  errors: [402],
  input: z.object({ name: tabName, ...accessFields }),
  output: tabOutput.describe("The tab"),
  example: { name: "Guides" },
  run: async ({ projectId }, input) => {
    const saved = tabView(
      await prisma.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        const last = await tx.docsTab.aggregate({ where: { projectId }, _max: { order: true } });
        const access = await accessChange(tx, projectId, input);
        const tab = await tx.docsTab.create({
          data: {
            projectId,
            slug: await freeDocsSlug(tx, projectId, input.name, "tab"),
            name: input.name,
            order: (last._max.order ?? -1) + 1,
            ...(access && { access: access.access, noAccess: access.noAccess, groups: { create: access.groups ?? [] } }),
          },
          select: { id: true },
        });
        // The first tab: the collections and API references there are go in it, in their order.
        if (last._max.order === null) {
          await tx.collection.updateMany({ where: { projectId, parentId: null }, data: { tabId: tab.id } });
          await tx.apiReference.updateMany({ where: { projectId }, data: { tabId: tab.id } });
        }
        return tx.docsTab.findUniqueOrThrow({ where: { id: tab.id }, select: tabSelect(projectId) });
      }),
    );
    await queueLabels(projectId);
    return saved;
  },
});

export const updateTab = defineOperation({
  name: "tabs.update",
  title: "Update a tab",
  summary:
    "Change a docs tab: rename it (its slug follows the name), set what its path shows, or change who can read it and what the rest see, as in tabs.create",
  method: "PATCH",
  path: "/tabs/{slug}",
  scope: "write",
  access: "team",
  errors: [402],
  input: z.object({
    slug: tabSlug,
    name: tabName.optional(),
    landing: z
      .enum(LANDINGS)
      .optional()
      .describe(
        "What its path shows: an `overview` (search and a card per top-level collection; the default), its `first` article in reading order, or a `page`: the article or collection in this tab that `landingPage` names",
      ),
    landingPage: slug
      .optional()
      .describe(
        "With `landing: \"page\"` (and required with it): the slug of an article or collection in this tab. A picked page a reader can't read there (unpublished, hidden, restricted, moved to another tab) shows them the overview instead",
      )
      .meta({ examples: ["getting-started"] }),
    ...accessFields,
  }),
  output: tabOutput.describe("The tab, changed"),
  example: { name: "API reference", landing: "page", landingPage: "getting-started" },
  run: async ({ projectId }, input) => {
    if ((input.landing === "page") !== (input.landingPage !== undefined)) {
      throw new OperationError(400, "invalid_input", input.landingPage === undefined ? "Pick the page it shows" : "landingPage goes with landing “page”");
    }
    const saved = tabView(
      await prisma.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        const { id, name } = await lockedTab(tx, projectId, input.slug);
        // Only a new name moves the tab's address (saving its landing page sends the name as it is).
        const renamed = input.name !== undefined && input.name !== name;
        const page =
          input.landingPage === undefined
            ? { landingArticleId: null, landingCollectionId: null }
            : await landingPageIn(tx, projectId, { id, first: (await tabsOf(tx, projectId))[0]?.id === id }, input.landingPage);
        const access = await accessChange(tx, projectId, input);
        return tx.docsTab.update({
          where: { id },
          data: {
            ...(renamed && { name: input.name, slug: await freeDocsSlug(tx, projectId, input.name!, "tab", { id, slug: input.slug }) }),
            ...(input.landing && { landing: input.landing.toUpperCase() as Uppercase<DocsLanding>, ...page }),
            ...(access && { access: access.access, noAccess: access.noAccess, ...(access.groups && { groups: { deleteMany: {}, create: access.groups } }) }),
          },
          select: tabSelect(projectId),
        });
      }),
    );
    if (input.name !== undefined) {
      await queueLabels(projectId);
    }
    return saved;
  },
});

/**
 * Before tab `tabId` stops governing them (deleted, or no longer first): its top-level collections, or
 * the articles in no collection, that inherit take its "Who can read", so a tab change never opens
 * what it kept closed (it may narrow); and those that inherit "People without access" take what it
 * came to (a tab that inherits hides) when the tab they go under (`to`; null: none) comes to
 * something else, so it never changes what the rest see of them either. Call it with the project locked.
 */
async function keepTabAccess(tx: Prisma.TransactionClient, projectId: string, tabId: string, what: "collections" | "uncollected", to: string | null) {
  const tab = await tx.docsTab.findUniqueOrThrow({ where: { id: tabId }, select: { access: true, noAccess: true, groups: { select: { groupId: true } } } });
  const next = to ? await tx.docsTab.findUniqueOrThrow({ where: { id: to }, select: { noAccess: true } }) : null;
  const shown = (noAccess: NoAccess | undefined) => (noAccess === "LOCK" ? "LOCK" : "HIDE");
  if (shown(tab.noAccess) !== shown(next?.noAccess)) {
    const where = { projectId, noAccess: "INHERIT" as const };
    if (what === "collections") {
      await tx.collection.updateMany({ where: { ...where, tabId, parentId: null }, data: { noAccess: shown(tab.noAccess) } });
    } else {
      await tx.article.updateMany({ where: { ...where, collectionId: null }, data: { noAccess: shown(tab.noAccess) } });
    }
  }
  if (tab.access === "INHERIT") {
    return;
  }
  if (what === "collections") {
    const ids = (await tx.collection.findMany({ where: { projectId, tabId, parentId: null, access: "INHERIT" }, select: { id: true } })).map((c) => c.id);
    await tx.collection.updateMany({ where: { id: { in: ids } }, data: { access: tab.access } });
    await tx.collectionGroup.createMany({ data: ids.flatMap((collectionId) => tab.groups.map((g) => ({ collectionId, groupId: g.groupId }))), skipDuplicates: true });
  } else {
    const ids = (await tx.article.findMany({ where: { projectId, collectionId: null, access: "INHERIT" }, select: { id: true } })).map((a) => a.id);
    await tx.article.updateMany({ where: { id: { in: ids } }, data: { access: tab.access } });
    await tx.articleGroup.createMany({ data: ids.flatMap((articleId) => tab.groups.map((g) => ({ articleId, groupId: g.groupId }))), skipDuplicates: true });
  }
}

export const reorderTab = defineOperation({
  name: "tabs.reorder",
  title: "Move a tab",
  summary:
    "Move a docs tab among the tabs; the others keep their order around it. Readers see the tabs in this order, the first one when they open the docs. The articles in no collection keep who can read them when another tab becomes first",
  method: "POST",
  path: "/tabs/{slug}/reorder",
  scope: "write",
  access: "team",
  input: z.object({ slug: tabSlug, position: position.optional().describe("Its place among the tabs, 0 first; left out, last").meta({ examples: [0] }) }),
  output: tabOutput.describe("The tab, moved"),
  example: { position: 0 },
  run: async ({ projectId }, input) =>
    tabView(
      await prisma.$transaction(async (tx) => {
        await lockProject(tx, projectId);
        const { id } = await lockedTab(tx, projectId, input.slug);
        const tabs = await tabsOf(tx, projectId);
        const order = placed(tabs, id, input.position);
        // The first tab governs the articles in no collection: a new one mustn't open them.
        if (tabs[0] && order[0] !== tabs[0].id) {
          await keepTabAccess(tx, projectId, tabs[0].id, "uncollected", order[0] ?? null);
        }
        await renumber(tx, "docs_tab", order);
        return tx.docsTab.findUniqueOrThrow({ where: { id }, select: tabSelect(projectId) });
      }),
    ),
});

export const deleteTab = defineOperation({
  name: "tabs.delete",
  title: "Delete a tab",
  summary:
    "Delete a docs tab. Its collections and API references move last into the tab before it; references are unpublished if the tab restricted who can read it (they have no access of their own). The first tab, the docs' home (/help), can't be deleted while there are others: move another first (409)",
  method: "DELETE",
  path: "/tabs/{slug}",
  scope: "write",
  access: "team",
  errors: [409],
  input: z.object({ slug: tabSlug }),
  output: z
    .object({
      deleted: z.string().describe("The deleted tab's slug").meta({ examples: ["guides"] }),
      movedTo: z.string().nullable().describe("The tab its collections went to (its slug), last there with everything in them, and they keep who can read them; null when deleting the only tab leaves the docs without tabs").meta({ examples: ["docs"] }),
    })
    .describe("The tab deleted, and where its collections went"),
  run: async ({ projectId }, input) => {
    // Locked, so a collection being saved into it lands first (and moves) or finds it gone.
    const movedTo = await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const { id } = await lockedTab(tx, projectId, input.slug);
      const tabs = await tabsOf(tx, projectId);
      const at = tabs.findIndex((s) => s.id === id);
      if (at === 0 && tabs.length > 1) {
        throw new OperationError(409, "first_tab", "Move another tab first: the first tab is your help center's home");
      }
      const target = tabs[at - 1] ?? null;
      const inTab = (tabId: string | null) =>
        tx.collection.findMany({ where: siblingsWhere(projectId, null, tabId), orderBy: siblingOrder, select: { id: true } });
      // What it governed keeps who can read it: its collections, and (the first tab) the articles in none.
      await keepTabAccess(tx, projectId, id, "collections", target?.id ?? null);
      if (at === 0) {
        await keepTabAccess(tx, projectId, id, "uncollected", null);
      }
      const moving = await inTab(id);
      if (moving.length > 0) {
        const staying = target ? await inTab(target.id) : [];
        await tx.collection.updateMany({ where: { tabId: id }, data: { tabId: target?.id ?? null } });
        await renumber(tx, "collection", [...staying, ...moving].map((c) => c.id));
      }
      // Its API references go with them, last there. They have no access of their own, so one a
      // restricted tab kept closed becomes a draft: the move opens nothing.
      const references = (tabId: string | null) =>
        tx.apiReference.findMany({ where: { projectId, tabId }, orderBy: [{ order: "asc" }, { name: "asc" }], select: { id: true } });
      const referencesMoving = await references(id);
      if (referencesMoving.length > 0) {
        const { access } = await tx.docsTab.findUniqueOrThrow({ where: { id }, select: { access: true } });
        const referencesStaying = await references(target?.id ?? null);
        await tx.apiReference.updateMany({ where: { tabId: id }, data: { tabId: target?.id ?? null, ...(access !== "INHERIT" && { publishedAt: null }) } });
        await renumber(tx, "api_reference", [...referencesStaying, ...referencesMoving].map((r) => r.id));
      }
      await tx.docsTab.delete({ where: { id } });
      return target?.slug ?? null;
    });
    // movedTo: where its collections went (null: there are no tabs left).
    return { deleted: input.slug, movedTo };
  },
});

export const setArticleLanguageSlug = defineOperation({
  name: "articles.languageSlug",
  title: "Set an article's language slug",
  summary:
    "Give an article its own address in one of the project's other languages, /<language>/help/<slug>, instead of one from its translated title. Its old one there still leads to it. Refused (409) when another article has it in that language, or a tab, collection or API reference has it",
  method: "PATCH",
  path: "/articles/{slug}/languages/{language}",
  scope: "write",
  access: "team",
  errors: [409],
  input: z.object({
    slug: articleRef,
    language: z.enum(LANGUAGE_CODES).describe("The language's code").meta({ examples: ["de"] }),
    newSlug: customSlug.describe("Its slug in that language: lowercase letters, digits and hyphens").meta({ examples: ["abrechnung"] }),
  }),
  output: z
    .object({
      language: z.string().describe("The language's code").meta({ examples: ["de"] }),
      slug: z.string().describe("Its slug in that language").meta({ examples: ["abrechnung"] }),
    })
    .describe("The article's address in that language"),
  run: async ({ projectId }, input) => {
    const article = await teamArticle(projectId, input.slug);
    return prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const version = await tx.articleTranslation.findUnique({ where: { articleId_language: { articleId: article.id, language: input.language } }, select: { id: true, slug: true } });
      if (!version) {
        throw new OperationError(404, "not_found", `The article has no version in ${LANGUAGES[input.language].name}`);
      }
      if (version.slug !== input.newSlug) {
        const refused = await languageSlugRefused(tx, projectId, input.language, input.newSlug, { ...version, articleId: article.id });
        if (refused) {
          throw refused.reason === "reserved" ? new OperationError(400, "invalid_input", refused.message) : new OperationError(409, "conflict", refused.message);
        }
        await claimLanguageSlug(tx, projectId, input.language, input.newSlug, { ...version, articleId: article.id });
      }
      await tx.articleTranslation.update({ where: { id: version.id }, data: { slug: input.newSlug, customSlug: true } });
      return { language: input.language, slug: input.newSlug };
    });
  },
});
