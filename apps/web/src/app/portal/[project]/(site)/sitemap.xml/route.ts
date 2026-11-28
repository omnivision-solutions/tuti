import { servePortalFile } from "@/server/portal-files/serve";

// Next.js prerenders routes named sitemap.xml at build time (as metadata routes), where there's no database.
export const dynamic = "force-dynamic";

/** The portal's public pages for search engines (portalFiles.sitemap, read as the request's reader). */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/sitemap.xml">) {
  const { project } = await params;
  return servePortalFile(request, (caller) => caller.portalFiles.sitemap({ project }));
}
