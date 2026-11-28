import { servePortalFile } from "@/server/portal-files/serve";

/**
 * Public portals welcome crawlers and point them to the sitemap; private ones keep them out (portalFiles.robots, read as
 * the request's reader). Someone who may not read a private portal is told the same: keep out.
 */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/robots.txt">) {
  const { project } = await params;
  return servePortalFile(
    request,
    (caller) => caller.portalFiles.robots({ project }),
    (code) =>
      code === "NOT_FOUND"
        ? new Response("Not found", { status: 404 })
        : new Response("User-agent: *\nDisallow: /\n", { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" } }),
  );
}
