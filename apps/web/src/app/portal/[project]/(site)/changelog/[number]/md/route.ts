import { servePortalFile } from "@/server/portal-files/serve";

/** A published changelog entry as Markdown, at /changelog/<slug>.md (or its old <number>.md, redirected) (proxy.ts sends it here), for AI tools (portalFiles.entry, read as the request's reader). */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/changelog/[number]/md">) {
  const { project, number } = await params;
  return servePortalFile(request, (caller) => caller.portalFiles.entry({ project, number }));
}
