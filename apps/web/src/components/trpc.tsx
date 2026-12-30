"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, httpLink, splitLink, type TRPCClient, TRPCClientError } from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import { createContext, useContext, useState } from "react";
import superjson from "superjson";

import { PAGE_LANGUAGE_HEADER, splitLanguage } from "@/lib/language-addresses";
import { PREVIEW, WIDGET_PANEL, withBase } from "@/lib/portal-base";
import type { AppRouter } from "@/server/trpc/router";

const { TRPCProvider: Provider, useTRPC } = createTRPCContext<AppRouter>();

/** The procedures for React Query (`useQuery(trpc.aiFirst.get.queryOptions(…))`). */
export { useTRPC };

const ClientContext = createContext<TRPCClient<AppRouter> | null>(null);

/** Outside a provider: a client that fails only when it's called, so rendering never does (a page rendered on its own). */
const missing = new Proxy({} as TRPCClient<AppRouter>, {
  get: () => {
    throw new Error("The tRPC client is called outside a <TrpcProvider>");
  },
});

/** The plain client, for saves and uploads. Reading it never throws; calling it outside a provider does. */
export function useTRPCClient(): TRPCClient<AppRouter> {
  return useContext(ClientContext) ?? missing;
}

/** An input refused before the operation ran: tRPC's message is the schema's issues as JSON, so its first one. */
function firstIssue(message: string): { message?: unknown; path?: unknown } | null {
  try {
    const issues: unknown = JSON.parse(message);
    const first: unknown = Array.isArray(issues) ? issues[0] : null;
    return first && typeof first === "object" ? first : null;
  } catch {
    return null;
  }
}

function said(message: string) {
  const issue = firstIssue(message);
  return typeof issue?.message === "string" ? issue.message : message;
}

/** The input field a failed call is about, for a form to show it there: an OperationError's `field`, or an input's first issue's. */
export function errorField(error: unknown): string | undefined {
  if (!(error instanceof TRPCClientError)) return undefined;
  const field: unknown = (error.data as { field?: unknown } | undefined)?.field;
  const path = firstIssue(error.message)?.path;
  const key: unknown = typeof field === "string" ? field : Array.isArray(path) ? path[0] : undefined;
  return typeof key === "string" ? key : undefined;
}

/** A failed call's message, as the server said it (an OperationError's, or an input's first issue), for the form's error line; else (offline, a proxy's page) `otherwise`. */
export const errorMessage = (error: unknown, otherwise = "Something went wrong. Try again.") => (error instanceof TRPCClientError && error.shape ? said(error.message) : otherwise);

/**
 * As errorMessage, for a button with its own words for failing: a refusal says why (a 4xx, or a 502/503 the operation
 * chose); an unexpected failure (a 500, the router's "Something went wrong"), offline or a proxy's page is `otherwise`.
 */
export const refusalOr = (error: unknown, otherwise: string) =>
  error instanceof TRPCClientError && error.data?.httpStatus === 500 ? otherwise : errorMessage(error, otherwise);

/**
 * A call as the widget's person (server/trpc/context.ts): someone the customer's site signed in (their widget token), or
 * a signed-out visitor (their visitor token). Without either, the call is the page's cookie session, as any other.
 * Pass as the call's options: `client.votes.set.mutate(input, widgetCall(token))`.
 */
export const widgetCall = (token: string | null | undefined, visitor?: string | null) => ({
  context: { authorization: token ? `Widget ${token}` : visitor ? `Visitor ${visitor}` : undefined },
});

/**
 * A call that goes on its own, never batched with another's, so it never waits on another call's answer (the widget's
 * sign-in and sign-out: a question asked meanwhile mustn't hold who's signed in back). Pass as the call's options.
 */
export const alone = { context: { alone: true } };

/**
 * What the browser fetches or saves goes through /api/trpc (pages read on the server, server/trpc/server.ts). `base`:
 * where a portal is on its team's site (acme.com/portal), which forwards only its own path. A call with its own
 * `Authorization` (widgetCall), or `alone`, goes on its own, never batched with another's.
 */
export function TrpcProvider({ base = "", children }: { base?: string; children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } }));
  const [client] = useState(() => {
    const url = withBase(base, "/api/trpc");
    // The page's language, on a language's address only (/de/…, after the portal's base): every call says it
    // (PAGE_LANGUAGE_HEADER), since its own address isn't the page's; a save there keeps it as the reader's
    // (rememberPageLanguage). Read from the address as each call goes, so it's the page's now. The widget's panel says so
    // too (WIDGET_PANEL).
    // "Preview as a reader" (?preview=signed-out) too: every call from the page says so (PREVIEW.header, which proxy.ts sets
    // only on the page's own request), so its searches and answers are as people signed out see them. Trusted from the
    // browser: it can only ever show less.
    const said = (): Record<string, string> => {
      const path = window.location.pathname;
      const language = path.startsWith(base) ? splitLanguage(path.slice(base.length) || "/")?.code : undefined;
      const preview = new URLSearchParams(window.location.search).get(PREVIEW.param) === PREVIEW.value;
      // The widget's panel (WIDGET_PANEL): never the reader cookie's guest.
      const own = path.startsWith(base) ? path.slice(base.length) || "/" : "";
      const panel = (splitLanguage(own)?.path ?? own) === "/widget";
      return {
        ...(language && { [PAGE_LANGUAGE_HEADER]: language }),
        ...(preview && { [PREVIEW.header]: PREVIEW.value }),
        ...(panel && { [WIDGET_PANEL.header]: WIDGET_PANEL.value }),
      };
    };
    return createTRPCClient<AppRouter>({
      links: [
        splitLink({
          condition: (op) => typeof op.context.authorization === "string" || op.context.alone === true,
          true: httpLink({
            url,
            transformer: superjson,
            headers: ({ op }) => ({ ...said(), ...(typeof op.context.authorization === "string" && { authorization: op.context.authorization }) }),
          }),
          false: httpBatchLink({ url, transformer: superjson, headers: said }),
        }),
      ],
    });
  });
  return (
    <QueryClientProvider client={queryClient}>
      <Provider trpcClient={client} queryClient={queryClient}>
        <ClientContext value={client}>{children}</ClientContext>
      </Provider>
    </QueryClientProvider>
  );
}

type InOrder = <T>(save: () => Promise<T>) => Promise<T>;

/** Runs saves one at a time, in the order asked for, each after the one before it, failed or not. */
export function queue(): InOrder {
  let last: Promise<unknown> = Promise.resolve();
  return <T,>(save: () => Promise<T>): Promise<T> => {
    const run = last.then(save, save);
    last = run.catch(() => {});
    return run;
  };
}

/** The page's one queue (a settings page's SettingsPane gives it), so saves from different components land in order too. */
const InOrderContext = createContext<InOrder | null>(null);

/**
 * Gives `children` one queue for their saves (useInOrder), for as long as they're mounted: a page's, never the app's, so a
 * save that never settles holds back that page's later saves only, and the next page starts with a fresh queue.
 */
export function InOrderProvider({ children }: { children: React.ReactNode }) {
  const [inOrder] = useState(queue);
  return <InOrderContext value={inOrder}>{children}</InOrderContext>;
}

/**
 * Saves one at a time, in the order they're asked for, as server actions ran: tRPC mutations otherwise overlap, and a
 * later save could land before an earlier one and be overwritten by it. One queue for the page (InOrderProvider, in SettingsPane), so a
 * component's save and another's on the same page (a model typed for Checks, then the Checks switch) keep their order;
 * outside one, the component's own. A save waits for the one before it, which may have failed.
 */
export function useInOrder(): InOrder {
  const shared = useContext(InOrderContext);
  const [own] = useState(queue);
  return shared ?? own;
}
