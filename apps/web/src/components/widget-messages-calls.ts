"use client";

import { TRPCClientError } from "@trpc/client";
import { useMemo } from "react";

import { useTRPCClient, widgetCall } from "@/components/trpc";
import type { WidgetAuth } from "@/server/widget-person";

/** The marks as seen on their way: a list read meanwhile, from whichever view, waits for them, so its unseen count is never the one from before. */
let marking: Promise<unknown> = Promise.resolve();

/**
 * The widget's Messages calls (widgetMessages.* through /api/trpc), as whoever the panel says is here: the widget's
 * person by their token, else a visitor by theirs (the portal's own signed-in reader by its cookie, ahead of a visitor
 * token, as the context orders them). Each answers what it did or `{ error }` with the server's refusal; a call that
 * didn't get an answer (offline) throws, as before.
 */
export function useMessages() {
  const client = useTRPCClient();
  return useMemo(() => {
    /** The server's refusal, as the panel shows it; anything else (no answer) is thrown on. */
    const refused = (error: unknown): { error: string; code?: string } => {
      if (error instanceof TRPCClientError && error.shape) {
        return { error: error.message, code: (error.data as { code?: string } | undefined)?.code };
      }
      throw error;
    };
    const as = (auth: WidgetAuth) => widgetCall(auth.token, auth.visitor);
    return {
      widgetHere: (project: string, auth: WidgetAuth) => client.widgetMessages.here.mutate({ project }, as(auth)).catch(refused),
      /** `expired`: a visitor token that no longer checks out (Messages on, so it's not just off for now): the panel forgets it. */
      widgetConversations: async (project: string, auth: WidgetAuth) => {
        await marking;
        return client.widgetMessages.list.query({ project }, as(auth)).catch((error: unknown) => {
          const { error: message, code } = refused(error);
          return auth.visitor && code === "unauthorized" ? { error: message, expired: true as const } : { error: message };
        });
      },
      /** `markSeen`: the panel shows it, so the team's replies are seen (a save of its own, beside the read, whose answer has nothing it changes). */
      widgetConversation: (project: string, auth: WidgetAuth, number: number, markSeen = true) => {
        if (markSeen) {
          // Not one of theirs, or Messages off: the read says so.
          const before = marking;
          const seen = client.widgetMessages.seen.mutate({ project, number }, as(auth)).catch(() => {});
          // One that never answers (a connection gone quiet) holds the list up for 3 seconds at most.
          marking = Promise.race([seen, new Promise((resolve) => setTimeout(resolve, 3_000))]).then(() => before);
        }
        return client.widgetMessages.get.query({ project, number }, as(auth)).catch(refused);
      },
      widgetStartConversation: (project: string, auth: WidgetAuth, text: string, email?: string, attachments: string[] = []) =>
        client.widgetMessages.start.mutate({ project, text, email, attachments }, as(auth)).catch(refused),
      widgetUploadAttachment: (project: string, auth: WidgetAuth, file: { filename: string; contentType: string; size: number }) =>
        client.widgetMessages.upload.mutate({ project, ...file }, as(auth)).catch(refused),
      widgetSendMessage: (project: string, auth: WidgetAuth, number: number, text: string, attachments: string[] = []) =>
        client.widgetMessages.send.mutate({ project, number, text, attachments }, as(auth)).catch(refused),
      widgetAskPerson: (project: string, auth: WidgetAuth, number: number) => client.widgetMessages.askPerson.mutate({ project, number }, as(auth)).catch(refused),
      /** `code` "unauthorized": someone the widget doesn't know (a visitor, where guests are off), who signs in to do it. */
      widgetConfirmCard: (project: string, auth: WidgetAuth, number: number, message: string) =>
        client.widgetMessages.confirm.mutate({ project, number, message }, as(auth)).catch(refused),
    };
  }, [client]);
}

export type MessagesCalls = ReturnType<typeof useMessages>;
