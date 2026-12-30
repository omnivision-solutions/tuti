import { createHash } from "node:crypto";
import { lookup, type LookupAddress } from "node:dns";
import { isIP } from "node:net";

import { type Doc, docLinks, portalDocsLink } from "@tuti/content";
import { type Prisma, prisma } from "@tuti/db";
import { type JobInput, log as serverLog } from "@tuti/shared";
import { redirectKey } from "@tuti/shared/portal-redirects";
import { isPrivate, publicOnlyLookup } from "@tuti/shared/webhook-url";
import { Agent, fetch, type Response } from "undici";

import { portalOrigin } from "./events";
import { enqueue, type JobLogger, type JobResult } from "./index";
import { portalAddress } from "./portal-address";

/**
 * Broken links in the help center (docs/plan.md): every published article's links, checked weekly and on "Check now". A
 * link to the portal's own docs page is looked up as the portal would (an article, a moved article's old slug, a redirect, a
 * collection, a tab, an API reference), whoever's reading; another site's page is asked for (public addresses only, as
 * webhooks', on every redirect too), and counts as broken on a 404, a 410 or no answer, from its second check in a row.
 */

/** How often a project's links are checked. */
export const CHECK_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
/** A run that held the check this long died: the next may start. */
export const CHECK_STALE_MS = 60 * 60 * 1000;
/** An outside page counts as broken from this many failed checks in a row. */
export const BROKEN_AFTER = 2;
/** Hosts a run asks at once, each one request at a time (requests()): 4 runs at most on the server (the worker's LINK_CHECK_RUNS). */
const HOSTS_AT_ONCE = 20;
/** Names all the process's runs look up at once: Node does two at a time, webhooks' too, so more would only queue ahead of those. */
const NAMES_AT_ONCE = 2;
const MAX_REDIRECTS = 3;
const USER_AGENT = "Tuti-Link-Check/1 (+https://tuti.so)";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * Each request's time limit, the pause between two of a host's pages, the outside pages a run asks for at most (different
 * addresses: the same one in several articles is asked once), and how long after it starts a run asks for its last (the
 * job has 10 minutes), and the projects the hourly job starts at most (the rest the next hour). Changeable for tests, as are
 * its clock and how it waits.
 */
export const linkCheck = { timeoutMs: 10_000, paceMs: 1_000, maxUrls: 500, budgetMs: 8 * 60_000, duePerRun: 100, now: () => Date.now(), wait: pause as (ms: number) => Promise<unknown> };

/** Served on the portal: published, not deleted, with a page (not hidden or AI only). */
const served = { publishedAt: { not: null }, deletedAt: null, listing: { in: ["EVERYWHERE", "UNLISTED"] } } satisfies Prisma.ArticleWhereInput;
/** The articles checked: served ones, sample content (Home's "Add sample content") left out. */
export const checkedArticle = { ...served, sample: false } satisfies Prisma.ArticleWhereInput;
/** Rows written or ids named in one statement, well inside Postgres's bind parameters. */
const BATCH = 1_000;
/** The run's writes, in one transaction (Prisma's default is 5 seconds): thousands of rows at most. */
const WRITE_TIMEOUT_MS = 60_000;

const holding = { articles: { some: served } } satisfies Prisma.CollectionWhereInput;
/**
 * A collection the portal has a page for: a served article in it or under it. ponytail: two levels of collections down;
 * deeper ones' articles alone don't count it.
 */
const filled = { OR: [holding, { children: { some: { OR: [holding, { children: { some: holding } }] } } }] } satisfies Prisma.CollectionWhereInput;
/** A tab with such a collection, or a served article as its page. ponytail: a first tab holding only uncollected articles isn't counted. */
const filledTab = { OR: [{ collections: { some: filled } }, { landingArticle: served }] } satisfies Prisma.DocsTabWhereInput;

/** Takes the project's check, unless a run holds it: when it was taken, or null. */
async function claimLinkCheck(projectId: string): Promise<Date | null> {
  const claimed = await prisma.$queryRaw<{ runningSince: Date }[]>`
    INSERT INTO link_check ("projectId", "runningSince") VALUES (${projectId}, now() AT TIME ZONE 'UTC')
    ON CONFLICT ("projectId") DO UPDATE SET "runningSince" = now() AT TIME ZONE 'UTC'
    WHERE link_check."runningSince" IS NULL OR link_check."runningSince" < now() AT TIME ZONE 'UTC' - ${CHECK_STALE_MS} * interval '1 millisecond'
    RETURNING "runningSince"`;
  return claimed[0]?.runningSince ?? null;
}

/** Lets the check go, if it's still the claim taken at `claimedAt` (one an hour old may have been taken again since). */
const releaseLinkCheck = (projectId: string, claimedAt: Date, data: { checkedAt?: Date } = {}) =>
  prisma.linkCheck.updateMany({ where: { projectId, runningSince: claimedAt }, data: { runningSince: null, ...data } });

/**
 * Inline (JOBS_DRIVER=inline), checks run here one after another, without the request or the hourly timer that started
 * them waiting: each lets its claim go itself, failed or not.
 */
let inlineChecks: Promise<unknown> = Promise.resolve();

/** Resolves once every check started inline here has ended: for tests. */
export async function linkChecksSettled(): Promise<void> {
  for (let tail = inlineChecks; ; tail = inlineChecks) {
    await tail;
    if (tail === inlineChecks) {
      return;
    }
  }
}

/** Starts a check of the project's links: false when one is running already. */
export async function startLinkCheck(projectId: string): Promise<boolean> {
  const claimedAt = await claimLinkCheck(projectId);
  if (!claimedAt) {
    return false;
  }
  const input = { projectId, claimedAt: claimedAt.toISOString() };
  if (process.env.JOBS_DRIVER === "inline") {
    inlineChecks = inlineChecks.then(() => enqueue("checkLinks", input)).catch((error: unknown) => serverLog.error("A link check failed", { error, projectId }));
    return true;
  }
  try {
    await enqueue("checkLinks", input);
  } catch (error) {
    await releaseLinkCheck(projectId, claimedAt);
    throw error;
  }
  return true;
}

/**
 * Each hour: starts the check of projects with checked articles whose last one is a week old (or that never had one), and
 * that no run holds, the longest unchecked first; one that fails to start stops none of the others.
 */
export async function linkChecksDue(log: JobLogger): Promise<JobResult> {
  const now = Date.now();
  const due = await prisma.project.findMany({
    where: {
      articles: { some: checkedArticle },
      AND: [
        { OR: [{ linkCheck: null }, { linkCheck: { checkedAt: null } }, { linkCheck: { checkedAt: { lt: new Date(now - CHECK_EVERY_MS) } } }] },
        { OR: [{ linkCheck: null }, { linkCheck: { runningSince: null } }, { linkCheck: { runningSince: { lt: new Date(now - CHECK_STALE_MS) } } }] },
      ],
    },
    orderBy: [{ linkCheck: { checkedAt: { sort: "asc", nulls: "first" } } }, { id: "asc" }],
    select: { id: true },
    take: linkCheck.duePerRun,
  });
  let [started, failed] = [0, 0];
  for (const { id } of due) {
    try {
      started += Number(await startLinkCheck(id));
    } catch (error) {
      failed++;
      log.warn(`Starting project ${id}'s link check failed: ${String(error)}`);
    }
  }
  return { started, failed };
}

/** The check, for the run that took it (startLinkCheck): records what's broken now, and lets the check go. */
export async function checkLinks({ projectId, claimedAt }: JobInput<"checkLinks">): Promise<JobResult> {
  // A run whose claim went stale and was taken again (it waited its turn that long) leaves the check to the newer one.
  if (!(await prisma.linkCheck.count({ where: { projectId, runningSince: new Date(claimedAt) } }))) {
    return { skipped: true };
  }
  let result: JobResult;
  try {
    result = await check(projectId);
  } catch (error) {
    // Not checked: the next hour's job starts it again.
    await releaseLinkCheck(projectId, new Date(claimedAt));
    throw error;
  }
  await releaseLinkCheck(projectId, new Date(claimedAt), { checkedAt: new Date() });
  return result;
}

type Link = { articleId: string; url: string } & ({ kind: "INTERNAL"; slug: string; paths: string[] } | { kind: "EXTERNAL"; page: string });

async function check(projectId: string): Promise<JobResult> {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } });
  const addresses = [...new Set([portalOrigin(project.slug), await portalAddress(project.slug)])];
  // The portal's own pages: under one of its addresses (on a team's site, only under the portal's path there).
  const bases = addresses.map((address) => {
    const at = new URL(address);
    return { origin: at.origin, path: at.pathname.replace(/\/$/, "") };
  });
  const onPortal = (url: URL) => bases.some(({ origin, path }) => url.origin === origin && (!path || url.pathname === path || url.pathname.startsWith(`${path}/`)));
  const articles = await prisma.article.findMany({ where: { projectId, ...checkedArticle }, select: { id: true, content: true } });
  const links: Link[] = [];
  for (const article of articles) {
    for (const url of article.content ? docLinks(article.content as Doc) : []) {
      const parsed = URL.parse(url);
      // Looked up without its query (?utm_source=…) and #heading, which the portal's page ignores; reported as written.
      const docs = parsed && portalDocsLink(`${parsed.origin}${parsed.pathname}`, addresses);
      if (docs) {
        // The addresses whose rules the portal follows for it: its /help one, and first its /docs one for a link written
        // there (/docs goes on to /help after its own rules; a /help link never goes back through /docs).
        const help = redirectKey(`/help/${docs.slug}`);
        const paths = parsed.pathname.endsWith(`/docs/${docs.slug}`) ? [redirectKey(`/docs/${docs.slug}`), help] : [help];
        links.push({ articleId: article.id, url, kind: "INTERNAL", slug: docs.slug, paths });
      } else if (parsed && (parsed.protocol === "https:" || parsed.protocol === "http:") && !onPortal(parsed)) {
        // The page without its #heading: a page's headings aren't checked, and it's asked for once.
        parsed.hash = "";
        links.push({ articleId: article.id, url, kind: "EXTERNAL", page: parsed.href });
      }
      // ponytail: the portal's other pages (its roadmap, a language's docs) and mailto: links aren't checked.
    }
  }

  const internal = links.flatMap((link) => (link.kind === "INTERNAL" ? [link] : []));
  const found = await docsPages(projectId, [...new Set(internal.map((link) => link.slug))], [...new Set(internal.flatMap((link) => link.paths))]);
  // Each run goes on from where the last stopped (its cap or its time), so every page gets its turn.
  const pages = [...new Set(links.flatMap((link) => (link.kind === "EXTERNAL" ? [link.page] : [])))].sort();
  const { offset } = await prisma.linkCheck.findUniqueOrThrow({ where: { projectId }, select: { offset: true } });
  const from = pages.length ? offset % pages.length : 0;
  const turn = [...pages.slice(from), ...pages.slice(0, from)].slice(0, linkCheck.maxUrls);
  const answers = await answersFor(turn, linkCheck.now() + linkCheck.budgetMs);

  // The project's rows, read once: what's broken now is added or counted again in batches, the rest goes, but for pages the
  // run had no time or room to ask for, which stay as the last check left them.
  const now = new Date();
  const rows = new Map(
    (await prisma.brokenLink.findMany({ where: { projectId }, select: { id: true, articleId: true, url: true } })).map((row) => [`${row.articleId} ${row.url}`, row.id]),
  );
  const kept = new Set<string>();
  const added: Prisma.BrokenLinkCreateManyInput[] = [];
  /** Rows broken again, by what came back this time. */
  const again = new Map<string, { kind: Link["kind"]; status: number | null; ids: string[] }>();
  for (const link of links) {
    const key = `${link.articleId} ${link.url}`;
    if (link.kind === "EXTERNAL" && !answers.has(link.page)) {
      kept.add(key);
      continue;
    }
    const status = link.kind === "INTERNAL" ? (found.has(link.slug) || link.paths.some((path) => found.has(path)) ? 200 : 404) : answers.get(link.page);
    if (!(status === null || status === 404 || status === 410)) {
      continue;
    }
    kept.add(key);
    const id = rows.get(key);
    if (id) {
      const group = `${link.kind} ${status}`;
      const ids = again.get(group)?.ids;
      if (ids) {
        ids.push(id);
      } else {
        again.set(group, { kind: link.kind, status, ids: [id] });
      }
    } else {
      const urlHash = createHash("md5").update(link.url).digest("hex");
      added.push({ projectId, articleId: link.articleId, url: link.url, urlHash, kind: link.kind, status, firstSeenAt: now, lastSeenAt: now });
    }
  }
  const gone = [...rows].flatMap(([key, id]) => (kept.has(key) ? [] : [id]));
  // On past the pages answered in order only: one a host's time cut short waits at the front of the next run's turn.
  const answered = turn.findIndex((page) => !answers.has(page));
  // All or nothing, the offset with them: a run that fails partway leaves no failure counted that its retry counts again.
  await prisma.$transaction(
    async (tx) => {
      for (let at = 0; at < Math.max(added.length, gone.length); at += BATCH) {
        await tx.brokenLink.createMany({ data: added.slice(at, at + BATCH) });
        await tx.brokenLink.deleteMany({ where: { id: { in: gone.slice(at, at + BATCH) } } });
      }
      for (const { kind, status, ids } of again.values()) {
        for (let at = 0; at < ids.length; at += BATCH) {
          await tx.brokenLink.updateMany({ where: { id: { in: ids.slice(at, at + BATCH) } }, data: { kind, status, lastSeenAt: now, failures: { increment: 1 } } });
        }
      }
      await tx.linkCheck.update({ where: { projectId }, data: { offset: from + (answered === -1 ? turn.length : answered) } });
    },
    { timeout: WRITE_TIMEOUT_MS },
  );
  return { links: links.length, asked: answers.size, broken: added.length + [...again.values()].reduce((sum, group) => sum + group.ids.length, 0) };
}

/**
 * Which of `slugs` are a docs page on the portal (/help/<slug>) for someone: a served article's slug, current, old or in
 * another language; a collection's or a tab's with something to read, or a published API reference's showing operations;
 * a redirect to one of those; and which of `paths` (links' own addresses) one of the portal's redirects (Settings →
 * Redirects, or an import's) sends on, wherever it goes.
 */
async function docsPages(projectId: string, slugs: string[], paths: string[]): Promise<Set<string>> {
  if (slugs.length === 0) {
    return new Set();
  }
  const where = { projectId, slug: { in: slugs } };
  // A rule from a link's own address (`paths`, as the proxy looks one up): found under that address.
  const rules = { projectId, from: { in: paths } };
  const redirected = (rows: { from: string }[]) => rows.map((row) => ({ slug: row.from }));
  const lists = await Promise.all([
    prisma.portalRedirect.findMany({ where: rules, select: { from: true } }).then(redirected),
    prisma.importedRedirect.findMany({ where: rules, select: { from: true } }).then(redirected),
    prisma.article.findMany({ where: { ...where, ...served }, select: { slug: true } }),
    prisma.docsRedirect.findMany({ where: { ...where, OR: [{ article: served }, { collection: filled }, { tab: filledTab }] }, select: { slug: true } }),
    prisma.articleTranslation.findMany({ where: { ...where, article: served }, select: { slug: true } }),
    prisma.articleOldSlug.findMany({ where: { ...where, article: served }, select: { slug: true } }),
    prisma.collection.findMany({ where: { ...where, ...filled }, select: { slug: true } }),
    prisma.docsTab.findMany({ where: { ...where, ...filledTab }, select: { slug: true } }),
    prisma.apiReference.findMany({ where: { ...where, publishedAt: { not: null }, shownCount: { gt: 0 } }, select: { slug: true } }),
  ]);
  return new Set(lists.flat().flatMap((row) => (row.slug ? [row.slug] : [])));
}

/** The run's time to ask is up: the page it's thrown for waits for the next run. */
class TimeUp extends Error {}

/**
 * What each page answered (its status after redirects; null: no answer; undefined: not asked, as it's at a private
 * address); none for a page not asked for by `deadline`. Some hosts at once, each host's pages one after another,
 * `linkCheck.paceMs` apart.
 */
async function answersFor(pages: string[], deadline: number): Promise<Map<string, number | null | undefined>> {
  const byHost = new Map<string, string[]>();
  for (const page of pages) {
    const host = new URL(page).host;
    byHost.set(host, [...(byHost.get(host) ?? []), page]);
  }
  const hosts = [...byHost.values()];
  const answers = new Map<string, number | null | undefined>();
  const { send, close } = requests(deadline);
  await Promise.all(
    Array.from({ length: HOSTS_AT_ONCE }, async () => {
      for (let host = hosts.shift(); host; host = hosts.shift()) {
        for (const [i, page] of host.entries()) {
          if (i > 0) {
            await linkCheck.wait(linkCheck.paceMs);
          }
          if (linkCheck.now() >= deadline) {
            return;
          }
          try {
            answers.set(page, await answer(page, send));
          } catch (error) {
            if (error instanceof TimeUp) {
              return;
            }
            throw error;
          }
        }
      }
    }),
  );
  void close();
  return answers;
}

let looking = 0;
const waiting: (() => void)[] = [];
/** A name's addresses, public ones only (publicOnlyLookup), NAMES_AT_ONCE at a time; not looked up for a run that's `over` by its turn. */
async function lookUp(name: string, over: AbortSignal): Promise<LookupAddress[]> {
  while (looking === NAMES_AT_ONCE) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  looking++;
  try {
    if (over.aborted) {
      throw new TimeUp();
    }
    return await new Promise((resolve, reject) => {
      const ask = process.env.WEBHOOK_ALLOW_PRIVATE_URLS === "true" ? lookup : publicOnlyLookup;
      ask(name, { all: true }, (error, addresses) => (error ? reject(error) : resolve(addresses as LookupAddress[])));
    });
  } finally {
    looking--;
    waiting.shift()?.();
  }
}

type Send = (at: URL, method: "HEAD" | "GET") => Promise<Response>;

/**
 * How a run sends its requests: one at a time to a host, another host's page redirected there included, and each name
 * looked up (NAMES_AT_ONCE) before its request's time limit starts: else, among many hosts, a few slow names would use up
 * the others' time, and have them counted as broken. Neither wait goes on past `deadline` (TimeUp).
 */
function requests(deadline: number): { send: Send; close: () => Promise<void> } {
  const over = AbortSignal.timeout(Math.max(0, deadline - linkCheck.now()));
  const timeUp = new Promise<never>((_, reject) => over.addEventListener("abort", () => reject(new TimeUp())));
  timeUp.catch(() => {});
  const names = new Map<string, Promise<LookupAddress[]>>();
  // The addresses connected to are the ones checked here (publicOnlyLookup).
  const lookedUp = (name: string) => {
    const known = names.get(name);
    if (known) {
      return known;
    }
    const found = lookUp(name, over);
    names.set(name, found);
    // A failed lookup is the one page's: the host's next page looks again.
    found.catch(() => names.delete(name));
    return found;
  };
  const dispatcher = new Agent({
    connect: {
      lookup: (name, options, callback) => {
        lookedUp(name).then(
          (addresses) => (options.all ? callback(null, addresses) : callback(null, addresses[0]!.address, addresses[0]!.family)),
          (error: Error) => callback(error, "", 0),
        );
      },
    },
  });
  const busy = new Map<string, Promise<unknown>>();
  const send: Send = async (at, method) => {
    const name = at.hostname.replace(/^\[|\]$/g, "");
    if (!isIP(name)) {
      await Promise.race([lookedUp(name), timeUp]);
    }
    while (busy.has(at.host)) {
      await Promise.race([busy.get(at.host), timeUp]);
    }
    const sent = fetch(at, { method, redirect: "manual", signal: AbortSignal.timeout(linkCheck.timeoutMs), headers: { "user-agent": USER_AGENT }, dispatcher });
    const done = sent.then((response) => response.body?.cancel()).catch(() => {});
    busy.set(at.host, done);
    await done;
    busy.delete(at.host);
    return sent;
  };
  return { send, close: () => dispatcher.close() };
}

/** A page's answer to HEAD, or to GET where HEAD got an error (some sites refuse HEAD). */
async function answer(page: string, send: Send): Promise<number | null | undefined> {
  const head = await ask(page, "HEAD", send);
  return typeof head === "number" && head >= 400 ? ask(page, "GET", send) : head;
}

/** One request, following up to MAX_REDIRECTS redirects, each to a public address only (none followed into a private one: undefined). */
async function ask(page: string, method: "HEAD" | "GET", send: Send): Promise<number | null | undefined> {
  const open = process.env.WEBHOOK_ALLOW_PRIVATE_URLS === "true";
  let at = new URL(page);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // A name is checked on the address connected to (publicOnlyLookup); an IP address looks nothing up, so here.
    const host = at.hostname.replace(/^\[|\]$/g, "");
    if ((at.protocol !== "https:" && at.protocol !== "http:") || at.username || at.password || (!open && isIP(host) && isPrivate(host))) {
      return undefined;
    }
    let response;
    try {
      response = await send(at, method);
    } catch (error) {
      if (error instanceof TimeUp) {
        throw error;
      }
      return (error as { code?: string }).code === "EPRIVATE" ? undefined : null;
    }
    const location = response.headers.get("location");
    const next = response.status >= 300 && response.status < 400 && location ? URL.parse(location, at) : null;
    if (!next) {
      return response.status;
    }
    at = next;
  }
  // Redirected on and on: not a dead end Tuti can tell.
  return undefined;
}
