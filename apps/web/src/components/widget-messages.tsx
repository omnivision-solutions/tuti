"use client";

import { cn } from "cn";
import { CheckIcon, MessageCircleIcon, SquarePenIcon, ThumbsDownIcon, ThumbsUpIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { flushSync } from "react-dom";
import { type ReactNode, type Ref, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { MAX_MESSAGE_LENGTH } from "@tuti/shared/collections";
import { z } from "zod";

import { AttachButton, type StartUpload, UploadList, useUploads } from "@/components/attachment-uploads";
import { AnswerSources } from "@/components/docs-answer";
import { MessageAttachments } from "@/components/inbox/message-attachments";
import { MessageText } from "@/components/inbox/message-text";
import { usePortalHref } from "@/components/portal-base";
import { useScrollToEnd } from "@/components/scroll-to-end";
import { SendError } from "@/components/send-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { FloatingPill, signInTo, useWidgetSignIn } from "@/components/widget-feedback";
import { EmptyState } from "@/components/empty-state";
import { PortalAvatar } from "@/components/portal-avatar";
import { FAILED, ListStatus, LOADING } from "@/components/widget-list-status";
import { backAtParts, replyTimeUnit, replyWhere, subjectFrom, timeAgo } from "@/lib/format";
import { useLocale, useTranslations } from "next-intl";
import { keepFocus } from "@/lib/keep-focus";
import { listKeyDown, listPaste } from "@/lib/list-typing";
import { askedBy, loadOrder } from "@/lib/load-order";
import { WIDGET_ROW } from "@/lib/portal-look";
import { widgetSourceHref } from "@/lib/widget-docs";
import { WIDGET_SHOWN_MESSAGE, WIDGET_UNSEEN_MESSAGES } from "@/lib/widget-messages";
import { WidgetBar } from "@/components/widget-bar";
import { moveScreen, tellConversation, useConversationOpen } from "@/components/widget-screen";
import { useAskAi } from "@/components/ask-ai-calls";
import { type MessagesCalls, useMessages } from "@/components/widget-messages-calls";
import type { WidgetAuth } from "@/server/widget-person";

/** How often an open Messages tab checks for replies when its live stream can't stay open. */
const POLL_MS = 10_000;

type View = { kind: "list" } | { kind: "new" } | { kind: "conversation"; number: number };
type Listed = Extract<Awaited<ReturnType<MessagesCalls["widgetConversations"]>>, { conversations: unknown }>["conversations"];
type Opened = Extract<Awaited<ReturnType<MessagesCalls["widgetConversation"]>>, { messages: unknown }>;
type Message = Opened["messages"][number];
type Visitor = { token: string; email: string };

/** Tells the page how many of the team's messages they haven't seen (the launcher's dot, Tuti.unseen). */
const tellPage = (count: number) => window.parent.postMessage({ type: WIDGET_UNSEEN_MESSAGES, count }, "*");

/**
 * A signed-out visitor's token and email, in the panel's own storage: partitioned per embedding
 * site, so the customer's page can't read it. The token expires by itself after 30 days. Kept in
 * memory too, so where storage is blocked or full they're still a visitor for this page view.
 */
export const visitorStore = {
  key: (projectSlug: string) => `tuti:visitor:${projectSlug}`,
  memory: new Map<string, string>(),
  listeners: new Set<() => void>(),
  read(projectSlug: string): string | null {
    const key = visitorStore.key(projectSlug);
    try {
      return window.localStorage.getItem(key) ?? visitorStore.memory.get(key) ?? null;
    } catch {
      return visitorStore.memory.get(key) ?? null;
    }
  },
  write(projectSlug: string, visitor: Visitor | null) {
    const key = visitorStore.key(projectSlug);
    if (visitor) {
      visitorStore.memory.set(key, JSON.stringify(visitor));
    } else {
      visitorStore.memory.delete(key);
    }
    try {
      if (visitor) {
        window.localStorage.setItem(key, JSON.stringify(visitor));
      } else {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Storage blocked or full: the copy in memory lasts this page view.
    }
    visitorStore.listeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void) {
    visitorStore.listeners.add(listener);
    return () => visitorStore.listeners.delete(listener);
  },
};

export function useVisitor(projectSlug: string): Visitor | null {
  const raw = useSyncExternalStore(visitorStore.subscribe, () => visitorStore.read(projectSlug), () => null);
  return useMemo(() => {
    try {
      const parsed = raw ? (JSON.parse(raw) as Partial<Visitor>) : null;
      return typeof parsed?.token === "string" && typeof parsed.email === "string" ? (parsed as Visitor) : null;
    } catch {
      return null;
    }
  }, [raw]);
}

/**
 * The widget's Messages tab: someone's conversations with the team. Signed in by the customer's
 * page (Tuti.identify) or on the portal itself (`portalSignedIn`); signed out, they give their
 * email once they press Send on their first message, and the panel keeps a visitor token to show them their conversations: a
 * list of who answered and the latest line, New message floating over it; none yet, "No messages yet". One opened has its own header
 * in place of the tab's (WidgetBar: Back to the list, "Messages", Close) and no tab bar, as the panel's other screens under a tab. With AI first
 * (Settings → Tuti AI → Answers), a new conversation is the AI's first (server/ai-turn.ts): its answers come in the thread, with Ask a person under them.
 * With `newMessage` (what heads it), it's a new message's own screen (`new` in the panel's address, from Home or the list):
 * the box at its bottom, and once sent the conversation opens in Messages.
 */
export function WidgetMessages({
  projectSlug,
  projectName,
  portalSignedIn,
  portalReader,
  conversation,
  newMessage,
}: {
  projectSlug: string;
  /** Who a conversation nobody's answered yet is with. */
  projectName: string;
  portalSignedIn: boolean;
  /** Their account's id, signed in on the portal itself: without it, what they send shows only once it's saved (`owner`). */
  portalReader: string | null;
  /** A conversation to open first (a new message sent, or an article opened from its AI answer going back to it); one not theirs says so, as any. */
  conversation?: number;
  newMessage?: ReactNode;
}) {
  const t = useTranslations("widget");
  const router = useRouter();
  const at = usePortalHref();
  // Sent from a new message's screen: its conversation, in Messages (in place of the screen, which is done).
  const openStarted = (number: number) => {
    if (newMessage) {
      router.replace(at(`/widget?tab=messages&conversation=${number}`));
    }
  };
  const { signedIn, error, known: pageAnswered, pending: pageSigningIn } = useWidgetSignIn(projectSlug, !portalSignedIn);
  const visitor = useVisitor(projectSlug);
  const token = signedIn?.token ?? null;
  // The page signed out whoever was here: the team's messages to them aren't anyone's now (their
  // counts stopped with their Messages, so this is the page's last word; a visitor's own come after).
  // Not when this frame's own exchange failed: another panel may have the page's person, and their count.
  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (signedIn) {
      wasSignedIn.current = true;
    } else if (wasSignedIn.current && !portalSignedIn && !error) {
      wasSignedIn.current = false;
      tellPage(0);
    }
  }, [signedIn, portalSignedIn, error]);
  // Signed in on the portal in another tab since this panel loaded: the server knows them by its cookie now.
  const [signedInSince, setSignedInSince] = useState(false);
  const known = portalSignedIn || !!signedIn || signedInSince;
  // The conversation someone signed out just started, to open once they're a visitor.
  const [started, setStarted] = useState<number | null>(null);

  // Signed in now: whoever had this browser before as a visitor isn't who's here.
  useEffect(() => {
    if (known && visitor) {
      visitorStore.write(projectSlug, null);
    }
  }, [known, visitor, projectSlug]);

  const auth = useMemo<WidgetAuth>(() => (known ? { token } : { visitor: visitor?.token ?? null }), [known, token, visitor?.token]);
  // What their list says to screen readers (loading, or that it couldn't load).
  const [listStatus, setListStatus] = useState("");
  // Until the page says who's here, nobody writes as a visitor, new or returning: someone it's about
  // to sign in would write in a conversation they'd lose sight of once it does.
  const waiting = !known && !pageAnswered;
  // A sign-in that came later, still being traded: what's on screen stays (with anything typed), but can't be sent.
  const signingIn = !known && pageSigningIn;
  // Whose view is shown (Messages' own key below; "first" for someone new writing their first message), none while waiting.
  const person = waiting ? null : !known && !visitor ? "first" : auth.token && signedIn ? `user:${signedIn.id}` : (auth.visitor ?? "portal");
  // The same, naming the account signed in on the portal (none known where they signed in there since: `signedInSince`), and a
  // visitor by their token's signature, which isn't enough to be them. As whom the calls go: a token first (`auth`).
  const owner = person !== "portal" ? (auth.visitor ? `visitor:${auth.visitor.split(".").at(-1)}` : person) : portalReader ? `portal:${portalReader}` : null;
  // The conversation in the address is for the view it first opens in too: not someone signed in after.
  const [conversationFor, setConversationFor] = useState<string | null>(null);
  if (conversation && person !== null && conversationFor === null) {
    setConversationFor(person);
  }
  // The page signing someone in or out swaps what's here for another person's (or disables it while it's
  // traded): if that took the focus from something here, it stays with Messages, not lost to the panel's
  // body. Only while the panel has the focus: someone working on the customer's page keeps it there.
  const root = useRef<HTMLDivElement>(null);
  // What has the focus in Messages; none once it's gone elsewhere (not when it's removed or disabled here).
  const lastFocused = useRef<Element | null>(null);
  useEffect(() => {
    const was = lastFocused.current;
    if (was && (!was.isConnected || was.matches(":disabled"))) {
      keepFocus(was, root.current);
    }
  }, [auth, signingIn]);
  // Back from a new message to "No messages yet" (someone signed out, new here): the focus on New message, as the list's.
  // Once the page has said who's here (till then, no button to focus).
  const firstPill = useRef<HTMLButtonElement>(null);
  const backFromNew = useRef(false);
  const composing = !!newMessage;
  // An open conversation's header, in place of the tab's (the page's, which goes with the tab bar: useConversationOpen): from
  // the start where the address opens one, so the tab's never shows first. Here, not in the conversation: above what's said
  // about signing in, and outside what that disables (its Close). Not under a new message's own (one just sent, open in
  // place until the address is its conversation's). Back is the list in place; before Messages is there, its address.
  const messages = useRef<{ back: () => void }>(null);
  const bar = useConversationOpen(conversation !== undefined) && !composing && (
    <WidgetBar
      back={at("/widget?tab=messages")}
      onBack={waiting ? undefined : () => moveScreen("back", () => messages.current?.back())}
      backLabel={t("messages")}
      title={t("messages")}
    />
  );
  useLayoutEffect(() => {
    tellConversation({ told: !waiting });
    return () => tellConversation({ told: false });
  }, [waiting]);
  useEffect(() => {
    if (composing) {
      return () => {
        backFromNew.current = true;
      };
    }
  }, [composing]);
  useEffect(() => {
    if (!backFromNew.current || composing || waiting) {
      return;
    }
    backFromNew.current = false;
    // Unless it's gone elsewhere: out of the panel (the customer's page), or here other than on the panel's body, Messages
    // itself, or the Back link it came by (going as the screen moves).
    const active = document.activeElement;
    if (firstPill.current && document.hasFocus() && (active === document.body || active === root.current || (active?.closest("[data-widget-scroll]") && !root.current?.contains(active)))) {
      firstPill.current.focus();
    }
  });
  const status = <ListStatus text={waiting ? LOADING : listStatus} />;
  const rootProps = {
    ref: root,
    tabIndex: -1,
    role: "region",
    "aria-label": t("messages"),
    onFocus: (event: React.FocusEvent) => {
      lastFocused.current = event.target;
    },
    onBlur: (event: React.FocusEvent) => {
      const to = event.relatedTarget;
      if (!(to && root.current?.contains(to)) && event.target.isConnected && !event.target.matches(":disabled")) {
        lastFocused.current = null;
      }
    },
  };
  if (waiting) {
    return (
      <div {...rootProps} className="flex flex-1 flex-col gap-3 outline-none">
        {/* A conversation's (the address's) is its header until then, as while it loads. Before the status, as once
            loaded: the status keeps its place among them, so it's the same one and says "Loading" once. */}
        {bar}
        {status}
        {/* A new message's screen laid out as it will be, so its heading doesn't move down once it's loaded. */}
        {!bar && (newMessage ? (
          <NewMessageScreen intro={newMessage}>{NEW_MESSAGE_SKELETON}</NewMessageScreen>
        ) : (
          <>
            <ListSkeleton />
            <NewMessagePill disabled />
          </>
        ))}
      </div>
    );
  }
  // The page signed someone in but their token didn't trade: say so, or they'd write as a visitor not knowing why.
  const failed = error && !known && <p className="text-sm text-destructive">{error}</p>;
  const view =
    !known && !visitor && !newMessage ? (
      // Signed out, with none yet: "No messages yet", the sign-in line and New message (not a form).
      <div className="flex flex-1 flex-col gap-4">
        <NoMessages signIn />
        <NewMessagePill ref={firstPill} />
      </div>
    ) : !known && !visitor ? (
      <FirstMessage
        projectSlug={projectSlug}
        intro={newMessage!}
        onStarted={(number) => {
          setStarted(number);
          openStarted(number);
        }}
        onSignedIn={(number) => {
          setStarted(number);
          setSignedInSince(true);
          openStarted(number);
        }}
      />
    ) : (
      // Someone else here: their own Messages, from their list. The same person signed in again (a view asking the
      // page for its token, as this one does as it opens) has a new token but keeps what's open here.
      <Messages
        key={person}
        owner={owner}
        ref={messages}
        projectSlug={projectSlug}
        auth={auth}
        projectName={projectName}
        visitorEmail={known ? null : visitor!.email}
        opened={(known && !signedInSince ? null : started) ?? (conversationFor === person ? conversation : null) ?? null}
        intro={newMessage}
        onStarted={openStarted}
        onNewVisitor={(number) => {
          setStarted(number);
          openStarted(number);
        }}
        onStatus={setListStatus}
      />
    );
  return (
    // The panel's height at least, so a conversation's reply box is at its bottom. Under a conversation's header, the
    // 16px a new message's has under its own (the panel's gap).
    <div {...rootProps} className="flex flex-1 flex-col gap-3 outline-none [&>header]:mb-1">
      {bar}
      {status}
      {failed}
      {signingIn && <p className="text-sm text-muted-foreground">{t("signingIn")}</p>}
      {/* No box of its own: a fieldset's content doesn't grow with it, and the conversation must, to keep its reply box at the bottom. */}
      <fieldset disabled={signingIn} className="contents">
        {view}
      </fieldset>
    </div>
  );
}

function Messages({
  ref,
  projectSlug,
  owner,
  auth,
  projectName,
  visitorEmail,
  opened,
  intro,
  onStarted,
  onNewVisitor,
  onStatus,
}: {
  /** Back from the open conversation to the list (its header's, which WidgetMessages shows). */
  ref: Ref<{ back: () => void }>;
  projectSlug: string;
  /** Who what they send is kept under till it's saved (sentStore): theirs alone. Null, not known: it's shown once it's saved. */
  owner: string | null;
  auth: WidgetAuth;
  projectName: string;
  visitorEmail: string | null;
  opened: number | null;
  /** A new message's own screen, headed by this. */
  intro?: ReactNode;
  /** A conversation started here. */
  onStarted: (number: number) => void;
  /** Their token had expired, so starting a conversation made them a new visitor: open it once they are. */
  onNewVisitor: (number: number) => void;
  onStatus: (text: string) => void;
}) {
  const [view, setView] = useState<View>(opened ? { kind: "conversation", number: opened } : intro ? { kind: "new" } : { kind: "list" });
  // The address opening a new message's screen (from the list), or leaving it unsent (Back): shown in place, the focus
  // staying in Messages; one sent leaves its conversation open as the address catches up.
  const [composing, setComposing] = useState(!!intro);
  // Back from a new message to the list: the focus on its Send us a message, as it was before.
  const [backToList, setBackToList] = useState(false);
  if (composing !== !!intro) {
    setComposing(!!intro);
    if (intro) {
      setView({ kind: "new" });
    } else if (view.kind === "new") {
      setView({ kind: "list" });
      setBackToList(true);
    }
  }
  useImperativeHandle(ref, () => ({ back: () => setView({ kind: "list" }) }), []);
  const live = useLive(projectSlug, auth);
  useHere(projectSlug, auth);
  if (view.kind === "new") {
    return (
      <NewConversation
        projectSlug={projectSlug}
        auth={auth}
        visitorEmail={visitorEmail}
        intro={intro}
        onStarted={(number) => {
          setView({ kind: "conversation", number });
          onStarted(number);
        }}
        onNewVisitor={onNewVisitor}
      />
    );
  }
  if (view.kind === "conversation") {
    return <Conversation key={view.number} projectSlug={projectSlug} auth={auth} live={live} number={view.number} owner={owner} />;
  }
  return (
    <ConversationList
      projectSlug={projectSlug}
      auth={auth}
      projectName={projectName}
      signIn={visitorEmail !== null}
      live={live}
      onStatus={onStatus}
      focusNewMessage={backToList}
      onOpen={(number) => moveScreen("forward", () => setView({ kind: "conversation", number }))}
    />
  );
}

/** While their Messages is on screen, tells the team they're here (now, then every minute); a hidden panel doesn't. */
function useHere(projectSlug: string, auth: WidgetAuth) {
  const { widgetHere } = useMessages();
  const shown = useShown();
  useEffect(() => {
    if (!shown) {
      return;
    }
    const here = () => void widgetHere(projectSlug, auth).catch(() => {});
    here();
    const timer = setInterval(here, 60_000);
    return () => clearInterval(timer);
  }, [widgetHere, projectSlug, auth, shown]);
}

/**
 * Whether the panel is on screen: the page's script says when it opens and closes the floating one
 * (an inline panel, or one just opened, is shown), and again when the panel says it's ready. A hidden
 * panel keeps its place but sees nothing. Heard from the start, not once a view that asks mounts:
 * closed while it was still loading is closed.
 */
const shownStore = {
  shown: true,
  listeners: new Set<() => void>(),
  subscribe(listener: () => void) {
    shownStore.listeners.add(listener);
    return () => shownStore.listeners.delete(listener);
  },
};
if (typeof window !== "undefined") {
  window.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as { type?: unknown; shown?: unknown } | null;
    if (event.source === window.parent && data?.type === WIDGET_SHOWN_MESSAGE && typeof data.shown === "boolean") {
      shownStore.shown = data.shown;
      shownStore.listeners.forEach((listener) => listener());
    }
  });
}

function useShown(): boolean {
  return useSyncExternalStore(shownStore.subscribe, () => shownStore.shown, () => true);
}

/** The live stream's state: whether it's open, and a count of the changes (and reconnects) it reported. */
type Live = { connected: boolean; version: number };

/**
 * Their changes as they happen (/api/widget/live, server/live.ts), read with fetch so who they are goes
 * in a header, never the URL. It reconnects after a drop, and each (re)connect counts as a change:
 * whatever happened meanwhile was missed.
 */
function useLive(projectSlug: string, auth: WidgetAuth): Live {
  const [live, setLive] = useState<Live>({ connected: false, version: 0 });
  const at = usePortalHref();
  useEffect(() => {
    const controller = new AbortController();
    const authorization = auth.token ? `Widget ${auth.token}` : auth.visitor ? `Visitor ${auth.visitor}` : null;
    const changed = (connected: boolean) => setLive((now) => ({ connected, version: now.version + 1 }));
    void (async () => {
      while (!controller.signal.aborted) {
        try {
          const response = await fetch(at(`/api/widget/live?project=${encodeURIComponent(projectSlug)}`), {
            headers: authorization ? { authorization } : {},
            signal: controller.signal,
          });
          if (!response.ok || !response.body) {
            throw new Error(`Live updates answered ${response.status}`);
          }
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) {
              break;
            }
            buffer += value;
            for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
              const event = /^event: (\w+)$/m.exec(buffer.slice(0, end))?.[1];
              buffer = buffer.slice(end + 2);
              if (event === "ready" || event === "change") {
                changed(true);
              }
            }
          }
        } catch {
          // Closed, refused or offline: polling covers it until the next try.
        }
        if (controller.signal.aborted) {
          return;
        }
        setLive((now) => ({ ...now, connected: false }));
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      }
    })();
    return () => controller.abort();
  }, [projectSlug, auth.token, auth.visitor, at]);
  return live;
}

/**
 * Runs `load` now, on each change the live stream reports, and every POLL_MS while it isn't open,
 * and returns a way to run it again (after sending). Each run's answer, failure included, counts only
 * while whoever it asked for is still who's here and shown (`isCurrent`: not once this view is gone, as
 * when the page signs someone else in); runs can overlap, and `isLatest` also checks no newer run started.
 * `load` checks after each await before it shows (or acts on) what it got.
 */
function usePolling(load: (isLatest: () => boolean, isCurrent: () => boolean) => Promise<void>, live: Live, auth: WidgetAuth) {
  const sequence = useRef(0);
  // Who's here while this view is (null once it's gone). Set before the first run below starts.
  const who = auth.token ?? auth.visitor ?? "portal";
  const whoNow = useRef<string | null>(null);
  useEffect(() => {
    whoNow.current = who;
    return () => {
      whoNow.current = null;
    };
  }, [who]);
  const run = useCallback(() => {
    const mine = ++sequence.current;
    const isCurrent = askedBy(() => whoNow.current);
    // Offline or the server failing: the next run tries again (and a send that worked isn't said to have failed).
    return load(() => isCurrent() && mine === sequence.current, isCurrent).catch(() => {});
  }, [load]);
  useEffect(() => {
    void run();
  }, [run, live.version]);
  useEffect(() => {
    if (live.connected) {
      return;
    }
    const timer = setInterval(() => void run(), POLL_MS);
    return () => clearInterval(timer);
  }, [run, live.connected]);
  return run;
}

function ConversationList({
  projectSlug,
  auth,
  projectName,
  signIn,
  live,
  onStatus,
  focusNewMessage,
  onOpen,
}: {
  projectSlug: string;
  auth: WidgetAuth;
  projectName: string;
  /** Signed out (a visitor): an empty list has the sign-in line too. */
  signIn: boolean;
  live: Live;
  onStatus: (text: string) => void;
  /** Its New message takes the focus once it's there (Back from a new message), unless it's gone elsewhere. */
  focusNewMessage: boolean;
  onOpen: (number: number) => void;
}) {
  const { widgetConversations } = useMessages();
  const t = useTranslations("widget");
  const language = useLocale();
  const [conversations, setConversations] = useState<Listed | null>(null);
  const [error, setError] = useState<string>();
  // Their list couldn't be read at all (offline, the server failing): said, with Try again, until it can.
  const [failed, setFailed] = useState(false);
  // A retry's answer still shows when a load started after it (a live update's) fails: not just the latest load's.
  const [order] = useState(loadOrder);
  const load = useCallback(
    async (_isLatest: () => boolean, isCurrent: () => boolean) => {
      const id = order.start();
      const result = await widgetConversations(projectSlug, auth).catch(() => null);
      if (!isCurrent() || !order.shows(id, !!result)) {
        return;
      }
      // Try again goes with the error once there's an answer: its focus moves to New message, which stays.
      if (result) {
        keepFocus(tryAgain.current, newMessage.current);
      }
      setFailed(!result);
      if (!result) {
        return;
      }
      if ("error" in result) {
        // A visitor token that no longer checks out (30 days on): they start again with their email.
        // Not when Messages is only off for now: their token still works once it's back on.
        if (auth.visitor && "expired" in result) {
          visitorStore.write(projectSlug, null);
        }
        setError(result.error);
        return;
      }
      setError(undefined);
      setConversations(result.conversations);
      tellPage(result.unseen);
    },
    [widgetConversations, projectSlug, auth, order],
  );
  const reload = usePolling(load, live, auth);
  // Trying again keeps the error and its button (not the skeleton), so the button keeps its focus.
  const [retrying, setRetrying] = useState(false);
  const tryAgain = useRef<HTMLButtonElement>(null);
  const newMessage = useRef<HTMLButtonElement>(null);
  const loading = !conversations && !error && !failed;
  const focusPending = useRef(focusNewMessage);
  useEffect(() => {
    if (focusPending.current && newMessage.current) {
      focusPending.current = false;
      if (document.activeElement === document.body) {
        newMessage.current.focus();
      }
    }
  });
  const status = loading || retrying ? LOADING : failed && !conversations ? FAILED : "";
  useEffect(() => {
    onStatus(status);
    return () => onStatus("");
  }, [status, onStatus]);

  const empty = conversations?.length === 0;
  // A chat list, New message floating over its bottom; none yet, "No messages yet" in the middle.
  return (
    <div className="flex flex-1 flex-col gap-4">
      {loading && <ListSkeleton />}
      {error && <p lang="en" className="text-sm text-destructive">{error}</p>}
      {failed && !conversations && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-destructive">{t(FAILED)}</p>
          <Button
            ref={tryAgain}
            variant="outline"
            size="sm"
            disabled={retrying}
            focusableWhenDisabled
            aria-busy={retrying}
            onClick={() => {
              setRetrying(true);
              void reload().finally(() => setRetrying(false));
            }}
          >
            {retrying ? t("tryingAgain") : t("tryAgainButton")}
          </Button>
        </div>
      )}
      {conversations && conversations.length > 0 && (
        // As the mock: who answered (their face and name, else the project's), when, the latest line and where it stands; a new
        // reply's line in medium weight (the mock's) with the unread dot. Each row scrolled into view clear of New message floating over the bottom.
        <ul className="-mt-2 flex flex-col" aria-label={t("conversations")}>
          {conversations.map((c) => {
            const name = c.by?.ai ? t("ai") : (c.by?.name ?? projectName);
            const line = c.line ?? c.subject;
            return (
              // A hairline between rows (as Feedback's), fading under a hovered or focused row.
              <li
                key={c.number}
                className="relative not-first:before:absolute not-first:before:inset-x-0 not-first:before:top-0 not-first:before:h-px not-first:before:bg-divider not-first:before:transition-opacity not-first:has-[button:hover,button:focus-visible]:before:opacity-0 [&:has(button:hover,button:focus-visible)+li]:before:opacity-0"
              >
                <button type="button" onClick={() => onOpen(c.number)} className={cn(WIDGET_ROW, "w-[calc(100%+1rem)] scroll-mb-16 py-2.5")}>
                  <PortalAvatar person={{ name, image: c.by?.image ?? null }} team className="size-[2.125rem] text-[0.8125rem]" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-baseline gap-2">
                      <span className="flex-1 truncate text-[0.8125rem] font-semibold">{name}</span>
                      <span className="shrink-0 text-[0.6875rem] text-muted-foreground" suppressHydrationWarning>
                        {timeAgo(new Date(c.lastMessageAt), new Date(), language, "narrow")}
                      </span>
                    </span>
                    {/* The latest message's first line (else the subject it made), theirs marked as such. */}
                    <span data-line className={cn("truncate text-xs", c.unseen > 0 ? "font-medium text-foreground" : "text-muted-foreground")}>
                      {c.yours ? t("youLine", { line }) : line}
                    </span>
                    <span className="text-[0.6875rem] text-muted-foreground">{c.closed ? t("closed") : c.replied ? t("replied") : t("waiting")}</span>
                  </span>
                  {c.unseen > 0 && (
                    <span className="size-[0.4375rem] shrink-0 rounded-full bg-unread">
                      <span className="sr-only">{t("newReply")}</span>
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {empty && <NoMessages signIn={signIn} />}
      {/* Kept as the list loads, empties or fills, so the focus on it stays. */}
      <NewMessagePill ref={newMessage} />
    </div>
  );
}

/** None yet: "No messages yet" in the middle, and for someone signed out the line to sign in and see their past ones. */
function NoMessages({ signIn }: { signIn: boolean }) {
  const t = useTranslations("widget");
  return <EmptyState title={t("noMessages")} action={signIn && <SignInLine />} className="my-auto border-0" />;
}

/** "Sign in to see your past conversations", for someone signed out (on the portal, in a new tab). */
function SignInLine() {
  const t = useTranslations("widget");
  const at = usePortalHref();
  return (
    <p className="text-xs text-muted-foreground">
      {t.rich("signInPast", {
        link: (chunks) => (
          <a href={at("/sign-in")} target="_blank" rel="noreferrer" className="underline underline-offset-4">
            {chunks}
          </a>
        ),
      })}
    </p>
  );
}

/** Messages' one action, floating over the list: a new message's own screen, Back to the list (WidgetScreen moves it). */
function NewMessagePill({ ref, disabled }: { ref?: Ref<HTMLButtonElement>; disabled?: boolean }) {
  const t = useTranslations("widget");
  const router = useRouter();
  const at = usePortalHref();
  // Pressed before the page's script runs it would do nothing: as Feedback's, it waits for it.
  const hydrated = useSyncExternalStore(noChanges, () => true, () => false);
  return (
    // Where the assistant's focus goes back to when what opened it is gone.
    <FloatingPill ref={ref} disabled={disabled || !hydrated} data-assistant-return onClick={() => router.push(at("/widget?tab=messages&new=1"))}>
      {t("newMessage")}
    </FloatingPill>
  );
}

/**
 * Under the team's name atop Messages: when they usually reply or, away (`backAt`, office hours), when they're back, in the
 * reader's language and zone. The zone is the browser's, so an away line comes as the page hydrates (a blank line till
 * then); once `backAt` has passed, the next read shows the usual line again.
 */
export function TeamReplyLine({ replyMs, backAt, className }: { replyMs: number | null; backAt: string | null; className?: string }) {
  const line = cn("text-sm text-muted-foreground", className);
  const t = useTranslations("widget");
  const language = useLocale();
  const now = useSyncExternalStore(
    noChanges,
    () => true,
    () => false,
  ) ? new Date() : null;
  const back = backAt === null ? null : new Date(backAt);
  if (back && !now) {
    return <span className={line}>{"\u00a0"}</span>;
  }
  const away = back && now && back > now ? back : null;
  return away && now ? (
    <span className={line}>{t("backAt", backAtParts(away, now, language))}</span>
  ) : (
    replyMs !== null && <span className={line}>{t("usuallyReplies", replyTimeUnit(replyMs))}</span>
  );
}

const noChanges = () => () => {};

/**
 * Whether the component is still on screen, for what an answer does once it comes. Gone with the commit that removes it:
 * a passive effect's cleanup can wait for the screen's move (a view transition) to start, and an answer comes meanwhile.
 */
function useMounted() {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

/** A new message's own screen: what heads it (`intro`) at the top, the box docked at the panel's bottom. */
function NewMessageScreen({ intro, children }: { intro: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex flex-1 flex-col pt-1 pb-4">{intro}</div>
      <Dock>{children}</Dock>
    </div>
  );
}

/** At the bottom of the panel as what's above it scrolls under it (-mx-4, -mb-4 and -bottom-4: over the panel's padding). */
const DOCK = "sticky -bottom-4 -mx-4 -mb-4 mt-auto border-t bg-card px-4 pt-3 pb-4";
function Dock({ children }: { children: ReactNode }) {
  return <div className={DOCK}>{children}</div>;
}

/** Send us a message's place while the list loads. */
const NEW_MESSAGE_SKELETON = <Skeleton aria-hidden className="h-10 w-full rounded-[var(--button-radius,var(--radius))]" />;

/** What the conversations will look like, while they load; ListStatus says so. */
function ListSkeleton() {
  return (
    <div aria-hidden data-loading-skeleton className="-mt-2 flex flex-col divide-y">
      {[0, 1, 2].map((row) => (
        <div key={row} className="flex items-start gap-3 py-3">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <div className="flex justify-between gap-2">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-12" />
            </div>
            <Skeleton className="h-3.5 w-5/6" />
            <Skeleton className="h-3 w-1/4" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * A message of theirs from the click until the server's copy of it is read. `before`: the ones there that said the same,
 * which aren't it. "saved" once the server has answered; "unsent" (with why, if it's known) goes back in the box.
 */
type Sent = { id: string; text: string; before: string[]; at: string; state: "sending" | "saved" | "unsent"; savedAt?: number; error?: string };

/** How long one that another page was sending (reloaded since, or another panel in this tab) may still be on its way. */
const STILL_SENDING_MS = 10_000;

const saysThat = (text: string) => (m: Message) => !m.fromTeam && m.body === text.trim();

/**
 * What they've sent, by whose conversation it's in, till it's read back. Kept in this tab (sessionStorage) too, one entry
 * each, so one that never arrived is back in its box whatever became of the page meanwhile (reloaded, left, the panel
 * gone). Not in localStorage: another tab would take one still on its way. Storage off: while the page is open.
 */
const sentStore = {
  lists: new Map<string, Sent[]>(),
  /** A message's key in the list, by its copy's id: the element it was sent as. */
  keys: new Map<string, string>(),
  listeners: new Set<() => void>(),
  /** The conversation's (`key`), oldest first: as this page has them, at first as the tab does. */
  read(key: string): Sent[] {
    let list = sentStore.lists.get(key);
    if (!list) {
      list = [];
      try {
        for (const name of Object.keys(window.sessionStorage).filter((name) => name.startsWith(`${key}:`))) {
          const kept = JSON.parse(window.sessionStorage.getItem(name)!) as Sent;
          const left = STILL_SENDING_MS - (Date.now() - Date.parse(kept.at));
          // Another page's: its answer won't be heard here. On its way for now, then unsent, unless its copy is read.
          if (kept.state === "sending" && left > 0) {
            setTimeout(() => sentStore.write(key, sentStore.read(key).map((one) => (one.id === kept.id ? { ...one, state: "unsent" } : one))), left);
          }
          list.push(kept.state === "sending" ? { ...kept, state: left > 0 ? "sending" : "unsent" } : { ...kept, savedAt: 0 });
        }
      } catch {}
      list.sort((a, b) => a.at.localeCompare(b.at));
      sentStore.lists.set(key, list);
    }
    return list;
  },
  write(key: string, list: Sent[]) {
    const was = sentStore.read(key);
    sentStore.lists.set(key, list);
    try {
      was.filter(({ id }) => !list.some((one) => one.id === id)).forEach(({ id }) => window.sessionStorage.removeItem(`${key}:${id}`));
      list.filter((one) => !was.includes(one)).forEach((one) => window.sessionStorage.setItem(`${key}:${one.id}`, JSON.stringify(one)));
    } catch {}
    sentStore.listeners.forEach((listener) => listener());
  },
  add(key: string, text: string, messages: Message[]): string {
    const id = `sent-${Math.random().toString(36).slice(2)}`;
    sentStore.write(key, [...sentStore.read(key), { id, text, before: messages.filter(saysThat(text)).map((m) => m.id), at: new Date().toISOString(), state: "sending" }]);
    return id;
  },
  /** The server answered, or couldn't be asked. One already read back stays gone: the server has it, whatever came of the answer. */
  settle(key: string, id: string, error?: string) {
    const settled = error ? { state: "unsent" as const, error } : { state: "saved" as const, savedAt: performance.now() };
    sentStore.write(key, sentStore.read(key).map((one) => (one.id === id ? { ...one, ...settled } : one)));
  },
  drop(key: string, ids: string[]) {
    sentStore.write(key, sentStore.read(key).filter(({ id }) => !ids.includes(id)));
  },
  /**
   * The server's messages, asked for at `asked`: each one's copy takes its place. A copy goes to one that's surely there
   * first, an unsent one (whose answer was lost, maybe) last. One saved before they were asked for is among them, found or not.
   */
  arrived(key: string, messages: Message[], asked: number) {
    let list = sentStore.read(key);
    for (const state of ["saved", "sending", "unsent"] as const) {
      for (const { id, text } of list.filter((one) => one.state === state)) {
        const before = list.find((one) => one.id === id)!.before;
        const copy = messages.find((m) => saysThat(text)(m) && !before.includes(m.id));
        if (copy) {
          sentStore.keys.set(copy.id, id);
          list = list.filter((one) => one.id !== id).map((one) => (one.text.trim() === text.trim() ? { ...one, before: [...one.before, copy.id] } : one));
        }
      }
    }
    sentStore.write(key, list.filter((one) => one.state !== "saved" || one.savedAt! >= asked));
  },
  subscribe(listener: () => void) {
    sentStore.listeners.add(listener);
    return () => void sentStore.listeners.delete(listener);
  },
};
const NONE_SENT: Sent[] = [];

/** One of theirs just sent, as the server will have it. */
const sentMessage = ({ id, text, at }: Sent): Message => ({
  id,
  fromTeam: false,
  name: null,
  body: text.trim(),
  original: null,
  language: null,
  ai: false,
  answer: null,
  card: null,
  attachments: [],
  dropped: 0,
  createdAt: at,
});

/**
 * A message box (⌘/Ctrl+Enter sends). With `askEmail` (someone signed out: "", or the address their browser keeps), Send
 * swaps the box for their email (what they wrote kept), and that sends it; if it can't, the box comes back with the
 * error. Without `upload`, no attachments: someone new isn't anyone yet (their visitor token comes with their first message).
 * With `show` (an open conversation), a message without files shows as it's sent and the box is empty for the next; one
 * that can't be sent is back in the box (`unsent`), above what they typed since.
 */
function Composer({
  placeholder,
  label,
  askEmail,
  autoFocus = false,
  unsent = NONE_SENT,
  onTaken,
  show,
  send,
  upload,
}: {
  placeholder: string;
  label: string;
  askEmail?: string;
  /** The focus on the message as it opens (a new message's own screen). */
  autoFocus?: boolean;
  /** Those that came back, and `onTaken` once their words are the box's own (changed, or sent again): nothing else keeps them. */
  unsent?: Sent[];
  onTaken?: (ids: string[]) => void;
  /** Shows a message as sent; what it returns is told how that went (`error`, if it couldn't be). */
  show?: (text: string) => (error?: string) => void;
  send: (text: string, email: string, attachments: string[]) => Promise<{ error?: string }>;
  /** Where files they attach upload (with "Attach files"); without it, there's no attaching. */
  upload?: StartUpload;
}) {
  const t = useTranslations("widget");
  // No attaching before the first message: what it says, in the panel's language.
  const noUploads: StartUpload = async () => ({ error: t("attachAfterFirst") });
  const files = useUploads(upload ?? noUploads);
  // What's in the box: what came back, as it was (changed at all, it's all what's typed), then what's typed.
  const [typed, setTyped] = useState("");
  const text = [...unsent.map((message) => message.text), ...(unsent.length === 0 || typed.trim() ? [typed] : [])].join("\n\n");
  const type = (value: string) => {
    setTyped(value);
    if (unsent.length > 0) {
      onTaken?.(unsent.map((message) => message.id));
    }
  };
  const emailId = useId();
  const errorId = useId();
  // Their email asked for, once they've pressed Send on a message.
  const [emailStep, setEmailStep] = useState(false);
  const [address, setAddress] = useState(askEmail ?? "");
  // Back from the email step with an error (the message too long, say): the focus in the box again.
  const [returned, setReturned] = useState(false);
  const [ownError, setError] = useState<string>();
  // Not a transition: one pending would hold the panel's navigations (Back while it sends) until it's done.
  const [pending, setPending] = useState(false);
  // The box empty because its message was just sent: Send pressed twice has nothing more to send.
  const emptied = useRef(false);
  const error = unsent.length > 0 ? (unsent.at(-1)!.error ?? t("couldntSend")) : ownError;
  // What's in it now, for a send that ends later.
  const textNow = useRef(text);
  useLayoutEffect(() => {
    textNow.current = text;
  });
  const submit = async () => {
    setPending(true);
    // Cleared first, so the same error again is a new alert, read aloud again.
    setError(undefined);
    // Offline, or the server failing: say so by the form, and keep what they wrote.
    const sent = text;
    const attached = files.ids;
    const trimmed = sent.trim();
    const messageAtFault = !trimmed || trimmed.length > MAX_MESSAGE_LENGTH;
    // With files, it shows once the server has it (their links are the server's), the box kept till then.
    const settle = messageAtFault || attached.length > 0 ? undefined : show?.(sent);
    if (settle) {
      type("");
      emptied.current = true;
    } else {
      // Kept in the box while it's sent: all of it what's typed now, so why some of it came back goes, and what this says is heard.
      type(sent);
    }
    const result = await send(sent, address, attached).catch(() => ({ error: t("couldntSend") }));
    setPending(false);
    if (settle) {
      settle(result.error);
      return;
    }
    setError(result.error);
    // The message the trouble (none, or too long) with an address the server takes (it checks the address first): the box
    // again to fix it. Else it's the address (or a limit), and the step stays.
    if (result.error && emailStep && messageAtFault && z.email().safeParse(address.trim()).success) {
      setEmailStep(false);
      setReturned(true);
    }
    if (!result.error) {
      // Only what was sent: anything typed meanwhile stays.
      if (textNow.current === sent) {
        type("");
      }
      files.sent(attached);
    }
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (emptied.current && !text && files.uploads.length === 0) {
          return;
        }
        if (askEmail !== undefined && !emailStep) {
          setError(undefined);
          setEmailStep(true);
          return;
        }
        void submit();
      }}
    >
      {emailStep ? (
        <>
          <label htmlFor={emailId} className="text-sm font-medium">
            {t("whereReply")}
          </label>
          <Input
            id={emailId}
            type="email"
            placeholder={t("yourEmail")}
            autoComplete="email"
            required
            autoFocus
            aria-describedby={error ? errorId : undefined}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </>
      ) : (
        <Textarea
          aria-label={label}
          placeholder={placeholder}
          value={text}
          rows={3}
          required={askEmail !== undefined}
          autoFocus={autoFocus || returned}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            emptied.current = false;
            type(event.target.value);
            // Why it came back stays under what they make of it, till it's sent.
            setError(error);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !pending && !files.uploading) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
            listKeyDown(event);
          }}
          onPaste={listPaste}
        />
      )}
      {/* Said aloud on the email step, where the focus stays, and of a message heard as it showed; back in the box, it's the
          box's description as the focus lands. */}
      {error && <SendError id={errorId} error={error} alert={emailStep || !!show} />}
      {upload && <UploadList uploads={files.uploads} remove={files.remove} />}
      <div className={upload ? "flex items-center justify-between gap-2" : "flex justify-end"}>
        {upload && <AttachButton attach={files.attach} />}
        <Button type="submit" disabled={pending || files.uploading}>
          {pending ? t("sending") : t("send")}
        </Button>
      </div>
    </form>
  );
}

/** Someone signed out, writing for the first time: their email after Send, so the team can reply once they've left. */
function FirstMessage({
  projectSlug,
  intro,
  onStarted,
  onSignedIn,
}: {
  projectSlug: string;
  /** What heads a new message's own screen. */
  intro: ReactNode;
  onStarted: (number: number) => void;
  /** It turned out they'd signed in on the portal meanwhile (no visitor token came back): the conversation is theirs. */
  onSignedIn: (number: number) => void;
}) {
  const { widgetStartConversation } = useMessages();
  const t = useTranslations("widget");
  const mounted = useMounted();
  const composer = (
    <Composer
      label={t("message")}
      placeholder={t("writeMessage")}
      askEmail=""
      autoFocus
      send={async (text, email) => {
        const result = await widgetStartConversation(projectSlug, {}, text, email);
        if ("error" in result) {
          return result;
        }
        // Gone meanwhile (Back, or the page signing someone in): it's sent, and nothing here opens it.
        if (!result.visitor) {
          if (mounted.current) {
            onSignedIn(result.number);
          }
          return {};
        }
        if (mounted.current) {
          onStarted(result.number);
        }
        visitorStore.write(projectSlug, { token: result.visitor, email: email.trim() });
        return {};
      }}
    />
  );
  return (
    <NewMessageScreen intro={intro}>
      {composer}
      <div className="mt-2">
        <SignInLine />
      </div>
    </NewMessageScreen>
  );
}

function NewConversation({
  projectSlug,
  auth,
  visitorEmail,
  intro,
  onStarted,
  onNewVisitor,
}: {
  projectSlug: string;
  auth: WidgetAuth;
  visitorEmail: string | null;
  intro: ReactNode;
  onStarted: (number: number) => void;
  onNewVisitor: (number: number) => void;
}) {
  const { widgetStartConversation, widgetUploadAttachment } = useMessages();
  const t = useTranslations("widget");
  const mounted = useMounted();
  return (
    <NewMessageScreen intro={intro}>
      <Composer
        label={t("message")}
        placeholder={t("writeMessage")}
        askEmail={visitorEmail ?? undefined}
        autoFocus
        upload={(file) => widgetUploadAttachment(projectSlug, auth, file)}
        send={async (text, email, attachments) => {
          const result = await widgetStartConversation(projectSlug, auth, text, visitorEmail === null ? undefined : email, attachments);
          if ("error" in result) {
            return result;
          }
          // A new token: theirs had expired. It's who they are now, and the conversation opens once they are.
          if (result.visitor) {
            if (mounted.current) {
              onNewVisitor(result.number);
            }
            visitorStore.write(projectSlug, { token: result.visitor, email: email.trim() });
            return {};
          }
          if (visitorEmail !== null && auth.visitor) {
            visitorStore.write(projectSlug, { token: auth.visitor, email: email.trim() });
          }
          // Gone meanwhile (Back, or the page signing someone else in): it's sent, and nothing here opens it.
          if (mounted.current) {
            onStarted(result.number);
          }
          return {};
        }}
      />
    </NewMessageScreen>
  );
}

/** One conversation, under its own header (WidgetMessages shows it while this says one is open: the tab's header and the tab bar go). */
function Conversation({
  projectSlug,
  auth,
  live,
  number,
  owner,
}: {
  projectSlug: string;
  auth: WidgetAuth;
  live: Live;
  number: number;
  owner: string | null;
}) {
  const { widgetAskPerson, widgetConversation, widgetConversations, widgetSendMessage, widgetUploadAttachment } = useMessages();
  const t = useTranslations("widget");
  const language = useLocale();
  const [opened, setOpened] = useState<Opened | null>(null);
  // Replies count as seen only while the panel is on screen; opening it again shows (and so sees) them.
  const shown = useShown();
  const [error, setError] = useState<string>();
  // In the commit that opens or closes it, so its header and the tab's swap with it.
  useLayoutEffect(() => {
    tellConversation({ open: true });
    return () => tellConversation({ open: false });
  }, []);
  const sentKey = owner === null ? null : `tuti:sent:${projectSlug}:${owner}:${number}`;
  // What they've sent: shown at once, then as the server's copy.
  const sent = useSyncExternalStore(sentStore.subscribe, () => (sentKey === null ? NONE_SENT : sentStore.read(sentKey)), () => NONE_SENT);
  // An answer (a refusal too) shows though a load started after it (a live update's) is on its way, unless that one's already has.
  const [order] = useState(loadOrder);
  const load = useCallback(
    async (isLatest: () => boolean, isCurrent: () => boolean) => {
      const id = order.start();
      const asked = performance.now();
      const result = await widgetConversation(projectSlug, auth, number, shown);
      if (!isCurrent() || !order.shows(id, true)) {
        return;
      }
      if ("error" in result) {
        setError(result.error);
        return;
      }
      // In one render: a message of theirs gives way to its copy in the element it's in, never gone in between.
      flushSync(() => {
        setError(undefined);
        setOpened(result);
        if (sentKey !== null) {
          sentStore.arrived(sentKey, result.messages, asked);
        }
      });
      // Shown, so seen: the page's count goes down.
      const listed = await widgetConversations(projectSlug, auth);
      if (isLatest() && !("error" in listed)) {
        tellPage(listed.unseen);
      }
    },
    [widgetConversation, widgetConversations, projectSlug, auth, number, shown, order, sentKey],
  );
  const reload = usePolling(load, live, auth);
  const waiting = sent.filter((one) => one.state !== "unsent").map(sentMessage);
  const unsent = sent.filter((one) => one.state === "unsent");
  const messages = opened && [...opened.messages, ...waiting];
  // The newest message in view as it opens, as messages come (theirs as it's sent, and again with what the server says
  // under it: where the reply comes) and as their images load (the panel scrolls, not the customer's page).
  const list = useRef<HTMLOListElement>(null);
  const panel = useCallback(() => list.current?.closest("[data-widget-scroll]") ?? null, []);
  useScrollToEnd(2 * (opened?.messages.length ?? 0) + waiting.length, panel);
  // Where the focus goes once Ask a person is gone: the line saying where the team's reply comes.
  const status = useRef<HTMLParagraphElement>(null);
  const [asking, startAsking] = useTransition();
  const [askError, setAskError] = useState<string>();
  const askPerson = (button: HTMLElement) =>
    startAsking(async () => {
      const result = await widgetAskPerson(projectSlug, auth, number).catch(() => ({ error: t("couldntSend") }));
      setAskError("error" in result ? result.error : undefined);
      if (!("error" in result)) {
        await reload();
        keepFocus(button, status.current);
      }
    });

  return (
    <div data-widget-conversation className="flex flex-1 flex-col gap-3">
      {error && <p lang="en" className="text-sm text-destructive">{error}</p>}
      {opened && messages && (
        <>
          {/* A subject someone wrote, in full; one made from the first message (shown in full below it) at most two lines. */}
          <h2 className={cn("font-medium break-words", opened.messages[0] && subjectFrom(opened.messages[0].body) === opened.subject && "line-clamp-2")}>
            {opened.subject}
          </h2>
          {/* New messages are read out as they come (the AI's answer, the team's reply). */}
          <ol ref={list} className="flex flex-col gap-2" aria-label={t("messages")} aria-live="polite" aria-relevant="additions">
            {messages.map((m) => (
              <li key={sentStore.keys.get(m.id) ?? m.id} className={cn("flex", !m.fromTeam && "justify-end")}>
                <div className={cn("max-w-[85%] rounded-xl border px-3 py-2", !m.fromTeam && "bg-muted")}>
                  <p className="text-xs text-muted-foreground">
                    {m.ai ? t("ai") : m.fromTeam ? (m.name ?? t("theTeam")) : t("you")} · {timeAgo(new Date(m.createdAt), new Date(), language)}
                  </p>
                  <div lang={m.language ?? undefined} className="text-sm break-words whitespace-pre-wrap">
                    <MessageText text={m.body} ugc={!m.fromTeam} />
                  </div>
                  {m.original !== null && (
                    // A translated reply: what the team wrote, a click away (docs/plan.md L22).
                    <details
                      className="group mt-1 text-xs text-muted-foreground"
                      // Opened on the latest reply, its original would be under the reply box: brought into view.
                      onToggle={(event) => event.currentTarget.open && event.currentTarget.lastElementChild?.scrollIntoView({ block: "nearest" })}
                    >
                      <summary className="w-fit cursor-pointer list-none font-medium underline underline-offset-2 [&::-webkit-details-marker]:hidden">
                        <span className="group-open:hidden">{t("showOriginal")}</span>
                        <span className="hidden group-open:inline">{t("hideOriginal")}</span>
                      </summary>
                      <div lang={opened.teamLanguage} className="mt-1 scroll-mb-40 text-sm break-words whitespace-pre-wrap text-foreground">
                        <MessageText text={m.original} ugc={false} />
                      </div>
                    </details>
                  )}
                  <MessageAttachments
                    attachments={m.attachments}
                    dropped={m.dropped}
                    imported
                    words={{ attachments: t("attachments"), dropped: t("attachmentsDropped", { count: m.dropped }) }}
                  />
                  {m.answer && <AiAnswerFooter projectSlug={projectSlug} number={number} answer={m.answer} />}
                  {m.card && <AiCardFooter projectSlug={projectSlug} auth={auth} number={number} message={m.id} card={m.card} reload={reload} />}
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
      {/* While the AI has it and isn't writing: under its latest answer (or their message it said nothing to, a "hi"). */}
      {opened?.askPerson && !opened.answering && (
        <div className="flex flex-col items-start gap-1">
          <Button variant="outline" size="sm" disabled={asking} focusableWhenDisabled onClick={(event) => askPerson(event.currentTarget)}>
            <MessageCircleIcon data-icon="inline-start" />
            {t("askPerson")}
          </Button>
          {askError && (
            // The server's own words stay English (L5); the panel's own failure is in its language.
            <SendError error={askError} alert />
          )}
        </div>
      )}
      {/* Waiting for the team's reply, theirs the latest: where it comes, and when. A live region on the page from the
          start (empty until then), so screen readers hear it appear once they've sent a message. */}
      <p ref={status} tabIndex={-1} role="status" className="text-center text-xs break-words text-muted-foreground outline-none">
        {opened?.answering
          ? t("answering")
          : opened?.awaitingReply && !opened.withAi && messages?.findLast((m) => !m.ai)?.fromTeam === false
            ? replyWhere(opened.emailedTo, opened.replyMs, opened.backAt === null ? null : new Date(opened.backAt), new Date(), language, t)
            : ""}
      </p>
      {opened && (
        <>
          <Dock>
            <Composer
              label={t("reply")}
              placeholder={t("writeReply")}
              unsent={unsent}
              onTaken={(ids) => sentStore.drop(sentKey!, ids)}
              show={
                sentKey === null
                  ? undefined
                  : (text) => {
                      const id = sentStore.add(sentKey, text, opened.messages);
                      return (error) => sentStore.settle(sentKey, id, error);
                    }
              }
              upload={(file) => widgetUploadAttachment(projectSlug, auth, file)}
              send={async (text, _email, attachments) => {
                const result = await widgetSendMessage(projectSlug, auth, number, text, attachments);
                if (!("error" in result)) {
                  // One not shown yet (with files, or not known whose) shows, and its box empties, with the server's copy; else
                  // Send is ready for the next now.
                  const reloaded = reload();
                  await ((attachments.length > 0 || sentKey === null) && reloaded);
                }
                return result;
              }}
            />
          </Dock>
        </>
      )}
    </div>
  );
}

/**
 * Under the AI's card on a feature request (server/chat-votes.ts; its question is the message): "Add my vote" or "Post it",
 * "Voted" or "Posted" once done; someone the widget doesn't know is asked to sign in instead, on the portal where they'd do
 * it themselves (the post, or its board with the title). The focus on the button moves to what replaces it.
 */
function AiCardFooter({
  projectSlug,
  auth,
  number,
  message,
  card,
  reload,
}: {
  projectSlug: string;
  auth: WidgetAuth;
  number: number;
  message: string;
  card: NonNullable<Opened["messages"][number]["card"]>;
  reload: () => Promise<void>;
}) {
  const { widgetConfirmCard } = useMessages();
  const t = useTranslations("widget");
  const at = usePortalHref();
  const [pending, startTransition] = useTransition();
  const [refused, setRefused] = useState<{ error: string; code?: string }>();
  // Whether the button had the focus when pressed: what replaces it takes it as it mounts.
  const focusNext = useRef(false);
  const takeFocus = (node: HTMLElement | null) => {
    if (node && focusNext.current) {
      focusNext.current = false;
      node.focus();
    }
  };
  const vote = card.kind === "vote";
  const confirm = (button: HTMLElement) =>
    startTransition(async () => {
      const focused = document.activeElement === button;
      const result = await widgetConfirmCard(projectSlug, auth, number, message).catch((): { error: string; code?: string } => ({ error: t("couldntSend") }));
      // Only where this press replaces the button: after one that failed (offline, busy), a card done later by a live
      // update leaves the focus where they've gone. (A not_found that isn't done, its board gone, is never done.)
      focusNext.current = focused && (!("error" in result) || result.code === "unauthorized" || result.code === "not_found");
      setRefused("error" in result ? result : undefined);
      if (!("error" in result) || result.code === "not_found") {
        // The card done, and the AI's line saying so (or gone, as the card now says).
        await reload();
      }
    });
  if (card.done) {
    return (
      <p ref={takeFocus} tabIndex={-1} className="mt-2 flex items-center gap-1.5 text-sm font-medium text-muted-foreground outline-none">
        {!card.gone && <CheckIcon aria-hidden className="size-4" />}
        {card.gone ? t("chatCardGone") : vote ? t("chatVotedCard") : t("chatPostedCard")}
      </p>
    );
  }
  if (refused?.code === "unauthorized") {
    return (
      <p role="alert" className="mt-2 text-sm text-muted-foreground">
        {t.rich(vote ? "chatSignInToVote" : "chatSignInToPost", {
          link: (chunks) => (
            <a
              ref={takeFocus}
              href={at(card.path ? signInTo(card.path) : "/sign-in")}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-foreground underline underline-offset-4"
            >
              {chunks}
            </a>
          ),
        })}
      </p>
    );
  }
  return (
    <div className="mt-2 flex flex-col items-start gap-1">
      <Button variant="outline" size="sm" disabled={pending} focusableWhenDisabled onClick={(event) => confirm(event.currentTarget)}>
        {vote ? <ThumbsUpIcon data-icon="inline-start" /> : <SquarePenIcon data-icon="inline-start" />}
        {vote ? t("chatAddVote") : t("chatPostIt")}
      </Button>
      {refused && <SendError error={refused.error} alert />}
    </div>
  );
}

/** Under the AI's answer in the thread: its sources, and thumbs up or down. */
function AiAnswerFooter({ projectSlug, number, answer }: { projectSlug: string; number: number; answer: NonNullable<Opened["messages"][number]["answer"]> }) {
  const { rateDocsAnswer } = useAskAi();
  const t = useTranslations("widget");
  const at = usePortalHref();
  const [rated, setRated] = useState(answer.helpful);
  const [pending, startTransition] = useTransition();
  const rate = (helpful: boolean) =>
    startTransition(async () => {
      // Offline, or the server failing: as it was, to try again.
      const result = await rateDocsAnswer(projectSlug, answer.questionId, helpful).catch(() => ({ error: "failed" }));
      if (!result.error) {
        setRated(helpful);
      }
    });
  return (
    <div className="mt-2 flex flex-col gap-2">
      {answer.sources.length > 0 && (
        // An article, or an API reference's operation, opens in the panel's Help center, its Back link to this conversation.
        <AnswerSources sources={answer.sources} href={(slug) => at(widgetSourceHref(slug, { from: "messages", conversation: number }))} />
      )}
      {/* The thumbs stay (pressed once rated, and can be changed), so the focus stays on them. */}
      <div className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        <Button variant="ghost" size="icon-sm" aria-label={t("helpful")} aria-pressed={rated === true} disabled={pending} focusableWhenDisabled onClick={() => rate(true)}>
          <ThumbsUpIcon className={cn(rated === true && "fill-current")} />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={t("notHelpful")} aria-pressed={rated === false} disabled={pending} focusableWhenDisabled onClick={() => rate(false)}>
          <ThumbsDownIcon className={cn(rated === false && "fill-current")} />
        </Button>
        <span role="status">{rated !== null && t("thanks")}</span>
      </div>
    </div>
  );
}
