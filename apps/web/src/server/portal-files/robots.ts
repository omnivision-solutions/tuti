import { prisma } from "@tuti/db";

import type { PortalFile } from "./file";

import { portalAddress } from "@/server/custom-domains";

/** Public portals welcome crawlers and point them to the sitemap; private ones keep them out. */
export async function robotsFile(slug: string): Promise<PortalFile | null> {
  const project = await prisma.project.findUnique({ where: { slug }, select: { portalAccess: true } });
  if (!project) {
    return null;
  }
  const body =
    project.portalAccess === "PRIVATE"
      ? "User-agent: *\nDisallow: /\n"
      : `User-agent: *\nAllow: /\n\nSitemap: ${await portalAddress(slug)}/sitemap.xml\n`;
  return { body, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" } };
}
