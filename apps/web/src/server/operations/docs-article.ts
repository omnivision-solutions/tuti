import { prisma } from "@tuti/db";
import { aiPausedRead, editsInChanges, stopped } from "@tuti/jobs";
import { aiEnabled, creditsEnabled, imagesEnabled, planIncludes } from "@tuti/shared";
import { mediaStorage } from "@tuti/shared/storage";
import { z } from "zod";

import { type Listing } from "@/lib/article-listing";
import { fixSummary, markedRun } from "@/lib/docs-review";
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
import { articleRevisions } from "./docs";
import { readVerifications, verifyUnavailable } from "./verify";

const text = { title: true, body: true, content: true, collection: { select: { slug: true, name: true } } } as const;

/**
 * An article's editor (the app's article page, its default language): the article as saved last (a published one's
 * unpublished changes, if it has some), its newest version (which the editor's saves say they were made on) and
 * Autopilot's edits waiting in a draft (both read before the text: one landing between them is in the text but not
 * here, so a save or Publish is refused rather than taking it unseen), its Settings panel, who reads it once
 * published, its languages, its screenshot lines, Ask AI and Edit with AI, and with `verify` the latest Verify run's
 * findings and why Verify can't run. Writes nothing: screenshots a run took but didn't place (its screenshot lines'
 * `leftover`) are placed by the editor's ask as it opens (articles.screenshotsStatus); a stopped run is settled by its
 * poll.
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
  // As the address has it, untrimmed and of any length: a slug no article has (an over-long one, one with a space or
  // only spaces) finds nothing, so the page is a 404.
  input: z.object({
    slug: z.string().min(1),
    verify: z.boolean().optional(),
    history: z.boolean().optional(),
    /** History's picked version (`?revision=`): the one its diff shows, whose media is signed; else the one before the current. */
    revision: z.string().max(100).optional(),
  }),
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
        /** The collections it can go in, named with the ones they're in. */
        collections: z.array(z.object({ slug: z.string(), name: z.string() })),
        settings: z.unknown(),
        languages: z.array(z.unknown()).nullable(),
        mediaUrls: z.record(z.string(), z.string()).nullable(),
        screenshots: z.unknown(),
        canTakeScreenshots: z.boolean(),
        /** Its caller can open Settings → Languages (an owner or admin): the language picker links there. */
        canManageLanguages: z.boolean(),
        askAi: z.object({ paused: z.boolean() }).nullable(),
        imageEditing: z.object({ credits: z.boolean(), paused: z.boolean(), logo: z.unknown() }).nullable(),
        findings: z.array(z.unknown()).optional(),
        verifyUnavailable: z.string().nullable().optional(),
        /** With `verify`: its Verify panel's history (the latest 20 runs, newest first, as stored: a stopped one is settled by the panel's ask), and each fix's change in words by its id. */
        verifications: z.array(z.unknown()).optional(),
        /** With `history`: its saved versions its plan keeps, newest first, each with who saved it and their photo. */
        revisions: z.array(z.unknown()).optional(),
        fixSummaries: z.record(z.string(), z.unknown()).optional(),
        /** Its latest run stored as running but past the cutoff (it reads as failed): the panel asks once, which settles it. */
        verifyStale: z.boolean().optional(),
      })
      .nullable(),
  }),
  run: async ({ actor, projectId }, { slug, verify, history, revision }) => {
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
    const [collections, access, project, member] = await Promise.all([
      collectionOptions(projectId),
      accessChoices(projectId),
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, plan: true, portalAccess: true } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: actingUserId(actor) } }, select: { role: true } }),
    ]);
    // "Who can read" inherits from its collection (the published one: readers' access follows it), or (in none) from the first tab.
    const parent = article.collection ? collections.find((c) => c.slug === article.collection!.slug) : access.firstTab;
    const paused = aiEnabled() && (await aiPausedRead(projectId));
    const imagesOn = imagesEnabled() && Boolean(mediaStorage());
    const versions = history ? versionsOf(article.id) : Promise.resolve(undefined);
    // Its media: the text being edited, and what its diffs show beside it: the published text under unpublished changes,
    // and in History only the saved version its diff shows (the one picked, else the one before the current), never every
    // version kept.
    const shownRevision = (list: Awaited<typeof versions>) => list?.find((version) => version.id === revision) ?? (revision === undefined ? list?.[1] : undefined);
    const [languages, screenshots, logo, runs, unavailable, revisions, media] = await Promise.all([
      articleLanguages(projectId, project.slug, article),
      articleScreenshots(projectId, article, newest?.id ?? null, { settle: false }),
      imagesOn ? generatorSources(projectId, { type: "doc", content: [] }).then((sources) => sources.logo) : undefined,
      // As the portal measures it (portal-docs' `outlined`).
      verify ? readVerifications(article.id) : undefined,
      verify ? verifyUnavailable(projectId, article.publishedAt !== null) : undefined,
      versions,
      versions.then((list) => {
        const shownVersion = shownRevision(list);
        return mediaUrls(content, ...(article.changes ? [displayDoc(article)] : []), ...(shownVersion ? [displayDoc(shownVersion)] : []));
      }),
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
        url: `${access.portal}/help/${article.slug}`,
        // Who reads it once published: everything above it, and its own "Who can read".
        readers: publishReaders([...(access.levels[parent?.slug ?? ""] ?? access.levels[""]!), namedLevel(article, new Map(access.groups.map((g) => [g.key, g.name])))], {
          privatePortal: project.portalAccess === "PRIVATE",
          groupsOn: planIncludes(project.plan, "privatePortal"),
          listing,
          indexed: !article.noindex && !article.sample,
        }),
        collections,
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
          preview: article.publishedAt ? previewUrl(access, `/help/${article.slug}`) : undefined,
        },
        languages,
        mediaUrls: media,
        screenshots,
        canTakeScreenshots: member?.role === "OWNER" || member?.role === "ADMIN",
        canManageLanguages: member?.role === "OWNER" || member?.role === "ADMIN",
        askAi: aiEnabled() ? { paused } : null,
        // Edit with AI on the text's images (AI images): the project's logo to work from, the editor's own image first.
        imageEditing: imagesOn ? { credits: creditsEnabled(), paused, logo } : null,
        ...(revisions && { revisions }),
        ...(runs && {
          findings: markedRun(runs)?.statements ?? [],
          verifyUnavailable: unavailable,
          verifications: runs,
          fixSummaries: await fixSummaries(article.id, runs),
          verifyStale: await latestStale(article.id),
        }),
      },
    };
  },
});

/** Each run's fix (an Autopilot edit), its change in words (fixSummary), by its id: null when its payload has none. */
async function fixSummaries(articleId: string, runs: Awaited<ReturnType<typeof readVerifications>>) {
  const fixes = await prisma.codeChangeAction.findMany({ where: { articleId, id: { in: runs.flatMap((run) => (run.fix ? [run.fix.id] : [])) } }, select: { id: true, payload: true } });
  return Object.fromEntries(
    fixes.map((fix) => {
      const payload = fix.payload as { before?: string; body?: string };
      return [fix.id, typeof payload.before === "string" && typeof payload.body === "string" ? fixSummary(payload.before, payload.body) : null];
    }),
  );
}

/**
 * An article's versions for its History panel (articleRevisions: the ones its plan keeps, newest first), each with who
 * saved it and their photo (people are shown with their photo everywhere; none when their account is gone). One a code
 * change's edit saved is Tuti AI's, so the AI's work never reads as a former teammate's.
 */
async function versionsOf(articleId: string) {
  const revisions = await articleRevisions(articleId);
  const extras = await prisma.articleRevision.findMany({
    where: { id: { in: revisions.map((r) => r.id) } },
    select: { id: true, codeChangeActionId: true, author: { select: { image: true } } },
  });
  const extraOf = new Map(extras.map((r) => [r.id, r]));
  return revisions.map(({ author, createdAt, ...revision }) => ({
    ...revision,
    savedAt: createdAt.toISOString(),
    author: author
      ? { name: author.name, image: extraOf.get(revision.id)?.author?.image ?? null }
      : extraOf.get(revision.id)?.codeChangeActionId
        ? { name: "Tuti AI", image: null }
        : null,
  }));
}

export type ArticleVersionRow = Awaited<ReturnType<typeof versionsOf>>[number];

/** Whether an article's latest Verify run is stored as running but past the cutoff (its job died): it reads as failed. */
async function latestStale(articleId: string) {
  const latest = await prisma.articleVerification.findFirst({ where: { articleId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { state: true, startedAt: true, createdAt: true } });
  return latest?.state === "RUNNING" && stopped(latest);
}
