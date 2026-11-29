import { createTRPCClient, httpLink, type TRPCClient, TRPCClientError } from "@trpc/client";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "@tuti/web-router";
import superjson, { serialize } from "superjson";

import { ApiError } from "./api";
import { hostOf } from "./server";

/**
 * The web app's tRPC router (/api/trpc), typed from its source: `@tuti/web-router` is a type-only path to the web app's
 * router (tsconfig.json), erased from the bundle, so nothing of the web app runs here. The session's token counts on
 * /api/trpc only with the `Tuti-Client` header, which pages never send (the web app's server/trpc/context.ts).
 */
export type Trpc = TRPCClient<AppRouter>;

/**
 * An answer as the app reads it: JSON, as the REST API gave it and as it's kept on the phone, so a date is its ISO
 * string (the router's types say Date: what the operation's run returns, which superjson would carry as one).
 */
export type Json<T> = T extends Date ? string : T extends readonly (infer U)[] ? Json<U>[] : T extends object ? { [K in keyof T]: Json<T[K]> } : T;

/** What each procedure answers (as JSON), and takes: `Outputs["account"]["projects"]`. */
export type Outputs = Json<inferRouterOutputs<AppRouter>>;
export type Inputs = inferRouterInputs<AppRouter>;

/** The header that makes the session's bearer token count on /api/trpc. */
export const CLIENT_HEADER = "Tuti-Client";

/** The router as the session's teammate. A 401 means the session is over (signed out elsewhere, expired): `onUnauthorized` signs out here too. */
export function createTrpc(session: { server: string; token: string }, onUnauthorized: () => void, fetchFn: typeof fetch = fetch): Trpc {
  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: `${session.server}/api/trpc`,
        // Inputs as the router reads them; answers as their JSON (superjson's `json`, where a date is its ISO string).
        transformer: { input: superjson, output: { serialize, deserialize: (data: { json: unknown }) => data.json } },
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
