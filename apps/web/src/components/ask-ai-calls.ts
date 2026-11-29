"use client";

import { TRPCClientError } from "@trpc/client";
import { useMemo } from "react";

import { useTRPCClient, widgetCall } from "@/components/trpc";
import type { WidgetAuth } from "@/server/widget-person";

/**
 * "Ask AI" on the portal and in the widget (readerDocs.* through /api/trpc): asking, rating an answer, and passing it to a
 * person, as the page's reader (its cookies); "Ask a person" in the widget as whoever the panel says is here (`who`).
 * Each answers what it did or `{ error }` with the server's refusal (and its `code`); a call that didn't get an answer
 * (offline) throws, as before.
 */
/**
 * Ask AI's calls go one at a time, across every hook on the page, as server actions did: a first-time reader's two
 * questions sent together would each get a reader cookie of their own, and the answer whose cookie lost couldn't be
 * followed up or passed to a person.
 */
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(call: () => Promise<T>): Promise<T> {
  const next = queue.then(call, call);
  queue = next.catch(() => {});
  return next;
}

export function useAskAi() {
  const client = useTRPCClient();
  return useMemo(() => {
    const refused = (error: unknown): { error: string; code?: string } => {
      if (error instanceof TRPCClientError && error.shape) {
        return { error: error.message, code: (error.data as { code?: string } | undefined)?.code };
      }
      throw error;
    };
    return {
      askDocs: (project: string, question: string, from: "portal" | "widget" = "portal", followUpTo?: string) =>
        inOrder(() => client.readerDocs.ask.mutate({ project, q: question, from, followUpTo: followUpTo ?? undefined })).catch(refused),
      rateDocsAnswer: (project: string, questionId: string, helpful: boolean): Promise<{ error?: string }> =>
        inOrder(() => client.readerDocs.rate.mutate({ project, questionId, helpful })).then(() => ({}), refused),
      escalateDocs: (project: string, questionId: string, email: string, note: string, from: "portal" | "widget" = "portal", who: WidgetAuth = {}) =>
        inOrder(() => client.readerDocs.escalate.mutate({ project, questionId, email, note, from }, widgetCall(who.token, who.visitor))).catch(refused),
    };
  }, [client]);
}
