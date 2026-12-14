import { type Prisma, prisma } from "@tuti/db";
import { z } from "zod";

import { messagesOn } from "@/lib/portal-look";
import type { Reader } from "@/lib/read-access";
import { visibleEntry } from "@/lib/reader-groups";

import { announcementCard, cardLanguages, cardLanguagesSelect } from "../announcement-card";
import { canReadPortal } from "../auth/portal-readers";
import { readerOf } from "../portal-access";
import { unseenRepliesOf } from "../widget-person";
import { author, authorId } from "./create";
import { actingUserId, defineOperation } from "./define";

/**
 * What's new per person (Phase 9): how far someone has read the project's
 * announcements, kept per project and user so that seeing them on one device
 * (the widget's What's new, the portal's /changelog) clears them on the others.
 */

/** Announcements older than this aren't "new" any more (the widget's dot, the portal's marker). */
const FRESH_DAYS = 30;

/** Announced entries published since then may be new to someone. */
export const freshSince = (now = new Date()) => new Date(now.getTime() - FRESH_DAYS * 24 * 60 * 60 * 1000);

/** Projects whose changelog is on (Project.productsOff): an off one announces nothing (the widget's launcher, its dot). */
export const changelogOn = { NOT: { productsOff: { has: "CHANGELOG" } } } satisfies Prisma.ProjectWhereInput;

/**
 * When an entry went out: the moment it was published, kept apart (`announcedAt`) from the day it's dated when the team
 * dated it earlier. What's new goes by it: a backdated entry is new to readers who hadn't looked since it went out.
 */
export const announcedAt = (entry: { publishedAt: Date | null; announcedAt: Date | null }) => (entry.announcedAt ?? entry.publishedAt)!;

/** Announced entries that went out since `since` (announcedAt). */
export const announcedSince = (since: Date): Prisma.ChangelogEntryWhereInput => ({
  announced: true,
  publishedAt: { not: null },
  AND: [{ OR: [{ announcedAt: { gte: since } }, { announcedAt: null, publishedAt: { gte: since } }] }],
});

/**
 * The latest announcement of the last FRESH_DAYS among those `where` picks, by when it went out (the higher number of two
 * that went out together), and that moment (`at`). One row of each kind: the backdated ones' latest by `announcedAt`, the
 * others' by `publishedAt`; the later of the two.
 */
export async function latestAnnounced(where: Prisma.ChangelogEntryWhereInput) {
  const since = freshSince();
  const select = { id: true, number: true, slug: true, publishedAt: true, announcedAt: true } as const;
  const [dated, rest] = await Promise.all([
    prisma.changelogEntry.findFirst({ where: { ...where, announced: true, publishedAt: { not: null }, announcedAt: { gte: since } }, orderBy: [{ announcedAt: "desc" }, { number: "desc" }], select }),
    prisma.changelogEntry.findFirst({ where: { ...where, announced: true, announcedAt: null, publishedAt: { not: null, gte: since } }, orderBy: [{ publishedAt: "desc" }, { number: "desc" }], select }),
  ]);
  const latest = !dated || (rest && (announcedAt(rest) > announcedAt(dated) || (+announcedAt(rest) === +announcedAt(dated) && rest.number > dated.number))) ? rest : dated;
  return latest && { ...latest, at: announcedAt(latest) };
}

/** The project's latest announcement from the last FRESH_DAYS that `reader` may read, if there is one: none while its changelog is off. */
export function latestAnnouncement(project: Prisma.ProjectWhereInput, reader: Reader) {
  return latestAnnounced({ project: { AND: [project, changelogOn] }, ...visibleEntry(reader) });
}

/** When the project's latest announcement from the last FRESH_DAYS that `reader` may read went out, if there is one. */
async function latestAnnouncedAt(project: Prisma.ProjectWhereInput, reader: Reader): Promise<Date | null> {
  return (await latestAnnouncement(project, reader))?.at ?? null;
}

/** Up to when this person has seen the project's announcements, on any device. */
export async function changelogSeenAt(projectId: string, userId: string): Promise<Date | null> {
  const row = await prisma.changelogSeen.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { seenAt: true } });
  return row?.seenAt ?? null;
}

/** Whether this person (as `reader`) has a fresh announcement for them they haven't seen anywhere. */
export async function hasUnseenAnnouncement(projectId: string, userId: string, reader: Reader): Promise<boolean> {
  const [latest, seen] = await Promise.all([latestAnnouncedAt({ id: projectId }, reader), changelogSeenAt(projectId, userId)]);
  return !!latest && (!seen || latest > seen);
}

export const markChangelogSeen = defineOperation({
  name: "changelog.seen",
  title: "Mark entries seen",
  summary:
    "Mark the announced changelog entries published up to a time as seen, as the key's creator or on behalf of someone from your app, on all their devices at once. It never moves back",
  method: "POST",
  path: "/changelog/seen",
  scope: "write",
  access: "anyone",
  input: z.object({
    at: z.iso
      .datetime({ offset: true })
      .optional()
      .describe("Up to when (default: now); a time still to come counts as now")
      .meta({ examples: ["2026-10-20T09:00:00Z"] }),
    author: author.describe("Who saw them: someone from your app, by their id there (created the first time); without it, the key's creator"),
  }),
  output: z
    .object({ seenAt: z.string().describe("Up to when they've seen announcements now: the later of this and any time marked before").meta({ examples: ["2026-10-20T09:00:00.000Z"] }) })
    .describe("How far they've seen"),
  example: { at: "2026-10-20T09:00:00Z", author: { id: "user-42" } },
  run: async (context, input) => {
    const userId = await authorId(context, input.author);
    const now = new Date();
    // Not later than now: a time from the future would hide announcements still to come.
    const at = input.at && new Date(input.at) < now ? new Date(input.at) : now;
    const key = { projectId: context.projectId, userId };
    // Two statements that each only ever move it forward, so concurrent calls (two devices) end on the later time.
    await prisma.changelogSeen.createMany({ data: { ...key, seenAt: at }, skipDuplicates: true });
    await prisma.changelogSeen.updateMany({ where: { ...key, seenAt: { lt: at } }, data: { seenAt: at } });
    return { seenAt: (await changelogSeenAt(context.projectId, userId))!.toISOString() };
  },
});

/** The popup's card (announcementCard), as /api/widget/latest gives it. */
const card = z.object({
  slug: z.string(),
  title: z.string(),
  excerpt: z.string(),
  image: z.string().nullable(),
  reactions: z.object({ thumbs_up: z.number().int(), heart: z.number().int(), tada: z.number().int() }),
  lang: z.string().optional(),
});

/**
 * What the widget script on a customer's site asks for its signed-in person (/api/widget/seen, by the site's SSO token):
 * up to when they've seen the project's announcements, on any device; how many of the team's messages to them they
 * haven't seen in the support inbox (as the panel's Messages counts them; 0 with the inbox off); and when the latest
 * announcement they may read was (with entries for their reader groups; null on a private portal they may not read).
 * With the popup on (Settings → Changelog), that announcement's card too (`announcement`, in `language` as
 * /api/widget/latest picks it), for the popup, whose public card is only ever everyone's.
 */
export const getWidgetSeen = defineOperation({
  name: "widget.seen",
  title: "What's new for them",
  summary: "Up to when the widget's person has seen the announcements, their unseen messages, and the latest announcement for them.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "anyone",
  input: z.object({ language: z.string().max(1000).optional() }),
  output: z.object({ seen: z.string().nullable(), messages: z.number().int(), latest: z.string().nullable(), announcement: card.optional() }),
  run: async ({ actor, projectId }, input) => {
    const userId = actingUserId(actor);
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { supportInbox: true, widgetHidden: true, productsOff: true, widgetPopup: true, ...cardLanguagesSelect },
    });
    const [seen, messages, latest] = await Promise.all([
      changelogSeenAt(projectId, userId),
      // None while the inbox is off (Project.productsOff), as the widget's Messages refuses then.
      messagesOn(project) && !project.productsOff.includes("INBOX") ? unseenRepliesOf(projectId, userId) : 0,
      canReadPortal({ id: projectId }, userId).then(async (may) => (may ? latestAnnouncement({ id: projectId }, await readerOf(projectId, userId, undefined, true)) : null)),
    ]);
    const asked = input.language ?? null;
    const { languages, language } = cardLanguages(project, asked);
    const announcement = latest && project.widgetPopup ? await announcementCard(latest.id, language, asked ? languages[0] : undefined) : null;
    return { seen: seen?.toISOString() ?? null, messages, latest: latest?.at.toISOString() ?? null, ...(announcement && { announcement }) };
  },
});
