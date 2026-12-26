import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";

import { languageFrom } from "@/lib/language-addresses";

import { heardUntil } from "../live";
import { type Operation, OperationError } from "../operations/define";
import { getSession } from "../session";
import { fromWidgetPanel, readerCookie, readerCookies, sessionContext, type TrpcContext } from "./context";
import { createCallerFactory } from "./init";
import { appRouter } from "./router";

/** A caller for in-process use with a context already built (REST, MCP, tests). */
export const createCaller = (context: TrpcContext) => createCallerFactory(appRouter)(context);

/** For a route that stays a route (an image, a poll): the router in process, as the request's cookie session. */
export const cookieCaller = async () => createCaller(sessionContext(await getSession()));

/**
 * A route's call through the router: its result, or null where the router refuses (not signed in, not allowed, not
 * found, an input it won't take). Anything else (the database unreachable) throws.
 */
export async function unlessRefused<T>(call: Promise<T>): Promise<T | null> {
  try {
    return await call;
  } catch (error) {
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR") {
      return null;
    }
    throw error;
  }
}

/**
 * An operation through the router, for REST and MCP: its result, or the failure as they've always answered it (an
 * operation's own status, code and message; a bad input as `field: what's wrong`; anything unexpected "Something went
 * wrong", logged by the router).
 */
export async function callOperation(
  context: TrpcContext,
  operation: Operation,
  input: Record<string, unknown>,
): Promise<{ ok: true; result: unknown } | { ok: false; status: number; code: string; message: string }> {
  const [group, name] = operation.name.split(".") as [string, string];
  const procedures = createCaller(context) as unknown as Record<string, Record<string, (input: unknown) => Promise<unknown>>>;
  try {
    // Through `.call`: the caller reads a procedure called `apply` or `call` (codeChangeActions.apply) as the function's own.
    return { ok: true, result: await procedures[group]![name]!.call(undefined, input) };
  } catch (error) {
    const cause = error instanceof TRPCError ? error.cause : error;
    if (cause instanceof OperationError) {
      const rest = { ...input };
      delete rest.project;
      const issue = cause.code === "invalid_input" ? operation.input.safeParse(rest).error?.issues[0] : undefined;
      return { ok: false, status: cause.status, code: cause.code, message: issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : cause.message };
    }
    if (error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR") {
      return { ok: false, status: getHTTPStatusCodeFromError(error), code: error.code.toLowerCase(), message: error.message };
    }
    return { ok: false, status: 500, code: "internal_error", message: "Something went wrong" };
  }
}

/**
 * Where this server's live listener was before the request's first read (heardUntil): whichever of its layouts, page and
 * metadata reads first takes it, in pageContext, since they render side by side; the project's layout hands it to the
 * page's live stream (LiveRefresh).
 */
export const heardBefore = cache(heardUntil);

/**
 * What a server-rendered page reads through: the router in process, as the request's cookie session (read once per
 * request, however many procedures the page calls), with the reader's cookies and, on a portal page, its language. Not signed in: the sign-in page (`signIn`,
 * the page's own); not allowed or not found: a 404. No same-site check here: a page opened from a bookmark or an email's link loads.
 */
/**
 * A page's context: the request's cookie session, with the reader's cookies (Customize's preview, the widget's reader
 * cookie: what the page may read, as proxy.ts let it). A portal page under a language's address says its language, as
 * the portal's tRPC client does (checked as for it).
 */
async function pageContext(): Promise<TrpcContext> {
  heardBefore();
  const said = await headers();
  const { language } = languageFrom(said);
  const session = await getSession();
  // Signed out: the guest they'd be (server/guests.ts), so a board shows them their own posts and votes.
  const guestCookie = session ? undefined : readerCookie(said);
  return {
    ...sessionContext(session, readerCookies(said)),
    ...(guestCookie && { guestCookie }),
    ...(language && { pageLanguage: language }),
    ...(fromWidgetPanel(said) && { widgetPanel: true as const }),
  };
}

export const serverCaller = cache(async (signIn = "/app/auth/sign-in") => {
  const caller = createCaller(await pageContext());
  // Not `then`: awaiting the caller asks for it, and the caller isn't a promise.
  return new Proxy(caller, { get: (target, group) => (group === "then" ? undefined : wrap(Reflect.get(target, group) as object, signIn)) }) as typeof caller;
});

/**
 * A page's read that it can do without: as serverCaller reads, but a refusal (not allowed, not found) is null, not the
 * page's 404. Not signed in: the sign-in page, as serverCaller; `signIn` null, null too, for a page that says what then
 * itself (sign-in's "already signed in?", the redeem page's way to sign up).
 */
export async function unlessForbidden<T>(read: (caller: ReturnType<typeof createCaller>) => Promise<T>, signIn: string | null = "/app/auth/sign-in"): Promise<T | null> {
  try {
    return await read(createCaller(await pageContext()));
  } catch (error) {
    if (error instanceof TRPCError && error.code === "UNAUTHORIZED") {
      if (signIn === null) {
        return null;
      }
      redirect(signIn);
    }
    if (error instanceof TRPCError && (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")) {
      return null;
    }
    throw error;
  }
}

/** Each procedure of a group, its errors turned into the page's answers. */
function wrap(group: object, signIn: string) {
  return new Proxy(group, {
    get: (target, name) => {
      const procedure = Reflect.get(target, name) as (input: unknown) => Promise<unknown>;
      return async (input: unknown) => {
        try {
          return await procedure(input);
        } catch (error) {
          if (error instanceof TRPCError && error.code === "UNAUTHORIZED") {
            redirect(signIn);
          }
          if (error instanceof TRPCError && (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")) {
            notFound();
          }
          throw error;
        }
      };
    },
  });
}
