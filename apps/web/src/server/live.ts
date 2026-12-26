import { INBOX_CHANNEL as CHANNEL, listen, type Prisma, prisma } from "@tuti/db";
import { log } from "@tuti/shared";

/**
 * Live updates for the support inbox (docs/plan.md, Support inbox, "Live"): a change commits with a
 * Postgres NOTIFY naming the project, the conversation and whose it is, never its content. Each app
 * instance keeps one LISTEN connection and passes each change only to the streams allowed to see it;
 * a stream's client then fetches what changed through the usual actions, so access is checked in
 * one place. NOTIFY reaches only those already listening, so a stream that (re)opens fetches anew.
 */

export type InboxChange = {
  projectId: string;
  conversationId: string;
  /** Its number, which the team's and the widget's streams pass on (inboxStream). */
  number?: number;
  /** No conversation changed: whose it is came online, which shows on these conversations of theirs alone (none, when they've never written). */
  online?: number[];
  /** Whose conversation: someone Tuti knows, or a signed-out visitor (their token's hash). */
  userId: string | null;
  visitorHash: string | null;
  /** Its address, with nobody Tuti knows: the widget's person signed in with it hears of it (widget-person.ts, hears). Left out where nobody's widget shows the change. */
  email?: string | null;
};

/** Tells live streams about a change, in the transaction that makes it (sent only once it commits). */
export async function notifyInbox(tx: Prisma.TransactionClient, change: InboxChange) {
  await tx.$executeRaw`SELECT pg_notify(${CHANNEL}, ${JSON.stringify(change)})`;
}

/** Tells live streams now, outside any transaction (someone came online: nothing to commit). */
export async function notifyInboxNow(change: InboxChange) {
  await prisma.$executeRaw`SELECT pg_notify(${CHANNEL}, ${JSON.stringify(change)})`;
}

/** `changed` gets the change, or nothing when what changed is unknown (the listener has just started listening). */
type Subscriber = { wants: (change: InboxChange) => boolean; changed: (change?: InboxChange) => void };

// One listener and one set of streams per instance: this module is in many of the server's bundles, each with its own copy
// (and kept across hot reloads in dev). `open` ends each open stream.
const state = globalThis as unknown as {
  tutiInbox?: { subscribers: Set<Subscriber>; open: Set<() => void>; stop: (() => Promise<void>) | null; listening: Promise<void> | null };
};
const inbox = (state.tutiInbox ??= { subscribers: new Set(), open: new Set(), stop: null, listening: null });
inbox.open ??= new Set(); // One a dev server kept from before it had `open`.

/** Tells one subscriber; its error (a stream closing as it's told) stays its own, so the others still hear. */
function tell(subscriber: Subscriber, change?: InboxChange) {
  try {
    subscriber.changed(change);
  } catch (error) {
    log.warn("A live stream couldn't take a change", { error });
  }
}

function received(payload: string) {
  let change: InboxChange;
  try {
    change = JSON.parse(payload) as InboxChange;
  } catch {
    return;
  }
  for (const subscriber of inbox.subscribers) {
    if (subscriber.wants(change)) {
      tell(subscriber, change);
    }
  }
}

/**
 * Calls `changed` for every change `wants` lets through, until the returned function is called.
 * Each time the listener starts listening (the instance's first stream, or after its connection
 * dropped), every stream hears of "a change", since what changed before then is unknown.
 */
export function subscribeInbox(wants: Subscriber["wants"], changed: Subscriber["changed"]): () => void {
  const subscriber = { wants, changed };
  inbox.subscribers.add(subscriber);
  void listening();
  return () => {
    inbox.subscribers.delete(subscriber);
  };
}

/** Starts the instance's listener if it hasn't started; resolves once it's first listening, with every stream told. */
export function listening(): Promise<void> {
  if (!inbox.listening) {
    inbox.listening = new Promise((resolve) => {
      inbox.stop = listen(CHANNEL, {
        onPayload: received,
        onListening: () => {
          inbox.subscribers.forEach((subscriber) => tell(subscriber));
          resolve();
        },
      });
    });
  }
  return inbox.listening;
}

/** Comments that keep proxies (Cloudflare closes idle connections after 100 seconds) from dropping a stream. */
export const KEEPALIVE_MS = 25_000;

/** Ends every open stream (the server is stopping: server/shutdown.ts); their clients open them again. */
export function endStreams() {
  inbox.open.forEach((end) => end());
}

/**
 * A Server-Sent Events response: `ready` once open (fetch the current state), `change` when there's
 * something new (`{ "conversation": <number> }` for one conversation, `{}` when it could be anything, `arrival`'s for someone who came online), and a comment every KEEPALIVE_MS, when `stillAllowed` is checked again (the stream
 * ends once it's false: signed out, token expired, taken off the team). Ends when the client goes.
 */
export function inboxStream(
  request: Request,
  {
    wants,
    stillAllowed,
    arrival = () => [{}],
    headers = {},
  }: { wants: Subscriber["wants"]; stillAllowed: () => Promise<boolean>; arrival?: (online: number[]) => object[]; headers?: Record<string, string> },
): Response {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const send = (text: string) => {
        if (open) {
          controller.enqueue(encoder.encode(text));
        }
      };
      const unsubscribe = subscribeInbox(wants, (change) => {
        const events = change?.online ? arrival(change.online) : [change?.number ? { conversation: change.number } : {}];
        events.forEach((data) => send(`event: change\ndata: ${JSON.stringify(data)}\n\n`));
      });
      const timer = setInterval(() => {
        void stillAllowed().then(
          (allowed) => (allowed ? send(": ping\n\n") : cleanup()),
          () => send(": ping\n\n"),
        );
      }, KEEPALIVE_MS);
      cleanup = () => {
        if (!open) {
          return;
        }
        open = false;
        inbox.open.delete(cleanup);
        clearInterval(timer);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Already cancelled by the client.
        }
      };
      inbox.open.add(cleanup);
      request.signal.addEventListener("abort", cleanup);
      send("retry: 3000\nevent: ready\ndata: {}\n\n");
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store, no-transform",
      // Proxies that buffer (nginx) pass it straight through.
      "x-accel-buffering": "no",
      ...headers,
    },
  });
}
