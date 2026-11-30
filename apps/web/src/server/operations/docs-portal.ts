import { prisma } from "@tuti/db";
import { z } from "zod";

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

/** A page's own parts, by name, as it shows them: an internal read, in no spec and no MCP tool, so each is the page's type. */
const parts = (keys: string[]) => z.object(Object.fromEntries(keys.map((key) => [key, z.unknown()])));

/** How many results /docs?q= shows: the most any search shows (readerDocs.logSearch counts up to it). */
export const SEARCH_PAGE_RESULTS = 10;

/** The longest docs slug or operation name an address may have: past it, no page (a 404, never a refused read). */
export const MAX_DOCS_SLUG = 200;
/** No NUL: Postgres can't hold one, so no page or search has it (lib/portal-docs-reads.ts gives no page instead). */
const noNul = (text: string) => !text.includes("\0");
const slug = z.string().min(1).max(MAX_DOCS_SLUG).refine(noNul);

type Published = NonNullable<Awaited<ReturnType<typeof publishedArticle>>>;

const missing = () => new OperationError(404, "not_found", "No such page");

/** A tab without the page its path picked (resolved here): never a locked tab's pick. */
export const shownTab = <T extends DocsContents["tabs"][number] | null>(tab: T): T => (tab && { ...tab, page: null }) as T;

/** The docs as this reader sees them, their tabs without their picks. */
export const shownDocs = (docs: DocsContents): DocsContents => ({ ...docs, tabs: docs.tabs.map(shownTab) });

/** An article as its page shows it: never its ids, who may read it, or its raw text; its description worked out (`summary`:
 * the team's own, empty when they set none, for the line under its title). */
export function shownArticle(article: Published) {
  const { title, publishedAt, updatedAt, listing, noindex, sample, language, untranslated, collection, tab, restricted, doc } = article;
  return { title, description: articleDescription(article), summary: article.description, publishedAt, updatedAt, listing, noindex, sample, language, untranslated, collection, tab, restricted, doc };
}
export type PortalArticle = ReturnType<typeof shownArticle>;

/** A locked article: its title, where it is (when this reader sees that), and whether they're signed in. */
export const shownLocked = ({ slug, title, language, untranslated, collection, tab, signedIn }: LockedArticle) => ({ slug, title, language, untranslated, collection, tab, signedIn });
export type PortalLockedArticle = ReturnType<typeof shownLocked>;

/** An API reference's page as this reader sees it (apiReferencePage: only what's on the help center). */
export type PortalReference = ApiReferencePage;

/** Everything an article's page shows besides the docs: its Markdown, media, links, its end and how to reach the team. */
async function articleView(project: string, slug: string, article: Published, docs: DocsContents, addresses: Record<string, string>) {
  const shown = shownArticle(article);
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
async function landingView(project: string, docs: DocsContents, tab: DocsContents["tabs"][number] | null, landing: TabLanding, path: string, preview: boolean) {
  switch (landing.kind) {
    case "overview": {
      const home = !tab || tab.slug === docs.home;
      const [popular, support] = await Promise.all([shownPopularArticles(project, tab ?? docs, { preview }), home ? supportContact(project) : null]);
      return { kind: "overview" as const, popular, support };
    }
    case "article":
      return articleView(project, landing.slug, landing.article, docs, await landingAddresses(project, landing.slug, path));
    case "collection":
      return { kind: "collection" as const, tab: shownTab(landing.tab), parent: landing.parent, collection: landing.collection };
    case "reference":
      return referenceView(project, landing.slug);
  }
}

async function referenceView(project: string, slug: string) {
  const reference = await apiReferencePage(project, slug);
  return reference && { kind: "reference" as const, reference };
}

/**
 * What a docs page needs of the portal for its links, Markdown and search data (lib/portal-page-metadata.ts's JsonLdSite):
 * its address, its name as it shows it (portal.shell's), and whether it's public.
 */
async function site(projectId: string, project: string) {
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
  output: parts(["docs", "site", "tab", "view"]),
  run: async ({ projectId }, input) => {
    const project = (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } })).slug;
    const preview = input.preview ?? false;
    const shell = site(projectId, project);
    if (input.slug === null) {
      const { docs, tab, landing } = await docsHome(project);
      const view = tab?.locked ? { kind: "lockedTab" as const } : await landingView(project, docs, tab, landing, "/docs", preview);
      if (!view) {
        throw missing();
      }
      return { docs: shownDocs(docs), site: await shell, tab: shownTab(tab), view };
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
          return { kind: "collection" as const, tab: shownTab(page.tab), parent: page.parent, collection: page.collection };
        case "article":
        case "locked": {
          // By its default-language slug (its Markdown, the tree's current page), whichever language's address it's at.
          const own = (await articleNamed(project, input.slug!))?.slug ?? input.slug!;
          return page.kind === "article"
            ? { ...(await articleView(project, own, page.article, docs, await articleAddresses(project, own))), own: input.slug! }
            : { kind: "locked" as const, slug: own, own: input.slug!, article: shownLocked(page.article), addresses: await articleAddresses(project, own) };
        }
      }
    })();
    if (!view) {
      throw missing();
    }
    return { docs: shownDocs(docs), site: await shell, tab: page?.kind === "tab" ? shownTab(page.tab) : null, view };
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
  output: parts(["docs", "site", "reference", "operation", "title"]),
  run: async ({ projectId }, input) => {
    const project = (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } })).slug;
    const reference = await apiReferencePage(project, input.reference);
    const operation = reference?.kind === "reference" ? (reference.operations.find((o) => o.slug === input.operation) ?? null) : null;
    const title = reference?.kind === "locked" ? reference.operations.find((o) => o.slug === input.operation)?.title : operation?.title;
    if (!reference || title === undefined) {
      throw missing();
    }
    const [docs, shell] = await Promise.all([docsContents(project), site(projectId, project)]);
    return { docs: shownDocs(docs), site: shell, reference, operation, title };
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
  output: parts(["docs", "tab", "results", "askAPerson", "feedbackPath"]),
  run: async ({ projectId }, input) => {
    const project = (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } })).slug;
    const [{ docs, tab }, results, ask, feedbackPath] = await Promise.all([
      docsHome(project),
      // Counted in the team's insights from the page in the browser (readerDocs.logSearch): a read changes nothing.
      searchForReader(projectId, project, input.q, SEARCH_PAGE_RESULTS, { operations: true, log: false }),
      askAPerson(project),
      firstBoardPath(project),
    ]);
    return { docs: shownDocs(docs), tab: shownTab(tab), results, askAPerson: ask, feedbackPath };
  },
});
