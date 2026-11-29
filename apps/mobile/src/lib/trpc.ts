import { createTRPCClient, httpLink, type TRPCClient } from "@trpc/client";
import type { AppRouter } from "@tuti/web-router";
import superjson from "superjson";

/**
 * The web app's tRPC router (/api/trpc), typed from its source: `@tuti/web-router` is a type-only path to the web app's
 * router (tsconfig.json), erased from the bundle, so nothing of the web app runs here. The session's token counts on
 * /api/trpc only with the `Tuti-Client` header, which pages never send (the web app's server/trpc/context.ts).
 */
export type Trpc = TRPCClient<AppRouter>;

/** The header that makes the session's bearer token count on /api/trpc. */
export const CLIENT_HEADER = "Tuti-Client";

/** The router as the session's teammate. A 401 means the session is over (signed out elsewhere, expired): `onUnauthorized` signs out here too. */
export function createTrpc(session: { server: string; token: string }, onUnauthorized: () => void, fetchFn: typeof fetch = fetch): Trpc {
  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: `${session.server}/api/trpc`,
        transformer: superjson,
        headers: () => ({ authorization: `Bearer ${session.token}`, [CLIENT_HEADER]: "mobile" }),
        fetch: async (url, init) => {
          // No cookie jar: a session goes only where the app puts it (the bearer token).
          const response = await fetchFn(url, { ...(init as RequestInit), credentials: "omit" });
          if (response.status === 401) {
            onUnauthorized();
          }
          return response;
        },
      }),
    ],
  });
}
