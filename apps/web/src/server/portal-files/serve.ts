import { TRPCError } from "@trpc/server";

import { ContextError, readerCookies, requestContext, sessionContext, type TrpcContext } from "../trpc/context";
import { createCaller } from "../trpc/server";
import type { PortalFile } from "./file";

type Caller = ReturnType<typeof createCaller>;

/**
 * A portal file's route: its caller from the context function (the request's reader, its cookies included), the file
 * through the router, served with its headers. A request whose caller can't be read (a client header without its token,
 * the session check's rate limit) reads as someone signed out: these files are what's for everyone anyway. Refused (a
 * private portal, to someone who isn't one of its readers) or missing: `refused` answers, by default a 404.
 */
export async function servePortalFile(
  request: Request,
  read: (caller: Caller) => Promise<PortalFile>,
  refused: (code: TRPCError["code"]) => Response = () => new Response("Not found", { status: 404 }),
): Promise<Response> {
  let context: TrpcContext;
  try {
    // Read without extending the session: a refresh would put a Set-Cookie on a file shared caches keep.
    context = await requestContext(request.headers, { refresh: false });
  } catch (error) {
    if (error instanceof ContextError) {
      context = sessionContext(null, readerCookies(request.headers));
    } else {
      throw error;
    }
  }
  try {
    const { body, headers } = await read(createCaller(context));
    return new Response(body, { headers });
  } catch (error) {
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR") {
      return refused(error.code);
    }
    throw error;
  }
}
