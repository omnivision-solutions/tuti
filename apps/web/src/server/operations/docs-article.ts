import { prisma } from "@tuti/db";
import { aiPausedRead, editsInChanges } from "@tuti/jobs";
import { aiEnabled, articleVersionsNote, creditsEnabled, imagesEnabled, planIncludes } from "@tuti/shared";
import { mediaStorage } from "@tuti/shared/storage";
import { z } from "zod";

import { type Listing } from "@/lib/article-listing";
import { markedRun } from "@/lib/docs-review";
import { previewUrl } from "@/lib/portal-base";
import { fromNoAccess, fromReadAccess, publishReaders } from "@/lib/read-access";
import { claimsOf, levelSelect } from "@/lib/reader-groups";

import { articleLanguages } from "../changelog-languages";
import { generatorSources } from "../changelog-queries";
import { displayDoc } from "../content";
import { accessChoices, collectionOptions, namedLevel } from "../docs-queries";
import { mediaUrls } from "../media-urls";
import { actingUserId, defineOperation } from "./define";
import { articleScreenshots } from "./screenshots";
import { readVerifications, verifyUnavailable } from "./verify";

const text = { title: true, body: true, content: true, collection: { select: { slug: true, name: true } } } as const;

/**
 * An article's editor (the app's article page, its default language): the article as saved last (a published one's
 * unpublished changes, if it has some), its newest version (which the editor's saves say they were made on) and
 * Autopilot's edits waiting in a draft (both read before the text: one landing between them is in the text but not
 * here, so a save or Publish is refused rather than taking it unseen), its Settings panel, who reads it once
 * published, its languages, its screenshot lines, Ask AI and Edit with AI, and with `verify` the latest Verify run's
 * findings and why Verify can't run. Writes nothing: screenshots a run took but didn't place (`leftoverScreenshots`)
 * are placed by articles.screenshotsStatus, which the page calls; a stopped run is settled by the editor's poll.
 * Gone (deleted, or never there): `article` null.
 */
export const getDocsArticle = defineOperation({
  name: "docs.article",
  title: "Read an article's editor",
  summary: "An article as its editor shows it, with its settings, versions, screenshots and the AI it can use.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ slug: z.string().trim().min(1).max(80), verify: z.boolean().optional() }),
  output: z.object({
    article: z
      .object({
        id: z.string(),
        publicId: z.string(),
        slug: z.string(),
        title: z.string(),
        publishedAt: z.string().nullable(),
        updatedAt: z.string(),
        sample: z.boolean(),
        listing: z.string(),
        /** The text as saved last, for its history, Verify and the editor. */
        edited: z.object({ title: z.string(), body: z.string(), content: z.unknown(), collection: z.object({ slug: z.string(), name: z.string() }).nullable() }),
        /** Its unpublished changes: when saved, and the published text beside them (Review changes). */
        changes: z.object({ savedAt: z.string(), published: z.object({ title: z.string(), body: z.string(), content: z.unknown(), collection: z.object({ slug: z.string(), name: z.string() }).nullable() }) }).nullable(),
        newest: z.object({ id: z.string(), savedAt: z.string() }).nullable(),
        autopilotEdits: z.array(z.string()),
        url: z.string(),
        readers: z.string(),
        historyNote: z.string(),
        /** The collections it can go in, named with the ones they're in. */
        collections: z.array(z.object({ slug: z.string(), name: z.string() })),
        settings: z.unknown(),
        languages: z.array(z.unknown()).nullable(),
        mediaUrls: z.record(z.string(), z.string()).nullable(),
        screenshots: z.unknown(),
        leftoverScreenshots: z.boolean(),
        canTakeScreenshots: z.boolean(),
        askAi: z.object({ paused: z.boolean() }).nullable(),
        imageEditing: z.object({ credits: z.boolean(), paused: z.boolean(), logo: z.unknown() }).nullable(),
        findings: z.array(z.unknown()).optional(),
        verifyUnavailable: z.string().nullable().optional(),
      })
      .nullable(),
  }),
  run: async ({ actor, projectId }, { slug, verify }) => {
    const where = { projectId, slug, deletedAt: null };
    // The newest version, read before the text (see above); its time is the header's "Edited …" (`updatedAt` moves on
    // writes that aren't saves, a move).
    const newest = await prisma.articleRevision.findFirst({ where: { article: where }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, createdAt: true } });
    const draft = await prisma.article.findFirst({ where: { ...where, publishedAt: null }, select: { id: true } });
    const autopilotEdits = draft ? (await editsInChanges(draft.id)).map((edit) => edit.actionId) : [];
    const article = await prisma.article.findFirst({
      where,
      select: {
        id: true,
        publicId: true,
        slug: true,
        ...text,
        publishedAt: true,
        updatedAt: true,
        showUpdatedDate: true,
        listing: true,
        ...levelSelect,
        customSlug: true,
        description: true,
        keywords: true,
        noindex: true,
        sample: true,
        changes: { select: { ...text, updatedAt: true } },
      },
    });
    if (!article) {
      return { article: null };
    }
    const edited = article.changes ?? article;
    const content = displayDoc(edited);
    const listing = article.listing.toLowerCase() as Listing;
    const [collections, access, project, member, latestRun] = await Promise.all([
      collectionOptions(projectId),
      accessChoices(projectId),
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, plan: true, portalAccess: true } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
      prisma.screenshotRun.findFirst({ where: { articleId: article.id }, orderBy: { createdAt: "desc" }, select: { state: true, placedAt: true } }),
    ]);
    // "Who can read" inherits from its collection (the published one: readers' access follows it), or (in none) from the first tab.
    const parent = article.collection ? collections.find((c) => c.slug === article.collection!.slug) : access.firstTab;
    const paused = aiEnabled() && (await aiPausedRead(projectId));
    const imagesOn = imagesEnabled() && Boolean(mediaStorage());
    const [languages, media, screenshots, logo, findings, unavailable] = await Promise.all([
      articleLanguages(projectId, project.slug, article),
      mediaUrls(content),
      articleScreenshots(projectId, article, newest?.id ?? null, { settle: false }),
      imagesOn ? generatorSources(projectId, { type: "doc", content: [] }).then((sources) => sources.logo) : undefined,
      // As the portal measures it (portal-docs' `outlined`).
      verify ? readVerifications(article.id).then((runs) => markedRun(runs)?.statements ?? []) : undefined,
      verify ? verifyUnavailable(projectId, article.publishedAt !== null) : undefined,
    ]);
    const shown = (version: typeof edited) => ({ title: version.title, body: version.body, content: version.content, collection: version.collection });
    return {
      article: {
        id: article.id,
        publicId: article.publicId,
        slug: article.slug,
        title: article.title,
        publishedAt: article.publishedAt?.toISOString() ?? null,
        updatedAt: article.updatedAt.toISOString(),
        sample: article.sample,
        listing,
        edited: { ...shown(edited), content },
        changes: article.changes && { savedAt: article.changes.updatedAt.toISOString(), published: shown(article) },
        newest: newest && { id: newest.id, savedAt: newest.createdAt.toISOString() },
        autopilotEdits,
        url: `${access.portal}/docs/${article.slug}`,
        // Who reads it once published: everything above it, and its own "Who can read".
        readers: publishReaders([...(access.levels[parent?.slug ?? ""] ?? access.levels[""]!), namedLevel(article, new Map(access.groups.map((g) => [g.key, g.name])))], {
          privatePortal: project.portalAccess === "PRIVATE",
          groupsOn: planIncludes(project.plan, "privatePortal"),
          listing,
          indexed: !article.noindex && !article.sample,
        }),
        collections,
        historyNote: `Every save that changed “${article.title}”, newest first. ${articleVersionsNote(project.plan)}`,
        settings: {
          article: {
            id: article.publicId,
            slug: article.slug,
            published: article.publishedAt !== null,
            collection: edited.collection?.slug ?? null,
            showUpdatedDate: article.showUpdatedDate,
            listing,
            access: fromReadAccess(article.access),
            groups: claimsOf(article),
            noAccess: fromNoAccess(article.noAccess),
            customSlug: article.customSlug,
            description: article.description,
            keywords: article.keywords,
            noindex: article.noindex,
          },
          groups: access.groups,
          inherit: {
            label: parent ? `Inherit from ${parent.name}` : "Inherit",
            description: access.inherits[parent?.slug ?? ""] ?? access.inherits[""]!,
            shows: access.shows[parent?.slug ?? ""] ?? ("hide" as const),
          },
          preview: article.publishedAt ? previewUrl(access, `/docs/${article.slug}`) : undefined,
        },
        languages,
        mediaUrls: media,
        screenshots,
        // A run that ended without its screenshots in the text (an older worker's, during a deploy, or one that died).
        leftoverScreenshots: latestRun !== null && latestRun.state !== "RUNNING" && !latestRun.placedAt,
        canTakeScreenshots: member?.role === "OWNER" || member?.role === "ADMIN",
        askAi: aiEnabled() ? { paused } : null,
        // Edit with AI on the text's images (AI images): the project's logo to work from, the editor's own image first.
        imageEditing: imagesOn ? { credits: creditsEnabled(), paused, logo } : null,
        ...(verify && { findings, verifyUnavailable: unavailable }),
      },
    };
  },
});
