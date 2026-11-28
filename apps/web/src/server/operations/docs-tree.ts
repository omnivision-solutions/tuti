import { prisma } from "@tuti/db";
import { aiEnabled, isLanguage, LANGUAGES } from "@tuti/shared";
import { z } from "zod";

import { ancestry, height, MAX_COLLECTION_DEPTH } from "@/lib/collection-tree";
import { ACCESSES, fromNoAccess, fromReadAccess, NO_ACCESSES } from "@/lib/read-access";
import { claimsOf } from "@/lib/reader-groups";

import { accessChoices } from "../docs-queries";
import { newCollectionParents, teamDocs, treeArticle } from "../team-docs";
import { actingUserId, defineOperation } from "./define";
import { restorableSince } from "./docs";
import { accessChoicesOutput, named } from "./docs-pages";
import { collectionTranslations } from "./label-translations";

/** The app's Docs: the tree beside every page (`docs.tree`, the docs layout's) and a collection's Settings (`docs.collectionSettings`). */

const article = z.object({ slug: z.string(), title: z.string(), published: z.boolean(), changes: z.boolean(), sample: z.boolean() });

/**
 * Every Docs page's tree: the tabs, every collection in tree order with its articles, the API references, the articles in
 * no collection, "Who can read"'s choices, where a new collection can go, how many deleted articles can be restored, the
 * portal's address, and whether the caller is an owner or an admin.
 */
export const getDocsTree = defineOperation({
  name: "docs.tree",
  title: "Read the docs' tree",
  summary: "The docs as the app's tree shows them, with what a new collection, Who can read and Restore need.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: z.object({
    portal: z.string(),
    tabs: z.array(named),
    collections: z.array(
      z.object({ slug: z.string(), name: z.string(), parent: z.string().nullable(), tab: z.string().nullable(), icon: z.string().nullable(), knownIcon: z.boolean(), articles: z.array(article) }),
    ),
    references: z.array(z.object({ slug: z.string(), name: z.string(), tab: z.string().nullable(), published: z.boolean(), count: z.number() })),
    uncollected: z.array(article),
    access: accessChoicesOutput,
    parents: z.array(named),
    deleted: z.number(),
    admin: z.boolean(),
  }),
  run: async ({ actor, projectId }) => {
    const [docs, access, deleted, member] = await Promise.all([
      teamDocs(projectId),
      accessChoices(projectId),
      prisma.article.count({ where: { projectId, deletedAt: { gte: restorableSince() } } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
    ]);
    return {
      portal: access.portal,
      tabs: docs.tabs.map((tab) => ({ slug: tab.slug, name: tab.name })),
      collections: docs.collections.map((c) => ({ slug: c.slug, name: c.name, parent: c.parent, tab: c.tab, icon: c.icon, knownIcon: c.knownIcon, articles: c.articles.map(treeArticle) })),
      references: docs.references,
      uncollected: docs.uncollected.map(treeArticle),
      access,
      parents: newCollectionParents(docs),
      deleted,
      admin: member?.role === "OWNER" || member?.role === "ADMIN",
    };
  },
});

/**
 * A collection's Settings: its name, description, icon and place (the collections it can move into: not itself or one
 * inside it, and no deeper than collections go with the ones in it), who can read it, and its name in the project's other
 * languages. A collection that's gone answers where it went (`moved`: renamed, its new slug; null: deleted).
 */
export const getCollectionSettings = defineOperation({
  name: "docs.collectionSettings",
  title: "Read a collection's settings",
  summary: "A collection's name, description, icon, place, who can read it and its translations, or where it went.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ slug: z.string().min(1).max(200) }),
  output: z.object({
    moved: z.object({ to: z.string().nullable() }).nullable(),
    collection: z
      .object({
        slug: z.string(),
        name: z.string(),
        description: z.string(),
        parent: z.string().nullable(),
        icon: z.string().nullable(),
        knownIcon: z.boolean(),
        tab: z.string().nullable(),
        tabName: z.string().nullable(),
        hasChildren: z.boolean(),
        level: z.object({ access: z.enum(ACCESSES), groups: z.array(z.string()), noAccess: z.enum(NO_ACCESSES) }),
        parents: z.array(named),
        access: accessChoicesOutput,
        translations: z.array(z.object({ language: z.string(), native: z.string(), name: z.string().nullable(), description: z.string().nullable().optional(), keepUpToDate: z.boolean() })),
        defaultName: z.string(),
        /** Translated by AI where it's on: never sample content. */
        ai: z.boolean(),
      })
      .nullable(),
  }),
  run: async ({ projectId }, { slug }) => {
    const [docs, access] = await Promise.all([teamDocs(projectId), accessChoices(projectId)]);
    const collection = docs.collections.find((c) => c.slug === slug);
    if (!collection) {
      // Renamed (after saving its name, say): its new slug. Deleted: none.
      const renamed = await prisma.docsRedirect.findFirst({ where: { projectId, slug }, select: { collection: { select: { slug: true } } } });
      return { moved: { to: renamed?.collection?.slug ?? null }, collection: null };
    }
    const [translations, project] = await Promise.all([
      collectionTranslations(projectId, collection.slug),
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { language: true } }),
    ]);
    const levels = height(docs.collections, collection.id);
    return {
      moved: null,
      collection: {
        slug: collection.slug,
        name: collection.name,
        description: collection.description,
        parent: collection.parent,
        icon: collection.icon,
        knownIcon: collection.knownIcon,
        tab: collection.tab,
        tabName: docs.tabs.find((t) => t.slug === collection.tab)?.name ?? null,
        hasChildren: docs.collections.some((c) => c.parentId === collection.id),
        level: { access: fromReadAccess(collection.access), groups: claimsOf(collection), noAccess: fromNoAccess(collection.noAccess) },
        parents: docs.collections
          .filter((c) => c.depth + levels <= MAX_COLLECTION_DEPTH && !ancestry(docs.collections, c.id).some((up) => up.id === collection.id))
          .map((c) => ({ slug: c.slug, name: docs.pathOf(c.id) })),
        access,
        translations: translations.flatMap((row) => (isLanguage(row.language) ? [{ ...row, native: LANGUAGES[row.language].native }] : [])),
        defaultName: isLanguage(project.language) ? LANGUAGES[project.language].name : project.language,
        ai: aiEnabled() && !collection.sample,
      },
    };
  },
});
