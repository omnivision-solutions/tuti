import { cardImage } from "@/server/portal-files/card";
import { serveThroughRouter } from "@/server/portal-files/serve";

/**
 * A portal page's link card: /og<the page's path>, e.g. /og/docs/billing. The router picks the card as the request's
 * reader (portalFiles.card: none for a page they can't open, nor on a private portal they can't read); this draws it.
 */
export async function GET(request: Request, { params }: RouteContext<"/portal/[project]/og/[[...path]]">) {
  const { project, path = [] } = await params;
  return serveThroughRouter(request, (caller) => caller.portalFiles.card({ project, path }), (found) => cardImage(project, found));
}
