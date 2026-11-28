import { servePortalFile } from "@/server/portal-files/serve";

/** The portal's changelog as an RSS 2.0 feed: the latest published entries (portalFiles.rss, read as the request's reader). */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/changelog/rss.xml">) {
  const { project } = await params;
  return servePortalFile(request, (caller) => caller.portalFiles.rss({ project }));
}
