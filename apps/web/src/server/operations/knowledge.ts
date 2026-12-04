import { fileExtension } from "@tuti/content";
import { prisma } from "@tuti/db";
import { KNOWLEDGE_FILE_TYPES, MAX_KNOWLEDGE_FILE_BYTES, MAX_KNOWLEDGE_PAGES, MAX_KNOWLEDGE_SOURCES, startKnowledgeRead } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { checkWebhookUrl, HOST_NOT_FOUND } from "@tuti/shared/webhook-url";
import { z } from "zod";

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
    return tx.knowledgeSource.create({ data: { projectId, ...data }, select: { id: true } });
  });
  if (created instanceof OperationError) {
    throw created;
  }
  return startRead(created.id);
}

/** Starts the source's read and returns it. One that couldn't be queued is marked failed (startKnowledgeRead), for Read again. */
async function startRead(id: string) {
  try {
    await startKnowledgeRead(id);
  } catch (error) {
    log.error("Starting a knowledge source's read failed", { sourceId: id, error });
  }
  return { source: toOutput(await prisma.knowledgeSource.findUniqueOrThrow({ where: { id }, select: sourceSelect })) };
}

/** How soon after its last read a source may be read again (each read is up to 200 pages fetched and their text embedded). */
export const READ_AGAIN_AFTER_MS = 10 * 60_000;

const sourceId = z.string().max(100).describe("The source's id, from knowledge.list").meta({ examples: ["cm3source0001"] });

export const listKnowledge = defineOperation({
  name: "knowledge.list",
  title: "List knowledge sources",
  summary: "The websites and files the AI answers from, oldest first, each with its state.",
  method: "GET",
  path: "/knowledge",
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ sources: z.array(sourceOutput).describe("Every source, oldest first") }).describe("The knowledge sources"),
  run: async ({ projectId }) => ({
    sources: (await prisma.knowledgeSource.findMany({ where: { projectId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: sourceSelect })).map(toOutput),
  }),
});

export const addKnowledgeWebsite = defineOperation({
  name: "knowledge.addWebsite",
  title: "Add a website",
  summary: `Add a public website for the AI to answer from: its page and up to ${MAX_KNOWLEDGE_PAGES} pages under it (its sitemap's, else its links'), within its robots.txt, read in the background and again weekly. Up to ${MAX_KNOWLEDGE_SOURCES} sources a project (409).`,
  method: "POST",
  path: "/knowledge/websites",
  scope: "write",
  access: "admin",
  errors: [409],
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
  summary: `Add an uploaded file for the AI to answer from: text, Markdown or CSV, up to ${MAX_KNOWLEDGE_FILE_BYTES / 1024 / 1024} MB, read in the background. Up to ${MAX_KNOWLEDGE_SOURCES} sources a project (409).`,
  method: "POST",
  path: "/knowledge/files",
  scope: "write",
  access: "admin",
  errors: [404, 409],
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
  summary: `Read a website again now, or a file whose read failed, in the background; what the last read found is used until it's done. One being read already carries on. Once every ${READ_AGAIN_AFTER_MS / 60_000} minutes a source (429); a file that was read doesn't change (409).`,
  method: "POST",
  path: "/knowledge/{id}/read",
  scope: "write",
  access: "admin",
  errors: [409, 429],
  input: z.object({ id: sourceId }),
  output: sourceResult,
  run: async ({ projectId }, { id }) => {
    const source = await prisma.knowledgeSource.findFirst({ where: { id, projectId }, select: { kind: true, state: true, readAt: true } });
    if (!source) {
      throw new OperationError(404, "not_found", "There's no such source");
    }
    if (source.kind === "FILE" && source.state === "READY") {
      throw new OperationError(409, "conflict", "This file is read already");
    }
    if (source.readAt && source.readAt.getTime() > Date.now() - READ_AGAIN_AFTER_MS) {
      throw new OperationError(429, "rate_limited", "It was just read. Try again in a few minutes.");
    }
    return startRead(id);
  },
});
