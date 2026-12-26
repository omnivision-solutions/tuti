import { randomUUID } from "node:crypto";

import { type Doc, emailImageKey, fromPlainText } from "@tuti/content";
import { Prisma, prisma } from "@tuti/db";
import { changelogEmail, renderEmail, sendEmail } from "@tuti/email";
import { type JobInput, languageLimit, liveLanguages, planIncludes, plansEnabled } from "@tuti/shared";
import { type GroupRule, storedRule } from "@tuti/shared/group-conditions";
import { changelogPath } from "@tuti/shared/post-urls";

import { cappedProjects, claimProjectEmail, dueAgain, heldDueDates, monthCappedProjects, nextMonth, releaseProjectEmail, tellEmailLimit, tomorrow } from "./email-limits";
import { enqueue, type JobLogger, type JobResult } from "./index";
import { ANNOUNCEMENT_WAITS_MS, translationSource, translationsPendingIn } from "./article-translation";
import { lastingMediaUrl, lastingMediaUrls } from "./lasting-media";
import { portalAddress } from "./portal-address";
import { emailBrand } from "./email-brand";
import { emailBlocks } from "./email-blocks";
import { inGroupSql } from "./group-conditions-sql";
import { bulkRun, inFlight, lookUpInFlight } from "./changelog-bulk";
import { emailProvider, literalLiquid } from "./email-provider";
import { changelogEmailNeeds, changelogKeyStep, projectEmailWaits, projectSender } from "./project-sender";
import { changelogWindows, type LongCounts, ratePerSecond, takeSendSlot } from "./send-limits";

/** An unsent claim (or a due entry) this old belongs to a run that died or never started. */
const LATE_MINUTES = 10;
/**
 * After two days, an entry's emails aren't news anymore. Two, not one: a run held at a new project's daily cap
 * just after midnight (UTC) may only be picked again a whole day on, once the cap's day is over.
 */
const RESUBMIT_FOR_HOURS = 48;
/** Well under LATE_MINUTES, so a live run's claim never looks abandoned. */
const RENEW_MS = 60_000;

const late = () => new Date(Date.now() - LATE_MINUTES * 60_000);

/**
 * An entry's emails go as a chain of runs (as an import's pages do, imports.ts): each sends for `ms`, a `batch` of
 * subscribers read at a time, then queues the next. One run for a whole list would take hours, past any time a run may
 * take, and would read every subscriber at once. Well under LATE_MINUTES, so the chain's own handovers keep the entry's due
 * time fresh and the safety net (resubmitChangelogEmails) only takes an entry whose chain has died. Tests shorten them.
 */
export const CHANGELOG_RUN = {
  ms: 4 * 60_000,
  batch: 500,
  /** Sends under way at once in a run, at most: what its rate needs when each takes a couple of seconds, and no more than the database's connections bear. */
  senders: 30,
  /** The sending limits' clock (the server's time, in milliseconds: every worker's windows share it) and their wait (send-limits.ts). */
  clock: () => Date.now(),
  wait: (ms: number): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, ms)),
};

type Db = Pick<typeof prisma, "$queryRaw" | "project">;

/**
 * Where a subscriber stands with the changelog: one rule, which the subscription and confirmation pages ask, and the
 * sender and the editor's counts read in SQL (audienceSql, its "gets" and "paused"), so no page promises what isn't sent.
 * - "gets": it's emailed to them.
 * - "paused": it will be, once the project's email is resumed (its bounces or complaints went over); the entries published meanwhile aren't.
 * - "unconfirmed": they haven't confirmed (or unsubscribed since).
 * - "private": the portal is private and they can't read it (readsPortalSql), so it isn't emailed to them.
 * - "opted-out": they've turned all of the project's emails off ("Unsubscribe" in a shipped email, say). That wins,
 *   however the subscription was made, until they turn them back on (a confirmation link's page).
 * - "blocked": the address is on the project's block list (it complained, or bounced for good: emailBlocks), so nothing is
 *   emailed to it. Before "opted-out": turning the project's emails back on there would send nothing either.
 */
export type ChangelogReach = "gets" | "paused" | "unconfirmed" | "private" | "opted-out" | "blocked";

/**
 * SQL: the addresses, in lowercase, of everyone who turned all of the project's emails off, as two lists: their
 * accounts' own, and the ones the project's SSO gives them (where its emails go, as postAudience has it).
 */
const optedOutLists = (projectId: string) => [
  Prisma.sql`SELECT lower(u."email") AS "email" FROM "email_opt_out" o
    JOIN "user" u ON u."id" = o."userId" WHERE o."projectId" = ${projectId}`,
  Prisma.sql`SELECT lower(si."email") AS "email" FROM "email_opt_out" o
    JOIN "sso_identity" si ON si."userId" = o."userId" AND si."projectId" = o."projectId" WHERE o."projectId" = ${projectId}`,
];
const listedSql = (list: Prisma.Sql, email: Prisma.Sql) => Prisma.sql`EXISTS (SELECT 1 FROM (${list}) opted WHERE opted."email" = lower(${email}))`;

/**
 * SQL: whether someone at `email` (an address, or a column) turned all of the project's emails off: it's in either of
 * optedOutLists, in any case. Checked in the query that reads the subscribers, so no list of addresses is sent (a long
 * one would pass Postgres's limit on a query's parameters). Never one match on two addresses with an OR: Postgres would
 * compare every subscriber with everyone opted out.
 */
export const optedOutSql = (projectId: string, email: Prisma.Sql) => listedSql(Prisma.join(optedOutLists(projectId), " UNION ALL "), email);

/** SQL: not optedOutSql, a list at a time: Postgres then finds one subscriber (each email's own check) by index, not by reading both lists whole. */
const notOptedOutSql = (projectId: string, email: Prisma.Sql) => Prisma.join(optedOutLists(projectId).map((list) => Prisma.sql`NOT ${listedSql(list, email)}`), " AND ");

/**
 * Whether the project lets readers in on a private portal (its plan has private portals): who readsPortalSql counts.
 * As @tuti/db reads the plan (a free trial's included).
 */
async function hasReaders(projectId: string, db: Pick<typeof prisma, "project"> = prisma): Promise<boolean> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { plan: true } });
  return !!project && planIncludes(project.plan, "privatePortal");
}

/**
 * SQL: whether the owner of `email` (a subscriber's, so a proven address) may read the project's portal, as
 * canReadPortal has it: anyone on a public one; on a private one, its team (a member at the address, verified), and
 * where the plan lets readers in (`readers`, hasReaders), someone the project's app gave the address (SSO, the API)
 * or one of its readers (the address, or its domain).
 */
const readsPortalSql = (projectId: string, email: Prisma.Sql, readers: boolean) => Prisma.sql`(
  EXISTS (SELECT 1 FROM "project" rp WHERE rp."id" = ${projectId} AND rp."portalAccess" = 'PUBLIC')
  OR EXISTS (SELECT 1 FROM "team_member" tm JOIN "user" tu ON tu."id" = tm."userId"
    WHERE tm."projectId" = ${projectId} AND tu."emailVerified" AND lower(tu."email") = lower(${email}))
  OR (${readers} AND (
    EXISTS (SELECT 1 FROM "sso_identity" ri WHERE ri."projectId" = ${projectId} AND ri."email" = lower(${email}))
    OR EXISTS (SELECT 1 FROM "portal_reader" pr WHERE pr."projectId" = ${projectId}
      AND pr."email" IN (lower(${email}), substring(lower(${email}) from '@[^@]*$')))
  ))
)`;

/**
 * ChangelogReach for one subscriber's address (`confirmed`: whether they are, or as if, for a confirmation link). audienceSql is its SQL.
 * `db`: a transaction to read it in (one holding a lock, so it needs no second connection).
 */
export async function changelogReach(
  projectId: string,
  subscriber: { email: string; confirmed: boolean },
  db: Prisma.TransactionClient = prisma,
): Promise<ChangelogReach> {
  const address = Prisma.sql`${subscriber.email}`;
  const [{ optedOut, reads }] = await db.$queryRaw<[{ optedOut: boolean; reads: boolean }]>`
    SELECT ${optedOutSql(projectId, address)} AS "optedOut", ${readsPortalSql(projectId, address, await hasReaders(projectId, db))} AS "reads"`;
  const project = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { emailPausedAt: true } });
  const blocked = (await emailBlocks(projectId, [subscriber.email], db)).size > 0;
  // Paused only where projects are paused at all (projectEmailWaits).
  const paused = plansEnabled() && project.emailPausedAt !== null;
  return !subscriber.confirmed ? "unconfirmed" : !reads ? "private" : blocked ? "blocked" : optedOut ? "opted-out" : paused ? "paused" : "gets";
}

/** Whether ChangelogReach means it's (or will be) emailed to them. */
export const reached = (reach: ChangelogReach) => reach === "gets" || reach === "paused";

/**
 * Who an entry is for, as its reader groups' rules (entryGroups): null, everyone; else those of the project's users
 * in one of them, by their properties, as readerOf has it (none on a plan without reader groups: nobody).
 */
type EntryGroups = GroupRule[] | null;

/** EntryGroups for an entry, as they are now (read in `db`, a claim's transaction). */
async function entryGroups(entryId: string, db: Prisma.TransactionClient = prisma): Promise<EntryGroups> {
  const links = await db.changelogEntryGroup.findMany({ where: { entryId }, select: { group: { select: { conditions: true, match: true, projectId: true } } } });
  if (links.length === 0) {
    return null;
  }
  // The plan as @tuti/db reads it (a free trial's included).
  const { plan } = await db.project.findUniqueOrThrow({ where: { id: links[0]!.group.projectId }, select: { plan: true } });
  return planIncludes(plan, "privatePortal") ? links.map((link) => storedRule(link.group)) : [];
}

/**
 * SQL: a subscriber (`s`) is in one of `groups`: the project's user the project's app (SSO, the API) gave their address
 * is (kept lowercase, so its index finds them). One with no such user (subscribed with an address the app never named) is in none.
 */
const inGroupsSql = (projectId: string, groups: GroupRule[]) => Prisma.sql`EXISTS (
  SELECT 1 FROM "sso_identity" si WHERE si."projectId" = ${projectId} AND si."email" = lower(s."email")
    AND (${groups.length > 0 ? Prisma.join(groups.map((rule) => inGroupSql(rule, Prisma.raw("si"))), " OR ") : Prisma.sql`FALSE`})
)`;

/**
 * SQL: who an entry goes to, as `s`: the project's subscribers confirmed by the time it was published with Email
 * subscribers (`emailedAt`) that changelogReach reaches, who may read the portal (readsPortalSql, `readers` its plan's), not opted out and not on
 * the project's block list (it complained, or bounced for good: email-blocks.ts; changelogReach's "blocked") (paused still counts here:
 * the job waits while the project's email is paused, and the editor's counts are 0 then). `unsentOf`: of those, the ones with no email of that
 * entry sent yet. `groups`: the entry's (entryGroups), whose subscribers only it goes to. The sender reads its rows and
 * the editor counts them, both from this. `count`: the editor's alone (countChecks), its own SQL for two of the checks.
 * `IS FALSE`, not NOT EXISTS: as a join, Postgres compared everyone with every email sent so far, since it plans by what it
 * last counted, before this entry's were sent, so each batch read took longer than the one before.
 */
const audienceSql = (projectId: string, emailedAt: Date, readers: boolean, unsentOf?: string, groups: EntryGroups = null, count?: { reads: Prisma.Sql; notOptedOut: Prisma.Sql }) => Prisma.sql`
  FROM "changelog_subscriber" s
  WHERE s."projectId" = ${projectId} AND s."confirmedAt" IS NOT NULL AND s."confirmedAt" <= ${emailedAt}
    AND ${count?.reads ?? readsPortalSql(projectId, Prisma.raw(`s."email"`), readers)}
    AND ${count?.notOptedOut ?? notOptedOutSql(projectId, Prisma.raw(`s."email"`))}
    AND NOT EXISTS (SELECT 1 FROM "email_block" b WHERE b."projectId" = ${projectId} AND b."email" = lower(s."email"))
    ${unsentOf ? Prisma.sql`AND (EXISTS (SELECT 1 FROM "changelog_email" e WHERE e."entryId" = ${unsentOf} AND e."subscriberId" = s."id" AND e."sentAt" IS NOT NULL)) IS FALSE` : Prisma.empty}
    ${groups ? Prisma.sql`AND ${inGroupsSql(projectId, groups)}` : Prisma.empty}`;

/**
 * readsPortalSql and optedOutSql as the editor's counts ask them, for the same people but fast over a big list, which
 * someone waits for. Never for sending: what's sent, and each subscriber's check before it, keep the rules above, so a
 * mistake here is a wrong number on the editor, not an email.
 * - A public portal's leaves a private one's checks out: planned for every subscriber, they cost so much on paper that
 *   Postgres compiles the query first (JIT), which takes longer than running it.
 * - The opted out are one set of addresses, read once, which each subscriber is looked up in. No NULL in it (someone
 *   with no SSO address): NOT IN would be true of nobody.
 * ponytail: one set only while it fits Postgres's memory for a hash (some 75,000 opted out of one project, at its
 * defaults); past that they're compared one by one again. NOT EXISTS over the same set (a hash join) then.
 */
const countChecks = (projectId: string, isPublic: boolean, readers: boolean) => ({
  reads: isPublic
    ? Prisma.sql`TRUE`
    : readsPortalSql(projectId, Prisma.raw(`s."email"`), readers),
  notOptedOut: Prisma.sql`lower(s."email") NOT IN (
    SELECT a."address" FROM "email_opt_out" o
    JOIN "user" u ON u."id" = o."userId"
    LEFT JOIN "sso_identity" si ON si."userId" = u."id" AND si."projectId" = o."projectId"
    CROSS JOIN LATERAL (VALUES (lower(u."email")), (lower(si."email"))) AS a("address")
    WHERE o."projectId" = ${projectId} AND a."address" IS NOT NULL)`,
});

/**
 * audienceSql's people, oldest first. `only`: just this one (as they are now, in a claim's transaction). `limit`: that
 * many, those after `after` (one of these rows; `at` is its createdAt as the database has it, so none is read twice or missed).
 */
async function audience(
  projectId: string,
  emailedAt: Date,
  { only, unsentOf, groups, after, limit }: { only?: string; unsentOf?: string; groups?: EntryGroups; after?: { at: string; id: string }; limit?: number } = {},
  db: Prisma.TransactionClient = prisma,
) {
  const readers = await hasReaders(projectId, db);
  return db.$queryRaw<{ id: string; email: string; token: string; language: string | null; at: string }[]>`
    SELECT s."id", s."email", s."token", s."language", s."createdAt"::text AS "at" ${audienceSql(projectId, emailedAt, readers, unsentOf, groups)}
      ${only ? Prisma.sql`AND s."id" = ${only}` : Prisma.empty}
      ${after ? Prisma.sql`AND (s."createdAt", s."id") > (${after.at}::timestamp, ${after.id})` : Prisma.empty}
    ORDER BY s."createdAt", s."id"
    ${limit === undefined ? Prisma.empty : Prisma.sql`LIMIT ${limit}`}`;
}

/**
 * Of these addresses (lowercase), the ones the changelog is emailed to now: confirmed subscribers changelogReach
 * reaches (audienceSql, as of now), read in `db` (a transaction holding their rows' locks).
 */
export async function emailedOf(db: Db, projectId: string, emails: string[]): Promise<Set<string>> {
  const rows = await db.$queryRaw<{ email: string }[]>`
    SELECT s."email" ${audienceSql(projectId, new Date(), await hasReaders(projectId, db))} AND s."email" = ANY(${emails}::text[])`;
  return new Set(rows.map((row) => row.email));
}

/** Of these addresses, the ones where someone turned all of the project's emails off (changelogReach's "opted-out"). */
export async function optedOutOf(db: Db, projectId: string, emails: string[]): Promise<Set<string>> {
  const rows = await db.$queryRaw<{ email: string }[]>`
    SELECT a."email" FROM unnest(${emails}::text[]) AS a("email") WHERE ${optedOutSql(projectId, Prisma.raw(`a."email"`))}`;
  return new Set(rows.map((row) => row.email));
}

/** How many audienceSql has, counted in the database (a big list's rows never leave it). */
async function audienceSize(projectId: string, emailedAt: Date, unsentOf?: string, groups: EntryGroups = null) {
  const sql = audienceSql(projectId, emailedAt, await hasReaders(projectId), unsentOf, groups);
  const [row] = await prisma.$queryRaw<{ count: number }[]>`SELECT count(*)::int AS "count" ${sql}`;
  return row!.count;
}

/** audienceSize for the editor's counts (countChecks). */
async function editorCount(projectId: string, emailedAt: Date, unsentOf?: string, groups: EntryGroups = null) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { plan: true, portalAccess: true } });
  const readers = planIncludes(project.plan, "privatePortal");
  const sql = audienceSql(projectId, emailedAt, readers, unsentOf, groups, countChecks(projectId, project.portalAccess === "PUBLIC", readers));
  const [row] = await prisma.$queryRaw<{ count: number }[]>`SELECT count(*)::int AS "count" ${sql}`;
  return row!.count;
}

/**
 * How many people publishing an entry with Email subscribers would email now: the editor's count (audienceSql, so
 * changelogReach), of `entryId`'s groups' subscribers when it's for some; on a private portal, those who may read it.
 */
export async function subscriberCount(projectId: string, entryId?: string): Promise<number> {
  // While the project's email is paused nothing is: the resume lets what it held go.
  return (await projectEmailWaits(projectId)) ? 0 : editorCount(projectId, new Date(), undefined, entryId ? await entryGroups(entryId) : null);
}

/**
 * How many subscribers an entry is still to be emailed to: 0 when none are due (never asked for, or all sent), or while it waits.
 */
export async function subscribersLeft(entryId: string): Promise<number> {
  const entry = await prisma.changelogEntry.findUniqueOrThrow({
    where: { id: entryId },
    select: { projectId: true, subscribersEmailedAt: true, subscribersEmailDueAt: true },
  });
  // Not while it waits (changelogEmailed): the project's email paused, or no own domain to send from (EP5).
  return entry.subscribersEmailedAt && entry.subscribersEmailDueAt && !(await projectEmailWaits(entry.projectId)) && !(await changelogEmailNeeds(entry.projectId))
    ? editorCount(entry.projectId, entry.subscribersEmailedAt, entryId, await entryGroups(entryId))
    : 0;
}

/**
 * Whether one subscriber is still to get the entry, read in `tx` with their rows locked (claim's checks). "stop": the
 * entry is unpublished or its emails let go, for nobody else.
 */
async function stillFor(tx: Prisma.TransactionClient, entry: { id: string; projectId: string; emailedAt: Date }, subscriberId: string): Promise<boolean | "stop"> {
  // The project's row first, then the entry's, as publishing takes them (lockProject, then the entry), so the two
  // can't each hold one the other waits for; the subscriber's last.
  // Shared, so the entry's groups stay as read below till this commits: changelog.update changes them holding it.
  // A private portal's readers (its access, its readers) are checked by audience below, under this lock.
  await tx.$queryRaw`SELECT 1 FROM "project" WHERE "id" = ${entry.projectId} FOR SHARE`;
  const [current] = await tx.$queryRaw<{ publishedAt: Date | null; due: Date | null }[]>`
    SELECT "publishedAt", "subscribersEmailDueAt" AS due FROM "changelog_entry" WHERE "id" = ${entry.id} FOR SHARE`;
  // Its emails let go meanwhile (a resume drops a pause's): nobody else.
  if (!current?.publishedAt || !current.due) {
    return "stop";
  }
  await tx.$queryRaw`SELECT 1 FROM "changelog_subscriber" WHERE "id" = ${subscriberId} FOR UPDATE`;
  const groups = await entryGroups(entry.id, tx);
  return (await audience(entry.projectId, entry.emailedAt, { only: subscriberId, groups }, tx)).length > 0;
}

/**
 * Of these subscribers, those still to get the entry (stillFor's checks, in one query, no rows locked): a bulk batch's,
 * read again just before its charges (changelog-bulk.ts). "stop": the entry is unpublished or its emails let go. None:
 * the entry's state alone.
 */
async function stillAmong(entry: { id: string; projectId: string; emailedAt: Date }, subscriberIds: string[]): Promise<Set<string> | "stop"> {
  const current = await prisma.changelogEntry.findUnique({ where: { id: entry.id }, select: { publishedAt: true, subscribersEmailDueAt: true } });
  if (!current?.publishedAt || !current.subscribersEmailDueAt) {
    return "stop";
  }
  if (subscriberIds.length === 0) {
    return new Set();
  }
  const sql = audienceSql(entry.projectId, entry.emailedAt, await hasReaders(entry.projectId), undefined, await entryGroups(entry.id));
  const rows = await prisma.$queryRaw<{ id: string }[]>`SELECT s."id" ${sql} AND s."id" = ANY(${subscriberIds}::text[])`;
  return new Set(rows.map((row) => row.id));
}

/**
 * Takes on emailing one subscriber, while they still want it and the entry is still for them: their consent, the
 * entry's being published, its groups (they're in one, or it's for everyone) and their reading the portal (a private
 * one's reader), all read again now, with their rows locked (so unsubscribing, unpublishing or making the portal
 * private waits for this, or this sees it), not as the run began.
 * A new claim, or one a crashed run left unsent. Returns the claim's time, which the run then uses to mark it sent or
 * release it (never touching a claim another run took over); null when they don't want it any more, someone else has
 * it, or it's sent; "stop" when the entry is unpublished or its emails let go now.
 */
async function claim(entry: { id: string; projectId: string; emailedAt: Date }, subscriberId: string): Promise<Date | null | "stop"> {
  return prisma.$transaction(async (tx) => {
    const still = await stillFor(tx, entry, subscriberId);
    if (still !== true) {
      return still || null;
    }
    const entryId = entry.id;
    const claimedAt = new Date();
    const { count } = await tx.changelogEmail.createMany({ data: [{ entryId, subscriberId, claimedAt }], skipDuplicates: true });
    if (count === 1) {
      return claimedAt;
    }
    const taken = await tx.changelogEmail.updateMany({ where: { entryId, subscriberId, sentAt: null, claimedAt: { lt: late() } }, data: { claimedAt } });
    return taken.count === 1 ? claimedAt : null;
  });
}

/**
 * Sends while holding a claim, renewing it every minute meanwhile, then marks it sent, or (the send failed)
 * releases it for a retry. Both touch only this run's claim: once another run has taken it over (renewing finds
 * it changed), it's theirs, and this run leaves it be. A renewal that fails (the database away a moment) is
 * logged and tried again next minute, never left to reject. Returns the send's error, if any.
 */
async function whileClaimed(entryId: string, subscriberId: string, claimedAt: Date, log: JobLogger, send: () => Promise<unknown>) {
  let current = claimedAt;
  let lost = false;
  let renewing = Promise.resolve();
  const renew = async () => {
    if (lost) {
      return;
    }
    try {
      const next = new Date();
      const { count } = await prisma.changelogEmail.updateMany({ where: { entryId, subscriberId, claimedAt: current }, data: { claimedAt: next } });
      if (count === 1) {
        current = next;
      } else {
        lost = true;
        log.warn(`another run took over emailing changelog entry ${entryId} to a subscriber while this one was sending`);
      }
    } catch (error) {
      log.warn(`couldn't renew the claim on emailing changelog entry ${entryId} to a subscriber: ${(error as Error).message}`);
    }
  };
  const heartbeat = setInterval(() => (renewing = renewing.then(renew)), RENEW_MS);
  let error: Error | null = null;
  try {
    await send();
  } catch (e) {
    error = e as Error;
  } finally {
    clearInterval(heartbeat);
    await renewing;
  }
  if (lost) {
    return null;
  }
  const mine = { entryId, subscriberId, claimedAt: current };
  if (error) {
    await prisma.changelogEmail.deleteMany({ where: mine });
    return error;
  }
  // Sent: never released from here on. If saving this fails, the claim stays unsent and is taken over later,
  // which may email them twice; better than not at all.
  await prisma.changelogEmail.updateMany({ where: mine, data: { sentAt: new Date() } });
  return null;
}

/** Lasting links to the entry's images and its cover's email JPEG; none when the worker can't sign them. */
function entryImages(doc: Doc, coverId: string | null, log: JobLogger) {
  try {
    const mediaUrls = lastingMediaUrls(doc);
    return { mediaUrls, coverUrl: mediaUrls && coverId ? lastingMediaUrl(emailImageKey(coverId)) : null };
  } catch (error) {
    log.warn(`changelog emails go without their images (set APP_URL and BETTER_AUTH_SECRET on the worker): ${(error as Error).message}`);
    return { mediaUrls: null, coverUrl: null };
  }
}

/**
 * A changelog entry was published with Email subscribers: emails it to the project's subscribers who had confirmed
 * by then, each once (an entry for some reader groups, to those in them), with the project's sender, daily cap and pause, within the server's sending limits (send-limits.ts). Not to anyone who turned the project's emails
 * off (the unsubscribe link in its other emails); from a private portal, only to those who may read it (readsPortalSql).
 *
 * One run of its chain (CHANGELOG_RUN): it sends for a few minutes, several at once within the server's sending limits, then
 * queues the next run, which goes on with those not yet sent. `stop`: the worker is shutting down (a deploy), or Hatchet
 * has given up on the run: it hands over now. `at` (the next run's): the entry's due time as the run before left it; one
 * queued for a chain another run has taken over since does nothing.
 */
export async function changelogEmailed({ entryId, at }: JobInput<"changelogEmailed">, log: JobLogger, stop: () => boolean = () => false): Promise<JobResult> {
  const entry = await prisma.changelogEntry.findUnique({
    where: { id: entryId },
    select: {
      number: true,
      slug: true,
      title: true,
      content: true,
      body: true,
      coverId: true,
      cover: { select: { status: true } },
      publishedAt: true,
      subscribersEmailedAt: true,
      subscribersEmailDueAt: true,
      sample: true,
      emailOnly: true,
      projectId: true,
      project: {
        select: { name: true, slug: true, brandColor: true, plan: true, language: true, languages: { select: { code: true, live: true }, orderBy: [{ createdAt: "asc" }, { code: "asc" }] } },
      },
      // All of them, published or not: whether any is still on its way is read from this same read (translationsPendingIn).
      translations: { select: { language: true, automatic: true, error: true, publishedAt: true, title: true, body: true, content: true, sourceHash: true } },
    },
  });
  // Not due (sent, never asked for), or sample content (Home's, for the team to try things with: never emailed).
  if (!entry?.subscribersEmailDueAt || !entry.subscribersEmailedAt || entry.sample) {
    return { skipped: true };
  }
  // Queued by a run whose chain another has taken over since (the safety net's, a publish again): that one goes on.
  if (at !== undefined && entry.subscribersEmailDueAt.toISOString() !== at) {
    return { skipped: true };
  }
  // Every clear is of the due time this run read, so one set since (published again) stays.
  const dueAsRead = { id: entryId, subscribersEmailDueAt: entry.subscribersEmailDueAt };
  // Bulk calls in flight whose run died, or whose answer was lost (changelog-bulk.ts): looked up before anything else.
  await lookUpInFlight(entry.projectId, entryId, late(), log, CHANGELOG_RUN.clock);
  // Taken off the portal meanwhile: still due, so publishing it again sends the rest.
  if (!entry.publishedAt) {
    return { waiting: "the entry isn't published" };
  }
  const { projectId, project, publishedAt } = entry;
  // The project's email is paused: still due, till the resume drops it (apps/web/src/server/email-pause.ts).
  if (await projectEmailWaits(projectId)) {
    return { waiting: "the project's email is paused" };
  }
  // The domain it goes from (its sender's, EP9) is taking a new key (EP3): its subscribers get it from there once that's
  // done, however long the step stands (one the provider's hourly limit or the operator holds), never from another address
  // meanwhile: the default address, or another of the team's domains it didn't pick for it.
  // While a step holds it, due from now: the safety net, which looks back RESUBMIT_FOR_HOURS, keeps bringing it back
  // however long the step stands (its record waiting on the operator, say), and sends it once it's done.
  const keyStep = async () => {
    await prisma.changelogEntry.updateMany({ where: dueAsRead, data: { subscribersEmailDueAt: new Date() } });
    return { waiting: "its email domain is taking a new key" };
  };
  if (await changelogKeyStep(projectId)) {
    return keyStep();
  }
  // Where a provider is set, only from the team's own domain (EP5): still due, so one verified before the resubmits give
  // up (RESUBMIT_FOR_HOURS) sends it then, and publishing again later sends the rest. The sender is worked out once, here,
  // and sent with: a domain that lapses meanwhile can't let it go from the shared address.
  const sender = await projectSender(projectId, "CHANGELOG", undefined, { ownOnly: !!emailProvider().domains, bulk: true });
  if (!sender) {
    const needs = await changelogEmailNeeds(projectId);
    // Nothing missing but a key step standing (one begun since the check above): still the step it waits for.
    return needs ? { waiting: `the project can't email its changelog yet (${needs})` } : keyStep();
  }
  // Its translations kept up to date get a little while (docs/plan.md L16, ANNOUNCEMENT_WAITS_MS from when it became due):
  // the translate job queues this again once none is on its way, and past the wait the safety net (resubmitChangelogEmails)
  // sends it as it is, untranslated where they aren't. Only before its emails begin: a chain under way (`at`) never stops
  // for a translation started since (each handover makes it due from then).
  if (at === undefined && Date.now() - entry.subscribersEmailDueAt.getTime() < ANNOUNCEMENT_WAITS_MS && translationsPendingIn(entry)) {
    return { waiting: "its translations" };
  }
  const emailedAt = entry.subscribersEmailedAt;
  // Claims a crashed try left unsent for people no longer to be emailed (unsubscribed since) are dropped,
  // so they don't keep the entry due. A run still sending keeps its claim (not stale yet).
  // (Those claims, few, are each asked for here: the whole audience is never read at once.)
  const stale = await prisma.changelogEmail.findMany({ where: { entryId, sentAt: null, claimedAt: { lt: late() } }, select: { subscriberId: true } });
  const staleGroups = stale.length > 0 ? await entryGroups(entryId) : null;
  const dropped: string[] = [];
  for (const { subscriberId } of stale) {
    if ((await audience(projectId, emailedAt, { only: subscriberId, groups: staleGroups })).length === 0) {
      dropped.push(subscriberId);
    }
  }
  if (dropped.length > 0) {
    await prisma.changelogEmail.deleteMany({ where: { entryId, sentAt: null, claimedAt: { lt: late() }, subscriberId: { in: dropped } } });
  }

  const origin = await portalAddress(project.slug);
  const brand = await emailBrand(projectId);
  // An email-only entry has no page for readers: no link to one. `base`: the portal's address in the email's language, under
  // its prefix for a translated version (/de, as the web app's languagePrefix), the default language's own otherwise.
  const entryUrl = (base: string) => (entry.emailOnly ? null : `${base}${changelogPath(entry)}`);
  const doc = (entry.content as Doc | null) ?? fromPlainText(entry.body);
  const images = entryImages(doc, entry.cover?.status === "READY" ? entry.coverId : null, log);
  // Each subscriber gets it in their language (docs/plan.md L16) where its version there is current: one the team wrote,
  // or one translated from the entry as it is now (a stale one, its translation still to come or failed, isn't: they get
  // the default language's, as readers of a page not yet translated do).
  const { hash } = translationSource(entry);
  // Only a language the portal serves: live, and within the plan's limit (the portal's own rule, liveLanguages), never one
  // taken offline or past a downgrade's limit.
  const served = new Set<string>(liveLanguages(entry.project.languages, languageLimit(entry.project.plan)));
  const versions = new Map(
    entry.translations
      .filter((t) => t.publishedAt && served.has(t.language) && (!t.automatic || t.sourceHash === hash))
      .map((t) => {
        const version = (t.content as Doc | null) ?? fromPlainText(t.body);
        // Its own images (one the team put in theirs, which the source hasn't), and the entry's cover.
        return [t.language, { title: t.title, doc: version, ...entryImages(version, entry.cover?.status === "READY" ? entry.coverId : null, log) }];
      }),
  );
  let emailed = 0;
  let failed = 0;
  let held = false;
  let stopped = false;
  // A send that threw (the database away, say), not the mail server's refusal: the run's other sends end, then it fails.
  const broken: unknown[] = [];
  // Someone a send took on, then left for the next run (the run was ending when their turn came).
  let cut = false;
  // Those this run has taken on.
  let taken = 0;
  // A window of the server's sending limits longer than a short wait is full: the rest go as room comes.
  let full = false;
  // The sending limits' windows, read again each batch (a provider's own are read again every few minutes).
  let windows = await changelogWindows(CHANGELOG_RUN.clock());
  // Its long windows' counts, taken once a batch and then added to (send-limits.ts LongCounts).
  let counts: LongCounts = new Map();
  const until = Date.now() + CHANGELOG_RUN.ms;
  // The email's own words (docs/plan.md L5): the subscriber's language the portal serves, else its default; its Unsubscribe
  // opens the subscription's page at that language's address.
  const defaultLanguage = entry.project.language;
  const emailTo = async ({ id, email, token, language }: { id: string; email: string; token: string; language: string | null }) => {
    const version = language ? versions.get(language) : undefined;
    const words = language && served.has(language) ? language : defaultLanguage;
    const wordsBase = words === defaultLanguage ? origin : `${origin}/${words.toLowerCase()}`;
    // Not once the run is ending.
    if (held || stopped || full || broken.length > 0 || stop()) {
      cut = true;
      return;
    }
    // Claimed before sending, so a retry or a second run doesn't email them twice, then room taken in the server's sending
    // limits. Room that comes back within the run is waited for with no claim held, and they're claimed again after it:
    // the claim reads their consent and the entry's state, so an unsubscribe, an unpublish or a group change meanwhile
    // counts. Else they're let go, for the next run (a short window) or for when there's room (a longer one, full).
    let claimedAt: Date;
    for (;;) {
      const got = await claim({ id: entryId, projectId, emailedAt }, id);
      if (got === "stop") {
        stopped = true;
        return;
      }
      if (!got) {
        return;
      }
      const room = await takeSendSlot({ entryId, subscriberId: id, claimedAt: got }, windows, CHANGELOG_RUN.clock(), counts);
      if (room === "ok") {
        claimedAt = got;
        break;
      }
      if (room === "lost") {
        return;
      }
      await prisma.changelogEmail.deleteMany({ where: { entryId, subscriberId: id, claimedAt: got } });
      if (room !== "full" && Date.now() + room.wait <= until && !held && !stopped && !full && broken.length === 0 && !stop()) {
        await CHANGELOG_RUN.wait(room.wait);
        // The run may be ending since (stopping, held, or another send broke): not claimed again.
        if (!(held || stopped || full || broken.length > 0 || stop())) {
          continue;
        }
        cut = true;
        return;
      }
      if (room === "full") {
        full = true;
      } else {
        cut = true;
      }
      return;
    }
    // A new project's daily cap, the month's limit (and a pause since the run began): past it, they're let go and wait.
    const now = new Date();
    const claimed = await claimProjectEmail(projectId, now);
    if (!claimed) {
      await prisma.changelogEmail.deleteMany({ where: { entryId, subscriberId: id, claimedAt } });
      held = true;
      return;
    }
    const query = `token=${encodeURIComponent(token)}`;
    const base = version ? `${origin}/${language!.toLowerCase()}` : origin;
    const error = await whileClaimed(entryId, id, claimedAt, log, () =>
      sendEmail({
        to: email,
        ...changelogEmail({
          ...brand,
          // The entry's text in its own language: its version's, else the default language's, marked as such inside an email in
          // the subscriber's.
          ...(version
            ? { entryTitle: version.title, doc: version.doc, coverUrl: version.coverUrl, mediaUrls: version.mediaUrls, lang: language! }
            : { entryTitle: entry.title, doc, ...images, lang: defaultLanguage }),
          entryUrl: entryUrl(base),
          publishedAt,
          unsubscribeUrl: `${wordsBase}/changelog/subscription?${query}`,
          language: words,
        }),
        ...sender,
        // One-click unsubscribe (RFC 8058): mail apps POST to this URL.
        headers: { "List-Unsubscribe": `<${origin}/changelog/subscription/unsubscribe?${query}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      }),
    );
    if (error) {
      failed++;
      await releaseProjectEmail(projectId, claimed);
      log.warn(`couldn't email changelog entry ${entryId} to a subscriber: ${error.message}`);
      return;
    }
    emailed++;
  };

  const senders = Math.min(CHANGELOG_RUN.senders, Math.ceil(ratePerSecond(windows) * 2));
  // Time's up (or the worker is stopping) with people maybe left: the next run's.
  let more = false;
  let after: { at: string; id: string } | undefined;
  // Through the provider's bulk send (EP8, changelog-bulk.ts): a call for each email's subscribers, read a batch at a time.
  if (sender.bulk) {
    const bulkSend = sender.bulk;
    // Each subscriber's unsubscribe link is filled in by the provider, per copy (its Liquid), where this stands.
    const tokenHere = `tuti${randomUUID().replace(/-/g, "")}`;
    const contents = new Map<string, Promise<{ subject: string; html: string; text: string }>>();
    // The email in a subscriber's language (as emailTo has it): one per version and words, composed once.
    const contentFor = (language: string | null) => {
      const version = language ? versions.get(language) : undefined;
      const words = language && served.has(language) ? language : defaultLanguage;
      const key = `${version ? language : ""}|${words}`;
      if (!contents.has(key)) {
        const wordsBase = words === defaultLanguage ? origin : `${origin}/${words.toLowerCase()}`;
        const base = version ? `${origin}/${language!.toLowerCase()}` : origin;
        const { subject, body } = changelogEmail({
          ...brand,
          ...(version
            ? { entryTitle: version.title, doc: version.doc, coverUrl: version.coverUrl, mediaUrls: version.mediaUrls, lang: language! }
            : { entryTitle: entry.title, doc, ...images, lang: defaultLanguage }),
          entryUrl: entryUrl(base),
          publishedAt,
          unsubscribeUrl: `${wordsBase}/changelog/subscription?token=${tokenHere}`,
          language: words,
        });
        const fill = (text: string) => literalLiquid(text).replaceAll(tokenHere, "{{ token }}");
        contents.set(key, renderEmail(body).then(({ html, text }) => ({ subject: literalLiquid(subject), html: fill(html), text: fill(text) })));
      }
      return { key, content: contents.get(key)! };
    };
    let called = false;
    const bulk = bulkRun({
      projectId,
      entryId,
      claim: (subscriberId) => claim({ id: entryId, projectId, emailedAt }, subscriberId),
      still: (subscriberIds) => stillAmong({ id: entryId, projectId, emailedAt }, subscriberIds),
      send: (email) => {
        called = true;
        return bulkSend(email);
      },
      windows: () => windows,
      counts: () => counts,
      clock: CHANGELOG_RUN.clock,
      wait: CHANGELOG_RUN.wait,
      until,
      // Every run makes one call, whatever its time.
      ending: () => stop() || (called && Date.now() >= until),
      log,
    });
    try {
      for (;;) {
        const limit = CHANGELOG_RUN.batch;
        const people = await audience(projectId, emailedAt, { unsentOf: entryId, groups: await entryGroups(entryId), after, limit });
        const groups = new Map<string, typeof people>();
        for (const person of people) {
          const { key } = contentFor(person.language);
          groups.set(key, [...(groups.get(key) ?? []), person]);
        }
        for (const group of groups.values()) {
          if (held || stopped || full || cut || failed > 0) {
            break;
          }
          const content = await contentFor(group[0]!.language).content;
          const out = await bulk.send(group, (rows, reference) => ({
            from: sender.from ?? process.env.EMAIL_FROM ?? "",
            ...(sender.replyTo && { replyTo: sender.replyTo }),
            ...content,
            // One-click unsubscribe (RFC 8058): mail apps POST to each copy's own List-Unsubscribe URL.
            headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
            reference,
            messages: rows.map((row) => {
              const token = encodeURIComponent(row.token);
              return {
                to: row.email,
                variables: { token },
                headers: { "List-Unsubscribe": `<${origin}/changelog/subscription/unsubscribe?token=${token}>` },
                // On its events: a dropped copy finds its row (changelog-bulk.ts dropCopy).
                args: { entry: entryId, subscriber: row.id },
              };
            }),
          }));
          emailed += out.emailed;
          held ||= !!out.held;
          stopped ||= !!out.stopped;
          // A lost answer ends the run too: the call is looked up once its claims are old.
          full ||= !!out.full || !!out.lost;
          cut ||= !!out.cut;
          if (out.failed) {
            failed += out.failed.count;
            log.warn(`couldn't email changelog entry ${entryId} to ${out.failed.count} subscriber(s): ${out.failed.error}`);
          }
        }
        if (held || stopped || full || failed > 0) {
          break;
        }
        if (cut || (people.length === limit && (stop() || Date.now() >= until))) {
          more = true;
          break;
        }
        if (people.length < limit) {
          break;
        }
        after = people.at(-1);
        windows = await changelogWindows(CHANGELOG_RUN.clock());
        counts = new Map();
      }
    } finally {
      bulk.end();
    }
  }
  // Once through the list, a batch at a time: not those it's sent to already (a retry after a failed few, the runs before),
  // so each run only works through the rest. For some reader groups only: just their subscribers (each claim reads them again).
  for (;;) {
    if (sender.bulk) {
      break;
    }
    const limit = CHANGELOG_RUN.batch;
    const people = await audience(projectId, emailedAt, { unsentOf: entryId, groups: await entryGroups(entryId), after, limit });
    const before = { emailed, failed };
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(senders, people.length) }, async () => {
        // Each takes the next person till the batch is through, or nobody else is to be emailed now.
        // The run's time is read as each is taken (a batch at a low rate outlasts it), but for the run's first: every run sends one.
        while (next < people.length && !held && !stopped && !full && broken.length === 0 && !stop() && !(taken > 0 && Date.now() >= until)) {
          taken++;
          try {
            await emailTo(people[next++]!);
          } catch (error) {
            broken.push(error);
          }
        }
      }),
    );
    // Only once every send under way has ended: none goes on after the run has failed.
    if (broken.length > 0) {
      throw broken[0];
    }
    if (held || stopped || full) {
      break;
    }
    // The mail provider is refusing most of them: no more are tried, and the run fails below for its retry (and its wait).
    if (failed - before.failed > emailed - before.emailed) {
      break;
    }
    // Its time up, or asked to stop, partway through the batch; or the batch is through and more may follow.
    if (next < people.length || cut || (people.length === limit && (stop() || Date.now() >= until))) {
      more = true;
      break;
    }
    // The whole list has been read.
    if (people.length < limit) {
      break;
    }
    after = people.at(-1);
    windows = await changelogWindows(CHANGELOG_RUN.clock());
    counts = new Map();
  }
  if (more) {
    // Due from now, so the safety net leaves the chain be while its runs follow one another; this run's `at` names the
    // chain. A few that failed are tried again by the next run (they're still unsent).
    const next = new Date();
    const { count } = await prisma.changelogEntry.updateMany({ where: dueAsRead, data: { subscribersEmailDueAt: next } });
    if (count === 1) {
      try {
        await enqueue("changelogEmailed", { entryId, at: next.toISOString() });
      } catch (error) {
        // The safety net queues it again once it's late.
        log.warn(`couldn't queue the next run of changelog entry ${entryId}'s emails: ${(error as Error).message}`);
      }
    }
    log.info(`changelog entry ${entryId}: emailed ${emailed} subscriber(s) this run${failed > 0 ? `, ${failed} failed` : ""}; the next run goes on`);
    return { emailed, failed, more: true };
  }
  if (failed > 0) {
    // Held for a month (dueAgain), the safety nets would take it every run, for good: due from now instead, so it's retried
    // like any other failure, within their look-back.
    await prisma.changelogEntry.updateMany({ where: { id: entryId, subscribersEmailDueAt: { in: heldDueDates() } }, data: { subscribersEmailDueAt: new Date() } });
    throw new Error(`${failed} changelog email(s) for entry ${entryId} failed; retrying those`);
  }
  if (stopped) {
    // Still due: published again, the rest go.
    log.info(`changelog entry ${entryId}: emailed ${emailed}, then it was unpublished`);
    return { emailed, waiting: "the entry was unpublished" };
  }
  if (held) {
    // Due from now, so the cron keeps bringing it back (it looks back two days) until the rest may go; past the month's limit, from next month.
    await prisma.changelogEntry.updateMany({ where: { id: entryId, subscribersEmailDueAt: { not: null } }, data: { subscribersEmailDueAt: await dueAgain(projectId) } });
    return { emailed, waiting: "the project's daily cap, its monthly limit, or a pause" };
  }
  // Done once everyone it's for (as they are now) has it. Not from the claims: one another run held (and so this run
  // skipped) may be let go since, past the cap; then its subscriber has none, and would be left out for good.
  const left = await audienceSize(projectId, emailedAt, entryId, await entryGroups(entryId));
  if (left > 0 && full) {
    // Due from now: the safety net brings it back in ten minutes, and again, however many days the list takes (its
    // look-back is two), and it goes on as the window makes room.
    await prisma.changelogEntry.updateMany({ where: dueAsRead, data: { subscribersEmailDueAt: new Date() } });
    log.info(`changelog entry ${entryId}: emailed ${emailed} subscriber(s); the server's sending limits are reached, ${left} wait`);
    return { emailed, left, waiting: "the server's sending limits" };
  }
  if (left > 0) {
    log.info(`changelog entry ${entryId}: emailed ${emailed} subscriber(s), ${left} left (another run has them, or let them go)`);
    return { emailed, left };
  }
  // A bulk call's answer not known yet (changelog-bulk.ts): due from now, so the safety net brings it back to look it up.
  const flying = await inFlight(entryId);
  if (flying > 0) {
    await prisma.changelogEntry.updateMany({ where: dueAsRead, data: { subscribersEmailDueAt: new Date() } });
    log.info(`changelog entry ${entryId}: emailed ${emailed} subscriber(s); ${flying} wait for a bulk call to be looked up`);
    return { emailed, inFlight: flying, waiting: "a bulk call's answer" };
  }
  await prisma.changelogEntry.updateMany({ where: dueAsRead, data: { subscribersEmailDueAt: null } });
  log.info(`changelog entry ${entryId}: emailed ${emailed} subscriber(s)`);
  return { emailed };
}

/** The safety net: an entry whose emails are still due after a while gets its job again. Claims keep that from emailing anyone twice. */
export async function resubmitChangelogEmails(_input: JobInput<"resubmitChangelogEmails">, log: JobLogger): Promise<JobResult> {
  // Bulk calls in flight whose claims are old are looked up whatever their entry's due time (a resume clears it, and a
  // paused project's entries wait), so none stays in flight for good, uncounted, its charges held (changelog-bulk.ts).
  // DISTINCT in SQL, on the in-flight index: Prisma's `distinct` may read every row in flight first.
  const flying = await prisma.$queryRaw<{ entryId: string; projectId: string }[]>`
    SELECT DISTINCT e."entryId", c."projectId" FROM "changelog_email" e JOIN "changelog_entry" c ON c."id" = e."entryId"
    WHERE e."reference" IS NOT NULL AND e."acceptedAt" IS NULL AND e."droppedAt" IS NULL AND e."claimedAt" < ${late()}
    LIMIT 100`;
  for (const { entryId, projectId } of flying) {
    try {
      await lookUpInFlight(projectId, entryId, late(), log, CHANGELOG_RUN.clock);
    } catch (error) {
      log.warn(`couldn't look up changelog entry ${entryId}'s bulk calls in flight: ${(error as Error).message}`);
    }
  }
  // Not a paused project's: it'd wait again. The longest due first.
  // A project whose month is full: what's due now waits for next month, where these find it (a job that never ran
  // would otherwise leave it here, past the look-back, for good).
  const full = await monthCappedProjects();
  if (full.length > 0) {
    // Not a paused one's: what the pause holds, its resume lets go (or drops).
    // Nor sample content, which never has effects outside (the team's notice included).
    const moving = { projectId: { in: full }, project: { emailPausedAt: null }, sample: false, publishedAt: { not: null }, subscribersEmailDueAt: { lt: late(), gt: new Date(Date.now() - RESUBMIT_FOR_HOURS * 3_600_000) } };
    const projects = await prisma.changelogEntry.findMany({ where: moving, distinct: ["projectId"], select: { projectId: true } });
    await prisma.changelogEntry.updateMany({ where: moving, data: { subscribersEmailDueAt: nextMonth(new Date()) } });
    // Their teams hear (once a month), as when a claim is refused.
    for (const { projectId } of projects) {
      await tellEmailLimit(projectId, new Date());
    }
  }
  const capped = await cappedProjects();
  // A new project past its daily cap: what's due now (its job never ran) is due when the cap resets, as what a run held
  // is (dueAgain), so it's still within the look-back then.
  const daily = capped.filter((id) => !full.includes(id));
  if (daily.length > 0) {
    await prisma.changelogEntry.updateMany({
      where: { projectId: { in: daily }, project: { emailPausedAt: null }, subscribersEmailDueAt: { lt: late(), gt: new Date(Date.now() - RESUBMIT_FOR_HOURS * 3_600_000) } },
      data: { subscribersEmailDueAt: tomorrow(new Date()) },
    });
  }
  const due = await prisma.changelogEntry.findMany({
    where: {
      // Due a while ago, or held by the monthly limit (dueAgain): once its month has reset, or now where the project has room again (an upgrade).
      OR: [{ subscribersEmailDueAt: { lt: late(), gt: new Date(Date.now() - RESUBMIT_FOR_HOURS * 3_600_000) } }, { subscribersEmailDueAt: { in: heldDueDates() } }],
      // One taken off the portal waits to be published again (which queues it).
      publishedAt: { not: null },
      ...(plansEnabled() && { project: { emailPausedAt: null } }),
      // Not a capped project's (its month full, or a new one's daily cap): it'd wait again. What they hold is due when
      // the cap resets (dueAgain), within the look-back then.
      ...(capped.length > 0 && { projectId: { notIn: capped } }),
    },
    orderBy: { subscribersEmailDueAt: "asc" },
    select: { id: true },
    take: 500,
  });
  let queued = 0;
  for (const entry of due) {
    try {
      await enqueue("changelogEmailed", { entryId: entry.id });
      queued++;
    } catch (error) {
      log.warn(`couldn't queue changelog emails for entry ${entry.id} again: ${(error as Error).message}`);
    }
  }
  if (due.length > 0) {
    log.info(`queued changelog emails again for ${queued} of ${due.length} entries`);
  }
  return { found: due.length, queued };
}

/**
 * The editor's "Send test email": the entry as saved, draft or published, emailed to one team member (`to`, their own
 * address) as subscribers get it in the project's default language, its subject marked as a test. Counted as one of the
 * project's emails (claimProjectEmail): false, nothing sent, while its email is paused or its limits are reached. Its
 * Unsubscribe opens the subscription page without a token.
 */
export async function sendChangelogTestEmail(entryId: string, to: string, log: JobLogger): Promise<boolean> {
  const entry = await prisma.changelogEntry.findUniqueOrThrow({
    where: { id: entryId },
    select: {
      number: true,
      slug: true,
      title: true,
      content: true,
      body: true,
      coverId: true,
      cover: { select: { status: true } },
      publishedAt: true,
      publishDate: true,
      emailOnly: true,
      projectId: true,
      project: { select: { slug: true, language: true } },
    },
  });
  const origin = await portalAddress(entry.project.slug);
  const [sender, brand] = await Promise.all([projectSender(entry.projectId, "CHANGELOG"), emailBrand(entry.projectId)]);
  const doc = (entry.content as Doc | null) ?? fromPlainText(entry.body);
  const email = changelogEmail({
    ...brand,
    entryTitle: entry.title,
    doc,
    ...entryImages(doc, entry.cover?.status === "READY" ? entry.coverId : null, log),
    lang: entry.project.language,
    // A draft has no page yet (its address comes at its first publish): the changelog's.
    entryUrl: entry.emailOnly ? null : entry.publishedAt ? `${origin}${changelogPath(entry)}` : `${origin}/changelog`,
    publishedAt: entry.publishedAt ?? entry.publishDate ?? new Date(),
    unsubscribeUrl: `${origin}/changelog/subscription`,
    language: entry.project.language,
  });
  const claimed = await claimProjectEmail(entry.projectId);
  if (!claimed) {
    return false;
  }
  try {
    await sendEmail({ to, ...email, subject: `[Test] ${email.subject}`, ...sender });
  } catch (error) {
    await releaseProjectEmail(entry.projectId, claimed);
    throw error;
  }
  return true;
}
