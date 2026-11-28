import { servePortalFile } from "@/server/portal-files/serve";

/**
 * Public portals welcome crawlers and point them to the sitemap; private ones keep them out (portalFiles.robots, read as
 * the request's reader). Someone who may not read a private portal is told the same: keep out, for them alone (never kept
 * in a shared cache, where it could reach a crawler of a portal that's public).
 */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/robots.txt">) {
  const { project } = await params;
  return servePortalFile(
    request,
    (caller) => caller.portalFiles.robots({ project }),
    (code) =>
      code === "FORBIDDEN"
        ? new Response("User-agent: *\nDisallow: /\n", { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" } })
        : new Response("Not found", { status: 404 }),
  );
}
