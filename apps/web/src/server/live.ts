import { INBOX_CHANNEL as CHANNEL, listen, type Prisma, prisma } from "@tuti/db";
import { log } from "@tuti/shared";
import { randomUUID } from "node:crypto";

/**
 * Live updates for the support inbox (docs/plan.md, Support inbox, "Live"): a change commits with a
 * Postgres NOTIFY naming the project, the conversation and whose it is, never its content. Each app
 * instance keeps one LISTEN connection and passes each change only to the streams allowed to see it;
 * a stream's client then fetches what changed through the usual actions, so access is checked in
 * one place. NOTIFY reaches only those already listening, so a stream that (re)opens fetches anew,
 * unless it's told that what its page was rendered from has been changed by nothing since (heardUntil).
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
  tutiInbox?: {
    subscribers: Set<Subscriber>;
    open: Set<() => void>;
    stop: (() => Promise<void>) | null;
    listening: Promise<void> | null;
    /** The last changes heard, oldest first, each under a random mark; first, the start of listening (no change). Null while not listening. */
    heard?: { mark: string; change?: InboxChange }[] | null;
  };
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

/** How many changes `heard` keeps, the whole server's: far more than come between a page's render and its stream. */
const HEARD = 1000;

/**
 * Where the instance's listener is now: the mark of the last thing it heard, or undefined while it isn't listening. Taken
 * before a page's first read (server/trpc/server.ts) and handed back as its stream opens (inboxStream's `heard`): a change
 * is heard only once it's committed, so the page's reads have every change up to the mark. No clocks, and it says nothing
 * of how much was heard.
 */
export const heardUntil = () => inbox.heard?.at(-1)?.mark;

/**
 * Whether nothing `wants` lets through was heard since `mark`. False when that's unknown: another instance's mark, one from
 * before the listener (re)started, or too old.
 */
function nothingSince(mark: string | null | undefined, wants: Subscriber["wants"]) {
  const at = inbox.heard?.findIndex((heard) => heard.mark === mark) ?? -1;
  return at >= 0 && !inbox.heard!.slice(at + 1).some(({ change }) => wants(change!));
}

function received(payload: string) {
  let change: InboxChange;
  try {
    change = JSON.parse(payload) as InboxChange;
  } catch {
    return;
  }
  if (inbox.heard && inbox.heard.push({ mark: randomUUID(), change }) > HEARD) {
    inbox.heard.shift();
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
        onDrop: () => {
          inbox.heard = null;
        },
        onListening: () => {
          inbox.heard = [{ mark: randomUUID() }];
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
 * A Server-Sent Events response: `ready` once open (fetch the current state; with `{ "current": true }`, what was read after
 * `heard`, a heardUntil, still is), `change` when there's
 * something new (`{ "conversation": <number> }` for one conversation, `{}` when it could be anything, `arrival`'s for someone who came online), and a comment every KEEPALIVE_MS, when `stillAllowed` is checked again (the stream
 * ends once it's false: signed out, token expired, taken off the team). Ends when the client goes.
 */
export function inboxStream(
  request: Request,
  {
    wants,
    stillAllowed,
    arrival = () => [{}],
    heard,
    headers = {},
  }: { wants: Subscriber["wants"]; stillAllowed: () => Promise<boolean>; arrival?: (online: number[]) => object[]; heard?: string | null; headers?: Record<string, string> },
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
      // Subscribed above, so a change from here on is sent: none falls between.
      send(`retry: 3000\nevent: ready\ndata: ${nothingSince(heard, wants) ? '{"current":true}' : "{}"}\n\n`);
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
