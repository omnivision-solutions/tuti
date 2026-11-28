import { servePortalFile } from "@/server/portal-files/serve";

/** A post as Markdown, at <its path>.md (proxy.ts sends it here), for AI tools (portalFiles.post, read as the request's reader). */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/feedback/[board]/[post]/md">) {
  const { project, board, post } = await params;
  return servePortalFile(request, (caller) => caller.portalFiles.post({ project, board, post }));
}
