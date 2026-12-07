import { isDeepStrictEqual } from "node:util";

import { prisma, type TeamRole } from "@tuti/db";
import { z } from "zod";

import { PRODUCT_NAMES, productsOf, productsOff } from "./products";

/**
 * Every feature is an operation, defined once and served in tRPC (server/trpc/router.ts), the REST API and MCP, so the
 * surfaces can't drift apart. Who may run one is checked in one place (authorize), never inside its run.
 */

export type Scope = "read" | "write";

/**
 * Who's calling: someone signed in (in the app, on a portal, or in the widget by its token), a project's API key (acting
 * as its team), or a visitor nobody signed in: the widget's signed-out visitor by their visitor token's hash, or, with
 * none (null), someone reading a portal signed out. `sessionId`: the app session a teammate called the API with
 * (server/api-auth.ts), which a device they register belongs to. `viaWidget`: someone the customer's site signed in to
 * the widget, a reader whatever their role (the embedding site holds their token): never the team, in what they see
 * either. A visitor acts only where `access` is "reader" (or "messages").
 */
export type Actor =
  | { kind: "user"; userId: string; sessionId?: string; viaWidget?: true }
  | { kind: "apiKey"; keyId: string; projectId: string; scope: Scope; createdById: string }
  | {
      kind: "visitor";
      visitorHash: string | null;
      /** Sent as the widget's person with a token that didn't check out (expired, or not this project's): nobody, as signed out. */
      staleWidget?: true;
      /**
       * The guest they'd be (server/guests.ts): the hash of the widget's visitor or guest token, or of the portal's reader
       * cookie. Acting as one only where the operation takes guests and the project has them on (authorize).
       */
      guest?: string;
      /**
       * The portal's reader cookie's guest, where `guest` is the widget's guest token's: the widget's sign-in hands over
       * both (widgetSession.signIn), as both are the browser's.
       */
      cookieGuest?: string;
    };
export type ApiKeyActor = Extract<Actor, { kind: "apiKey" }>;

/**
 * Who an actor acts as: the person signed in, or a key's creator. A visitor is nobody: refused (they run only `reader`
 * operations, and none of those asks this).
 */
export function actingUserId(actor: Actor): string {
  if (actor.kind === "visitor") {
    throw new OperationError(401, "unauthorized", "Sign in to do this");
  }
  return actor.kind === "user" ? actor.userId : actor.createdById;
}

/** What an operation runs with: who's calling and in which project, plus what trusted server code adds (`byItself`, `quietly`). */
export type Context = {
  actor: Actor;
  projectId: string;
  /** For `access: "owner"` operations: the owner acting (for a key, whoever created it), for recording who changed what. */
  ownerId?: string;
  /**
   * The language of the portal page a call from the app came from, when that page is under a language's address (its
   * PAGE_LANGUAGE_HEADER, set by the app's tRPC client): what rememberPageLanguage keeps for a reader acting as
   * themselves. Never from REST or MCP.
   */
  pageLanguage?: string;
  /** For `access: "public"` operations: the request came to the app's own host (not a portal's, nor a host Tuti doesn't serve). */
  onApp?: boolean;
  /**
   * Trusted server code only (Slack's "Send to Tuti"): the user a post is written as, by the actor, a teammate, on their
   * behalf. Never from a request: the router doesn't set it.
   */
  writesAs?: string;
};

type Fields<I extends z.ZodType> = {
  /** Stable name, e.g. "posts.list" (MCP tool names and tRPC procedures derive from it). */
  name: string;
  /** A heading, at most 30 characters, verb first, plain text: "List posts" (the spec's `summary`, MCP's `title`). */
  title: string;
  /** One line for the API docs and MCP tool descriptions. */
  summary: string;
  /** Also its tRPC procedure's kind: GET is a query (it changes, starts and spends nothing), anything else a mutation. */
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /**
   * Needed by the app but not part of the public API (sessions, invitations, page-shaped reads): served in tRPC only,
   * never in REST, MCP or the docs, so `path` is optional.
   */
  internal?: boolean;
  /** REST path under /api/v1, with {params} taken from the input. Required unless `internal`. */
  path?: string;
  /** Read operations work with any key; write operations need a read + write key. */
  scope: Scope;
  /**
   * Who may run it: the project's team, only its owners and admins (project settings, like the Settings page), only its
   * owners (settings only they change, like Autopilot's: a key works only while whoever created it owns the project),
   * anyone signed in who may post in the project, or anyone who can read its portal, signed in or not (a visitor
   * too). `messages`: the widget's Messages, for whoever writes in it (a visitor, the widget's person, someone signed in)
   * and may read the portal: anyone on a public one, its readers on a private one (the operation says who:
   * messagesPerson). Keys
   * count as the team, with their creator's current role. `account`: the account's own, acting in no project (the projects
   * someone is on): someone signed in to the app, never a key, a visitor, the widget's person or a portal's session; its
   * run's `projectId` is empty. `public`: signing in itself (a sign-in link, a password reset), for anyone, signed in or
   * not, on a private portal too, never a key: internal mutations only, from the page's own site (the router's
   * publicProcedure); the portal is the one the request came to (its host), never what the input says, and the run's
   * `projectId` is that portal's project, or empty off a portal. `portal`: what a portal shows anyone on its host before
   * they may read it (a private portal's sign-in page: its name, branding, languages), for anyone, signed in or not, never
   * a key: internal GETs only (the router's portalProcedure), for the portal the request came to (its host), never one the
   * input names, never off a portal; what tells a portal's contents is a `reader` read. Checked before the run, never
   * inside it (authorize).
   */
  access: "team" | "admin" | "owner" | "anyone" | "reader" | "messages" | "account" | "public" | "portal";
  /**
   * The statuses besides those every operation may answer with (openapi.ts: `errorStatuses`) that its run, or a helper
   * it calls, can raise: 402 (its plan or credits), 404 (something its input names, where its path names nothing),
   * 409 (a conflict with how things are now), 502 (a service Tuti uses failed: the AI, Stripe, DNS, email), 503 (a
   * feature that isn't set up on this server).
   */
  errors?: (402 | 404 | 409 | 429 | 502 | 503)[];
  /**
   * For `anyone` operations: a guest (someone not signed in, by the portal's cookie or the widget's visitor token:
   * server/guests.ts) may run it too, where the project takes guests (guestsOn) and they may read its portal.
   */
  guests?: true;
  input: I;
  /**
   * What it returns, as JSON (dates as ISO strings): the spec's 200 response and MCP's `outputSchema`. Fields say what
   * they are with `.describe()` and show a value with `.meta({ examples: [...] })`; a type several operations return
   * gets `.meta({ id })`, its name in the spec. Under the tests every result is checked against it (checked).
   */
  output: z.ZodObject;
  /** An example request body or query, for the docs. */
  example?: Record<string, unknown>;
};

type Run<I extends z.ZodType, O> = (context: Context, input: z.infer<I>) => Promise<O>;

/** What defineOperation takes: the operation's fields and its run. */
export type OperationDefinition<I extends z.ZodType = z.ZodType, O = unknown> = Fields<I> &
  ({ internal?: false; path: string } | { internal: true; path?: string }) & { run: Run<I, O> };

/**
 * An operation as the rest of the code sees it: everything but its run, which only runOperation and procedureFor
 * reach. `~output` exists only as a type, so OutputOf can read it.
 */
export type Operation<I extends z.ZodType = z.ZodType, O = unknown> = Fields<I> & { readonly "~output"?: O };
/** One in the public API: REST, MCP and the docs. */
export type PublicOperation = Operation & { path: string; internal?: false };

/** What a caller sends an operation (before its input's defaults and transforms). */
export type InputOf<T> = T extends Operation<infer I, unknown> ? z.input<I> : never;
/** What an operation returns. */
export type OutputOf<T> = T extends { readonly "~output"?: infer O } ? O : never;

/** Each operation's run, out of reach: only the checked entry points below call it. */
const runs = new WeakMap<object, Run<z.ZodType, unknown>>();

type Method = Fields<z.ZodType>["method"];

/** Keeps the name and method as literal types, so lists of operations (like the matrices and the router) are checked by them. */
export function defineOperation<const N extends string, const M extends Method, I extends z.ZodType, O>(
  definition: Fields<I> & { name: N; method: M; internal?: false; path: string; run: Run<I, O> },
): Operation<I, O> & { name: N; method: M; internal?: false; path: string };
export function defineOperation<const N extends string, const M extends Method, I extends z.ZodType, O>(
  definition: Fields<I> & { name: N; method: M; internal: true; run: Run<I, O> },
): Operation<I, O> & { name: N; method: M; internal: true };
export function defineOperation<I extends z.ZodType, O>(definition: OperationDefinition<I, O>): Operation<I, O> {
  // Signing in is the app's own, and changes something: never in REST, MCP or the docs, never a GET (a query, which
  // another site's page could make).
  if (definition.access === "public" && (!definition.internal || definition.method === "GET")) {
    throw new Error(`${definition.name}: a public operation is internal and not a GET`);
  }
  // What a portal shows anyone on its host: a page's read, never served elsewhere, never a change.
  if (definition.access === "portal" && (!definition.internal || definition.method !== "GET")) {
    throw new Error(`${definition.name}: a portal operation is internal and a GET`);
  }
  const { run, ...operation } = definition;
  runs.set(operation, (process.env.VITEST ? checked(definition) : run) as Run<z.ZodType, unknown>);
  return operation;
}

function runOf<I extends z.ZodType, O>(operation: Operation<I, O>): Run<I, O> {
  const run = runs.get(operation);
  if (!run) {
    throw new Error(`${operation.name} isn't an operation defineOperation returned`);
  }
  return run as Run<I, O>;
}

/**
 * In tests, a run whose result isn't what its output says fails: every field it declares, of its type, and none it
 * doesn't (parsing drops those, so the parsed result would differ). So every test that runs an operation, not only the
 * operations matrix, keeps the spec and MCP's outputSchema whole. Exported for define.test.ts alone.
 */
export function checked<I extends z.ZodType, O>(operation: OperationDefinition<I, O>): Run<I, O> {
  return async (context, input) => {
    const result = await operation.run(context, input);
    const body = JSON.parse(JSON.stringify(result)) as unknown;
    const parsed = operation.output.safeParse(body);
    if (!parsed.success || !isDeepStrictEqual(parsed.data, body)) {
      throw new Error(
        `${operation.name} returned what its output doesn't say: ${parsed.success ? "fields it doesn't declare" : z.prettifyError(parsed.error)}\n${JSON.stringify(body).slice(0, 2000)}`,
      );
    }
    return result;
  };
}

/** An expected failure, with the HTTP status the API answers with. */
export class OperationError extends Error {
  constructor(
    readonly status: 400 | 401 | 402 | 403 | 404 | 409 | 429 | 502 | 503,
    readonly code: string,
    message: string,
    /** The input field it's about, when it's one (a form shows the reason there): the input check's first issue's. */
    readonly field?: string,
  ) {
    super(message);
  }
}

/** Someone's role on a project's team now, or null. */
const roleIn = async (projectId: string, userId: string) =>
  (await prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { role: true } }))?.role ?? null;

/**
 * Whether the actor may run the operation in the project: the one check, used by the tRPC middleware (through
 * procedureFor) and by runOperation. A key's scope decides reads and writes, and it acts with its creator's current role
 * (none once they left the team); `team`, `admin` and `owner` need that role; `anyone` needs someone signed in who may
 * act in the project (canActIn: not another project's single sign-on user, a reader of a private portal); `reader`
 * needs someone who can read the project's portal (`mayRead`: the middleware's answer for the request's reader, its
 * preview and widget cookies included; else the actor's), and a key counts as the team; `messages` lets in whoever writes
 * in the widget's Messages and can read the portal, as `reader` (the operation decides who: messagesPerson). A visitor (nobody
 * signed in) acts only where `access` is `reader` or `messages`, and the widget's person (`viaWidget`) only where it's
 * `anyone`, `reader` or `messages`. Then, for an operation that belongs to products (products.ts), that the project has
 * each on. `role`: the actor's, when the caller already read it. Returns the context to run with (with `ownerId` for
 * owner operations).
 */
export async function authorize<C extends Context>(
  operation: Pick<Operation, "name" | "scope" | "access" | "guests">,
  context: C,
  role?: TeamRole | null,
  mayRead?: () => Promise<boolean>,
): Promise<C> {
  const allowed = await whoMay(operation, context, role, mayRead);
  // Then whether its products are on (products.ts): an off product's operations refuse whoever calls.
  const products = productsOf(operation.name);
  const off = products.length > 0 ? await productsOff(context.projectId) : [];
  const product = products.find((product) => off.includes(product));
  if (product) {
    throw new OperationError(403, "product_off", `${PRODUCT_NAMES[product]} is off in this project`);
  }
  return allowed;
}

/** authorize's check of who's calling. */
async function whoMay<C extends Context>(
  operation: Pick<Operation, "scope" | "access" | "guests">,
  context: C,
  role?: TeamRole | null,
  mayRead?: () => Promise<boolean>,
): Promise<C> {
  const { actor, projectId } = context;
  // Imported here: portal-readers.ts reaches the session, and membership.ts reaches operations, which import this file.
  const canRead = async (userId: string | null) => (await import("../auth/portal-readers")).canReadPortal({ id: projectId }, userId);
  const refusedReader = () => new OperationError(403, "forbidden", "This portal is private: sign in as one of its readers");
  // Signing in, and what a portal shows anyone on its host: anyone, on a private portal too, but never a key.
  if (operation.access === "public" || operation.access === "portal") {
    if (actor.kind === "apiKey") {
      throw new OperationError(403, "people_only", "An API key can't do this");
    }
    return context;
  }
  // The account's own: a person, as themselves (the router lets only an app session through).
  if (operation.access === "account") {
    if (actor.kind !== "user" || actor.viaWidget) {
      throw new OperationError(403, "people_only", "Only someone signed in to the app can do this");
    }
    return context;
  }
  if (actor.kind === "visitor") {
    // A guest, where the operation takes them and the project has them on (guests.ts: never before the hold, GM3).
    const guest = !!operation.guests && !!actor.guest && (await (await import("../guests")).guestsOn(projectId));
    if (operation.access !== "reader" && operation.access !== "messages" && !guest) {
      throw new OperationError(401, "unauthorized", "Sign in to do this");
    }
    if (!(await (mayRead ?? (() => canRead(null)))())) {
      throw refusedReader();
    }
    return context;
  }
  // The widget's person: a reader whatever their role (the embedding site holds their token), so never the team's
  // operations, however they're reached (the router, or runOperation in a chain).
  if (actor.kind === "user" && actor.viaWidget && operation.access !== "anyone" && operation.access !== "reader" && operation.access !== "messages") {
    throw new OperationError(403, "forbidden", "This can't be done from the widget");
  }
  const userId = actor.kind === "user" ? actor.userId : actor.createdById;
  if (actor.kind === "apiKey") {
    if (actor.projectId !== projectId) {
      throw new OperationError(403, "forbidden", "This key is for another project");
    }
    if (operation.scope === "write" && actor.scope === "read") {
      throw new OperationError(403, "forbidden", "This key can only read. Create a read + write key to change things.");
    }
  }
  const needsRole = actor.kind === "apiKey" || (operation.access !== "anyone" && operation.access !== "reader" && operation.access !== "messages");
  const current = needsRole ? (role === undefined ? await roleIn(projectId, userId) : role) : null;
  if (needsRole && !current) {
    throw new OperationError(403, "forbidden", actor.kind === "apiKey" ? "This API key stopped working when whoever created it left the team" : "You're not on this project's team");
  }
  if ((operation.access === "reader" || operation.access === "messages") && actor.kind === "user" && !(await (mayRead ?? (() => canRead(userId)))())) {
    throw refusedReader();
  }
  if (operation.access === "anyone" && actor.kind === "user" && !(await (await import("../membership")).canActIn(userId, projectId))) {
    throw new OperationError(403, "forbidden", "You can't do this in this project");
  }
  if (operation.access === "admin" && current !== "OWNER" && current !== "ADMIN") {
    throw new OperationError(
      403,
      "forbidden",
      actor.kind === "apiKey" ? "This key's creator is no longer a project owner or admin, so it can't use project settings" : "Only project owners and admins can use project settings",
    );
  }
  if (operation.access === "owner") {
    if (current !== "OWNER") {
      throw new OperationError(403, "forbidden", "Only project owners can change this");
    }
    return { ...context, ownerId: userId };
  }
  return context;
}

/** Checks an operation's input: 400 with its first issue (runOperation's, and createPostAlong's). */
export function parsed<I extends z.ZodType>(operation: Operation<I, unknown>, input: unknown): z.infer<I> {
  const result = operation.input.safeParse(input);
  if (!result.success) {
    const [issue] = result.error.issues;
    throw new OperationError(400, "invalid_input", issue?.message ?? "Invalid input", typeof issue?.path[0] === "string" ? issue.path[0] : undefined);
  }
  return result.data;
}

/**
 * For trusted server code already past the check: an operation running another (approving a code change writes a
 * comment), a job acting for a stated actor. Keeps the context it's given (`byItself`, `quietly`), but still checks the
 * inner operation's input and its own access, scope and owner rule against that actor, so an outer operation can
 * never do what its caller couldn't do directly.
 */
export async function runOperation<I extends z.ZodType, O>(operation: Operation<I, O>, context: Context, input: z.input<I>): Promise<O> {
  const data = parsed(operation, input);
  return runOf(operation)(await authorize(operation, context), data);
}

/**
 * What the tRPC router builds each operation's procedure from: the same check as runOperation, before the input is
 * read (so a refused caller hears that, whatever they sent, as REST always answered), then the run with what it
 * returned. `role` is the caller's, which the middleware read, and `mayRead` whether the request's reader can read the
 * portal (for `reader` operations); the input arrives checked (the procedure's parser).
 */
export function procedureFor<I extends z.ZodType, O>(operation: Operation<I, O>) {
  const run = runOf(operation);
  return async (context: Context, role?: TeamRole | null, mayRead?: () => Promise<boolean>) => {
    const allowed = await authorize(operation, context, role, mayRead);
    return (input: z.infer<I>): Promise<O> => run(allowed, input);
  };
}

