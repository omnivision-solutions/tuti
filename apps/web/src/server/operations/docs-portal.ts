import { ApiReferenceTreeStyle, prisma } from "@tuti/db";
import { wordBlocks } from "@tuti/shared/api-reference";
import { z } from "zod";

import type { SpecWords } from "@/lib/api-reference";
import { articleDescription } from "@/lib/article-links";

import { apiReferencePage, type ApiReferencePage } from "../api-reference-queries";
import { articleLinkTargets } from "../article-link-targets";
import { portalAddress } from "../custom-domains";
import {
  articleAddresses,
  articleEnd,
  articleMarkdown,
  articleNamed,
  type DocsContents,
  type DocsTabView,
  docsContents,
  docsHome,
  docsPage,
  landingAddresses,
  type LockedArticle,
  publishedArticle,
  shownPopularArticles,
  type TabLanding,
} from "../docs-queries";
import { searchForReader } from "../docs-search";
import { mediaUrls } from "../media-urls";
import { firstBoardPath } from "../portal-home";
import { branding } from "./branding";
import { defineOperation, OperationError } from "./define";
import { askAPerson, supportContact } from "./docs-escalate";

/** How many results /docs?q= shows: the most any search shows (readerDocs.logSearch counts up to it). */
export const SEARCH_PAGE_RESULTS = 10;

/** The longest docs slug or operation name an address may have: past it, no page (a 404, never a refused read). */
export const MAX_DOCS_SLUG = 200;
/** No NUL: Postgres can't hold one, so no page or search has it (lib/portal-docs-reads.ts gives no page instead). */
const noNul = (text: string) => !text.includes("\0");
const slug = z.string().min(1).max(MAX_DOCS_SLUG).refine(noNul);

type Published = NonNullable<Awaited<ReturnType<typeof publishedArticle>>>;

const missing = () => new OperationError(404, "not_found", "No such page");

/** The language a team's text is in where it's translated into the page's (docs/plan.md L9); else the team's. */
const lang = z.string().optional();
/** An article in a list: its slug and title, or its title alone with a lock. */
// `lang` and `own`: its title's language and its slug where it's translated into the page's (DocsArticleLink).
const articleLink = z.object({ slug: z.string(), title: z.string(), locked: z.literal(true).optional(), lang: z.string().optional(), own: z.string().optional() });
/** A collection (DocsCollection): what's in it, or its name with a lock. */
const collection = z.object({
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  icon: z.string().nullable(),
  articles: z.array(articleLink),
  get collections() {
    return z.array(collection);
  },
  locked: z.literal(true).optional(),
  sample: z.literal(true).optional(),
  lang,
});
/** A published API reference with something on the help center, as the tree and a tab list it. */
const referenceLink = z.object({ slug: z.string(), name: z.string() });
/** A tab (portalTab). */
const tab = z.object({
  slug: z.string(),
  name: z.string(),
  collections: z.array(collection),
  uncollected: z.array(articleLink),
  references: z.array(referenceLink),
  locked: z.literal(true).optional(),
  lang,
});
/** The docs (portalDocs): `home` the first tab's slug, null without tabs. */
const docs = z.object({
  collections: z.array(collection),
  uncollected: z.array(articleLink),
  references: z.array(referenceLink),
  tabs: z.array(tab),
  home: z.string().nullable(),
  signedIn: z.boolean(),
});
/** What a page needs of the portal for its links, Markdown and search data (portalSite). */
const site = z.object({ address: z.string(), name: z.string(), public: z.boolean() });
/** How to reach the team (supportContact). */
const support = z.object({ messages: z.boolean(), email: z.string().nullable() }).nullable();
/** An article's address in each language it's in, by language. */
const addresses = z.record(z.string(), z.string());
/** Where an article is: its collection, where it has one. */
const inCollection = z.object({ slug: z.string(), name: z.string() }).nullable();

/**
 * A value from the team's own spec as uploaded (an example, a default, an enum's values), or one made from it (GraphQL's
 * variables): any JSON, so an object in it is any keys (reader-outputs.test.ts lists where: SPEC_VALUES).
 */
const specValue: z.ZodType<unknown> = z.lazy(() => z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(specValue), z.record(z.string(), z.unknown())]));
/** A value's type as the pages show it (ApiSchema). */
const apiSchema = z.object({
  type: z.string(),
  ref: z.string().optional(),
  description: z.string().optional(),
  nullable: z.boolean().optional(),
  deprecated: z.boolean().optional(),
  format: z.string().optional(),
  constraints: z.string().optional(),
  enum: z.array(specValue).optional(),
  default: specValue.optional(),
  get properties() {
    return z.array(z.intersection(apiSchema, z.object({ name: z.string(), required: z.boolean() }))).optional();
  },
  get items() {
    return apiSchema.optional();
  },
  get oneOf() {
    return z.array(apiSchema).optional();
  },
});
/** Where requests go (ApiServer). */
const apiServer = z.object({
  url: z.string(),
  description: z.string(),
  variables: z.record(z.string(), z.object({ default: z.string(), enum: z.array(z.string()).optional(), description: z.string() })).optional(),
});
const OPERATION_KINDS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE", "query", "mutation", "subscription"] as const;
/** What the request console reads of a spec (and the overview, with its version and description): its format, servers and ways of signing. */
export const apiConsoleDoc = z.object({
  format: z.enum(["openapi", "graphql"]),
  servers: z.array(apiServer),
  auth: z.array(
    z.object({ key: z.string(), kind: z.enum(["bearer", "basic", "header", "query", "cookie", "oauth2", "openIdConnect"]), name: z.string(), description: z.string() }),
  ),
});
/** An operation, all of it (ApiOperation): its own page, and Try it. */
export const apiOperation = z.object({
  key: z.string(),
  slug: z.string(),
  group: z.string(),
  alsoIn: z.array(z.string()).optional(),
  kind: z.enum(OPERATION_KINDS),
  path: z.string(),
  title: z.string(),
  description: z.string(),
  deprecated: z.boolean(),
  auth: z.array(z.array(z.string())),
  servers: z.array(apiServer).optional(),
  params: z.array(
    z.object({
      name: z.string(),
      in: z.enum(["path", "query", "header", "cookie", "argument"]),
      required: z.boolean(),
      description: z.string(),
      schema: apiSchema,
      example: specValue.optional(),
    }),
  ),
  body: z.object({ required: z.boolean(), contentType: z.string(), schema: apiSchema, example: specValue.optional() }).nullable(),
  responses: z.array(z.object({ status: z.string(), description: z.string(), contentType: z.string().nullable(), schema: apiSchema.nullable(), example: specValue.optional() })),
  query: z.object({ text: z.string(), variables: z.record(z.string(), specValue) }).optional(),
});
/** The spec's words in the address's language where they're translated whole (SpecWords). */
const specWords = z.object({ translated: z.array(z.string()), language: z.string().optional(), team: z.string().optional() });
/** An API reference (portalReference). */
const reference = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("reference"),
    reference: z.object({ slug: z.string(), name: z.string(), baseUrl: z.string().nullable(), treeStyle: z.enum(ApiReferenceTreeStyle), tryIt: z.boolean() }),
    tab: z.string().nullable(),
    words: specWords,
    doc: apiConsoleDoc.extend({ version: z.string().nullable(), description: z.string() }),
    groups: z.array(z.object({ key: z.string(), name: z.string(), description: z.string() })),
    operations: z.array(
      z.object({ slug: z.string(), title: z.string(), kind: z.enum(OPERATION_KINDS), group: z.string(), deprecated: z.boolean(), auth: z.array(z.array(z.string())), servers: z.array(apiServer).optional() }),
    ),
    restricted: z.boolean(),
  }),
  z.object({ kind: z.literal("locked"), reference: z.object({ slug: z.string(), name: z.string() }), tab: z.string().nullable(), words: specWords, signedIn: z.boolean() }),
]);

/** What a docs page is (docs.portalPage's `view`). */
const view = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("overview"), popular: z.array(articleLink), support }),
  z.object({
    kind: z.literal("article"),
    /** Its default-language slug; `own`, its slug at this address (none on a tab's path). */
    slug: z.string(),
    own: z.string().optional(),
    article: z.object({
      title: z.string(),
      description: z.string(),
      /** The team's own description, empty when they set none: the line under the title. */
      summary: z.string(),
      publishedAt: z.iso.datetime(),
      updatedAt: z.iso.datetime().nullable(),
      noindex: z.boolean(),
      sample: z.boolean(),
      language: z.string().nullable(),
      untranslated: z.boolean(),
      collection: inCollection,
      tab: z.string().nullable(),
      restricted: z.boolean(),
      doc: z.record(z.string(), z.unknown()),
    }),
    markdown: z.string(),
    media: z.record(z.string(), z.string()).nullable(),
    links: z.object({
      addresses: z.array(z.string()),
      articles: z.record(z.string(), z.object({ slug: z.string(), preview: z.object({ title: z.string(), description: z.string(), collection: z.string().nullable() }) }).nullable()),
    }),
    end: z.object({ previous: articleLink.nullable(), next: articleLink.nullable(), related: z.array(articleLink) }),
    support,
    addresses,
  }),
  z.object({
    kind: z.literal("locked"),
    slug: z.string(),
    own: z.string(),
    article: z.object({ title: z.string(), language: z.string().nullable(), untranslated: z.boolean(), collection: inCollection, tab: z.string().nullable(), signedIn: z.boolean() }),
    addresses,
  }),
  z.object({ kind: z.literal("collection"), tab: tab.nullable(), parent: collection.nullable(), collection }),
  z.object({ kind: z.literal("reference"), reference }),
  z.object({ kind: z.literal("lockedTab") }),
  z.object({ kind: z.literal("redirect"), path: z.string() }),
]);

/** The docs as a portal page shows them (its tabs row, tree and cards): never a tab's landing or what it picked, which are resolved here. */
function portalDocs({ collections, uncollected, references, tabs, home, signedIn }: DocsContents) {
  return { collections, uncollected, references, tabs: tabs.map(portalTab), home, signedIn };
}
export type PortalDocs = ReturnType<typeof portalDocs>;

/** A tab as portalDocs gives it. Its collections stay the same objects as the docs' (the pages find them by slug, findCollection by identity). */
const portalTab = ({ slug, name, collections, uncollected, references, locked, lang }: DocsTabView) => ({ slug, name, collections, uncollected, references, locked, lang });
export type PortalTab = ReturnType<typeof portalTab>;

/**
 * An article as its page shows it: never its ids, who may read it, or its raw text; its description worked out; `noindex`
 * whether search engines are kept from it (unlisted, or the team blocked indexing), not why.
 */
function portalArticle(article: Published) {
  const { title, publishedAt, updatedAt, listing, noindex, sample, language, untranslated, collection, tab, restricted, doc } = article;
  return { title, description: articleDescription(article), summary: article.description, publishedAt, updatedAt, noindex: listing === "UNLISTED" || noindex, sample, language, untranslated, collection, tab, restricted, doc };
}
export type PortalArticle = ReturnType<typeof portalArticle>;

/** A locked article: its title, where it is (when this reader sees that), and whether they're signed in. */
const portalLocked = ({ title, language, untranslated, collection, tab, signedIn }: LockedArticle) => ({ title, language, untranslated, collection, tab, signedIn });

/**
 * An API reference as its pages show it (apiReferencePage: only what's on the help center). Of the spec, what the pages
 * and the request console read: its format, version and description, servers and ways of signing; its groups; and each
 * operation as the tree and the overview list it, never what it takes or answers (its own page reads that one operation).
 * A locked one: its name and tab alone, never its operations. `alongside`: what the read sends with it of the spec (an
 * operation's page: the operation, or a locked one's title), whose translated words it keeps too (wordsIn).
 */
function portalReference(page: ApiReferencePage, alongside?: unknown) {
  if (page.kind === "locked") {
    const { kind, reference, tab, words, signedIn } = page;
    return { kind, reference, tab, words: wordsIn(words, alongside), signedIn };
  }
  const { kind, reference, tab, words, doc, groups, operations, restricted } = page;
  const { format, version, description, servers, auth } = doc;
  const shown = {
    doc: { format, version, description, servers, auth },
    groups,
    operations: operations.map(({ slug, title, kind, group, deprecated, auth, servers }) => ({ slug, title, kind, group, deprecated, auth, servers })),
  };
  return { kind, reference, tab, words: wordsIn(words, [shown, alongside]), ...shown, restricted };
}

/**
 * Of the spec's texts translated whole into the page's language (SpecWords), only those `shown` has: a text, or a block of
 * one (a card shows a description's first block), as langOf looks them up. Never another operation's words.
 */
function wordsIn(words: SpecWords, shown: unknown): SpecWords {
  // The default language's address, most pages: nothing translated, nothing to look for.
  if (words.translated.length === 0) {
    return words;
  }
  const texts = new Set<string>();
  const walk = (value: unknown) => {
    if (typeof value === "string") {
      texts.add(value);
      // A line as written is one block, itself: only several lines, or a line with space around it, have others.
      if (/[\r\n]/.test(value) || value !== value.trim()) {
        wordBlocks(value).forEach((block) => texts.add(block.text));
      }
    } else if (value && typeof value === "object") {
      Object.values(value).forEach(walk);
    }
  };
  walk(shown);
  return { ...words, translated: words.translated.filter((text) => texts.has(text)) };
}
export type PortalReference = ReturnType<typeof portalReference>;

/** Everything an article's page shows besides the docs: its Markdown, media, links, its end and how to reach the team. */
async function articleView(project: string, slug: string, article: Published, docs: DocsContents, addresses: Record<string, string>) {
  const shown = portalArticle(article);
  const [markdown, media, links, end, support] = await Promise.all([
    articleMarkdown(article),
    mediaUrls(article.doc),
    articleLinkTargets(project, article.doc),
    articleEnd(project, slug, article.collection?.slug ?? null, article.tab, docs),
    supportContact(project),
  ]);
  return { kind: "article" as const, slug, article: shown, markdown, media, links, end, support, addresses };
}

/** What a tab's path shows (the docs' home's too): its overview with what it lists, or the page in its place. */
async function landingView(project: string, docs: DocsContents, tab: DocsTabView | null, landing: TabLanding, path: string, preview: boolean) {
  switch (landing.kind) {
    case "overview": {
      const home = !tab || tab.slug === docs.home;
      const [popular, support] = await Promise.all([shownPopularArticles(project, tab ?? docs, { preview }), home ? supportContact(project) : null]);
      return { kind: "overview" as const, popular, support };
    }
    case "article":
      return articleView(project, landing.slug, landing.article, docs, await landingAddresses(project, landing.slug, path));
    case "collection":
      return { kind: "collection" as const, tab: landing.tab && portalTab(landing.tab), parent: landing.parent, collection: landing.collection };
    case "reference":
      return referenceView(project, landing.slug);
  }
}

async function referenceView(project: string, slug: string) {
  const reference = await apiReferencePage(project, slug);
  return reference && { kind: "reference" as const, reference: portalReference(reference) };
}

/**
 * What a docs page needs of the portal for its links, Markdown and search data (lib/portal-page-metadata.ts's JsonLdSite):
 * its address, its name as it shows it (portal.shell's), and whether it's public.
 */
async function portalSite(projectId: string, project: string) {
  const [address, brand, row] = await Promise.all([
    portalAddress(project),
    branding({ id: projectId }),
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true, portalAccess: true } }),
  ]);
  return { address, name: brand?.seo.title || row.name, public: row.portalAccess === "PUBLIC" };
}

/**
 * A docs page on the portal, for whoever may read it (`slug`; none for /docs): the docs as they see them (their tabs and
 * tree), and what the page is. A tab's path (/docs, /docs/<tab>): `tab`, and its overview, a locked tab, or the article,
 * collection or API reference it shows in its place. Else an article (or one locked for them, by its title alone), a
 * collection, an API reference, or where the page went. Nothing for a page they may not see. Never an id, who may read
 * what, an article's raw text, or what the team hid from an API reference.
 */
export const getPortalDocsPage = defineOperation({
  name: "docs.portalPage",
  title: "Read a docs page on the portal",
  summary: "A docs page as the reader sees it: the docs' tabs and tree, and the article, collection, tab or API reference it shows.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({
    slug: slug.nullable(),
    /** Customize's preview: its Popular articles as its unsaved setting says. */
    preview: z.boolean().optional(),
  }),
  output: z.object({ docs, site, tab: tab.nullable(), view }),
  run: async ({ projectId }, input) => {
    const project = (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } })).slug;
    const preview = input.preview ?? false;
    const shell = portalSite(projectId, project);
    if (input.slug === null) {
      const { docs, tab, landing } = await docsHome(project);
      const view = tab?.locked ? { kind: "lockedTab" as const } : await landingView(project, docs, tab, landing, "/docs", preview);
      if (!view) {
        throw missing();
      }
      return { docs: portalDocs(docs), site: await shell, tab: tab && portalTab(tab), view };
    }
    const page = await docsPage(project, input.slug);
    const docs = page && "docs" in page ? page.docs : await docsContents(project);
    const view = await (async () => {
      switch (page?.kind) {
        case undefined:
          return referenceView(project, input.slug!);
        case "redirect":
          return { kind: "redirect" as const, path: page.path };
        case "tab":
          return page.tab.locked ? { kind: "lockedTab" as const } : landingView(project, docs, page.tab, page.landing, `/docs/${input.slug}`, preview);
        case "collection":
          return { kind: "collection" as const, tab: page.tab && portalTab(page.tab), parent: page.parent, collection: page.collection };
        case "article":
        case "locked": {
          // By its default-language slug (its Markdown, the tree's current page), whichever language's address it's at.
          const own = (await articleNamed(project, input.slug!))?.slug ?? input.slug!;
          return page.kind === "article"
            ? { ...(await articleView(project, own, page.article, docs, await articleAddresses(project, own))), own: input.slug! }
            : { kind: "locked" as const, slug: own, own: input.slug!, article: portalLocked(page.article), addresses: await articleAddresses(project, own) };
        }
      }
    })();
    if (!view) {
      throw missing();
    }
    return { docs: portalDocs(docs), site: await shell, tab: page?.kind === "tab" ? portalTab(page.tab) : null, view };
  },
});

/**
 * An API reference's operation on the portal, for whoever may read its tab: the docs (for its tree), the reference (only
 * what's on the help center) and the operation; one locked for them, by its title alone. Nothing for one they may not see.
 */
export const getPortalDocsOperation = defineOperation({
  name: "docs.portalOperation",
  title: "Read an API operation's page on the portal",
  summary: "An API reference's operation as the reader sees it, with the docs' tabs and tree.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({ reference: slug, operation: slug }),
  output: z.object({ docs, site, reference, operation: apiOperation.nullable(), title: z.string() }),
  run: async ({ projectId }, input) => {
    const project = (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } })).slug;
    const reference = await apiReferencePage(project, input.reference);
    const operation = reference?.kind === "reference" ? (reference.operations.find((o) => o.slug === input.operation) ?? null) : null;
    const title = reference?.kind === "locked" ? reference.operations.find((o) => o.slug === input.operation)?.title : operation?.title;
    if (!reference || title === undefined) {
      throw missing();
    }
    const [docs, shell] = await Promise.all([docsContents(project), portalSite(projectId, project)]);
    return { docs: portalDocs(docs), site: shell, reference: portalReference(reference, operation ?? title), operation, title };
  },
});

/**
 * The docs' search on the portal (/docs?q=), for whoever may read it: the docs (for the tree beside it), the articles and
 * operations matching `q` they may see (a locked article by its title alone, without a passage), and for the AI answer
 * above them, the team's address to ask (the reader's own email to send from) and the first board's path for feedback.
 */
export const getPortalDocsSearch = defineOperation({
  name: "docs.portalSearch",
  title: "Search the docs on the portal",
  summary: "The articles and API operations matching a search, as the reader may see them, with the docs' tabs and tree.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({ q: z.string().trim().min(1).max(200).refine(noNul) }),
  output: z.object({
    docs,
    tab: tab.nullable(),
    results: z.array(z.object({ slug: z.string(), title: z.string(), snippet: z.string(), locked: z.literal(true).optional(), method: z.string().optional(), lang })),
    /** The reader's own address to ask from (empty signed out); null where the team takes no questions. */
    askAPerson: z.object({ email: z.string() }).nullable(),
    feedbackPath: z.string().nullable(),
  }),
  run: async ({ projectId }, input) => {
    const project = (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } })).slug;
    const [{ docs, tab }, results, ask, feedbackPath] = await Promise.all([
      docsHome(project),
      // Counted in the team's insights from the page in the browser (readerDocs.logSearch): a read changes nothing.
      searchForReader(projectId, project, input.q, SEARCH_PAGE_RESULTS, { operations: true, log: false }),
      askAPerson(project),
      firstBoardPath(project),
    ]);
    return { docs: portalDocs(docs), tab: tab && portalTab(tab), results, askAPerson: ask, feedbackPath };
  },
});
