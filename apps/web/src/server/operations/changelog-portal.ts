import { type ChangelogTag, prisma } from "@tuti/db";
import { emailConfigured } from "@tuti/email";
import { z } from "zod";

import { displayDoc } from "@/lib/display-doc";
import { visibleEntry } from "@/lib/reader-groups";

import { changelogContents, changelogDates, currentEntryVersions, entryAddresses, publishedEntries } from "../changelog-queries";
import { mediaUrls, shareImage } from "../media-urls";
import { canActIn } from "../membership";
import { currentReader } from "../portal-access";
import { getSession } from "../session";
import { latestAnnouncement } from "./changelog-seen";
import { accountEmails } from "./email-preferences";
import { type Context, defineOperation, OperationError } from "./define";

/** The portal's changelog pages: what each reads, for whoever may read the portal, in the page's language where translated (docs/plan.md L17). */

/** Entries on a page of the portal's changelog. */
export const PAGE_SIZE = 20;

/** A page's own parts, by name, as it shows them: an internal read, in no spec and no MCP tool, so each is the page's type. */
const parts = (keys: string[]) => z.object(Object.fromEntries(keys.map((key) => [key, z.unknown()])));

const TAGS = ["NEW", "IMPROVED", "FIXED", "BREAKING"] as const satisfies readonly ChangelogTag[];
const entryNumber = z.number().int().min(1).max(2_147_483_647);

/** The project, and the page's language where it isn't the default one (the call says it: Context's pageLanguage, checked). */
async function portalOf({ projectId, pageLanguage }: Context) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, name: true, slug: true, portalAccess: true, language: true } });
  return { project, asked: pageLanguage && pageLanguage !== project.language ? pageLanguage : null };
}

const userOf = ({ actor }: Context) => (actor.kind === "user" ? actor.userId : undefined);

/** The changelog's page `page` (1 for /changelog), with `tag` only those entries: one more than a page, to know there are older ones. */
export const getPortalChangelog = defineOperation({
  name: "changelog.portalList",
  title: "Read a changelog page",
  summary: "A page of the portal's changelog: its entries, every entry's date and tags, and the latest announcement for a signed-in reader.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({ page: z.number().int().min(1).max(10_000), tag: z.enum(TAGS).optional() }),
  output: parts(["project", "entries", "announced", "dates", "media", "signedIn"]),
  run: async (context, { page, tag }) => {
    const [{ project, asked }, reader] = await Promise.all([portalOf(context), currentReader(context.projectId)]);
    const userId = userOf(context);
    const [entries, announced, dates] = await Promise.all([
      publishedEntries(project.slug, reader, { tag, take: PAGE_SIZE + 1, skip: (page - 1) * PAGE_SIZE, userId, language: asked }),
      userId ? latestAnnouncement({ id: project.id }, reader) : null,
      changelogDates(project.slug, reader),
    ]);
    // The list shows every entry's cover (and its text as an excerpt): their images' links.
    const media = await mediaUrls(...entries.slice(0, PAGE_SIZE).map((entry) => entry.cover));
    return { project, entries, announced, dates, media, signedIn: !!userId };
  },
});

/** The header's menu on a changelog page (phones and tablets): the newest entries' dates and titles. */
export const getPortalChangelogMenu = defineOperation({
  name: "changelog.portalMenu",
  title: "Read the changelog's menu",
  summary: "The newest entries the reader may read, each with its date and title, for the portal's changelog menu.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({}),
  output: parts(["entries"]),
  run: async (context) => {
    const [{ project, asked }, reader] = await Promise.all([portalOf(context), currentReader(context.projectId)]);
    return { entries: await changelogContents(project.slug, reader, { language: asked }) };
  },
});

/**
 * A published entry's page: the entry, its comments (whether each is the team's, marked, and the reader's own), whether the reader may comment
 * (someone signed in through another project's single sign-on can't), and its search listing: its title and text in the
 * page's language where translated there, and where it reads in each language it's in (`addresses`).
 */
export const getPortalChangelogEntry = defineOperation({
  name: "changelog.portalEntry",
  title: "Read a changelog entry's page",
  summary: "A published entry the reader may read, with its comments and its search listing, for its page on the portal.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({ number: entryNumber }),
  output: parts(["project", "entry", "comments", "commenter", "listing", "you", "media"]),
  run: async (context, { number }) => {
    const [{ project, asked }, reader] = await Promise.all([portalOf(context), currentReader(context.projectId)]);
    const userId = userOf(context);
    const [[entry], listed] = await Promise.all([
      publishedEntries(project.slug, reader, { number, take: 1, userId, language: asked }),
      prisma.changelogEntry.findFirst({
        where: { projectId: project.id, number, publishedAt: { not: null }, ...visibleEntry(reader) },
        select: { id: true, title: true, body: true, content: true, publishedAt: true, sample: true, cover: { select: { id: true, status: true, width: true, height: true } }, _count: { select: { groups: true } } },
      }),
    ]);
    if (!entry || !listed) {
      throw new OperationError(404, "not_found", `There's no changelog entry #${number}`);
    }
    const [comments, team, commenter, version, addresses] = await Promise.all([
      prisma.changelogComment.findMany({
        where: { entryId: entry.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, body: true, content: true, createdAt: true, asReader: true, author: { select: { id: true, name: true, image: true } } },
      }),
      prisma.teamMember.findMany({ where: { projectId: project.id }, select: { userId: true } }),
      // As reacting checks it.
      userId ? canActIn(userId, project.id) : false,
      asked ? currentEntryVersions([listed], [asked]).then((versions) => versions.get(listed.id)?.[0] ?? null) : null,
      entryAddresses(project.slug, { ...listed, number, projectLanguage: project.language }),
    ]);
    // For some groups only (kept from search engines): whether it is, never which groups.
    const { _count, ...entryListed } = listed;
    const listing = {
      ...entryListed,
      ...(version && { title: version.title, body: version.body }),
      forGroups: _count.groups > 0,
      translated: !!version,
      addresses,
      // Its featured image, once processed: its link card.
      shareImage: shareImage(entryListed.cover),
    };
    // No one's id leaves: whether each is the team's (marked) and the reader's own (they edit and delete it).
    const teamIds = new Set(team.map((member) => member.userId));
    const shown = comments.map(({ author: { id, ...author }, ...comment }) => ({ ...comment, author, team: teamIds.has(id), mine: id === userId }));
    const [session, entryMedia, commentMedia] = await Promise.all([getSession(), mediaUrls(entry.doc, entry.cover), mediaUrls(...comments.map(displayDoc))]);
    return {
      project,
      entry,
      comments: shown,
      commenter,
      listing,
      // The reader, for the comment box's face: their own name and picture.
      you: session ? { name: session.user.name, image: session.user.image ?? null } : null,
      media: { entry: entryMedia, comments: commentMedia },
    };
  },
});

/**
 * The changelog by email on the portal's pages (changelogByEmail), for whoever may read the portal: whether email is set
 * up here; for someone signed in whose Account has it (accountEmails), where they stand (`standing`: their address and
 * how the changelog reaches it), so the pages agree; otherwise the address the form starts with (theirs, unless it's a
 * stand-in). Nothing of anyone else's.
 */
export const getPortalChangelogByEmail = defineOperation({
  name: "changelog.portalByEmail",
  title: "Read the changelog by email",
  summary: "Whether the reader gets the changelog by email and at which address, or the address its form starts with.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({}),
  output: z.object({
    configured: z.boolean(),
    name: z.string(),
    standing: z.object({ reach: z.string(), email: z.string() }).nullable(),
    formEmail: z.string().nullable(),
  }),
  run: async ({ projectId }) => {
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true } });
    if (!emailConfigured()) {
      return { configured: false, name: project.name, standing: null, formEmail: null };
    }
    const session = await getSession();
    const emails = session ? await accountEmails(projectId, session.user.id) : null;
    // Where they stand, as the subscription pages say it: getting it (or will, once paused emails resume), or their own
    // opt-out (another account's at the address isn't theirs to undo on Account: they get the form).
    const { email, reach, proven } = emails?.changelog ?? {};
    const standing =
      email && reach && (emails?.preferences.changelog || (emails?.preferences.unsubscribed && proven && reach === "opted-out")) ? { reach, email } : null;
    // Their address filled in, unless it's a stand-in (".invalid": an account without one).
    const formEmail = session && !session.user.email.endsWith(".invalid") ? session.user.email : null;
    return { configured: true, name: project.name, standing, formEmail };
  },
});
