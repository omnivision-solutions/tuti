import type { Doc } from "@tuti/content";
import { imageKey, imageWidths } from "@tuti/content/media";
import { ImportSource, prisma } from "@tuti/db";
import { aiPaused, autopilotLines, CHANGELOG_EMAIL_NEEDS, changelogEmailNeeds, onlyPullRequestTitles, projectEmailWaits, RUNNING_DRAFT_TITLE, SENT_CHANGELOG_EMAIL, subscriberCount, subscribersLeft } from "@tuti/jobs";
import { aiEnabled, creditsEnabled, imagesEnabled, planIncludes } from "@tuti/shared";
import { mediaStorage } from "@tuti/shared/storage";
import { z } from "zod";

import { NO_AI_WAITING } from "@/lib/changelog-versions";
import { formatDate } from "@/lib/format";
import { changelogPath } from "@/lib/post-urls";
import { IMPORT_SOURCES, type ImportSourceKey } from "@/lib/import-parts";
import { claimsOf, groupClaims } from "@/lib/reader-groups";
import { upgradePrompt } from "@/lib/upgrade-prompt";

import { entryLanguages } from "../changelog-languages";
import { entryPosts, entryTold, generatorSources } from "../changelog-queries";
import { displayDoc } from "../content";
import { automaticDesign, coverContent, coverDesigns } from "../cover-card";
import { portalAddress } from "../custom-domains";
import { lastingImage, lastingMediaUrl, mediaUrls } from "../media-urls";
import { isAdminRole } from "../membership";
import { markersIn } from "../release-notes";
import { readChangelogVersion } from "./changelog-translations";
import { emailedOnCompletion } from "./code-changes";
import { defineOperation, OperationError } from "./define";
import { entryScreenshots } from "./screenshots";

/** The team's changelog entry editor and a new entry's (their pages): what they read. */

const entryNumber = z.coerce.number().int().positive();

/** A page's own parts, by name, as it shows them: an internal read, in no spec and no MCP tool, so each is the page's type. */
const parts = (keys: string[]) => z.object(Object.fromEntries(keys.map((key) => [key, z.unknown()])));

/** A new entry's editor (its page): what it offers before anything is saved. */
export const getNewChangelogEntry = defineOperation({
  name: "changelog.newEntry",
  title: "Read a new entry's editor",
  summary: "What the team's editor offers a new changelog entry: AI, uploads, reader groups and how many get it by email.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({}),
  output: parts(["canAskAi", "aiPaused", "mediaUrls", "groupsUpgrade", "subscribers", "groups"]),
  run: async ({ actor, projectId }) => {
    const userId = actor.kind === "user" ? actor.userId : "";
    const [project, member] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, plan: true } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { role: true } }),
    ]);
    return {
      canAskAi: aiEnabled(),
      aiPaused: aiEnabled() && (await aiPaused(projectId)),
      mediaUrls: await mediaUrls(),
      groupsUpgrade: planIncludes(project.plan, "privatePortal") ? null : upgradePrompt("privatePortal", project.slug, !!member && isAdminRole(member.role)),
      subscribers: await subscriberCount(projectId),
      groups: await prisma.readerGroup.findMany({ where: { projectId }, orderBy: [{ name: "asc" }, { key: "asc" }], select: { key: true, name: true } }),
    };
  },
});

/** The entry by number in the project, or a 404 (as the page's notFound). */
async function entryId(projectId: string, number: number) {
  const entry = await prisma.changelogEntry.findUnique({ where: { projectId_number: { projectId, number } }, select: { id: true } });
  if (!entry) {
    throw new OperationError(404, "not_found", "There's no such changelog entry");
  }
  return entry.id;
}

/**
 * Everything the entry's editor shows: the entry as saved (its text, its posts, its pull requests, its cover and the
 * covers to make), what publishing would do and whom it emails, its readers' comments, its languages and the version
 * `language` opens, and what the team member asking may do there. Each part is the page's to show as it is.
 */
export const getChangelogEditor = defineOperation({
  name: "changelog.editor",
  title: "Read an entry's editor",
  summary: "Everything the team's changelog entry editor shows for one entry, and the version of it in a language.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "team",
  input: z.object({ number: entryNumber, language: z.string().max(20).optional() }),
  output: parts(
      [
        "entry",
        "listed",
        "posts",
        "completing",
        "emails",
        "paused",
        "left",
        "sent",
        "emailedFrom",
        "subscribers",
        "unwritten",
        "cover",
        "wideCoverUrl",
        "importedOn",
        "comments",
        "teamUserIds",
        "commentMedia",
        "imageGenerator",
        "pullRequests",
        "readerUrl",
        "languages",
        "version",
        "versionMedia",
        "privatePortal",
        "told",
        "emailPaused",
        "emailMissing",
        "groupsUpgrade",
        "groups",
        "media",
        "screenshots",
        "canTakeScreenshots",
        "markers",
        "canDraftWithAi",
        "canAskAi",
        "covers",
        "me",
        "commentUploads",
      ],
  ),
  run: async ({ actor, projectId }, { number, language: asked }) => {
    const id = await entryId(projectId, number);
    const userId = actor.kind === "user" ? actor.userId : "";
    const [project, member] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, plan: true, portalAccess: true } }),
      prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { role: true } }),
    ]);
    const slug = project.slug;
    const admin = !!member && isAdminRole(member.role);
    const entry = await prisma.changelogEntry.findUniqueOrThrow({
      where: { id },
      select: {
        id: true,
        number: true,
        slug: true,
        title: true,
        body: true,
        content: true,
        tags: true,
        groups: groupClaims,
        emailOnly: true,
        updatedAt: true,
        publishedAt: true,
        announced: true,
        subscribersEmailedAt: true,
        collecting: true,
        sample: true,
        importedPublishedAt: true,
        publishDate: true,
        cover: { select: { id: true, status: true, width: true, height: true } },
        posts: { orderBy: { post: { number: "asc" } }, select: { post: { select: { number: true } } } },
        pullRequests: { select: { repo: true, number: true, title: true, url: true }, orderBy: [{ createdAt: "asc" }, { url: "asc" }] },
      },
    });
    const doc = displayDoc(entry) as Doc;
    const listed = entry.posts.map(({ post }) => post.number);
    const posts = await entryPosts(projectId, listed);
    // Who publishing emails, as a Completed dialog counts them: the people behind the posts it completes (not sample ones).
    const completing = posts.filter((post) => post.status !== "COMPLETED" && post.status !== "CLOSED").map((post) => post.id);
    const emails = [...(await emailedOnCompletion(projectId, completing)).values()].reduce((sum, n) => sum + n, 0);
    // Out of credits: the AI buttons stay, disabled (the banner above every project page says why).
    const paused = aiEnabled() && (await aiPaused(projectId));
    // Emailed, but not to everyone yet (held, or unpublished before they all went): publishing again sends the rest.
    const left = await subscribersLeft(entry.id);
    // Who it actually went to: a send stopped short (its portal made private, say) says so.
    const sent = await prisma.changelogEmail.count({ where: { entryId: entry.id, ...SENT_CHANGELOG_EMAIL } });
    // Emailed before it was imported (to the other tool's subscribers), not by Tuti: said so, not as "0 subscribers".
    // Only when Tuti sent it to nobody; from any source (every one named, so the record's index finds the few there are).
    const imported =
      entry.subscribersEmailedAt &&
      sent === 0 &&
      (await prisma.importedRecord.findFirst({ where: { projectId, source: { in: Object.values(ImportSource) }, kind: "changelog-emailed", localId: entry.id }, select: { source: true } }));
    // Counted as the email job picks them (changelogReach, the entry's groups; a private portal's, its readers).
    const subscribers = await subscriberCount(projectId, entry.id);
    // A draft not written yet: Draft with AI is the editor's one AI action, in the top bar (Edit with AI has nothing to
    // edit). Published as it was, Edit with AI is back (Draft with AI is for drafts). Still the pull requests' titles,
    // or the one line each Autopilot wrote into the running draft: neither is release notes.
    const unwritten =
      entry.publishedAt !== null
        ? null
        : onlyPullRequestTitles(entry.content, entry.pullRequests)
          ? entry.body.trim()
            ? ("titles" as const)
            : ("empty" as const)
          : entry.pullRequests.length > 0 && onlyPullRequestTitles(entry.content, entry.pullRequests, await autopilotLines(projectId, entry.pullRequests.map((pr) => pr.url)))
            ? ("lines" as const)
            : null;
    // In the text's column it's shown as wide as the column, so not at the sidebar thumbnail's size: the largest stored
    // up to 1600px.
    const cover = lastingImage(entry.cover);
    const wideCoverUrl = cover && lastingMediaUrl(imageKey(cover.id, imageWidths(cover.width).filter((w) => w <= 1600).at(-1)!));
    // Readers' comments on it (an unpublished one keeps them, hidden from readers, deletable but not editable): the team moderates them here.
    const [comments, team] = await Promise.all([
      prisma.changelogComment.findMany({
        where: { entryId: entry.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, body: true, content: true, createdAt: true, asReader: true, author: { select: { id: true, name: true, image: true } } },
      }),
      prisma.teamMember.findMany({ where: { projectId }, select: { userId: true } }),
    ]);
    // The cover designs with something to show for the entry as it's saved, and the one picked when nobody picks; where
    // uploads are set up (a composed cover is kept as one). `version`: its previews are drawn again after a save.
    const coverOf = mediaStorage() ? await coverContent(projectId, entry) : null;
    const covers = coverOf && { designs: coverDesigns(coverOf), automatic: automaticDesign(coverOf), version: entry.updatedAt.getTime() };
    const commentMedia = await mediaUrls(...comments.map(displayDoc));
    // Generate (AI images) on its cover: the text's images and the project's logo to work from.
    const generator = imagesEnabled() && mediaStorage() ? await generatorSources(projectId, doc) : null;
    // Its pull requests' section: with GitHub connected, or listing the ones it has. A draft's "Add changes…" adds to the
    // running draft, this one or the one named (started as Next release if there's none).
    const [github, runningDraft] = await Promise.all([
      prisma.githubInstallation.findUnique({ where: { projectId }, select: { id: true } }),
      entry.collecting ? null : prisma.changelogEntry.findFirst({ where: { projectId, collecting: true }, select: { title: true } }),
    ]);
    // Each as Autopilot shows it (PullRequestChip): who merged it when, and its activity page, where Autopilot read it.
    const read = entry.pullRequests.length
      ? await prisma.codeChange.findMany({ where: { projectId, url: { in: entry.pullRequests.map((pr) => pr.url) } }, select: { id: true, url: true, author: true, mergedAt: true } })
      : [];
    const pullRequests =
      github || entry.pullRequests.length > 0
        ? {
            list: entry.pullRequests.map((pr) => {
              const change = read.find((each) => each.url === pr.url);
              return change ? { ...pr, id: change.id, author: change.author, mergedAt: change.mergedAt.toISOString() } : pr;
            }),
            canAdd: github !== null,
            addsTo: entry.collecting ? null : (runningDraft?.title ?? RUNNING_DRAFT_TITLE),
          }
        : null;
    const readerUrl = entry.publishedAt ? `${await portalAddress(slug)}${changelogPath(entry)}` : null;
    // Its languages (docs/plan.md L16), once it's published (its versions are made from what's published; a sample entry is
    // never translated): the pill and the sidebar's Languages, and the version `language` opens.
    const languages = await entryLanguages(projectId, slug, entry);
    const opened = languages?.slice(1).find((each) => each.code === asked) ?? null;
    const version =
      opened &&
      (await (async () => {
        // Its state from the read its text and token come from (not the pill's, read before it): a save landing between
        // the two never leaves the team's text under "Not written yet", turned off unconfirmed.
        const { read: version, state } = await readChangelogVersion(projectId, entry.number, opened.code as "de");
        return {
          code: opened.code,
          name: opened.name,
          state,
          keepUpToDate: version.keepUpToDate,
          version: version.version,
          waiting: version.waiting ?? (state === "waiting" ? NO_AI_WAITING : null),
          // Not written yet: the default language's title and text, to write over.
          title: version.title || entry.title,
          content: (version.content ?? doc) as Doc,
          own: version.content !== null,
        };
      })());
    const markers = entry.publishedAt ? [] : markersIn(doc);
    return {
      entry: {
        number: entry.number,
        title: entry.title,
        // As saved: the page keys its form by it, so new saved text starts the form afresh.
        content: entry.content,
        doc,
        tags: entry.tags.map((tag) => tag.toLowerCase() as Lowercase<typeof tag>),
        groups: claimsOf(entry),
        emailOnly: entry.emailOnly,
        publishedAt: entry.publishedAt,
        // A draft's date as publishing would use it (changelog.publish); none: the day it's published.
        publishDate: entry.publishDate ?? entry.importedPublishedAt,
        announced: entry.announced,
        emailedSubscribers: entry.subscribersEmailedAt !== null,
        collecting: entry.collecting,
        sample: entry.sample,
        hasCover: entry.cover !== null,
      },
      listed,
      posts,
      completing: completing.length,
      emails,
      paused,
      left,
      sent,
      emailedFrom: imported ? IMPORT_SOURCES[imported.source.toLowerCase() as ImportSourceKey].name : null,
      subscribers,
      unwritten,
      cover,
      wideCoverUrl,
      // Imported as a draft though published there: publishing dates it so (or on the day the team picked), quietly
      // (changelog.publish).
      importedOn: entry.importedPublishedAt && formatDate(entry.publishDate ?? entry.importedPublishedAt),
      comments: comments.map((comment) => ({ ...comment, doc: displayDoc(comment) })),
      teamUserIds: team.map((m) => m.userId),
      commentMedia,
      imageGenerator: generator && { ...generator, credits: creditsEnabled(), paused },
      pullRequests,
      readerUrl,
      languages,
      version,
      versionMedia: version ? await mediaUrls(version.content) : null,
      privatePortal: project.portalAccess !== "PUBLIC",
      told: entry.publishedAt ? await entryTold(entry.id) : null,
      emailPaused: await projectEmailWaits(projectId),
      // Where a provider is set, what the project needs before it emails its changelog (EP5), with where to set it up
      // for owners and admins (nobody else can open Settings).
      emailMissing: await changelogEmailNeeds(projectId).then((needs) => {
        // A plan without it: the upgrade prompt's words (the plan that has it) and Billing only where plans are sold.
        const prompt = needs === "plan" && upgradePrompt("emailDomain", slug, admin);
        return needs && (prompt ? { line: prompt.title, href: prompt.billingHref } : { line: CHANGELOG_EMAIL_NEEDS[needs].line, href: admin ? `/app/${slug}/settings/${CHANGELOG_EMAIL_NEEDS[needs].page}` : null });
      },
      ),
      groupsUpgrade: planIncludes(project.plan, "privatePortal") ? null : upgradePrompt("privatePortal", slug, admin),
      groups: await prisma.readerGroup.findMany({ where: { projectId }, orderBy: [{ name: "asc" }, { key: "asc" }], select: { key: true, name: true } }),
      media: await mediaUrls(doc),
      // A read, writing nothing: a run's screenshots its job didn't put in come back `leftover`, and the editor's screenshot
      // lines have them placed as it opens (their status route), reading the page again only if some went in.
      screenshots: await entryScreenshots(projectId, entry, { settle: false }),
      canTakeScreenshots: admin,
      markers,
      canDraftWithAi: aiEnabled() && entry.publishedAt === null,
      canAskAi: aiEnabled() && !unwritten,
      covers,
      me: userId,
      commentUploads: mediaStorage() ? { projectSlug: slug, mediaUrls: commentMedia ?? {} } : null,
    };
  },
});
