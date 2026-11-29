import { prisma } from "@tuti/db";
import { aiPausedRead } from "@tuti/jobs";
import { aiEnabled, isLanguage, LANGUAGES } from "@tuti/shared";
import { cache } from "react";
import { z } from "zod";

import { type Listing, LISTINGS } from "@/lib/article-listing";
import { levelSelect } from "@/lib/reader-groups";

import { accessChoices, collectionOptions } from "../docs-queries";
import { mediaUrls } from "../media-urls";
import { accessBadgeFor, articleStats, contentsMeta, type TeamDocs, teamDocs, treeArticle } from "../team-docs";
import { defineOperation, OperationError } from "./define";
import { restorableSince, tabOutput } from "./docs";
import { tabTranslations } from "./label-translations";
import { readLatestVerifyAll, verifyAllEstimate, verifyAllOutput, verifyAllUnavailable } from "./verify";

/** The app's Docs pages: the docs' home (`docs.home`), a collection's page (`docs.collection`), a tab's (`docs.tab`) and a new article's (`docs.newArticle`). */

/**
 * Every live article's row details, by slug (once per request): its state, listing, access, sample, last save, and its
 * views and helpful answers in Reporting's window.
 */
const articleDetails = cache(async (projectId: string) => {
  const [details, stats, access, saves] = await Promise.all([
    prisma.article.findMany({
      where: { projectId, deletedAt: null },
      select: {
        id: true,
        slug: true,
        title: true,
        publishedAt: true,
        updatedAt: true,
        listing: true,
        sample: true,
        ...levelSelect,
        changes: { select: { updatedAt: true } },
        revisions: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: { id: true } },
      },
    }),
    articleStats(projectId),
    accessChoices(projectId),
    // When each was last saved (its newest version), in one grouped query: `updatedAt` moves on writes that aren't saves
    // (a move, a tab's access).
    prisma.articleRevision.groupBy({ by: ["articleId"], where: { article: { projectId, deletedAt: null } }, _max: { createdAt: true } }),
  ]);
  const badge = accessBadgeFor(access);
  const savedAt = new Map(saves.map((s) => [s.articleId, s._max.createdAt]));
  return new Map(
    details.map((d) => [
      d.slug,
      {
        ...d,
        access: badge(d),
        savedAt: savedAt.get(d.id) ?? d.updatedAt,
        views: stats.get(d.id)?.views ?? 0,
        helpful: stats.get(d.id)?.helpful ?? 0,
      },
    ]),
  );
});
type ArticleDetails = Awaited<ReturnType<typeof articleDetails>>;

const rowOutput = z.object({
  slug: z.string(),
  title: z.string(),
  /** Where it isn't simply out as written: a draft, or published with changes not published. */
  state: z.enum(["draft", "changes"]).nullable(),
  published: z.boolean(),
  listing: z.enum(LISTINGS),
  /** Who can read it, when it doesn't inherit ("Signed-in"). */
  access: z.string().nullable(),
  sample: z.boolean(),
  views: z.number(),
  helpful: z.number(),
  /** Its last save (null: gone since the tree was read). */
  saved: z.string().nullable(),
});

/** Article `{ slug, title }` as a list's row (the tree's title: the details may be a moment newer). */
const rowOf = (details: ArticleDetails, { slug, title }: { slug: string; title: string }): z.infer<typeof rowOutput> => {
  const d = details.get(slug);
  return {
    slug,
    title,
    state: !d ? null : !d.publishedAt ? "draft" : d.changes ? "changes" : null,
    published: Boolean(d?.publishedAt),
    listing: (d?.listing.toLowerCase() ?? "everywhere") as Listing,
    access: d?.access ?? null,
    sample: d?.sample ?? false,
    views: d?.views ?? 0,
    helpful: d?.helpful ?? 0,
    saved: d?.savedAt.toISOString() ?? null,
  };
};

const childOutput = z.object({
  slug: z.string(),
  name: z.string(),
  /** Its icon, if the installed Lucide has it. */
  icon: z.string().nullable(),
  access: z.string().nullable(),
  /** What's in it, in words: "3 articles · 1 collection". */
  contents: z.string(),
});
const childOf = (docs: TeamDocs, badge: ReturnType<typeof accessBadgeFor>, c: TeamDocs["collections"][number]) => ({
  slug: c.slug,
  name: c.name,
  icon: c.knownIcon ? c.icon : null,
  access: badge(c),
  contents: contentsMeta(c, docs),
});

const referenceOutput = z.object({ slug: z.string(), name: z.string(), tab: z.string().nullable(), published: z.boolean(), count: z.number() });

/** A tab's contents (`tab` null: the docs without tabs): each top-level collection with its rows and the collections in it, its API references, and `uncollected` (the first tab's). */
const contentsOutput = z.object({
  groups: z.array(
    childOutput.extend({
      sample: z.boolean(),
      /** How many in it (at any depth) wait to be published. */
      waiting: z.number(),
      articles: z.array(rowOutput),
      children: z.array(childOutput),
    }),
  ),
  references: z.array(referenceOutput),
  uncollected: z.array(rowOutput),
});

async function contentsOf(projectId: string, docs: TeamDocs, tab: string | null, uncollected: TeamDocs["uncollected"]): Promise<z.infer<typeof contentsOutput>> {
  const top = docs.collections.filter((c) => c.parent === null && c.tab === tab);
  const references = docs.references.filter((r) => r.tab === tab);
  if (top.length === 0 && uncollected.length === 0 && references.length === 0) {
    return { groups: [], references, uncollected: [] };
  }
  const [details, access] = await Promise.all([articleDetails(projectId), accessChoices(projectId)]);
  const badge = accessBadgeFor(access);
  const waitingIn = (id: string): number => {
    const own = (docs.collections.find((c) => c.id === id)?.articles ?? []).filter((a) => {
      const d = details.get(a.slug);
      return d && (!d.publishedAt || d.changes);
    }).length;
    return own + docs.collections.filter((c) => c.parentId === id).reduce((sum, c) => sum + waitingIn(c.id), 0);
  };
  return {
    groups: top.map((c) => ({
      ...childOf(docs, badge, c),
      sample: c.sample,
      waiting: waitingIn(c.id),
      articles: c.articles.map((a) => rowOf(details, a)),
      children: docs.collections.filter((other) => other.parentId === c.id).map((child) => childOf(docs, badge, child)),
    })),
    references,
    uncollected: uncollected.map((a) => rowOf(details, a)),
  };
}

export const named = z.object({ slug: z.string(), name: z.string() });
/** "Who can read"'s choices (accessChoices), `levels` as they are: each level with everything above it. */
export const accessChoicesOutput = z.object({
  groups: z.array(z.object({ key: z.string(), name: z.string() })),
  levels: z.record(z.string(), z.array(z.unknown())),
  inherits: z.record(z.string(), z.string()),
  shows: z.record(z.string(), z.enum(["lock", "hide"])),
  firstTab: named.nullable(),
  portal: z.string(),
});

/** Where a renamed collection or tab went (its slug now; null: deleted). */
const movedOutput = z.object({ to: z.string().nullable() }).nullable();

/**
 * The docs' home: how many articles and collections, published, views and helpful answers (Reporting's window, sample
 * ones left out), what waits to be published (newest save first), the most read, the articles deleted lately, and Verify
 * all's estimate, latest run (as stored: a stuck one is moved on by verify.resume, which the page asks), whether it's
 * stuck, and why it can't run.
 */
export const getDocsHome = defineOperation({
  name: "docs.home",
  title: "Read the docs' home",
  summary: "The docs at a glance: counts, what waits to be published, the most read, recently deleted and Verify all.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({
    portal: z.string(),
    firstTab: named.nullable(),
    articles: z.number(),
    collections: z.number(),
    published: z.number(),
    views: z.number(),
    helpful: z.number(),
    waiting: z.array(
      z.object({
        slug: z.string(),
        title: z.string(),
        published: z.boolean(),
        collection: z.string(),
        /** Its last save. */
        saved: z.string(),
        /** The version it shows: its changes' or the article's. */
        savedAt: z.string(),
        reviewRequired: z.boolean(),
        revision: z.string().nullable(),
      }),
    ),
    mostRead: z.array(z.object({ slug: z.string(), title: z.string(), collection: z.string(), views: z.number(), helpful: z.number() })),
    deleted: z.array(z.object({ slug: z.string(), title: z.string(), deletedAt: z.string(), revision: z.string().nullable() })),
    verify: z.object({
      estimate: z.object({
        articles: z.number(),
        credits: z.object({ each: z.number(), total: z.number(), measured: z.boolean(), balance: z.number() }).nullable(),
      }),
      latest: verifyAllOutput.nullable(),
      /** Running, but not going on (readLatestVerifyAll): the page asks verify.resume. */
      stuck: z.boolean(),
      unavailable: z.string().nullable(),
    }),
  }),
  run: async ({ projectId }) => {
    const [docs, deleted, { portal }, details, estimate, { latest, stuck }, unavailable] = await Promise.all([
      teamDocs(projectId),
      prisma.article.findMany({
        where: { projectId, deletedAt: { gte: restorableSince() } },
        orderBy: [{ deletedAt: "desc" }, { id: "asc" }],
        select: {
          slug: true,
          title: true,
          deletedAt: true,
          // Its newest version, which tells the restore which article it is (another may have had the slug).
          revisions: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: { id: true } },
        },
      }),
      accessChoices(projectId),
      articleDetails(projectId),
      verifyAllEstimate(projectId),
      readLatestVerifyAll(projectId),
      verifyAllUnavailable(projectId),
    ]);
    const articles = [...details.values()];
    const unpublished = articles.filter((a) => !a.publishedAt || a.changes);
    // One query for the whole queue. Waiting edits must be reviewed before their saved text can go live.
    const edits = await prisma.articleRevision.findMany({
      where: { articleId: { in: unpublished.map((a) => a.id) }, codeChangeAction: { status: { in: ["PENDING", "STALE", "SCHEDULED"] } } },
      select: { articleId: true },
      distinct: ["articleId"],
    });
    const needsReview = new Set(edits.map((edit) => edit.articleId));
    const collectionOf = (slug: string) => docs.collections.find((c) => c.articles.some((a) => a.slug === slug))?.name ?? "Not in a collection";
    // As Reporting counts them: the articles there now, sample ones left out.
    const counted = articles.filter((a) => !a.sample);
    return {
      portal,
      firstTab: docs.tabs[0] ? { slug: docs.tabs[0].slug, name: docs.tabs[0].name } : null,
      articles: articles.length,
      collections: docs.collections.length,
      published: articles.filter((a) => a.publishedAt).length,
      views: counted.reduce((sum, a) => sum + a.views, 0),
      helpful: counted.reduce((sum, a) => sum + a.helpful, 0),
      waiting: unpublished
        .toSorted((a, b) => b.savedAt.getTime() - a.savedAt.getTime())
        .map((a) => ({
          slug: a.slug,
          title: a.title,
          published: Boolean(a.publishedAt),
          collection: collectionOf(a.slug),
          saved: a.savedAt.toISOString(),
          savedAt: (a.changes?.updatedAt ?? a.updatedAt).toISOString(),
          reviewRequired: needsReview.has(a.id),
          revision: a.revisions[0]?.id ?? null,
        })),
      mostRead: articles
        .filter((a) => a.publishedAt && !a.sample)
        .toSorted((a, b) => b.views - a.views)
        .slice(0, 4)
        .map((a) => ({ slug: a.slug, title: a.title, collection: collectionOf(a.slug), views: a.views, helpful: a.helpful })),
      deleted: deleted.map((a) => ({ slug: a.slug, title: a.title, deletedAt: a.deletedAt!.toISOString(), revision: a.revisions[0]?.id ?? null })),
      verify: { estimate, latest, stuck, unavailable },
    };
  },
});

/**
 * A collection's page: its header, its articles as rows (with their views and helpful answers summed, sample ones left
 * out, and its last edit) and the collections in it. One that's gone answers where it went (`moved`).
 */
export const getDocsCollection = defineOperation({
  name: "docs.collection",
  title: "Read a collection's page",
  summary: "A collection's articles with their state and numbers, and the collections in it, or where it went.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ slug: z.string().min(1).max(200) }),
  output: z.object({
    moved: movedOutput,
    collection: z
      .object({
        slug: z.string(),
        name: z.string(),
        description: z.string(),
        icon: z.string().nullable(),
        knownIcon: z.boolean(),
        portal: z.string(),
        articles: z.array(rowOutput),
        inside: z.array(childOutput),
        /** Its last edit: when, and by whom (a former teammate's: null; Autopilot's: "Autopilot"). Null without articles. */
        lastEdited: z.object({ at: z.string(), by: z.string().nullable() }).nullable(),
      })
      .nullable(),
  }),
  run: async ({ projectId }, { slug }) => {
    const docs = await teamDocs(projectId);
    const collection = docs.collections.find((c) => c.slug === slug);
    if (!collection) {
      // Renamed: its new slug. Deleted: none.
      const renamed = await prisma.docsRedirect.findFirst({ where: { projectId, slug }, select: { collection: { select: { slug: true } } } });
      return { moved: { to: renamed?.collection?.slug ?? null }, collection: null };
    }
    const [details, access, latest] = await Promise.all([
      articleDetails(projectId),
      accessChoices(projectId),
      prisma.articleRevision.findFirst({
        where: { article: { projectId, collectionId: collection.id, deletedAt: null } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { createdAt: true, codeChangeActionId: true, author: { select: { name: true } } },
      }),
    ]);
    const badge = accessBadgeFor(access);
    return {
      moved: null,
      collection: {
        slug: collection.slug,
        name: collection.name,
        description: collection.description,
        icon: collection.icon,
        knownIcon: collection.knownIcon,
        portal: access.portal,
        articles: collection.articles.map((a) => rowOf(details, a)),
        inside: docs.collections.filter((c) => c.parentId === collection.id).map((c) => childOf(docs, badge, c)),
        lastEdited: latest && { at: latest.createdAt.toISOString(), by: latest.author?.name ?? (latest.codeChangeActionId ? "Autopilot" : null) },
      },
    };
  },
});

/**
 * A tab's page: its contents (as the docs' home lists them), who can read it, its settings (the pages it can land on) and
 * its name in the project's other languages. One that's gone answers where it went (`moved`).
 */
export const getDocsTab = defineOperation({
  name: "docs.tab",
  title: "Read a tab's page",
  summary: "A tab's contents, who can read it, its settings and translations, or where it went.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({
    slug: z.string().min(1).max(200),
    /** Its Settings view: with its translations (none read otherwise). */
    settings: z.boolean().optional(),
  }),
  output: z.object({
    moved: movedOutput,
    tab: z
      .object({
        tab: tabOutput,
        /** The docs' home (the first tab), which has the articles in no collection. */
        first: z.boolean(),
        /** It can be deleted (not the first while others follow it); its collections move to `movesTo` (the tab before it). */
        deletable: z.boolean(),
        movesTo: z.string().nullable(),
        /** Its first top-level collection: where a new article goes on a tab that isn't the first. */
        firstCollection: z.string().nullable(),
        contents: contentsOutput,
        access: accessChoicesOutput,
        pages: z.object({
          collections: z.array(named),
          articles: z.array(z.object({ slug: z.string(), title: z.string(), published: z.boolean(), changes: z.boolean(), sample: z.boolean() })),
        }),
        /** With `settings`: its name in the project's other languages, and the default language's name (else none, and ""). */
        translations: z.array(z.object({ language: z.string(), native: z.string(), name: z.string().nullable(), keepUpToDate: z.boolean() })),
        defaultName: z.string(),
        ai: z.boolean(),
      })
      .nullable(),
  }),
  run: async ({ projectId }, { slug, settings = false }) => {
    // Renamed (here too, after saving its Settings): its new slug. Deleted: none.
    const moved = async () => {
      const renamed = await prisma.docsRedirect.findFirst({ where: { projectId, slug }, select: { tab: { select: { slug: true } } } });
      return { moved: { to: renamed?.tab?.slug ?? null }, tab: null };
    };
    const [docs, access] = await Promise.all([teamDocs(projectId), accessChoices(projectId)]);
    const index = docs.tabs.findIndex((t) => t.slug === slug);
    const tab = docs.tabs[index];
    if (!tab) {
      return moved();
    }
    const first = index === 0;
    const inTab = docs.collections.filter((c) => c.tab === tab.slug);
    const uncollected = first ? docs.uncollected : [];
    const [contents, translations, { language }] = await Promise.all([
      contentsOf(projectId, docs, tab.slug, uncollected),
      // Renamed or deleted since the tree was read: none, and where it went below.
      settings ? tabTranslations(projectId, tab.slug).catch((error) => (error instanceof OperationError && error.status === 404 ? null : Promise.reject(error))) : [],
      settings ? prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { language: true } }) : { language: "" },
    ]);
    if (!translations) {
      return moved();
    }
    return {
      moved: null,
      tab: {
        tab,
        first,
        // The first is the docs' home: another goes first before it can go.
        deletable: index > 0 || docs.tabs.length === 1,
        movesTo: docs.tabs[index - 1]?.name ?? null,
        firstCollection: inTab.find((c) => c.parent === null)?.slug ?? null,
        contents,
        access,
        pages: {
          collections: inTab.map((c) => ({ slug: c.slug, name: c.name })),
          articles: [...inTab.flatMap((c) => c.articles), ...uncollected].map(treeArticle),
        },
        translations: translations.flatMap((row) => (isLanguage(row.language) ? [{ ...row, native: LANGUAGES[row.language].native }] : [])),
        defaultName: isLanguage(language) ? LANGUAGES[language].name : language,
        ai: aiEnabled(),
      },
    };
  },
});

/**
 * A new article's editor: the collections it can go in (named with the ones they're in, in tree order), with AI on whether
 * it's paused (no credits left; null: AI off; aiPausedRead: a GET gives no free credits), and the media addresses (null:
 * no media storage, so no uploads).
 */
export const getNewArticle = defineOperation({
  name: "docs.newArticle",
  title: "Read a new article's editor",
  summary: "The collections a new article can go in, and whether Ask AI is paused.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({ collections: z.array(named), aiPaused: z.boolean().nullable(), mediaUrls: z.record(z.string(), z.string()).nullable() }),
  run: async ({ projectId }) => {
    const [collections, aiPaused, media] = await Promise.all([collectionOptions(projectId), aiEnabled() ? aiPausedRead(projectId) : null, mediaUrls()]);
    return { collections, aiPaused, mediaUrls: media };
  },
});

export type ArticleRow = z.infer<typeof rowOutput>;
export type ChildCollection = z.infer<typeof childOutput>;
export type DocsContents = z.infer<typeof contentsOutput>;
