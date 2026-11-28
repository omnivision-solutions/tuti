import { sendTry } from "@/server/api-try";
import { ContextError, requestContext } from "@/server/trpc/context";
import { createCaller, unlessRefused } from "@/server/trpc/server";

/**
 * Try it through Tuti: the reader's request to the team's API, when the API doesn't take it from a browser
 * (server/api-try.ts). What this reader may try is the router's (apiReferences.tryTarget, as a reader: a private
 * portal's stays private); the route sends it, with its own limits and checks.
 */
export async function POST(request: Request, { params }: RouteContext<"/portal/[project]/docs/[slug]/[operation]/try">) {
  const { project, slug, operation } = await params;
  return sendTry(request, project, async () => {
    let context;
    try {
      context = await requestContext(request.headers);
    } catch (error) {
      if (error instanceof ContextError) {
        return null;
      }
      throw error;
    }
    return unlessRefused(createCaller(context).apiReferences.tryTarget({ project, reference: slug, operation }));
  });
}
