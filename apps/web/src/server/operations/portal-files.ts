import { prisma } from "@tuti/db";
import { z } from "zod";

import type { PortalFile } from "../portal-files/file";
import { robotsFile } from "../portal-files/robots";
import { rssFile } from "../portal-files/rss";
import { sitemapFile } from "../portal-files/sitemap";
import { defineOperation, OperationError } from "./define";

/**
 * The portal's site-wide files for readers (robots.txt, the changelog's feed, the sitemap), read through the router as
 * a reader, so a private portal's stay private. Each is what's for everyone (no feed reader or crawler signs in), in the
 * language its address asks for; the route serves it with the headers it says.
 */

const file = z.object({ body: z.string(), headers: z.record(z.string(), z.string()) });

/** The file, for the project as its slug has it. A private portal's is for this reader only: no shared cache may keep it. */
async function read(projectId: string, make: (slug: string) => Promise<PortalFile | null>): Promise<PortalFile> {
  const { slug, portalAccess } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, portalAccess: true } });
  const made = await make(slug);
  if (!made) {
    throw new OperationError(404, "not_found", "Not found");
  }
  return portalAccess === "PRIVATE" ? { ...made, headers: { ...made.headers, "cache-control": "private, no-store" } } : made;
}

export const getRobotsFile = defineOperation({
  name: "portalFiles.robots",
  title: "Read robots.txt",
  summary: "The portal's robots.txt: crawlers welcome on a public portal, kept out of a private one.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({}),
  output: file,
  run: ({ projectId }) => read(projectId, robotsFile),
});

export const getRssFile = defineOperation({
  name: "portalFiles.rss",
  title: "Read the changelog's feed",
  summary: "The portal's changelog as an RSS feed, in its address's language.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({}),
  output: file,
  run: ({ projectId }) => read(projectId, rssFile),
});

export const getSitemapFile = defineOperation({
  name: "portalFiles.sitemap",
  title: "Read the sitemap",
  summary: "The portal's sitemap: its pages for everyone, in each live language.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  errors: [404],
  input: z.object({}),
  output: file,
  run: ({ projectId }) => read(projectId, sitemapFile),
});
