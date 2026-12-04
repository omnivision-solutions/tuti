import { prisma } from "@tuti/db";
import { type TRPCMutationProcedure, type TRPCQueryProcedure, TRPCError } from "@trpc/server";
import { headers } from "next/headers";

import { guestTokenKey, readerGuestKey, visitorHash } from "../auth/visitor-session";

import { checkedPageLanguage } from "./page-language";
import { all, allOperations } from "../operations";
import { portalOfRequest } from "../request-portal";
import { type Actor, type InputOf, type Operation, OperationError, type OutputOf, procedureFor } from "../operations/define";
import { baseProcedure, type ProjectField, projectOf, router, signedInProcedure } from "./init";

/**
 * The router, generated from the operations list (docs/plan.md, "One way in"): one procedure per operation, under its
 * name (`aiFirst.update` is `trpc.aiFirst.update`), a query exactly when its method is GET, else a mutation. Nobody
 * writes a procedure by hand.
 */

type Any = (typeof all)[number];
type Meta = object;
/** An operation's input with the project's slug; one that takes nothing takes only that (zod's `{}` is `Record<string, never>`). */
type InputWithProject<Op> = (string extends keyof InputOf<Op> ? unknown : InputOf<Op>) & ProjectField;
type ProcedureOf<Op> = Op extends { method: "GET" }
  ? TRPCQueryProcedure<{ meta: Meta; input: InputWithProject<Op>; output: OutputOf<Op> }>
  : TRPCMutationProcedure<{ meta: Meta; input: InputWithProject<Op>; output: OutputOf<Op> }>;
type Groups = Any["name"] extends infer N ? (N extends `${infer G}.${string}` ? G : never) : never;
type Procedures = { [G in Groups]: { [Op in Any as Op["name"] extends `${G}.${infer P}` ? P : never]: ProcedureOf<Op> } };

/** The input a procedure takes: its operation's, without the project's slug (read before it, below). */
function inputOf(operation: Operation) {
  return (raw: unknown) => {
    const rest: Record<string, unknown> = { ...(raw ?? {}) };
    delete rest.project;
    const parsed = operation.input.safeParse(rest);
    if (!parsed.success) {
      // With the field its first issue is about, for a form to show the reason there (OperationError's `field`).
      const [issue] = parsed.error.issues;
      throw new OperationError(400, "invalid_input", issue?.message ?? "Invalid input", typeof issue?.path[0] === "string" ? issue.path[0] : undefined);
    }
    return parsed.data as unknown;
  };
}

function procedure(operation: Operation) {
  const allowed = procedureFor(operation);
  if (operation.access === "account") {
    return accountProcedure(operation, allowed);
  }
  if (operation.access === "public") {
    return publicProcedure(operation, allowed);
  }
  if (operation.access === "portal") {
    return portalProcedure(operation, allowed);
  }
  // Anyone who can read the portal, signed in or not, for `reader` operations (and whoever writes in the widget's
  // Messages, `messages`); someone signed in for the rest.
  const built = (operation.access === "reader" || operation.access === "messages" || operation.guests ? baseProcedure : signedInProcedure)
    .use(async ({ ctx, getRawInput, next }) => {
      // Who may, before the input is checked (as REST always answered): a typo in the slug or a refusal, then the input.
      const { project } = ((await getRawInput()) ?? {}) as { project?: unknown };
      const { actor, projectId, role, mayRead } = await projectOf(ctx, typeof project === "string" ? project : undefined, operation.access, operation.guests);
      // The page's language, checked for the project (a live one, or the team's preview of another): never as sent.
      const run = await allowed({ actor, projectId, pageLanguage: await checkedPageLanguage(ctx, projectId) }, role, mayRead);
      if (ctx.unreadable) {
        throw ctx.unreadable;
      }
      return next({ ctx: { run } });
    })
    .input(inputOf(operation));
  const resolve = ({ ctx, input }: { ctx: { run: (input: unknown) => Promise<unknown> }; input: unknown }) => ctx.run(input);
  return operation.method === "GET" ? built.query(resolve) : built.mutation(resolve);
}

/**
 * The account's own procedures (`access: "account"`), acting in no project: someone signed in to the app, by its cookie or
 * the mobile app's token, never a portal's session (a reader's), a single sign-on user, a key, a visitor or the widget's person.
 */
function accountProcedure(operation: Operation, allowed: ReturnType<typeof procedureFor>) {
  const built = signedInProcedure
    .use(async ({ ctx, next }) => {
      const { who } = ctx;
      // Not a single sign-on user either: they exist only in their project's portal (getAccountSession's rule).
      if (who.kind !== "session" || who.boundTo !== "app" || (await prisma.ssoIdentity.count({ where: { userId: who.userId } })) > 0) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only someone signed in to the app can do this" });
      }
      const run = await allowed({ actor: { kind: "user", userId: who.userId }, projectId: "" }, null);
      return next({ ctx: { run } });
    })
    .input(inputOf(operation));
  const resolve = ({ ctx, input }: { ctx: { run: (input: unknown) => Promise<unknown> }; input: unknown }) => ctx.run(input);
  return operation.method === "GET" ? built.query(resolve) : built.mutation(resolve);
}

/**
 * Signing in (`access: "public"`): anyone, signed in or not, on a private portal too, never a key, and only from the
 * page's own site, cookie or not (a sign-in another site's page made would sign the browser in as someone else). The
 * portal is the one the request came to (its host, as the page's links), never one the input names: the run's
 * `projectId` is its project's, or empty off a portal; `onApp` says whether that's the app's own host (else a host Tuti
 * doesn't serve, or a portal's address with no project).
 */
function publicProcedure(operation: Operation, allowed: ReturnType<typeof procedureFor>) {
  const built = baseProcedure
    .use(async ({ ctx, next }) => {
      const { who } = ctx;
      if (who?.kind === "apiKey") {
        throw new TRPCError({ code: "FORBIDDEN", message: "An API key can't do this" });
      }
      if (!ctx.sameSite) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Refused: this change didn't come from this site's own page" });
      }
      const { slug, onApp } = await portalOfRequest(await headers());
      const project = slug ? await prisma.project.findUnique({ where: { slug }, select: { id: true } }) : null;
      // Someone signed out, for the portal's project: by their widget visitor token, and the reader cookie the request
      // came with (the widget's own, partitioned), each finding a guest a sign-in there hands over (server/guests.ts).
      // A widget guest's own token (widgetSession.guest) and the reader cookie: both the browser's, both handed over.
      const tokenGuest = who?.kind === "visitor" && project ? guestTokenKey(project.id, who.token) : null;
      const cookieGuest = readerGuestKey(ctx.guestCookie);
      const guest = tokenGuest ?? cookieGuest;
      const actor: Actor =
        who?.kind === "session"
          ? { kind: "user", userId: who.userId }
          : {
              kind: "visitor",
              visitorHash: who?.kind === "visitor" && project ? visitorHash(project.id, who.token) : null,
              ...(guest && { guest }),
              ...(tokenGuest && cookieGuest && { cookieGuest }),
            };
      // The page's language, checked for the portal (a live one), as for every portal call: its email's and its link's.
      const run = await allowed({ actor, projectId: project?.id ?? "", onApp, pageLanguage: project ? await checkedPageLanguage(ctx, project.id) : undefined }, null);
      return next({ ctx: { run } });
    })
    .input(inputOf(operation));
  return built.mutation(({ ctx, input }) => ctx.run(input));
}

/**
 * What a portal shows anyone on its host (`access: "portal"`): signed in or not, on a private portal too, never a key. A
 * query (a page's read), for the portal the request came to (its host, as the page's links), never one the input names:
 * off a portal (the app's own host, a host Tuti doesn't serve) or on a portal's address with no project, there's none.
 */
function portalProcedure(operation: Operation, allowed: ReturnType<typeof procedureFor>) {
  const built = baseProcedure
    .use(async ({ ctx, next }) => {
      const { who } = ctx;
      if (who?.kind === "apiKey") {
        throw new TRPCError({ code: "FORBIDDEN", message: "An API key can't do this" });
      }
      const { slug, onApp } = await portalOfRequest(await headers());
      if (onApp) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only on a portal" });
      }
      const project = slug ? await prisma.project.findUnique({ where: { slug }, select: { id: true } }) : null;
      if (!project) {
        throw new TRPCError({ code: "NOT_FOUND", message: "No such portal" });
      }
      const actor: Actor = who?.kind === "session" ? { kind: "user", userId: who.userId } : { kind: "visitor", visitorHash: null };
      const run = await allowed({ actor, projectId: project.id, pageLanguage: await checkedPageLanguage(ctx, project.id) }, null);
      return next({ ctx: { run } });
    })
    .input(inputOf(operation));
  return built.query(({ ctx, input }) => ctx.run(input));
}

const record: { [group: string]: { [name: string]: ReturnType<typeof procedure> } } = {};
for (const operation of allOperations) {
  const [group, name] = operation.name.split(".") as [string, string];
  (record[group] ??= {})[name] = procedure(operation);
}

export const appRouter = router(record as unknown as Procedures);
export type AppRouter = typeof appRouter;
