import { prisma, type TeamRole } from "@tuti/db";
import { log } from "@tuti/shared";
import { initTRPC, TRPCError } from "@trpc/server";
import type { TRPC_ERROR_CODE_KEY } from "@trpc/server/rpc";
import superjson from "superjson";

import { mayReadPortal } from "../auth/portal-readers";
import { guestTokenKey, readerGuestKey, visitorHash } from "../auth/visitor-session";
import { widgetTokenUser } from "../auth/widget-session";
import { type Actor, type Operation, OperationError } from "../operations/define";
import type { TrpcContext } from "./context";

/** tRPC's code for each status an OperationError (or the context) answers with, so the HTTP status stays the same. */
const CODES: Record<number, TRPC_ERROR_CODE_KEY> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  402: "PAYMENT_REQUIRED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  429: "TOO_MANY_REQUESTS",
  502: "BAD_GATEWAY",
  503: "SERVICE_UNAVAILABLE",
};

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  // The operation's own code ("not_found", "people_only"), as REST answers it, for clients that branch on it. An
  // unexpected failure's message (a database error, with its query and host) never leaves the server: logged (below).
  errorFormatter: ({ shape, error }) => ({
    ...shape,
    message: error.code === "INTERNAL_SERVER_ERROR" ? "Something went wrong" : shape.message,
    data: {
      ...shape.data,
      code: error.cause instanceof OperationError ? error.cause.code : shape.data.code,
      // The input field it's about, for a form to show it there (OperationError's `field`).
      ...(error.cause instanceof OperationError && error.cause.field && { field: error.cause.field }),
      stack: undefined,
    },
  }),
});

/**
 * A successful call slower than this is logged, and so is every failure that isn't an expected one, with the names of
 * the fields it was given: never their values, which can be a password or a sign-in link.
 */
export const SLOW_MS = 1000;

const logged = t.middleware(async ({ path, type, next, getRawInput }) => {
  const started = performance.now();
  const result = await next();
  const ms = Math.round(performance.now() - started);
  if (result.ok ? ms >= SLOW_MS : result.error.code === "INTERNAL_SERVER_ERROR") {
    const raw = await getRawInput().catch(() => null);
    const fields = raw && typeof raw === "object" ? Object.keys(raw) : [];
    if (result.ok) {
      log.warn("Slow tRPC call", { path, type, ms, fields });
    } else {
      log.error("tRPC call failed", { path, type, ms, fields, error: result.error.cause ?? result.error });
    }
  }
  return result;
});

/** An expected failure (OperationError) as the tRPC error with its HTTP status and message. */
const operationErrors = t.middleware(async ({ next }) => {
  const result = await next();
  const cause = result.ok ? null : result.error.cause;
  if (cause instanceof OperationError) {
    throw new TRPCError({ code: CODES[cause.status] ?? "INTERNAL_SERVER_ERROR", message: cause.message, cause });
  }
  return result;
});

/**
 * A mutation with a cookie (a session's, or a reader's: they decide what it may read) must come from the page's own site,
 * as server actions' did (fromOwnSite). Queries change nothing, so one from another site can't act, and can't read its
 * answer. The widget's tokens come in a header, which another site's page can't send here.
 */
const sameSite = t.middleware(({ ctx, type, next }) => {
  const cookies = (ctx.who?.kind === "session" && ctx.who.via === "cookie") || !!ctx.reader.preview || !!ctx.reader.widgetReader || !!ctx.guestCookie;
  if (type === "mutation" && cookies && !ctx.sameSite) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Refused: this change didn't come from this site's own page" });
  }
  return next();
});

export const router = t.router;
export const createCallerFactory = t.createCallerFactory;
export const baseProcedure = t.procedure.use(logged).use(operationErrors).use(sameSite);

/** Signed in, for the account's own procedures, which act in no project. */
export const signedInProcedure = baseProcedure.use(({ ctx, next }) => {
  if (!ctx.who) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in to do this" });
  }
  return next({ ctx: { who: ctx.who } });
});

/** The project named by slug in each project procedure's input (a key's own project when it's a key). */
export type ProjectField = { project?: string };

const notFound = () => new TRPCError({ code: "NOT_FOUND", message: "No such project, or it isn't yours" });

/**
 * The project a procedure acts in, with who's acting there and their role (null: not on its team), and, for `reader`
 * operations, whether the request may read its portal (mayReadPortal, with its reader cookies), or the refusal: a key
 * acts in its own project only; the app's session as the team (its membership, read once per request) or, for `anyone`
 * and `reader` operations, as anyone; a portal's session (a reader's, even a teammate's) only on its own project and
 * only where anyone may act; the widget's person by their token for this project (someone the customer's site signed
 * in, or a signed-out visitor: a visitor acts only where readers may), and nobody only where readers may. The
 * operation's own access, scope and owner rule are checked next (define.ts: authorize).
 */
export async function projectOf(ctx: TrpcContext, slug: string | undefined, access: Operation["access"], guests = false) {
  const { who } = ctx;
  if (who?.kind === "apiKey") {
    if (slug !== undefined && !(await prisma.project.count({ where: { id: who.key.projectId, slug } }))) {
      throw notFound();
    }
    const { role, ...actor } = who.key;
    return { actor: actor as Actor, projectId: who.key.projectId, role: role as TeamRole | null };
  }
  if (!slug) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Say which project: its slug in `project`" });
  }
  // Signed in or not: the portal's readers, and whoever writes in the widget's Messages.
  const readers = access === "reader" || access === "messages";
  // Whether this request may read the project's portal: its session, its reader cookies, the widget's signed-in person.
  const mayRead = (projectId: string) => () =>
    mayReadPortal(
      { id: projectId },
      {
        session: async () => (who?.kind === "session" ? { userId: who.userId, boundTo: who.boundTo } : null),
        preview: ctx.reader.preview,
        widgetReader: who?.kind === "widget" ? who.token : ctx.reader.widgetReader,
      },
    ).then((answer) => answer !== "refused");
  if (who?.kind !== "session") {
    if (!who && !readers && !guests) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in to do this" });
    }
    const project = await prisma.project.findUnique({ where: { slug }, select: { id: true } });
    // An SSO token's person acts in the project it was signed for only.
    if (!project || (who?.kind === "sso" && who.projectId !== project.id)) {
      throw notFound();
    }
    // Signed in by the customer's site (its SSO token, on /api/widget/seen): as the widget's person, a reader whatever their role.
    if (who?.kind === "sso") {
      return { actor: { kind: "user", userId: who.userId, viaWidget: true } as Actor, projectId: project.id, role: null, mayRead: mayRead(project.id) };
    }
    const hash = who?.kind === "visitor" ? visitorHash(project.id, who.token) : null;
    // The guest they'd be (server/guests.ts): by the widget's visitor or guest token, else the portal's reader cookie.
    const byToken = who?.kind === "visitor" ? (hash ?? guestTokenKey(project.id, who.token) ?? undefined) : undefined;
    const guest = byToken ?? (who?.kind === "visitor" ? undefined : readerGuestKey(ctx.guestCookie));
    let actor: Actor = { kind: "visitor", visitorHash: hash, ...(guest && { guest }), ...(guest && !byToken && { guestByCookie: true as const }) };
    if (who?.kind === "widget") {
      const userId = await widgetTokenUser(project.id, who.token);
      if (!userId && !readers) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in again" });
      }
      actor = userId ? { kind: "user", userId, viaWidget: true } : { kind: "visitor", visitorHash: null, staleWidget: true };
    }
    return { actor, projectId: project.id, role: null, mayRead: mayRead(project.id) };
  }
  const actor: Actor = who.via === "token" ? { kind: "user", userId: who.userId, sessionId: who.sessionId } : { kind: "user", userId: who.userId };
  if (who.boundTo === "app") {
    if (!ctx.memberships.has(slug)) {
      ctx.memberships.set(
        slug,
        prisma.teamMember
          .findFirst({ where: { userId: who.userId, project: { slug } }, select: { projectId: true, role: true } })
          .then((member) => member && { projectId: member.projectId, role: member.role }),
      );
    }
    const member = await ctx.memberships.get(slug)!;
    if (member) {
      return { actor, ...member, mayRead: mayRead(member.projectId) };
    }
  }
  if (access !== "anyone" && !readers) {
    throw notFound();
  }
  const project = await prisma.project.findUnique({ where: { slug }, select: { id: true } });
  if (!project || (who.boundTo !== "app" && who.boundTo !== project.id)) {
    throw notFound();
  }
  return { actor, projectId: project.id, role: null, mayRead: mayRead(project.id) };
}
