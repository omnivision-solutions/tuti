import { createTRPCClient, httpLink, type TRPCClient, TRPCClientError } from "@trpc/client";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@tuti/web-router";
import superjson, { deserialize, serialize, type SuperJSONResult } from "superjson";

import { ApiError } from "./api";
import { hostOf } from "./server";

/**
 * The web app's tRPC router (/api/trpc), typed from its source: `@tuti/web-router` is a type-only path to the web app's
 * router (tsconfig.json), erased from the bundle, so nothing of the web app runs here. The session's token counts on
 * /api/trpc only with the `Tuti-Client` header, which pages never send (the web app's server/trpc/context.ts).
 */
export type Trpc = TRPCClient<AppRouter>;

/** The router as the teammate, in the project they chose: what a screen's calls go through, each naming `project`. */
export type Client = { trpc: Trpc; project: string | undefined };

/**
 * An answer as the app reads it: as the web app does (superjson), but with each date as its ISO string, as the REST API
 * gave it and as it's kept on the phone. Dates in arrays and plain objects; a Map or Set is left as superjson gives it.
 */
export type Json<T> = T extends Date
  ? string
  : T extends ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>
    ? T
    : T extends readonly (infer U)[]
      ? Json<U>[]
      : T extends object
        ? { [K in keyof T]: Json<T[K]> }
        : T;

/** Each date in an answer, through its arrays and plain objects, as its ISO string (`Json`). */
export function isoDates(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map(isoDates);
  }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, isoDates(inner)]));
  }
  return value;
}

/** What each procedure answers (dates as ISO strings), and takes: `Outputs["account"]["projects"]`. */
export type Outputs = Json<inferRouterOutputs<AppRouter>>;
export type Inputs = inferRouterInputs<AppRouter>;

/** The header that makes the session's bearer token count on /api/trpc, and on the live stream. */
export const CLIENT_HEADER = "Tuti-Client";

/** The project's live stream (/api/live), the session sent as the router takes it: its token with CLIENT_HEADER, the project in the query. */
export const liveRequest = (session: { server: string; token: string; project?: string }) => ({
  url: `${session.server}/api/live?project=${encodeURIComponent(session.project ?? "")}`,
  headers: { accept: "text/event-stream", authorization: `Bearer ${session.token}`, [CLIENT_HEADER]: "mobile" },
});

/** The router as the session's teammate. A 401 means the session is over (signed out elsewhere, expired): `onUnauthorized` signs out here too. */
export function createTrpc(session: { server: string; token: string }, onUnauthorized: () => void, fetchFn: typeof fetch = fetch): Trpc {
  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: `${session.server}/api/trpc`,
        // Both ways as the web app's client; an answer's dates then as their ISO strings (Json).
        transformer: { input: superjson, output: { serialize, deserialize: (data: SuperJSONResult) => isoDates(deserialize(data)) } },
        headers: () => ({ authorization: `Bearer ${session.token}`, [CLIENT_HEADER]: "mobile" }),
        fetch: async (url, init) => {
          let response: Response;
          try {
            // No cookie jar: a session goes only where the app puts it (the bearer token).
            response = await fetchFn(url, { ...(init as RequestInit), credentials: "omit" });
          } catch {
            throw new ApiError(0, "unreachable", `Couldn't reach ${hostOf(String(url))}. Check the address and your connection.`);
          }
          // Not JSON: not a Tuti server's answer (a Wi-Fi login page, a proxy, the wrong address), as the REST client says.
          if (!(response.headers.get("content-type") ?? "").includes("json")) {
            throw new ApiError(response.status, "not_tuti", `${hostOf(String(url))} didn't answer like a Tuti server (${response.status}). Check the address and your connection.`);
          }
          if (response.status === 401) {
            onUnauthorized();
          }
          return response;
        },
      }),
    ],
  });
}

/**
 * A call through the router, failing as the REST client's calls do (an ApiError, so `isOffline` and a 401's handling read
 * it the same): no answer is `unreachable`, a page that isn't Tuti's `not_tuti`, a refusal its status, code and message.
 */
export function viaTrpc<T>(call: Promise<T>): Promise<Json<T>> {
  return (call as Promise<Json<T>>).catch((error: unknown) => {
    if (error instanceof TRPCClientError) {
      if (error.cause instanceof ApiError) {
        throw error.cause;
      }
      const data = error.data as { code?: string; httpStatus?: number } | undefined;
      throw new ApiError(data?.httpStatus ?? 0, data?.code ?? "unknown", error.message);
    }
    throw error;
  });
}
