import { prisma, type Prisma } from "@tuti/db";
import { enqueue, lockProject } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { titleSlug } from "@tuti/shared/post-urls";
import { mediaStorage } from "@tuti/shared/storage";
import { z } from "zod";

import { defineOperation, OperationError } from "./define";
import { person } from "./team";

/**
 * Export (docs/plan.md ST30): owners and admins ask for the project's zip, built in the background (@tuti/jobs
 * project-export.ts) and emailed to them as a link to the app that works for 7 days. Internal, people only: the zip is
 * downloaded by someone signed in, an owner or admin at that moment, and its email goes to a person (a key has no inbox,
 * and the API already reads everything a key may).
 */

/**
 * An export still running after this long went away with its job: it reads as failed. Past Hatchet's worst case, three
 * tries each waiting up to 2 hours for a turn and running up to 1 (apps/worker tasks.ts), and the waits between them.
 */
export const EXPORT_STALE_HOURS = 12;

const exportSelect = {
  id: true,
  state: true,
  error: true,
  createdAt: true,
  readyAt: true,
  expiresAt: true,
  downloadedAt: true,
  size: true,
  requestedBy: { select: { name: true } },
} satisfies Prisma.ProjectExportSelect;

type ExportRow = Prisma.ProjectExportGetPayload<{ select: typeof exportSelect }>;

const stale = (row: { state: string; createdAt: Date }, now = Date.now()) => row.state === "RUNNING" && now - row.createdAt.getTime() > EXPORT_STALE_HOURS * 60 * 60 * 1000;

function exportState(row: ExportRow, now = Date.now()): "running" | "ready" | "expired" | "failed" {
  if (row.state === "FAILED" || stale(row, now)) {
    return "failed";
  }
  if (row.state === "RUNNING") {
    return "running";
  }
  return row.expiresAt && row.expiresAt.getTime() <= now ? "expired" : "ready";
}

const iso = (date: Date | null) => date?.toISOString() ?? null;

function exportView(row: ExportRow) {
  const state = exportState(row);
  return {
    id: row.id,
    state,
    error: state === "failed" ? (row.error ?? "The export stopped. Try again.") : null,
    requestedBy: row.requestedBy?.name ?? null,
    createdAt: row.createdAt.toISOString(),
    readyAt: iso(row.readyAt),
    expiresAt: iso(row.expiresAt),
    downloadedAt: iso(row.downloadedAt),
    size: row.size === null ? null : Number(row.size),
  };
}

const exportOutput = z
  .object({
    id: z.string().describe("The export's id"),
    state: z.enum(["running", "ready", "expired", "failed"]).describe("running; ready to download; expired (its 7 days are over); or failed (`error` says why)"),
    error: z.string().nullable().describe("Why it failed, or null"),
    requestedBy: z.string().nullable().describe("Who asked for it, or null for someone who left"),
    createdAt: z.string().describe("When it was asked for (ISO 8601)"),
    readyAt: z.string().nullable().describe("When it was ready (ISO 8601), or null"),
    expiresAt: z.string().nullable().describe("When its link stops working (ISO 8601), or null while it runs"),
    downloadedAt: z.string().nullable().describe("When an owner or admin last downloaded it (ISO 8601), or null"),
    size: z.number().int().nullable().describe("The zip's size in bytes, once ready"),
  })
  .meta({ id: "Export", description: "An export of the project" });

/** Exports being built inline (JOBS_DRIVER=inline), not waited for by the request that started them. */
const building = new Set<Promise<void>>();

/** Resolves once every export building inline here has ended: for tests. */
export async function exportsSettled(): Promise<void> {
  while (building.size > 0) {
    await Promise.all(building);
  }
}

export const startExport = defineOperation({
  name: "exports.start",
  title: "Export the project",
  summary: "Build a zip of the project in the background and email whoever asked a link to it, for 7 days.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  errors: [503],
  input: z.object({}),
  output: exportOutput,
  run: async ({ actor, projectId }) => {
    const userId = person(actor, "exports a project");
    if (!mediaStorage()) {
      throw new OperationError(503, "not_configured", "Exports need file storage, which isn't set up on this server.");
    }
    // Under the project's lock, so asking twice at once starts one.
    const { row, started } = await prisma.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const latest = await tx.projectExport.findFirst({ where: { projectId, state: "RUNNING" }, orderBy: { createdAt: "desc" }, select: exportSelect });
      if (latest && !stale(latest)) {
        return { row: latest, started: false };
      }
      // Stuck past its hours: failed for good, so a try of it finishing late is neither kept nor emailed.
      if (latest) {
        // Only if still running: a build finishing just now keeps its READY.
        await tx.projectExport.updateMany({ where: { id: latest.id, state: "RUNNING" }, data: { state: "FAILED", error: "The export stopped. Try again." } });
      }
      return { row: await tx.projectExport.create({ data: { projectId, requestedById: userId }, select: exportSelect }), started: true };
    });
    if (started) {
      const build = enqueue("buildExport", { exportId: row.id }).catch(async (error: unknown) => {
        await prisma.projectExport.updateMany({ where: { id: row.id, state: "RUNNING" }, data: { state: "FAILED", error: "The export couldn't start. Try again." } });
        throw error;
      });
      if (process.env.JOBS_DRIVER === "inline") {
        // Inline the job is the build itself: not waited for, or the request would last as long as the build.
        const going = build.then(
          () => undefined,
          (error: unknown) => log.error("An export failed", { error, projectId }),
        );
        building.add(going);
        void going.finally(() => building.delete(going));
      } else {
        await build;
      }
    }
    return exportView(row);
  },
});

export const getExport = defineOperation({
  name: "exports.get",
  title: "Get the latest export",
  summary: "Settings → Import & export: the project's latest export and its state, or null.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({ export: exportOutput.nullable() }),
  run: async ({ actor, projectId }) => {
    person(actor, "reads the project's exports");
    const latest = await prisma.projectExport.findFirst({ where: { projectId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: exportSelect });
    return { export: latest && exportView(latest) };
  },
});

/** How long the download's link to the file works: only to start the download it was made for. */
const DOWNLOAD_SECONDS = 5 * 60;

export const downloadExport = defineOperation({
  name: "exports.download",
  title: "Download an export",
  summary: "A short-lived link to download one of the project's exports, while its 7 days last.",
  method: "POST",
  internal: true,
  scope: "read",
  access: "admin",
  errors: [404, 409],
  input: z.object({ id: z.string().max(100).describe("The export's id") }),
  output: z.object({ url: z.string().describe("Where the browser downloads the zip from, for a while") }),
  run: async ({ actor, projectId }, { id }) => {
    person(actor, "downloads an export");
    const row = await prisma.projectExport.findFirst({ where: { id, projectId }, select: { ...exportSelect, key: true, project: { select: { slug: true } } } });
    if (!row) {
      throw new OperationError(404, "not_found", "No such export");
    }
    const state = exportState(row);
    const storage = mediaStorage();
    if (state !== "ready" || !row.key || !storage) {
      throw new OperationError(409, state === "expired" ? "expired" : "not_ready", state === "expired" ? "This export has expired. Export again." : "This export isn't ready.");
    }
    const name = `${titleSlug(row.project.slug, "project")}-export-${row.createdAt.toISOString().slice(0, 10)}.zip`;
    // Recorded once the link is made: Delete project waits on a download.
    const url = await storage.signedUrl(row.key, Date.now(), name, DOWNLOAD_SECONDS);
    await prisma.projectExport.update({ where: { id }, data: { downloadedAt: new Date() } });
    return { url };
  },
});
