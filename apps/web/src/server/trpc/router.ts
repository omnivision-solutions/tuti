import { prisma } from "@tuti/db";
import { type TRPCMutationProcedure, type TRPCQueryProcedure, TRPCError } from "@trpc/server";
import { headers } from "next/headers";

import { checkedPageLanguage } from "./page-language";
import { all, allOperations } from "../operations";
import { appPortalMount } from "@/lib/app-portal";
import { BASE_HEADER } from "@/lib/portal-base";

import { requestTarget } from "../custom-domains";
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
  // Anyone who can read the portal, signed in or not, for `reader` operations (and whoever writes in the widget's
  // Messages, `messages`); someone signed in for the rest.
  const built = (operation.access === "reader" || operation.access === "messages" ? baseProcedure : signedInProcedure)
    .use(async ({ ctx, getRawInput, next }) => {
      // Who may, before the input is checked (as REST always answered): a typo in the slug or a refusal, then the input.
      const { project } = ((await getRawInput()) ?? {}) as { project?: unknown };
      const { actor, projectId, role, mayRead } = await projectOf(ctx, typeof project === "string" ? project : undefined, operation.access);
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
 * the mobile app's token, never a portal's session (a reader's), a key, a visitor or the widget's person.
 */
function accountProcedure(operation: Operation, allowed: ReturnType<typeof procedureFor>) {
  const built = signedInProcedure
    .use(async ({ ctx, next }) => {
      const { who } = ctx;
      if (who.kind !== "session" || who.boundTo !== "app") {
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
 * `projectId` is its project's, or empty off a portal (the app's own host).
 */
/**
 * The portal a request came to: its host's (a portal's address, or its custom domain), or on the app's own host, Tuti's
 * own portal under its path (lib/app-portal.ts), which the proxy forwards with that path (BASE_HEADER), as auth.ts reads it.
 */
async function portalOfRequest(requestHeaders: Headers): Promise<string | null> {
  const target = await requestTarget(requestHeaders.get("host"));
  if (target.kind === "portal") {
    return target.slug;
  }
  const own = appPortalMount();
  return target.kind === "app" && own && requestHeaders.get(BASE_HEADER) === own.path ? own.slug : null;
}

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
      const slug = await portalOfRequest(await headers());
      const project = slug ? await prisma.project.findUnique({ where: { slug }, select: { id: true } }) : null;
      const actor: Actor = who?.kind === "session" ? { kind: "user", userId: who.userId } : { kind: "visitor", visitorHash: null };
      // The page's language, checked for the portal (a live one), as for every portal call: its email's and its link's.
      const run = await allowed({ actor, projectId: project?.id ?? "", pageLanguage: project ? await checkedPageLanguage(ctx, project.id) : undefined }, null);
      return next({ ctx: { run } });
    })
    .input(inputOf(operation));
  return built.mutation(({ ctx, input }) => ctx.run(input));
}

const record: { [group: string]: { [name: string]: ReturnType<typeof procedure> } } = {};
for (const operation of allOperations) {
  const [group, name] = operation.name.split(".") as [string, string];
  (record[group] ??= {})[name] = procedure(operation);
}

export const appRouter = router(record as unknown as Procedures);
export type AppRouter = typeof appRouter;
