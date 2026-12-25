import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { finished } from "node:stream/promises";

import { type Doc, fromPlainText, toMarkdown } from "@tuti/content";
import { prisma } from "@tuti/db";
import { emailConfigured, exportEmail, sendEmail } from "@tuti/email";
import type { JobInput } from "@tuti/shared";
import { titleSlug } from "@tuti/shared/post-urls";
import { mediaStorage } from "@tuti/shared/storage";
import { strToU8, Zip, ZipDeflate } from "fflate";

import { historySince, visibleConversations } from "./history";
import { enqueue, type JobLogger, type JobResult } from "./index";
import { lastingMediaUrls } from "./lasting-media";

/** How long an export's link works, and its file is kept. */
export const EXPORT_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

/** Where an export's zip is stored: under the project's `attachments/<id>/`, which deleting the project sweeps (sweepDeletedProjects). */
/** A try's file (`name`: the export's id and the try's). */
export const exportKey = (projectId: string, name: string) => `attachments/${projectId}/exports/${name}.zip`;

/** The export's page in the app: opened signed in as an owner or admin, it downloads (apps/web, app/[project]/exports/[id]). */
export const exportPath = (slug: string, exportId: string) => `/app/${slug}/exports/${exportId}`;

/**
 * Builds a project's export (exports.start): a zip of its articles and changelog entries as Markdown, and the rest as CSV
 * and JSON, never a secret, token, password hash, session or sealed credential (each file picks its columns). Stored,
 * then emailed to who asked as a link to the app that works for EXPORT_DAYS. The project deleted meanwhile cancels it
 * (its export's row goes with it): nothing is stored, or what was is deleted. A failure is kept on the export.
 * A try Hatchet timed out isn't told (no ctx.cancelled), so it may finish beside its retry: each try stores its own file,
 * the first marked ready wins, and the other deletes its own.
 */
export async function buildExport({ exportId }: JobInput<"buildExport">, log: JobLogger): Promise<JobResult> {
  const running = () => prisma.projectExport.findFirst({ where: { id: exportId, state: "RUNNING" }, select: { projectId: true } });
  const found = await running();
  const storage = mediaStorage();
  if (!found) {
    return { skipped: "not running" };
  }
  const { projectId } = found;
  const key = exportKey(projectId, `${exportId}-${randomUUID()}`);
  let dir: string | undefined;
  let stored = false;
  try {
    dir = await mkdtemp(join(tmpdir(), "tuti-export-"));
    if (!storage) {
      throw new Error("Exports need file storage (MEDIA_S3_*)");
    }
    const path = join(dir, "export.zip");
    const size = await writeZip(projectId, path);
    // Deleted while it was built: nothing stored.
    if (!(await running())) {
      return { cancelled: true };
    }
    await storage.putFile(key, path, "application/zip");
    stored = true;
    const now = new Date();
    const { count } = await prisma.projectExport.updateMany({
      where: { id: exportId, state: "RUNNING" },
      data: { state: "READY", key, size, readyAt: now, expiresAt: new Date(now.getTime() + EXPORT_DAYS * DAY) },
    });
    if (count === 0) {
      // Deleted, failed as stuck, or ready by another try while it was stored: this try's file goes.
      await storage.delete(key);
      return { cancelled: true };
    }
    // Its own job, so a mail server failing for now is tried again (the export is ready either way); the queue refusing
    // it, sent from here, once. Inline, the job ran here already: its failure is the email's own, not sent again.
    await enqueue("exportEmailed", { exportId })
      .catch((error: unknown) => (process.env.JOBS_DRIVER === "inline" ? Promise.reject(error) : exportEmailed({ exportId })))
      .catch((error: unknown) => log.warn(`export ${exportId}'s email failed: ${(error as Error).message}`));
    log.info(`export ${exportId} ready (${size} bytes)`);
    return { size };
  } catch (error) {
    log.warn(`export ${exportId} failed: ${(error as Error).message}`);
    // Stored but not the export's file: no expiry would find it, so it goes now. Unknown (the lookup failing too), it's
    // kept: it may be the ready export's, and deleting the project clears its files.
    const current = stored ? await prisma.projectExport.findUnique({ where: { id: exportId }, select: { key: true } }).catch(() => undefined) : undefined;
    if (current !== undefined && current?.key !== key) {
      await storage!.delete(key).catch((cause: unknown) => log.warn(`export ${exportId}'s file wasn't deleted: ${(cause as Error).message}`));
    }
    const message = error instanceof TooBig ? "This project is too big to export as one file: over 65,534 files or 4 GB." : "The export couldn't be built. Try again.";
    await prisma.projectExport.updateMany({ where: { id: exportId, state: "RUNNING" }, data: { state: "FAILED", error: message } });
    return { failed: true };
  } finally {
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/**
 * With jobs inline (no Hatchet), a build is the server's own work, gone when it stops: on start, an export still running
 * failed with it (a new one can start at once, not hours on).
 */
export async function failLostExports(): Promise<number> {
  const { count } = await prisma.projectExport.updateMany({ where: { state: "RUNNING" }, data: { state: "FAILED", error: "The export stopped. Try again." } });
  return count;
}

/** Emails a ready export's link to whoever asked for it (a failure throws, for the job's retries). */
export async function exportEmailed({ exportId }: JobInput<"exportEmailed">): Promise<JobResult> {
  const found = await prisma.projectExport.findUnique({
    where: { id: exportId },
    select: { requestedById: true, requestedBy: { select: { email: true } }, project: { select: { id: true, name: true, slug: true } } },
  });
  // Gone with its project, or who asked left Tuti.
  if (!found?.requestedBy || !emailConfigured()) {
    return { skipped: true };
  }
  // Only to an owner or admin still: one removed or made a member since asking couldn't download it.
  const member = await prisma.teamMember.findUnique({ where: { projectId_userId: { projectId: found.project.id, userId: found.requestedById! } }, select: { role: true } });
  if (member?.role !== "OWNER" && member?.role !== "ADMIN") {
    return { skipped: true };
  }
  const { requestedBy, project } = found;
  const origin = process.env.APP_URL ? new URL(process.env.APP_URL).origin : "";
  await sendEmail({ to: requestedBy.email, ...exportEmail({ projectName: project.name, url: `${origin}${exportPath(project.slug, exportId)}` }) });
  return { emailed: true };
}

/**
 * Exports past their EXPORT_DAYS: their files deleted (the row stays, as expired). And those that never got ready (failed,
 * or stuck running, which reads as failed) asked for EXPORT_DAYS ago, long past any try still writing: a try cut short
 * between storing and marking it ready left its own file, which nothing else finds. Its files deleted, the export goes
 * too (it offers nothing to download), so each is looked at until it's gone; a delete failing keeps it for the next run.
 */
export async function expireExports(_input: JobInput<"expireExports">, log: JobLogger): Promise<JobResult> {
  const storage = mediaStorage();
  if (!storage) {
    return { skipped: true };
  }
  const now = Date.now();
  const tries = (row: { id: string; projectId: string }) => storage.list(`attachments/${row.projectId}/exports/${row.id}-`);
  const expired = await prisma.projectExport.findMany({ where: { state: "READY", expiresAt: { lt: new Date(now) }, key: { not: null } }, select: { id: true, projectId: true, key: true } });
  for (const row of expired) {
    // Its file, and any a try cut short between storing and marking it ready left (each try's own key).
    await storage.deleteMany([...new Set([row.key!, ...(await tries(row))])]);
  }
  await prisma.projectExport.updateMany({ where: { id: { in: expired.map((row) => row.id) } }, data: { key: null } });
  const unready = await prisma.projectExport.findMany({ where: { state: { in: ["FAILED", "RUNNING"] }, createdAt: { lt: new Date(now - EXPORT_DAYS * DAY) } }, select: { id: true, projectId: true } });
  for (const row of unready) {
    await storage.deleteMany(await tries(row));
    await prisma.projectExport.deleteMany({ where: { id: row.id, state: { in: ["FAILED", "RUNNING"] } } });
  }
  log.info(`deleted ${expired.length} expired export(s)`);
  return { deleted: expired.length };
}

const BATCH = 200;

/** Every row `read` returns, a batch at a time, in id order. */
async function* batches<T extends { id: string }>(read: (after: string, take: number) => Promise<T[]>) {
  for (let after = ""; ; ) {
    const rows = await read(after, BATCH);
    yield* rows;
    if (rows.length < BATCH) {
      return;
    }
    after = rows.at(-1)!.id;
  }
}

/**
 * What a zip holds without ZIP64, which fflate doesn't write: past these it writes a broken one (counts, sizes and offsets
 * cut short) that no one can open, so the build stops there instead. The limits themselves say "see ZIP64": under them.
 */
const ZIP_FILES = 0xffff;
const ZIP_BYTES = 0xffff_ffff;

/** The project is past what one zip holds (ZIP_FILES, ZIP_BYTES). */
class TooBig extends Error {
  constructor() {
    super("too big for one zip");
  }
}

/** Writes the project's zip to `path`, a file at a time (never whole in memory); its size. */
async function writeZip(projectId: string, path: string): Promise<number> {
  const out = createWriteStream(path);
  let size = 0;
  // The disk's error (full, say) or the zip's: kept, and thrown at the next write.
  let failed: Error | null = null;
  out.on("error", (error) => {
    failed ??= error;
  });
  const zip = new Zip((error, chunk, final) => {
    if (error) {
      failed ??= error;
      return;
    }
    size += chunk.length;
    if (size >= ZIP_BYTES) {
      failed ??= new TooBig();
    }
    out.write(chunk);
    if (final) {
      out.end();
    }
  });
  const check = () => {
    if (failed) {
      throw failed;
    }
  };
  const drained = async () => {
    if (out.writableNeedDrain) {
      await once(out, "drain");
    }
  };
  let files = 0;
  const file = (name: string) => {
    check();
    if (++files >= ZIP_FILES) {
      throw new TooBig();
    }
    const entry = new ZipDeflate(name, { level: 6 });
    zip.add(entry);
    let bytes = 0;
    // The disk behind: wait for it, rather than keep the zip in memory.
    const push = async (text: string, last = false) => {
      check();
      const data = strToU8(text);
      bytes += data.length;
      if (bytes >= ZIP_BYTES) {
        throw new TooBig();
      }
      entry.push(data, last);
      await drained();
    };
    return { push: (text: string) => push(text), end: (text = "") => push(text, true) };
  };
  const whole = (name: string, text: string) => file(name).end(text);
  /** A CSV file: a header row, then one row per item. */
  const csv = async <T,>(name: string, header: string[], rows: AsyncIterable<T> | T[], cells: (row: T) => unknown[]) => {
    const f = file(name);
    await f.push(csvRow(header));
    for await (const row of rows) {
      await f.push(csvRow(cells(row)));
    }
    await f.end();
  };

  try {
    await writeFiles(projectId, { whole, file, csv });
    zip.end();
    check();
    await finished(out);
  } catch (error) {
    out.destroy();
    throw error;
  }
  return size;
}

type Writer = {
  whole: (name: string, text: string) => Promise<void>;
  file: (name: string) => { push: (text: string) => Promise<void>; end: (text?: string) => Promise<void> };
  csv: <T>(name: string, header: string[], rows: AsyncIterable<T> | T[], cells: (row: T) => unknown[]) => Promise<void>;
};

/** A person as the export names them: their name, and their email (a single sign-on user's from their app; none for a made-up one). */
const personSelect = { name: true, email: true, ssoIdentity: { select: { externalId: true, email: true } } } as const;
type Person = { name: string; email: string; ssoIdentity: { externalId: string; email: string | null } | null } | null;
const named = (person: Person) => person?.name ?? "";
const emailOf = (person: Person) => person?.ssoIdentity?.email ?? (person && !person.email.endsWith(".invalid") ? person.email : "");

const asDoc = (row: { content: unknown; body: string }): Doc => (row.content as Doc | null) ?? fromPlainText(row.body);
/** Its text as Markdown, its images as lasting links to where they're hosted. */
const markdown = (row: { content: unknown; body: string }) => {
  const doc = asDoc(row);
  return toMarkdown(doc, { mediaUrls: lastingMediaUrls(doc) }).trim();
};
const day = (date: Date | null) => date?.toISOString() ?? "";

/**
 * Settings: the project's own columns, but these, and any whose name says it holds a secret, a token, a hash or a key
 * (a column added later with one of those names stays out too).
 */
const NOT_SETTINGS = new Set(["id", "sesTenant", "licenseRequestId", "stripeCustomerId", "stripeSubscriptionId", "aiCreditDebt"]);
const SECRET_NAME = /secret|token|hash|key|password|sealed|credential/i;

async function writeFiles(projectId: string, { whole, file, csv }: Writer) {
  const where = { projectId };
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
  await whole("README.md", readme(project.name));

  // Settings that aren't secret (see NOT_SETTINGS), with the project's languages, reader groups and webhooks' addresses.
  const [languages, groups, webhooks] = await Promise.all([
    prisma.projectLanguage.findMany({ where, select: { code: true, automatic: true, instructions: true, live: true }, orderBy: { code: "asc" } }),
    prisma.readerGroup.findMany({ where, select: { key: true, name: true, description: true, match: true, conditions: true }, orderBy: { key: "asc" } }),
    prisma.webhook.findMany({ where, select: { url: true, events: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
  ]);
  const settings = Object.fromEntries(Object.entries(project).filter(([name]) => !NOT_SETTINGS.has(name) && !SECRET_NAME.test(name)));
  await whole("settings.json", `${JSON.stringify({ project: settings, languages, readerGroups: groups, webhooks }, null, 2)}\n`);

  // Help center: tabs and collections as CSV, articles as Markdown in a folder per collection (in its tab's).
  const [tabs, collections] = await Promise.all([
    prisma.docsTab.findMany({ where, select: { id: true, slug: true, name: true, order: true }, orderBy: { order: "asc" } }),
    prisma.collection.findMany({ where, select: { id: true, slug: true, name: true, description: true, icon: true, order: true, parentId: true, tabId: true }, orderBy: { order: "asc" } }),
  ]);
  const byId = new Map(collections.map((collection) => [collection.id, collection]));
  const tabOf = new Map(tabs.map((tab) => [tab.id, tab]));
  /** A collection's folders, its tab's first, then each collection it's in, down to it. */
  const folders = (id: string | null): string[] => {
    const collection = id ? byId.get(id) : undefined;
    if (!collection) {
      return [];
    }
    const tab = collection.tabId ? tabOf.get(collection.tabId) : undefined;
    return [...(collection.parentId ? folders(collection.parentId) : tab ? [tab.slug] : []), collection.slug];
  };
  await csv("help-center/tabs.csv", ["slug", "name", "order"], tabs, (tab) => [tab.slug, tab.name, tab.order]);
  await csv("help-center/collections.csv", ["folder", "slug", "name", "description", "icon", "order"], collections, (c) => [folders(c.id).join("/"), c.slug, c.name, c.description, c.icon ?? "", c.order]);
  for await (const article of batches((after, take) =>
    prisma.article.findMany({
      where: { projectId, deletedAt: null, id: { gt: after } },
      orderBy: { id: "asc" },
      take,
      select: { id: true, slug: true, title: true, body: true, content: true, publishedAt: true, listing: true, updatedAt: true, order: true, description: true, keywords: true, noindex: true, collection: { select: { name: true } }, collectionId: true },
    }),
  )) {
    await whole(
      ["help-center", ...folders(article.collectionId), `${article.slug}.md`].join("/"),
      frontMatter({
        title: article.title,
        status: article.publishedAt ? "published" : "draft",
        listing: article.listing.toLowerCase(),
        publishedAt: article.publishedAt,
        updatedAt: article.updatedAt,
        collection: article.collection?.name ?? null,
        order: article.order,
        description: article.description,
        keywords: article.keywords,
        noindex: article.noindex,
      }) + `${markdown(article)}\n`,
    );
  }

  // Changelog entries as Markdown; its subscribers as CSV (their addresses, never their links' tokens).
  for await (const entry of batches((after, take) =>
    prisma.changelogEntry.findMany({
      where: { projectId, id: { gt: after } },
      orderBy: { id: "asc" },
      take,
      select: { id: true, number: true, title: true, body: true, content: true, tags: true, publishedAt: true, posts: { select: { post: { select: { number: true } } } } },
    }),
  )) {
    await whole(
      `changelog/${entry.number}-${titleSlug(entry.title, "entry")}.md`,
      frontMatter({
        title: entry.title,
        status: entry.publishedAt ? "published" : "draft",
        publishedAt: entry.publishedAt,
        tags: entry.tags.map((tag) => tag.toLowerCase()),
        completes: entry.posts.map(({ post }) => post.number).sort((a, b) => a - b),
      }) + `${markdown(entry)}\n`,
    );
  }
  await csv(
    "changelog/subscribers.csv",
    ["email", "confirmedAt", "unsubscribedAt", "language", "createdAt"],
    batches((after, take) => prisma.changelogSubscriber.findMany({ where: { projectId, id: { gt: after } }, orderBy: { id: "asc" }, take, select: { id: true, email: true, confirmedAt: true, unsubscribedAt: true, language: true, createdAt: true } })),
    (s) => [s.email, day(s.confirmedAt), day(s.unsubscribedAt), s.language ?? "", day(s.createdAt)],
  );

  // Feedback: boards, tags, posts, their comments and votes.
  const boards = await prisma.board.findMany({ where, select: { id: true, slug: true, name: true, description: true, postVisibility: true, off: true }, orderBy: { createdAt: "asc" } });
  const boardSlug = new Map(boards.map((board) => [board.id, board.slug]));
  await csv("feedback/boards.csv", ["slug", "name", "description", "postVisibility", "off"], boards, (b) => [b.slug, b.name, b.description ?? "", b.postVisibility.toLowerCase(), b.off]);
  await csv("feedback/tags.csv", ["name"], await prisma.postTag.findMany({ where, select: { name: true }, orderBy: { name: "asc" } }), (t) => [t.name]);
  await csv(
    "feedback/posts.csv",
    ["number", "title", "board", "status", "visibility", "tags", "votes", "comments", "author", "authorEmail", "owner", "eta", "duplicateOf", "createdAt", "body"],
    batches((after, take) =>
      prisma.post.findMany({
        where: { projectId, id: { gt: after } },
        orderBy: { id: "asc" },
        take,
        select: {
          id: true,
          number: true,
          title: true,
          body: true,
          content: true,
          boardId: true,
          status: true,
          visibility: true,
          voteCount: true,
          commentCount: true,
          eta: true,
          createdAt: true,
          taggings: { select: { tag: { select: { name: true } } } },
          author: { select: personSelect },
          owner: { select: { name: true } },
          duplicateOf: { select: { number: true } },
        },
      }),
    ),
    (p) => [
      p.number,
      p.title,
      boardSlug.get(p.boardId) ?? "",
      p.status.toLowerCase(),
      p.visibility.toLowerCase(),
      p.taggings.map(({ tag }) => tag.name).join(", "),
      p.voteCount,
      p.commentCount,
      named(p.author),
      emailOf(p.author),
      p.owner?.name ?? "",
      day(p.eta),
      p.duplicateOf?.number ?? "",
      day(p.createdAt),
      markdown(p),
    ],
  );
  await csv(
    "feedback/comments.csv",
    ["post", "id", "replyTo", "author", "authorEmail", "createdAt", "body"],
    batches((after, take) =>
      prisma.comment.findMany({
        where: { projectId, id: { gt: after } },
        orderBy: { id: "asc" },
        take,
        select: { id: true, parentId: true, body: true, content: true, createdAt: true, post: { select: { number: true } }, author: { select: personSelect } },
      }),
    ),
    (c) => [c.post.number, c.id, c.parentId ?? "", named(c.author), emailOf(c.author), day(c.createdAt), markdown(c)],
  );
  await csv("feedback/votes.csv", ["post", "name", "email", "createdAt"], votes(projectId), (v) => [v.post.number, named(v.user), emailOf(v.user), day(v.createdAt)]);

  // Users and companies (from the project's app).
  await csv(
    "users.csv",
    ["id", "name", "email", "properties", "createdAt"],
    batches((after, take) =>
      prisma.ssoIdentity.findMany({
        where: { projectId, id: { gt: after } },
        orderBy: { id: "asc" },
        take,
        select: { id: true, externalId: true, email: true, properties: true, createdAt: true, user: { select: { name: true } } },
      }),
    ),
    (u) => [u.externalId, u.user.name, u.email ?? "", JSON.stringify(u.properties), day(u.createdAt)],
  );
  await csv(
    "companies.csv",
    ["id", "name", "domain", "properties", "users", "createdAt"],
    batches((after, take) =>
      prisma.company.findMany({
        where: { projectId, id: { gt: after } },
        orderBy: { id: "asc" },
        take,
        select: { id: true, externalId: true, name: true, domain: true, properties: true, createdAt: true, members: { select: { user: { select: personSelect } } } },
      }),
    ),
    (c) => [c.externalId ?? "", c.name, c.domain ?? "", JSON.stringify(c.properties), c.members.map(({ user }) => user.ssoIdentity?.externalId ?? emailOf(user)).join(", "), day(c.createdAt)],
  );

  // Conversations, each with its messages (notes included), as JSON: those the inbox shows on the project's plan, as everywhere else.
  const since = await historySince(projectId);
  const conversations = file("conversations.json");
  let first = true;
  await conversations.push("[");
  for await (const c of batches((after, take) =>
    prisma.conversation.findMany({
      where: { projectId, id: { gt: after }, AND: [visibleConversations(since)] },
      orderBy: { id: "asc" },
      take,
      select: {
        id: true,
        number: true,
        subject: true,
        status: true,
        origin: true,
        priority: true,
        spam: true,
        language: true,
        email: true,
        name: true,
        createdAt: true,
        user: { select: personSelect },
        assignee: { select: { name: true } },
        messages: { orderBy: { createdAt: "asc" }, select: { author: true, channel: true, note: true, body: true, createdAt: true, authorUser: { select: { name: true } } } },
      },
    }),
  )) {
    const conversation = {
      number: c.number,
      subject: c.subject,
      status: c.status.toLowerCase(),
      origin: c.origin.toLowerCase(),
      priority: c.priority,
      spam: c.spam,
      language: c.language,
      from: { name: c.name ?? named(c.user), email: c.email ?? emailOf(c.user), id: c.user?.ssoIdentity?.externalId ?? null },
      assignee: c.assignee?.name ?? null,
      createdAt: c.createdAt,
      messages: c.messages.map((m) => ({ author: m.author.toLowerCase(), name: m.authorUser?.name ?? null, channel: m.channel.toLowerCase(), note: m.note, body: m.body, createdAt: m.createdAt })),
    };
    await conversations.push(`${first ? "" : ","}\n${JSON.stringify(conversation)}`);
    first = false;
  }
  await conversations.end("\n]\n");
}

/** The project's votes, a batch at a time, in (post, voter) order: their key, as votes have no id of their own. */
async function* votes(projectId: string) {
  for (let after: { postId: string; userId: string } | null = null; ; ) {
    const rows: { postId: string; userId: string; createdAt: Date; post: { number: number }; user: Person }[] = await prisma.vote.findMany({
      // `gte` repeats what the OR says, as a bound Postgres can start reading the key at: the OR alone reads from the first vote.
      where: { projectId, ...(after && { postId: { gte: after.postId }, OR: [{ postId: { gt: after.postId } }, { postId: after.postId, userId: { gt: after.userId } }] }) },
      orderBy: [{ postId: "asc" }, { userId: "asc" }],
      take: BATCH,
      select: { postId: true, userId: true, createdAt: true, post: { select: { number: true } }, user: { select: personSelect } },
    });
    yield* rows;
    if (rows.length < BATCH) {
      return;
    }
    after = rows.at(-1)!;
  }
}

/** A CSV row (RFC 4180); a text cell a spreadsheet would run as a formula starts with a `'`. */
function csvRow(cells: unknown[]): string {
  const cell = (value: unknown) => {
    let text = String(value ?? "");
    // A formula a spreadsheet would run, after any spaces or line breaks some drop: kept as text.
    if (typeof value === "string" && /^(\s*[=+\-@]|[\t\r\n])/.test(text)) {
      text = `'${text}`;
    }
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return `${cells.map(cell).join(",")}\r\n`;
}

/** YAML front matter; strings as JSON (valid YAML), so any title reads back as written. */
function frontMatter(fields: Record<string, unknown>): string {
  const value = (v: unknown) => (v instanceof Date ? v.toISOString() : JSON.stringify(v ?? null));
  return `---\n${Object.entries(fields)
    .map(([key, v]) => `${key}: ${value(v)}`)
    .join("\n")}\n---\n\n`;
}

function readme(projectName: string): string {
  return `# ${projectName}

Exported from Tuti on ${new Date().toISOString()}.

- \`help-center/\`: articles as Markdown, drafts included, in a folder per collection (in its tab's folder); \`tabs.csv\` and \`collections.csv\` list them.
- \`changelog/\`: entries as Markdown (\`<number>-<title>.md\`), drafts included; \`subscribers.csv\`, who gets them by email.
- \`feedback/\`: boards, tags, posts, comments and votes, as CSV.
- \`conversations.json\`: the inbox's conversations (those your plan's history shows), each with its messages and the team's notes.
- \`users.csv\` and \`companies.csv\`: the users and companies your app sent Tuti.
- \`settings.json\`: the project's settings, languages, reader groups and webhooks.

Markdown files start with YAML front matter (title, status, dates and more). Text in another language than the project's
isn't included. Images stay links to where they're hosted, which stop working once the project is deleted: download any you
need. Attachments aren't included. A CSV cell a spreadsheet would read as a formula starts with a \`'\`.

Left out: passwords, sessions, API keys, webhook secrets, single sign-on secrets, sign-in and unsubscribe links, and
connected services' credentials.
`;
}
