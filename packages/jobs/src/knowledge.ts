import { type Doc, fileExtension, fileKey, fromPlainText, toChunks } from "@tuti/content";
import { htmlText, htmlToContent } from "@tuti/content/html";
import { Prisma, prisma } from "@tuti/db";
import { articleChunkText, creditsEnabled, creditsPerWebsitePage, embed, EMBEDDING_MODEL, embeddingsEnabled, type JobInput, log as serverLog, toVectorLiteral } from "@tuti/shared";
import { mediaStorage } from "@tuti/shared/storage";
import { checkWebhookUrl } from "@tuti/shared/webhook-url";
import { marked } from "marked";

import { chargeCredits, creditBalance, emailIfCreditsLow, toCredits } from "./credits";
import { pageId, site, SiteError } from "./import-sources/website";
import { enqueue, type JobLogger, type JobResult } from "./index";

/**
 * Websites and files as AI knowledge (docs/plan.md): a source is read into sections, embedded as articles' are
 * (articles.ts, which records no AI usage for embeddings, so neither does this), and its sections are replaced in one
 * transaction once a read finishes, so readers only ever see a whole read. A website is crawled with the help center
 * importer's reader (import-sources/website.ts: public addresses only, robots.txt, its pace, its sitemap), or through
 * Firecrawl where the server has a key (readWithFirecrawl), and read again weekly; a file once (files don't change). One
 * read of a source at a time: its `readingSince` is the hold.
 */

/** Sources a project may have. */
export const MAX_KNOWLEDGE_SOURCES = 5;
/** Pages a website's read stores at most (its start page and the pages found under it). */
export const MAX_KNOWLEDGE_PAGES = 50;
/** A file's largest size. */
export const MAX_KNOWLEDGE_FILE_BYTES = 10 * 1024 * 1024;
/**
 * The files read, by extension: what uploads take (UPLOAD_FILE_TYPES) and is text.
 * HTML is read too, though uploads don't take it.
 */
export const KNOWLEDGE_FILE_TYPES = ["txt", "md", "csv", "html"];
/** How often a website is read again. */
export const READ_EVERY_MS = 7 * 24 * 60 * 60 * 1000;
/** A read that held its source this long died (its job waits up to an hour for its turn, then has 30 minutes): the next may take it. */
export const READ_STALE_MS = 2 * 60 * 60 * 1000;
/**
 * How long a read asks for pages, the pages it stores at most, and the sources the hourly job starts at most (the rest the
 * next hour). Changeable for tests.
 */
export const knowledgeRead = { budgetMs: 20 * 60_000, maxPages: MAX_KNOWLEDGE_PAGES, duePerRun: 50 };
/**
 * A read through Firecrawl: how long one run waits for its crawl (then the next run, queued, reads on), how often it asks
 * meanwhile, and how long after its hold was taken it stops waiting and crawls the site itself: READ_STALE_MS less the
 * next run's hour in the queue and its 30 minutes (Firecrawl's wait, the crawler's budget, the embedding), so whichever
 * run reads it ends within the hold. Changeable for tests.
 */
export const firecrawlRead = { waitMs: 5 * 60_000, pollMs: 10_000, giveUpMs: READ_STALE_MS - 90 * 60_000 };
/** Texts in one embeddings request, and sections in one INSERT. */
const BATCH = 100;

/** A read that failed for a reason the team is told. */
class ReadError extends Error {}

/** Inline (JOBS_DRIVER=inline), reads run here one after another, without the request that started them waiting. */
let inlineReads: Promise<unknown> = Promise.resolve();

/**
 * Takes the source's hold for a read, unless one holds it: when it was taken, or null. Shown as reading meanwhile. In the
 * caller's transaction, if given (knowledge.readAgain claims under the project's lock, beside counting the read), then
 * queued once it commits (queueKnowledgeRead). A Firecrawl crawl a read that died left going stays on the source: the new
 * read reads on from it and charges it (or, if that read can't, the hourly job settles it), so nothing here charges
 * before the caller's transaction commits, and it works the same where this process has no key (the web app).
 */
export async function claimKnowledgeRead(sourceId: string, db: Pick<Prisma.TransactionClient, "$queryRaw"> = prisma): Promise<Date | null> {
  const claimed = await db.$queryRaw<{ readingSince: Date }[]>`
    UPDATE knowledge_source SET "readingSince" = now() AT TIME ZONE 'UTC', state = 'READING', error = NULL
    WHERE id = ${sourceId}
      AND ("readingSince" IS NULL OR "readingSince" < now() AT TIME ZONE 'UTC' - ${READ_STALE_MS} * interval '1 millisecond')
    RETURNING "readingSince"`;
  return claimed[0]?.readingSince ?? null;
}

/** Lets the hold go with what the read found, if it's still the hold taken at `claimedAt`. */
// A crawl id still on the source isn't cleared: this read never took it (takeCrawl clears what a read charges), so it's
// one a keyless Read again kept for this read, left for the next claim to settle or the next read to read on from.
const releaseRead = (sourceId: string, claimedAt: Date, data: Prisma.KnowledgeSourceUpdateManyMutationInput) =>
  prisma.knowledgeSource.updateMany({ where: { id: sourceId, readingSince: claimedAt }, data: { ...data, readingSince: null } });

/** Resolves once every read started inline here has ended: for tests. */
export async function knowledgeReadsSettled(): Promise<void> {
  for (let tail = inlineReads; ; tail = inlineReads) {
    await tail;
    if (tail === inlineReads) {
      return;
    }
  }
}

/** Starts a read of the source: false when one holds it already. */
export async function startKnowledgeRead(sourceId: string): Promise<boolean> {
  const claimedAt = await claimKnowledgeRead(sourceId);
  if (!claimedAt) {
    return false;
  }
  await queueKnowledgeRead(sourceId, claimedAt);
  return true;
}

/** Queues the read of a source claimed at `claimedAt` (claimKnowledgeRead), with its Firecrawl crawl still going if any; one that can't be is failed, for Read again, and thrown. */
export async function queueKnowledgeRead(sourceId: string, claimedAt: Date, firecrawl?: { id: string; projectId: string }): Promise<void> {
  const firecrawlId = firecrawl?.id;
  const input = { sourceId, claimedAt: claimedAt.toISOString(), firecrawlId, projectId: firecrawl?.projectId };
  if (process.env.JOBS_DRIVER === "inline") {
    inlineReads = inlineReads.then(() => enqueue("readKnowledgeSource", input)).catch((error: unknown) => serverLog.error("A knowledge source's read failed", { error, sourceId }));
    return;
  }
  try {
    await enqueue("readKnowledgeSource", input);
  } catch (error) {
    // A crawl whose next run couldn't be queued would go on with nothing left to read or cancel it: settled here.
    const key = process.env.FIRECRAWL_API_KEY?.trim();
    if (firecrawl && key) {
      await letGoOfCrawl(sourceId, claimedAt, firecrawl.projectId, firecrawl.id, key);
    }
    await releaseRead(sourceId, claimedAt, { state: "FAILED", error: "Tuti couldn't start reading it. Try again." });
    throw error;
  }
}

/**
 * Each hour: a read that died holding its source (dropped from the queue, out of time, its worker stopped) is failed, so
 * the source says so, its Firecrawl crawl settled (settleLeftCrawl); then starts the read of websites last read a week ago (or never), that no read holds, the longest
 * unread first; files aren't read again. One that fails to start stops none of the others.
 */
export async function knowledgeReadsDue(log: JobLogger): Promise<JobResult> {
  const now = Date.now();
  const stale = new Date(now - READ_STALE_MS);
  const key = process.env.FIRECRAWL_API_KEY?.trim();
  // Held by a read that died, or let go with a crawl a keyless Read again kept for a read that then failed.
  const unheld = { OR: [{ readingSince: { lt: stale } }, { readingSince: null }] };
  const left = key ? await prisma.knowledgeSource.findMany({ where: { ...unheld, firecrawlId: { not: null } }, select: { id: true, projectId: true, firecrawlId: true } }) : [];
  for (const { id, projectId, firecrawlId } of left) {
    // Its id cleared first: a crawl is settled once.
    // Still unheld: a read that took the source meanwhile (Read again without the key keeps the id) reads on from it.
    if ((await prisma.knowledgeSource.updateMany({ where: { id, firecrawlId, ...unheld }, data: { firecrawlId: null } })).count) {
      await settleLeftCrawl(projectId, firecrawlId!, key!, id);
    }
  }
  const { count: died } = await prisma.knowledgeSource.updateMany({
    where: { readingSince: { lt: stale } },
    data: { state: "FAILED", error: "Tuti couldn't finish reading it. Try again.", readingSince: null },
  });
  const due = await prisma.knowledgeSource.findMany({
    where: {
      kind: "WEBSITE",
      AND: [
        { OR: [{ readAt: null }, { readAt: { lt: new Date(now - READ_EVERY_MS) } }] },
        { readingSince: null },
      ],
    },
    orderBy: [{ readAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
    select: { id: true },
    take: knowledgeRead.duePerRun,
  });
  let [started, failed] = [0, 0];
  for (const { id } of due) {
    try {
      started += Number(await startKnowledgeRead(id));
    } catch (error) {
      failed++;
      log.warn(`Starting knowledge source ${id}'s read failed: ${String(error)}`);
    }
  }
  return { started, failed, died };
}

type Page = { page: string; title: string; doc: Doc };
type Source = { id: string; projectId: string };

/** HTML as a document (headings start sections); HTML too long to be content, as its text. */
async function htmlDoc(html: string): Promise<Doc> {
  const content = await htmlToContent("article", html);
  return "error" in content ? fromPlainText((await htmlText(html)).text) : content.doc;
}

/** Firecrawl couldn't be used for a read: why, for the log (never its address or key). */
class FirecrawlError extends Error {
  /** Asking again later may work: no answer, a 5xx, a 429. */
  constructor(message: string, readonly transient = false) {
    super(message);
  }
}

type FirecrawlCrawl = {
  status?: string;
  /** Pages crawled so far (what Firecrawl bills). */
  completed?: number;
  next?: string | null;
  data?: { markdown?: string; metadata?: { title?: string | string[]; url?: string; sourceURL?: string; statusCode?: number } }[];
};

/** Firecrawl's API (FIRECRAWL_URL, else its cloud) at `path`, or at a `next` address it gave (only under that same address: it gets the key). */
async function firecrawl(path: string, key: string, body?: object, method = body ? "POST" : "GET"): Promise<FirecrawlCrawl & { id?: string }> {
  const base = (process.env.FIRECRAWL_URL?.trim() || "https://api.firecrawl.dev").replace(/\/+$/, "");
  const url = path.startsWith("/") ? `${base}${path}` : path;
  if (!url.startsWith(`${base}/`)) {
    throw new FirecrawlError("it gave a next page elsewhere");
  }
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new FirecrawlError("no answer", true);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new FirecrawlError(`it answered ${response.status}`, response.status >= 500 || response.status === 429);
  }
  return (await response.json()) as FirecrawlCrawl & { id?: string };
}

/** Cancels a crawl no read waits for any more, so Firecrawl stops crawling (and billing) it; best effort. */
async function cancelCrawl(crawlId: string, key: string): Promise<void> {
  await firecrawl(`/v2/crawl/${encodeURIComponent(crawlId)}`, key, undefined, "DELETE").catch((error: unknown) =>
    serverLog.warn("Cancelling a Firecrawl crawl failed", { reason: error instanceof FirecrawlError ? error.message : String(error) }),
  );
}

/**
 * A crawl a read that died left (its next run dropped from the queue, its worker stopped): the pages Firecrawl billed
 * charged (chargeWebsitePages; a completed crawl's as readWithFirecrawl counts them, one still going what it reports
 * crawled so far), and one still going cancelled. Never throws: asking for its status failing is logged, and it's
 * cancelled.
 */
async function settleLeftCrawl(projectId: string, crawlId: string, key: string, sourceId?: string): Promise<void> {
  let [pages, going] = [0, true];
  try {
    let crawl = await firecrawl(`/v2/crawl/${encodeURIComponent(crawlId)}`, key);
    going = crawl.status === "scraping";
    if (crawl.status !== "completed" || crawl.completed !== undefined) {
      // What Firecrawl crawled (so far, or in all), which it billed, without downloading its pages to count them.
      pages = crawl.completed ?? 0;
    } else {
      // A completed crawl that doesn't say how many: its pages counted.
      for (;;) {
        pages += crawl.data?.length ?? 0;
        if (!crawl.next) {
          break;
        }
        crawl = await firecrawl(crawl.next, key);
      }
    }
  } catch (error) {
    serverLog.warn("Reading a Firecrawl crawl a read left failed", { reason: error instanceof FirecrawlError ? error.message : String(error) });
    if (pages === 0 && sourceId && error instanceof FirecrawlError && error.transient) {
      // Unread while Firecrawl is down (no answer, a 5xx, a 429): its id back on the source, for the hourly job to settle
      // once the source is let go (Firecrawl keeps a crawl's results a day); still asked to stop meanwhile. Anything else
      // (a crawl Firecrawl no longer has, another account's key) can't be read later either: let go.
      await prisma.knowledgeSource.updateMany({ where: { id: sourceId, firecrawlId: null }, data: { firecrawlId: crawlId } });
      await cancelCrawl(crawlId, key);
      return;
    }
  }
  await chargeWebsitePages(projectId, pages);
  if (going) {
    await cancelCrawl(crawlId, key);
  }
}

/**
 * A website through Firecrawl: its crawl of the start page and the pages under it (Firecrawl's default scope: the
 * address's own and deeper paths on its host, robots.txt kept), knowledgeRead.maxPages at most, each page's main content
 * as Markdown, read as files' Markdown is. The crawl runs at Firecrawl: started once a hold (its id kept on the source),
 * asking for `limit` pages at most, then waited for up to firecrawlRead.waitMs a run; its id when it's still going, for
 * the next run, until firecrawlRead.giveUpMs after the hold was taken (while the hold has room for that run): then it's
 * cancelled, as it is when asking for its status fails. Once it's done, the pages Firecrawl returned are charged (chargeWebsitePages), even when reading them fails.
 */
/**
 * Takes a crawl's id off its source, under the read's hold: true when this caller took it (or the source is gone), so
 * whoever charges a crawl charges it once (the hourly sweep, a read's own charge and its let-go never both).
 */
async function takeCrawl(sourceId: string, held: Date, crawlId: string): Promise<boolean> {
  const { count } = await prisma.knowledgeSource.updateMany({ where: { id: sourceId, readingSince: held, firecrawlId: crawlId }, data: { firecrawlId: null } });
  // A source removed while its own run waited: nobody else can reach the crawl (the hourly job and Read again need the
  // row), so this run charges it, and removing a site mid-crawl gets no free pages.
  return count === 1 || (await prisma.knowledgeSource.count({ where: { id: sourceId } })) === 0;
}

/**
 * A crawl this read lets go of: settled (charged, then cancelled) when this read takes it; left alone when a newer read
 * holds the source and reads on from the same crawl (Read again keeps it); else cancelled.
 */
async function letGoOfCrawl(sourceId: string, held: Date, projectId: string, crawlId: string, key: string): Promise<void> {
  if (await takeCrawl(sourceId, held, crawlId)) {
    return settleLeftCrawl(projectId, crawlId, key, sourceId);
  }
  const row = await prisma.knowledgeSource.findUnique({ where: { id: sourceId }, select: { firecrawlId: true } });
  if (row?.firecrawlId !== crawlId) {
    await cancelCrawl(crawlId, key);
  }
}

async function readWithFirecrawl(source: Source, held: Date, address: string, key: string, crawlId: string | null, limit: number): Promise<Page[] | string> {
  const sourceId = source.id;
  if (!crawlId) {
    const started = await firecrawl("/v2/crawl", key, { url: address, limit, scrapeOptions: { formats: ["markdown"], onlyMainContent: true } });
    if (typeof started.id !== "string" || !started.id) {
      throw new FirecrawlError("it started no crawl");
    }
    crawlId = started.id;
    const { count } = await prisma.knowledgeSource.updateMany({ where: { id: sourceId, readingSince: held }, data: { firecrawlId: crawlId } });
    if (count === 0) {
      // Removed, or its hold taken, while the crawl started: nothing would track it, so it's settled now.
      await settleLeftCrawl(source.projectId, crawlId, key);
      throw new FirecrawlError("its source was removed or its hold changed");
    }
  }
  const until = Date.now() + firecrawlRead.waitMs;
  let crawl: FirecrawlCrawl = {};
  try {
    for (;;) {
      crawl = await firecrawl(`/v2/crawl/${encodeURIComponent(crawlId)}`, key);
      if (crawl.status === "completed") {
        break;
      }
      if (crawl.status === "failed" || crawl.status === "cancelled") {
        throw new FirecrawlError(`its crawl ${crawl.status}`);
      }
      if (Date.now() + firecrawlRead.pollMs > until) {
        if (Date.now() - held.getTime() < firecrawlRead.giveUpMs) {
          return crawlId;
        }
        throw new FirecrawlError("its crawl took too long");
      }
      await new Promise((resolve) => setTimeout(resolve, firecrawlRead.pollMs));
    }
  } catch (error) {
    // Firecrawl bills what it crawled before the read let go: charged (once), and the crawl cancelled if it's still going.
    await letGoOfCrawl(sourceId, held, source.projectId, crawlId, key);
    throw error;
  }
  const pages: Page[] = [];
  const seen = new Set<string>();
  // Each page's address checked as the start's was (Firecrawl may follow a redirect anywhere, a self-hosted one inside
  // its own network): one that isn't public is left out. By host, once.
  const hosts = new Map<string, Promise<boolean>>();
  const isPublic = (url: string) => {
    const key = new URL(url).origin;
    if (!hosts.has(key)) {
      hosts.set(key, checkWebhookUrl(url).then(() => true, () => false));
    }
    return hosts.get(key)!;
  };
  let returned = 0;
  // Firecrawl bills the whole completed crawl, however much of it Tuti gets to download.
  const billed = crawl.completed ?? 0;
  try {
    for (;;) {
      returned += crawl.data?.length ?? 0;
    for (const { markdown, metadata = {} } of crawl.data ?? []) {
      const at = metadata.url ?? metadata.sourceURL;
      if (pages.length >= knowledgeRead.maxPages || !markdown?.trim() || !at || !URL.canParse(at) || (metadata.statusCode ?? 200) >= 400) {
        continue;
      }
      const id = pageId(at);
      if (seen.has(id) || !(await isPublic(id))) {
        continue;
      }
      seen.add(id);
      const title = Array.isArray(metadata.title) ? metadata.title[0] : metadata.title;
      pages.push({ page: id, title: title?.trim() ?? "", doc: await htmlDoc(marked.parse(markdown, { async: false })) });
    }
      if (!crawl.next || pages.length >= knowledgeRead.maxPages) {
        return pages;
      }
      crawl = await firecrawl(crawl.next, key);
    }
  } finally {
    // Firecrawl billed every page it returned, whether or not this read gets to use them: charged once, its id taken.
    if (await takeCrawl(sourceId, held, crawlId)) {
      await chargeWebsitePages(source.projectId, Math.max(returned, billed));
    }
  }
}

/**
 * A website's pages: through Firecrawl where the server has a key (FIRECRAWL_API_KEY), its crawl's id while it's still
 * going; else, and when Firecrawl fails (no answer, an error such as out of credits, a failed crawl, no pages), with
 * Tuti's crawler. An address that isn't public goes to the crawler as well, which refuses it as it does without one.
 */
async function readWebsite(source: Source, held: Date, address: string, crawlId: string | null, log: JobLogger): Promise<Page[] | string> {
  const key = process.env.FIRECRAWL_API_KEY?.trim();
  const sourceId = source.id;
  // With credits on, only when the project's balance pays for every page; else Tuti's crawler (free) reads it.
  const limit = crawlId ? knowledgeRead.maxPages : await firecrawlLimit(source);
  // A crawl already going was checked when it started: its next run reads on whatever the check says now (a DNS blip
  // mustn't leave it running, uncharged).
  if (key && limit > 0 && (crawlId !== null || (await checkWebhookUrl(address).then(() => true, () => false)))) {
    try {
      const pages = await readWithFirecrawl(source, held, address, key, crawlId, limit);
      if (typeof pages === "string" || pages.length) {
        return pages;
      }
      throw new FirecrawlError("it found no pages");
    } catch (error) {
      log.warn(`Firecrawl couldn't read knowledge source ${sourceId} (${error instanceof FirecrawlError ? error.message : String(error)}): reading it with Tuti's crawler`);
    }
  }
  return crawlWebsite(address);
}

/**
 * Pages a read through Firecrawl asks for: knowledgeRead.maxPages; with credits on, 0 (Tuti's crawler reads it, free)
 * unless the project's balance, less what its other crawls still going may cost (a whole read each, uncharged till they
 * end), pays for them all, so a low balance never shrinks a site's read to a few pages.
 */
async function firecrawlLimit({ id, projectId }: Source): Promise<number> {
  const perPage = creditsPerWebsitePage();
  if (!creditsEnabled() || perPage <= 0) {
    return knowledgeRead.maxPages;
  }
  // ponytail: a crawl counts once its id is kept; two of a project's reads starting at the same moment (3 at most on the
  // server) may both pass, ending the balance up to a read below 0; reserve credits at the start if that matters.
  const [{ balance }, crawling] = await Promise.all([
    creditBalance(projectId),
    prisma.knowledgeSource.count({ where: { projectId, id: { not: id }, firecrawlId: { not: null }, readingSince: { not: null } } }),
  ]);
  return balance - crawling * knowledgeRead.maxPages * perPage >= knowledgeRead.maxPages * perPage ? knowledgeRead.maxPages : 0;
}

/**
 * With credits on, charges the project credits.perWebsitePage for each page Firecrawl returned (what it bills), under
 * the project's lock (chargeCredits), recorded as AI usage is (`website_pages`, a row a page, for Usage). A failed write
 * is logged, never thrown, as the AI's meter does: Firecrawl has billed already.
 */
async function chargeWebsitePages(projectId: string, pages: number): Promise<void> {
  if (!creditsEnabled() || pages === 0) {
    return;
  }
  const perPage = toCredits(creditsPerWebsitePage());
  try {
    await prisma.$transaction(async (tx) => {
      await chargeCredits(tx, projectId, perPage.times(pages));
      await tx.aiUsage.createMany({
        data: Array.from({ length: pages }, () => ({ projectId, feature: "website_pages", kind: "crawl", model: "firecrawl", inputTokens: 0, outputTokens: 0, credits: perPage })),
      });
    });
  } catch (error) {
    serverLog.error("Charging website pages read failed", { projectId, pages, error });
    return;
  }
  await emailIfCreditsLow(projectId).catch((error: unknown) => serverLog.error("Emailing that credits are low failed", { projectId, error }));
}

/** A website's start page and the pages found under it, with Tuti's crawler, knowledgeRead.maxPages at most; a page that's gone is left out. */
async function crawlWebsite(address: string): Promise<Page[]> {
  const deadline = Date.now() + knowledgeRead.budgetMs;
  // Its start page is read as well as the pages found (which never include it); some found may be gone.
  const reader = site(address, deadline, undefined, knowledgeRead.maxPages);
  const { page: home } = await reader.home();
  // A step's worth of finding pages has all the read's time: not done, it failed for a while partway through the links
  // (a 5xx, a 429, no answer), or ran out of time.
  const found = await reader.find();
  if (!found.done) {
    throw new SiteError(0, "", found.waitMs ? "wait" : "late");
  }
  const ids = [pageId(home.url), ...(await reader.list()).pages.map((p) => p.id)];
  const pages: Page[] = [];
  for (const id of ids) {
    if (pages.length >= knowledgeRead.maxPages) {
      break;
    }
    let article;
    try {
      article = await reader.article(id, null, 0);
    } catch (error) {
      // Refused (robots.txt) or answered with a 4xx: gone, left out. Out of time: what's read is kept (a site whose
      // Crawl-delay doesn't let every page fit in the time is read as far as it does, every time). Anything else (asked to
      // wait, a 5xx, a 429, no answer) fails the read, so the last whole one's sections stay rather than a short one's.
      if (error instanceof SiteError && (error.reason === "refused" || (!error.reason && error.status >= 400 && error.status < 500 && error.status !== 429))) {
        continue;
      }
      if (error instanceof SiteError && error.reason === "late") {
        break;
      }
      throw error;
    }
    if (article) {
      pages.push({ page: id, title: article.title ?? "", doc: await htmlDoc(article.body ?? "") });
    }
  }
  return pages;
}

/** An uploaded file's text. ponytail: read as UTF-8; a file saved in another encoding reads garbled. */
async function readFile(media: { id: string; filename: string | null; status: string } | null): Promise<Page[]> {
  const storage = mediaStorage();
  if (!storage) {
    throw new ReadError("File uploads aren't set up on this server.");
  }
  if (!media?.filename || media.status !== "READY") {
    throw new ReadError("The file is gone. Remove it and add it again.");
  }
  const text = new TextDecoder().decode(await storage.get(fileKey(media.id), MAX_KNOWLEDGE_FILE_BYTES));
  const extension = fileExtension(media.filename);
  const doc = extension === "md" ? await htmlDoc(marked.parse(text, { async: false })) : extension === "html" ? await htmlDoc(text) : fromPlainText(text);
  return [{ page: media.filename, title: media.filename, doc }];
}

/**
 * Why a website's read failed, for the team: the crawler words its errors for the help center import (which goes on from
 * where it stopped), so those are said here as they are for a source (read whole, again next week or on Read again).
 */
function siteFailure(error: SiteError, host: string): string {
  const again = "Tuti tries again next week, or now with Read again.";
  if (error.reason === "late") {
    return `${host} took too long to read. ${again}`;
  }
  if (error.reason === "wait" || (!error.reason && (error.status === 0 || error.status === 429 || error.status >= 500))) {
    return `${host} isn't answering at the moment. ${again}`;
  }
  // Refused: robots.txt closing the address (the crawler names the path), else not a public https:// address (it, or one
  // it redirects to).
  if (error.reason === "refused" && !error.message.includes("robots.txt")) {
    return `Tuti reads public https:// websites only, and ${host} isn't one (or sends Tuti to one that isn't).`;
  }
  // Its start page gone, an address that doesn't exist, another answer: as the crawler says it.
  return error.message;
}

/**
 * The read, for the job holding its source (startKnowledgeRead): its pages in sections, embedded, then put in place of the
 * source's sections in one transaction, still under its hold (a source removed or taken again meanwhile keeps what it
 * has). A failed read keeps the sections of the last one that worked, and says why.
 */
export async function readKnowledgeSource({ sourceId, claimedAt, firecrawlId, projectId }: JobInput<"readKnowledgeSource">, log: JobLogger): Promise<JobResult> {
  const held = new Date(claimedAt);
  const source = await prisma.knowledgeSource.findFirst({
    where: { id: sourceId, readingSince: held },
    select: { projectId: true, kind: true, url: true, firecrawlId: true, media: { select: { id: true, filename: true, status: true } } },
  });
  if (!source) {
    // No read waits for that crawl any more. Removed (its project too, maybe): what Firecrawl crawled is charged to the
    // project (nothing if it's gone), so removing a site mid-crawl gets no free pages. Taken again (the hourly job, Read
    // again): whoever took the hold settled the crawl, so it's only cancelled here, never charged twice.
    // ponytail: a source the hourly job settled and that is removed before this late run is charged again; per-crawl
    // settlement records if that ever shows up.
    const key = process.env.FIRECRAWL_API_KEY?.trim();
    if (firecrawlId && key) {
      const row = await prisma.knowledgeSource.findUnique({ where: { id: sourceId }, select: { firecrawlId: true } });
      if (!row) {
        await (projectId ? settleLeftCrawl(projectId, firecrawlId, key) : cancelCrawl(firecrawlId, key));
      } else if (row.firecrawlId !== firecrawlId) {
        await cancelCrawl(firecrawlId, key);
      }
      // Else a new read took the source and reads on from this crawl (Read again without the key keeps it): left to it.
    }
    return { skipped: true };
  }
  try {
    if (!embeddingsEnabled()) {
      throw new ReadError("This server has no AI set up to read sources.");
    }
    const pages = source.kind === "WEBSITE" ? await readWebsite({ id: sourceId, projectId: source.projectId }, held, source.url!, source.firecrawlId, log) : await readFile(source.media);
    if (typeof pages === "string") {
      // Its Firecrawl crawl is still going: the next run, under the same hold, reads on (or cancels it if the source is gone).
      await queueKnowledgeRead(sourceId, held, { id: pages, projectId: source.projectId });
      return { crawling: true };
    }
    const chunks = pages.flatMap(({ page, title, doc }) => toChunks(doc).flatMap((chunk) => (chunk.text.trim() ? [{ page, title, ...chunk }] : [])));
    if (chunks.length === 0) {
      throw new ReadError("Tuti found no text to read there.");
    }
    const vectors: number[][] = [];
    for (let i = 0; i < chunks.length; i += BATCH) {
      vectors.push(...(await embed(chunks.slice(i, i + BATCH).map((chunk) => articleChunkText(chunk.title, chunk)))));
    }
    const written = await prisma.$transaction(
      async (tx) => {
        // Locked, so a remove or a newer read can't slip in between this check and the write.
        await tx.$queryRaw`SELECT 1 FROM knowledge_source WHERE id = ${sourceId} FOR UPDATE`;
        if (!(await tx.knowledgeSource.count({ where: { id: sourceId, readingSince: held } }))) {
          return false;
        }
        await tx.knowledgeChunk.deleteMany({ where: { sourceId } });
        for (let i = 0; i < chunks.length; i += BATCH) {
          const rows = chunks.slice(i, i + BATCH).map(
            (chunk, j) =>
              Prisma.sql`(gen_random_uuid()::text, ${sourceId}, ${source.projectId}, ${chunk.page}, ${chunk.title}, ${i + j}, ${chunk.heading}, ${chunk.text}, ${EMBEDDING_MODEL}, ${toVectorLiteral(vectors[i + j]!)}::vector)`,
          );
          await tx.$executeRaw`
            INSERT INTO knowledge_chunk (id, "sourceId", "projectId", page, title, position, heading, text, model, embedding)
            VALUES ${Prisma.join(rows)}`;
        }
        await tx.knowledgeSource.update({ where: { id: sourceId }, data: { state: "READY", error: null, readAt: new Date(), pages: pages.length, readingSince: null } });
        return true;
      },
      { timeout: 60_000 },
    );
    return written ? { pages: pages.length, chunks: chunks.length } : { skipped: true };
  } catch (error) {
    // What the site said (refused, not answering, out of time) is the team's to know, in this feature's words; anything else is Tuti's.
    const told = error instanceof ReadError || error instanceof SiteError;
    if (!told) {
      log.warn(`Reading knowledge source ${sourceId} failed: ${String(error)}`);
    }
    const message = error instanceof SiteError ? siteFailure(error, new URL(source.url!).hostname) : told ? error.message : "Tuti couldn't read it. Try again later.";
    await releaseRead(sourceId, held, { state: "FAILED", error: message, readAt: new Date() });
    return { failed: true };
  }
}
