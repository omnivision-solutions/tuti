import { servePortalFile } from "@/server/portal-files/serve";

/** Every docs article and API operation llms.txt links, with its full text (portalFiles.llmsFull, read as the request's reader). */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/llms-full.txt">) {
  const { project } = await params;
  return servePortalFile(request, (caller) => caller.portalFiles.llmsFull({ project }));
}
