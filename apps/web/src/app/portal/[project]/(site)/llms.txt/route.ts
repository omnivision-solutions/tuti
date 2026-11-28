import { servePortalFile } from "@/server/portal-files/serve";

/** The portal for AI tools (llmstxt.org; portalFiles.llms, read as the request's reader). */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/llms.txt">) {
  const { project } = await params;
  return servePortalFile(request, (caller) => caller.portalFiles.llms({ project }));
}
