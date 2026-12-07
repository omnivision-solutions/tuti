import { fileExtension } from "@tuti/content";
import { type Prisma, prisma } from "@tuti/db";
import { claimKnowledgeRead, KNOWLEDGE_FILE_TYPES, MAX_KNOWLEDGE_FILE_BYTES, MAX_KNOWLEDGE_PAGES, MAX_KNOWLEDGE_SOURCES, queueKnowledgeRead } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { checkWebhookUrl, HOST_NOT_FOUND } from "@tuti/shared/webhook-url";
import { z } from "zod";

import { answerableArticle, shownReference } from "@/server/docs-queries";
import { defineOperation, OperationError } from "./define";

/**
 * Websites and files the AI answers from (docs/plan.md, Websites and files as AI knowledge): owners' and admins'. Each
 * is read in the background (@tuti/jobs knowledge.ts), a website again weekly.
 */

const sourceSelect = { id: true, kind: true, name: true, url: true, state: true, error: true, readAt: true, pages: true } as const;

const sourceOutput = z
  .object({
    id: z.string().describe("The source's id").meta({ examples: ["cm3source0001"] }),
    kind: z.enum(["WEBSITE", "FILE"]).describe("A website, crawled, or an uploaded file").meta({ examples: ["WEBSITE"] }),
    name: z.string().describe("The website's address without https://, or the file's name").meta({ examples: ["acme.com/pricing"] }),
    url: z.string().nullable().describe("The website's address as added; null for a file").meta({ examples: ["https://acme.com/pricing"] }),
    state: z.enum(["READING", "READY", "FAILED"]).describe("Being read, read, or its last read failed (what an earlier read found is still used)").meta({ examples: ["READY"] }),
    error: z.string().nullable().describe("Why its last read failed").meta({ examples: [null] }),
    readAt: z.string().nullable().describe("When its last read finished").meta({ examples: ["2026-12-04T10:00:00.000Z"] }),
    pages: z.number().int().describe("Pages its last read found (a file: 1)").meta({ examples: [42] }),
  })
  .meta({ id: "KnowledgeSource", description: "A website or file the AI answers from" });

type SourceRow = { id: string; kind: "WEBSITE" | "FILE"; name: string; url: string | null; state: "READING" | "READY" | "FAILED"; error: string | null; readAt: Date | null; pages: number };
const toOutput = (source: SourceRow) => ({ ...source, readAt: source.readAt?.toISOString() ?? null });
const sourceResult = z.object({ source: sourceOutput }).describe("The source");

/** Creates a source, within the project's MAX_KNOWLEDGE_SOURCES (under its lock, so two at once can't pass it), and starts its read. */
async function addSource(projectId: string, data: { kind: "WEBSITE" | "FILE"; name: string; url?: string; mediaId?: string }) {
  const created = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM project WHERE id = ${projectId} FOR UPDATE`;
    const sources = await tx.knowledgeSource.findMany({ where: { projectId }, select: { url: true, mediaId: true } });
    if (sources.length >= MAX_KNOWLEDGE_SOURCES) {
      return new OperationError(409, "limit_reached", `A project can have up to ${MAX_KNOWLEDGE_SOURCES} sources. Remove one first.`);
    }
    if (sources.some((source) => (data.url && source.url === data.url) || (data.mediaId && source.mediaId === data.mediaId))) {
      return new OperationError(409, "conflict", "That's a source already");
    }
    if (data.mediaId) {
      // In use from now on: release-media keeps it while the source is. Checked again here, its row locked by the update:
      // the upload may have been released and deleted since knowledge.addFile looked it up.
      const { count } = await tx.media.updateMany({ where: { id: data.mediaId, projectId, status: "READY" }, data: { attachedAt: new Date() } });
      if (count === 0) {
        return new OperationError(404, "not_found", "Upload not found");
      }
    }
    // Last, so a refusal above counts nothing (the transaction commits whatever it returns).
    const over = await countRead(tx, projectId);
    if (over) {
      return over;
    }
    const { id } = await tx.knowledgeSource.create({ data: { projectId, ...data }, select: { id: true } });
    return { id, claimedAt: await claimKnowledgeRead(id, tx) };
  });
  if (created instanceof OperationError) {
    throw created;
  }
  return startRead(created.id, created.claimedAt);
}

/** Reads the team may start a day in a project (adding a source, Read again): each is up to 50 pages fetched, and their text embedded. */
export const KNOWLEDGE_READS_PER_DAY = 20;

/**
 * Counts a read the team starts against the project's daily limit, or refuses it (the 429 to return). Under the project's
 * lock (the caller's transaction), so reads started at once can't overrun it together. The weekly reads aren't counted.
 */
async function countRead(tx: Prisma.TransactionClient, projectId: string): Promise<OperationError | null> {
  const dayAgo = new Date(Date.now() - 24 * 60 * 60_000);
  await tx.knowledgeReadStart.deleteMany({ where: { projectId, createdAt: { lt: dayAgo } } });
  if ((await tx.knowledgeReadStart.count({ where: { projectId } })) >= KNOWLEDGE_READS_PER_DAY) {
    return new OperationError(429, "rate_limited", "This project has read a lot of sources today. Try again tomorrow.");
  }
  await tx.knowledgeReadStart.create({ data: { projectId } });
  return null;
}

/**
 * Queues the read of a source its caller claimed (in the transaction that counted it) and returns the source. One that
 * couldn't be queued is marked failed (queueKnowledgeRead), for Read again.
 */
async function startRead(id: string, claimedAt: Date | null) {
  if (claimedAt) {
    try {
      await queueKnowledgeRead(id, claimedAt);
    } catch (error) {
      log.error("Starting a knowledge source's read failed", { sourceId: id, error });
    }
  }
  return { source: toOutput(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: sourceSelect })) };
}

/** How soon after its last read a source may be read again (each read is up to 50 pages fetched and their text embedded). */
export const READ_AGAIN_AFTER_MS = 10 * 60_000;

const sourceId = z.string().max(100).describe("The source's id, from knowledge.list").meta({ examples: ["cm3source0001"] });

export const listKnowledge = defineOperation({
  name: "knowledge.list",
  title: "List knowledge sources",
  summary: "The websites and files the AI answers from, oldest first, each with its state; and how many of the help center's articles and API references it answers from too.",
  method: "GET",
  path: "/knowledge",
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z
    .object({
      sources: z.array(sourceOutput).describe("Every source, oldest first"),
      articles: z.number().int().describe("The help center's published articles that aren't hidden or sample content, which it answers from while the help center is on").meta({ examples: [12] }),
      apiReferences: z.number().int().describe("The help center's published API references with an operation shown, which it answers from while the help center is on").meta({ examples: [1] }),
    })
    .describe("The knowledge sources"),
  run: async ({ projectId }) => {
    const [sources, articles, apiReferences] = await Promise.all([
      prisma.knowledgeSource.findMany({ where: { projectId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: sourceSelect }),
      // As answers read them: published, and articles not hidden or sample content.
      prisma.article.count({ where: { projectId, ...answerableArticle } }),
      prisma.apiReference.count({ where: { projectId, ...shownReference } }),
    ]);
    return { sources: sources.map(toOutput), articles, apiReferences };
  },
});

export const addKnowledgeWebsite = defineOperation({
  name: "knowledge.addWebsite",
  title: "Add a website",
  summary: `Add a public website for the AI to answer from: its page and up to ${MAX_KNOWLEDGE_PAGES} pages under it (its sitemap's, else its links'), within its robots.txt, read in the background and again weekly. Up to ${MAX_KNOWLEDGE_SOURCES} sources a project (409), and ${KNOWLEDGE_READS_PER_DAY} reads started a day (429).`,
  method: "POST",
  path: "/knowledge/websites",
  scope: "write",
  access: "admin",
  errors: [409, 429],
  input: z.object({ url: z.string().trim().max(2000).describe("The website's https:// address").meta({ examples: ["https://acme.com/pricing"] }) }),
  output: sourceResult,
  run: async ({ projectId }, input) => {
    const url = URL.parse(input.url);
    if (!url || url.username || url.password) {
      throw new OperationError(400, "invalid_input", "Enter a full address, like https://acme.com");
    }
    url.hash = "";
    try {
      await checkWebhookUrl(url.href);
    } catch (error) {
      throw new OperationError(
        400,
        "invalid_input",
        (error as { code?: string }).code === HOST_NOT_FOUND ? `Tuti couldn't find ${url.hostname}. Check the address.` : "Tuti reads public https:// websites only",
      );
    }
    const name = `${url.host}${url.pathname === "/" ? "" : url.pathname}${url.search}`;
    return addSource(projectId, { kind: "WEBSITE", name, url: url.href });
  },
});

export const addKnowledgeFile = defineOperation({
  name: "knowledge.addFile",
  title: "Add a file",
  summary: `Add an uploaded file for the AI to answer from: text, Markdown or CSV, up to ${MAX_KNOWLEDGE_FILE_BYTES / 1024 / 1024} MB, read in the background. Up to ${MAX_KNOWLEDGE_SOURCES} sources a project (409), and ${KNOWLEDGE_READS_PER_DAY} reads started a day (429).`,
  method: "POST",
  path: "/knowledge/files",
  scope: "write",
  access: "admin",
  errors: [404, 409, 429],
  input: z.object({ mediaId: z.string().max(100).describe("The file's upload (uploads.create with a name, then uploads.finish)").meta({ examples: ["cm3media0001"] }) }),
  output: sourceResult,
  run: async ({ projectId }, input) => {
    const media = await prisma.media.findFirst({ where: { id: input.mediaId, projectId, status: "READY", filename: { not: null } }, select: { id: true, filename: true, size: true } });
    if (!media) {
      throw new OperationError(404, "not_found", "Upload not found");
    }
    if (!KNOWLEDGE_FILE_TYPES.includes(fileExtension(media.filename!))) {
      throw new OperationError(400, "invalid_input", "Only text, Markdown and CSV files can be added");
    }
    if (media.size > MAX_KNOWLEDGE_FILE_BYTES) {
      throw new OperationError(400, "invalid_input", `Files can be up to ${MAX_KNOWLEDGE_FILE_BYTES / 1024 / 1024} MB`);
    }
    return addSource(projectId, { kind: "FILE", name: media.filename!, mediaId: media.id });
  },
});

export const removeKnowledge = defineOperation({
  name: "knowledge.remove",
  title: "Remove a knowledge source",
  summary: "Stop the AI answering from a website or file: what was read from it goes at once.",
  method: "DELETE",
  path: "/knowledge/{id}",
  scope: "write",
  access: "admin",
  input: z.object({ id: sourceId }),
  output: z.object({ removed: z.string().describe("The id of the source removed").meta({ examples: ["cm3source0001"] }) }).describe("The source removed"),
  run: async ({ projectId }, { id }) => {
    // Its sections go with it (a cascade); its file's upload is released by the next release-media run.
    const { count } = await prisma.knowledgeSource.deleteMany({ where: { id, projectId } });
    if (count === 0) {
      throw new OperationError(404, "not_found", "There's no such source");
    }
    return { removed: id };
  },
});

export const readKnowledgeAgain = defineOperation({
  name: "knowledge.readAgain",
  title: "Read a knowledge source again",
  summary: `Read a website again now, or a file whose read failed, in the background; the last read's text is used until it's done. Not within ${READ_AGAIN_AFTER_MS / 60_000} minutes of a read that worked (429), nor a file that was read (409). With adding, ${KNOWLEDGE_READS_PER_DAY} reads a project a day (429).`,
  method: "POST",
  path: "/knowledge/{id}/read",
  scope: "write",
  access: "admin",
  errors: [409, 429],
  input: z.object({ id: sourceId }),
  output: sourceResult,
  run: async ({ projectId }, { id }) => {
    // Checked, counted and claimed under the project's lock, so two at once start one read, counted once.
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM project WHERE id = ${projectId} FOR UPDATE`;
      const source = await tx.knowledgeSource.findFirst({ where: { id, projectId }, select: { kind: true, state: true, readAt: true } });
      if (!source) {
        return new OperationError(404, "not_found", "There's no such source");
      }
      // Being read: that read carries on; nothing is started or counted.
      if (source.state === "READING") {
        return { claimedAt: null };
      }
      if (source.kind === "FILE" && source.state === "READY") {
        return new OperationError(409, "conflict", "This file is read already");
      }
      // The wait is after a read that worked: one that failed says to Read again now.
      if (source.state === "READY" && source.readAt && source.readAt.getTime() > Date.now() - READ_AGAIN_AFTER_MS) {
        return new OperationError(429, "rate_limited", "It was just read. Try again in a few minutes.");
      }
      return (await countRead(tx, projectId)) ?? { claimedAt: await claimKnowledgeRead(id, tx) };
    });
    if (outcome instanceof OperationError) {
      throw outcome;
    }
    return startRead(id, outcome.claimedAt);
  },
});
