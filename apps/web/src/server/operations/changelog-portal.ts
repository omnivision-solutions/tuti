import { ChangelogTag, PortalAccess, prisma } from "@tuti/db";
import { emailConfigured } from "@tuti/email";
import { changelogEmailNeeds } from "@tuti/jobs";
import { z } from "zod";

import { displayDoc } from "@/lib/display-doc";
import { REACTIONS } from "@/lib/reactions";
import { visibleEntry } from "@/lib/reader-groups";

import { changelogKey } from "@/lib/post-urls";

import { changelogContents, changelogDates, currentEntryVersions, entryAddresses, entryAt, publishedEntries, readerEntry } from "../changelog-queries";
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

const TAGS = ["NEW", "IMPROVED", "FIXED", "BREAKING"] as const satisfies readonly ChangelogTag[];
const entryNumber = z.number().int().min(1).max(2_147_483_647);

/** The project, and the page's language where it isn't the default one (the call says it: Context's pageLanguage, checked). */
async function portalOf({ projectId, pageLanguage }: Context) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, name: true, slug: true, portalAccess: true, language: true } });
  return { project, asked: pageLanguage && pageLanguage !== project.language ? pageLanguage : null };
}

/** The editor's JSON document (an entry's text, a comment's). */
const doc = z.record(z.string(), z.unknown());
/** Signed links to the images and files shown, by their storage key (mediaUrls); null where the server has no uploads. */
const media = z.record(z.string(), z.string()).nullable();

/** A published entry as the list and its page show it (publishedEntries, readerEntry): neither its id nor its number. */
const entryCard = z.object({
  // What readers know it by: its address's last part (changelogKey).
  slug: z.string(),
  title: z.string(),
  tags: z.array(z.enum(ChangelogTag)),
  publishedAt: z.iso.datetime(),
  doc,
  // Its cover image, as a document of that one image.
  cover: z
    .object({
      type: z.literal("doc"),
      content: z.array(z.object({ type: z.literal("image"), attrs: z.object({ mediaId: z.string(), w: z.number(), h: z.number(), alt: z.string() }) })),
    })
    .nullable(),
  posts: z.array(z.object({ number: z.number().int(), title: z.string(), voteCount: z.number().int(), board: z.object({ slug: z.string() }) })),
  reactions: z.record(z.enum(REACTIONS), z.number().int()),
  reacted: z.array(z.enum(REACTIONS)),
  sample: z.boolean(),
  lang: z.string().optional(),
  untranslated: z.literal(true).optional(),
});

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
  output: z.object({
    project: z.object({ name: z.string() }),
    entries: z.array(entryCard),
    // The latest announcement, for a signed-in reader: the page marks it seen where it shows it.
    announced: z.object({ slug: z.string(), publishedAt: z.iso.datetime(), backdated: z.boolean() }).nullable(),
    dates: z.array(z.object({ tags: z.array(z.enum(ChangelogTag)), publishedAt: z.iso.datetime() })),
    media,
    signedIn: z.boolean(),
  }),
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
    return {
      project: { name: project.name },
      // No entry's id or number: the page finds the latest announcement among them by its slug.
      entries: entries.map(readerEntry),
      // When it went out (a backdated one's later than its date): what's seen goes by it.
      announced: announced && { slug: changelogKey(announced), publishedAt: announced.at, backdated: announced.at > announced.publishedAt! },
      dates: dates.map(({ tags, publishedAt }) => ({ tags, publishedAt })),
      media,
      signedIn: !!userId,
    };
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
  output: z.object({ entries: z.array(z.object({ slug: z.string(), title: z.string(), publishedAt: z.iso.datetime(), lang: z.string().optional() })) }),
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
  // By its address's last part (`slug`: entryAt, which takes the number only of one whose address it was); `number`, the
  // same way.
  input: z.object({ number: entryNumber.optional(), slug: z.string().max(100).optional() }).refine((input) => input.number !== undefined || input.slug !== undefined, "Give its number or its slug"),
  output: z.object({
    project: z.object({ portalAccess: z.enum(PortalAccess) }),
    // No id: a cuid starts with when it was made, the order entries were written in (its slug keys the comment box's draft).
    entry: entryCard,
    comments: z.array(
      z.object({
        id: z.string(),
        body: z.string(),
        content: doc,
        createdAt: z.iso.datetime(),
        author: z.object({ name: z.string(), image: z.string().nullable() }),
        team: z.boolean(),
        mine: z.boolean(),
      }),
    ),
    commenter: z.boolean(),
    listing: z.object({
      title: z.string(),
      body: z.string(),
      publishedAt: z.iso.datetime(),
      sample: z.boolean(),
      forGroups: z.boolean(),
      translated: z.boolean(),
      addresses: z.record(z.string(), z.string()),
      shareImage: z.object({ url: z.string(), width: z.number(), height: z.number() }).nullable(),
    }),
    you: z.object({ name: z.string(), image: z.string().nullable() }).nullable(),
    media: z.object({ entry: media, comments: media }),
  }),
  run: async (context, { number: asNumber, slug }) => {
    const at = entryAt(slug ?? String(asNumber));
    const [{ project, asked }, reader] = await Promise.all([portalOf(context), currentReader(context.projectId)]);
    const userId = userOf(context);
    const addressed = { projectId: project.id, AND: [at ?? { id: "" }, visibleEntry(reader)], publishedAt: { not: null } };
    const listed = await prisma.changelogEntry.findFirst({
      where: addressed,
      // The entry said again in the count: without it, Prisma counts every project's groups first.
      select: { id: true, number: true, slug: true, title: true, body: true, content: true, publishedAt: true, sample: true, cover: { select: { id: true, status: true, width: true, height: true } }, _count: { select: { groups: { where: { entry: addressed } } } } },
    });
    const [entry] = listed ? await publishedEntries(project.slug, reader, { number: listed.number, take: 1, userId, language: asked }) : [];
    if (!entry || !listed) {
      throw new OperationError(404, "not_found", "There's no such changelog entry");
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
      entryAddresses(project.slug, { ...listed, projectLanguage: project.language }),
    ]);
    // Its featured image, once processed: its link card.
    const image = shareImage(listed.cover);
    const listing = {
      title: version?.title ?? listed.title,
      body: version?.body ?? listed.body,
      publishedAt: listed.publishedAt!,
      sample: listed.sample,
      // For some groups only (kept from search engines): whether it is, never which groups.
      forGroups: listed._count.groups > 0,
      translated: !!version,
      addresses,
      shareImage: image && { url: image.url, width: image.width, height: image.height },
    };
    // No one's id leaves: whether each is the team's (marked) and the reader's own (they edit and delete it). One the team
    // wrote as a reader (asReader) is a reader's, and doesn't say its author is on the team.
    const teamIds = new Set(team.map((member) => member.userId));
    const shown = comments.map(({ author: { id, ...author }, asReader, ...comment }) => ({ ...comment, author, team: teamIds.has(id) && !asReader, mine: id === userId }));
    const [session, entryMedia, commentMedia] = await Promise.all([getSession(), mediaUrls(entry.doc, entry.cover), mediaUrls(...comments.map(displayDoc))]);
    return {
      project: { portalAccess: project.portalAccess },
      entry: readerEntry(entry),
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
 * up here and the project can email its changelog; for someone signed in whose Account has it (accountEmails), where they stand (`standing`: their address and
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
    // Nor for a project that can't email its changelog (changelogEmailNeeds: where a provider is set, not without its own
    // domain): its subscribers are kept for when it can.
    if (!emailConfigured() || (await changelogEmailNeeds(projectId))) {
      return { configured: false, name: project.name, standing: null, formEmail: null };
    }
    const session = await getSession();
    const emails = session ? await accountEmails(projectId, session.user.id) : null;
    // Where they stand, as the subscription pages say it: getting it (or will, once paused emails resume), their own
    // opt-out (another account's at the address isn't theirs to undo on Account: they get the form), or their address on
    // the project's block list (the form would send it nothing).
    const { email, reach, proven } = emails?.changelog ?? {};
    const standing =
      email && reach && (emails?.preferences.changelog || (proven && ((emails?.preferences.unsubscribed && reach === "opted-out") || reach === "blocked")))
        ? { reach, email }
        : null;
    // Their address filled in, unless it's a stand-in (".invalid": an account without one).
    const formEmail = session && !session.user.email.endsWith(".invalid") ? session.user.email : null;
    return { configured: true, name: project.name, standing, formEmail };
  },
});
