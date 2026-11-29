import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";

import { ContextError, readerCookies, requestContext, sessionContext, type TrpcContext } from "../trpc/context";
import { createCaller } from "../trpc/server";
import type { PortalFile } from "./file";

type Caller = ReturnType<typeof createCaller>;

/**
 * A portal file's route: its caller from the context function (the request's reader, its cookies included), the file
 * through the router, served with its headers. A request whose caller can't be read (a client header without its token,
 * the session check's rate limit) reads as someone signed out: these files are what's for everyone anyway. Refused (a
 * private portal, to someone who isn't one of its readers) or missing: `refused` answers, by default a 404. Any other
 * refusal is served as the error it is.
 */
export function servePortalFile(
  request: Request,
  read: (caller: Caller) => Promise<PortalFile>,
  refused?: (code: "FORBIDDEN" | "NOT_FOUND") => Response,
): Promise<Response> {
  return serveThroughRouter(request, read, ({ body, headers, status }) => new Response(status === 308 ? null : body, { status, headers }), refused);
}

/** As servePortalFile, for what the route makes its answer from itself (the link card's image, from the card the router picks). */
export async function serveThroughRouter<T>(
  request: Request,
  read: (caller: Caller) => Promise<T>,
  answer: (read: T) => Response | Promise<Response>,
  refused: (code: "FORBIDDEN" | "NOT_FOUND") => Response = () => new Response("Not found", { status: 404 }),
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
    return await answer(await read(createCaller(context)));
  } catch (error) {
    if (error instanceof TRPCError && (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")) {
      // An answer for this request's reader alone (a 404 may be kept heuristically): no shared cache may give it to another.
      const answer = refused(error.code);
      answer.headers.set("cache-control", "private, no-store");
      return answer;
    }
    // Anything else (a bad request, a limit) is an error of its own, never an answer about the portal; kept by no cache.
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR") {
      return new Response(error.message, { status: getHTTPStatusCodeFromError(error), headers: { "cache-control": "private, no-store" } });
    }
    throw error;
  }
}
