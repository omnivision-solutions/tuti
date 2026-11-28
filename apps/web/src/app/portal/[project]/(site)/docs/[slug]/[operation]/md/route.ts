import { servePortalFile } from "@/server/portal-files/serve";

/**
 * An API reference's operation as Markdown, at /docs/<reference>/<operation>.md (proxy.ts sends it here), for AI tools
 * (portalFiles.operation, read as the request's reader): a 404 wherever its page is one or shows it locked.
 */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/docs/[slug]/[operation]/md">) {
  const { project, slug, operation } = await params;
  return servePortalFile(request, (caller) => caller.portalFiles.operation({ project, reference: slug, operation }));
}
