import { servePortalFile } from "@/server/portal-files/serve";

/** A published article as Markdown, at /help/<slug>.md (proxy.ts sends it here), for AI tools (portalFiles.article, read as the request's reader). */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/help/[slug]/md">) {
  const { project, slug } = await params;
  return servePortalFile(request, (caller) => caller.portalFiles.article({ project, slug }));
}
