import { randomUUID } from "expo-crypto";
import { SQLiteStorage } from "expo-sqlite/kv-store";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import type { Conversation } from "./conversation";
import { type InboxView, type Row, spokenAgeOf } from "./inbox";
import type { Outputs } from "./trpc";

/**
 * What was last loaded, kept on the phone: shown at once while the server is asked, and read with no connection. The
 * Inbox's views and lists (per project and view), the conversations opened and their Activity's newest page. Expo's
 * SQLite key-value store, a database of its own. One account's at a time:
 * signing out, or a session the server ended, forgets it all (`forgetCached`), so whoever signs in next never sees the
 * last one's customers. And it belongs to one session: a sign-in clears it and writes a new owner into it, kept in the
 * session too; nothing is read or written unless the two match, so a clear that failed (or a session from before) reads
 * nothing, however often the app restarts.
 */

type Saved<T> = { at: number; data: T };
export type Cached<T> = Saved<T>;

/** How many things are kept (lists and conversations), the oldest written going first; one bigger than `MOST_BYTES` isn't. */
export const MOST_KEPT = 60;
export const MOST_BYTES = 512 * 1024;
const ORDER = "order";

let storage: SQLiteStorage | null = null;
const store = () => (storage ??= new SQLiteStorage("offline.db"));
// Bumped when it's all forgotten: a load that started before then isn't written after.
let generation = 0;

/** The keys: the server and project, then what it is. */
export const inboxKey = (session: { server: string; project?: string }, view: string) => `${session.server}|${session.project ?? ""}|inbox|${view}`;
/** Small and one per account (or project): kept apart from the most kept, never pushed out by lists and conversations. */
const PINNED = "pinned|";
export const projectsKey = (session: { server: string }) => `${PINNED}${session.server}|projects`;
export const viewsKey = (session: { server: string; project?: string }) => `${PINNED}${session.server}|${session.project ?? ""}|views`;
export const conversationKey = (session: { server: string; project?: string }, number: number) => `${session.server}|${session.project ?? ""}|conversation|${number}`;
/** A conversation's Activity, its newest page of all of it (the details sheet's). */
export const activityKey = (session: { server: string; project?: string }, number: number) => `${session.server}|${session.project ?? ""}|activity|${number}`;

/** Who the cache is for: written at sign-in, once it's cleared, and outside what's pushed out. */
const OWNER = `${PINNED}owner`;
const owns = (owner: string | undefined) => {
  try {
    return !!owner && store().getItemSync(OWNER) === owner;
  } catch {
    return false;
  }
};

/**
 * At sign-in: the cache cleared and made this session's, its owner given back for the session to keep. A clear that
 * fails writes no owner, so the session reads nothing kept.
 */
export function startCache(owner: string = randomUUID()) {
  generation++;
  try {
    store().clearSync();
    store().setItemSync(OWNER, owner);
  } catch {}
  return owner;
}

/** Read as a load starts, and given to `keep` with its answer. */
export const cacheGeneration = () => generation;

/** What's kept under `key`, for the session that owns the cache (`owner`, from the session). */
export function cached<T>(key: string, owner: string | undefined): Cached<T> | null {
  if (!owns(owner)) {
    return null;
  }
  try {
    const value = store().getItemSync(key);
    return value ? (JSON.parse(value) as Saved<T>) : null;
  } catch {
    return null;
  }
}

/** Keeps a load's answer, unless everything was forgotten since it started (`since`), or the cache isn't the session's. */
export function keep(key: string, data: unknown, since: number, owner: string | undefined, now = Date.now()) {
  if (since !== generation || !owns(owner)) {
    return;
  }
  try {
    const value = JSON.stringify({ at: now, data } satisfies Saved<unknown>);
    if (value.length > MOST_BYTES) {
      return;
    }
    const kv = store();
    if (key.startsWith(PINNED)) {
      kv.setItemSync(key, value);
      return;
    }
    const order = [key, ...(JSON.parse(kv.getItemSync(ORDER) ?? "[]") as string[]).filter((k) => k !== key)];
    order.slice(MOST_KEPT).forEach((old) => kv.removeItemSync(old));
    kv.setItemSync(key, value);
    kv.setItemSync(ORDER, JSON.stringify(order.slice(0, MOST_KEPT)));
  } catch {
    // A phone out of space reads what it has.
  }
}

type Session = { server: string; project?: string; owner?: string };

/** A view's list as it's kept: its first rows, up to the server's most for a page. */
export type KeptList = { rows: Row[]; total: number };

/**
 * A copy its screen can draw, else none: another version of the app may have kept it, and as it's drawn at launch, a
 * crash on it would come back at every launch. `ok` checks what's drawn without a check of its own.
 */
function drawable<T>(copy: Cached<T> | null, ok: (data: T) => boolean) {
  try {
    return copy && ok(copy.data) ? copy : null;
  } catch {
    return null;
  }
}
export const keptList = (session: Session, view: string) =>
  drawable(cached<KeptList>(inboxKey(session, view), session.owner), ({ rows }) =>
    rows.every((row) => typeof row.number === "number" && !!row.user && typeof row.lastMessageAt === "string" && (!row.assignee || typeof row.assignee.name === "string")),
  );
/** None for an empty one: only the server can say they're on no project. */
export const keptProjects = (session: Session) =>
  drawable(cached<Outputs["account"]["projects"]["projects"]>(projectsKey(session), session.owner), (projects) => projects.length > 0 && projects.every((project) => typeof project.slug === "string" && typeof project.name === "string"));
export const keptViews = (session: Session) => drawable(cached<InboxView[]>(viewsKey(session), session.owner), (views) => views.every((view) => typeof view.view === "string"));
export const keptConversation = (session: Session, number: number) =>
  drawable(cached<Conversation>(conversationKey(session, number), session.owner), ({ user, messages }) =>
    !!user && messages.every((message) => typeof message.body === "string" && typeof message.createdAt === "string" && Array.isArray(message.attachments)),
  );

/** What's kept of projects that aren't the teammate's any more (`gone`, by slug) goes: the server refused one, or doesn't list it. */
export const forgetProjects = (session: Session, gone: (project: string) => boolean) =>
  forgetKept(session, gone, !!session.project && gone(session.project));

/** What's kept of one conversation (it, and its Activity) goes: the server refused it. */
export const forgetConversation = (session: Session, number: number) =>
  forgetKept(session, (project, what, which) => project === session.project && (what === "conversation" || what === "activity") && which === String(number), true);

/**
 * Deletes what's kept by its key's parts (the project, what it is, which one). A load on its way then keeps nothing,
 * though nothing was kept yet when it's what the app shows that was `refused`.
 */
function forgetKept(session: Session, gone: (project: string, what: string, which: string | undefined) => boolean, refused: boolean) {
  if (!owns(session.owner)) {
    return;
  }
  if (refused) {
    generation++;
  }
  try {
    const kv = store();
    const theirs = kv.getAllKeysSync().filter((key) => {
      const [server, project, what, which] = key.replace(PINNED, "").split("|");
      return what !== undefined && server === session.server && gone(project!, what, which);
    });
    if (theirs.length === 0) {
      return;
    }
    generation++;
    theirs.forEach((key) => kv.removeItemSync(key));
    kv.setItemSync(ORDER, JSON.stringify((JSON.parse(kv.getItemSync(ORDER) ?? "[]") as string[]).filter((key) => !theirs.includes(key))));
  } catch {}
}

/** Signing out (or the server ending the session) leaves nothing of it on the phone. */
export function forgetCached() {
  generation++;
  try {
    store().clearSync();
  } catch {}
}

/** Whether a load failed for want of a connection (the API's words for it), rather than the server's answer. */
export const isOffline = (error: unknown) => (error as { code?: string } | null)?.code === "unreachable";

/** Whether that was for want of any answer in time (trpc.ts `READ_LIMIT_MS`), rather than a connection refused at once. */
export const isSilent = (error: unknown) => isOffline(error) && (error as { status?: number }).status === 408;

/** Whether it's the server's own no: off the team, or gone. Not a proxy's page while it's down, nor a 401 (session.tsx checks those). */
export const isRefused = (error: unknown) => {
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  return (status === 403 || status === 404) && code !== "not_tuti";
};

/**
 * Asks again every half minute while what's shown is `stale`: said to be offline, or a copy whose first load failed. A
 * read can go unanswered, or fail, beside a live stream that's fine, which then never asks.
 */
export function useStaleRetry(stale: boolean, retry: () => void) {
  const again = useEffectEvent(retry);
  useEffect(() => {
    if (!stale) {
      return;
    }
    const timer = setInterval(() => again(), 30_000);
    return () => clearInterval(timer);
  }, [stale]);
}

/**
 * Props for a list showing a `copy` till the server's answer takes its place: scrolled away from its start, what's on
 * screen stays where it is as rows come in above. At its start (never touched, pulled to refresh, or scrolled back to
 * it), what's new should show there. Off again just after the answer, once the phone has drawn it.
 */
export function useHeldPlace(copy: boolean) {
  const [held, setHeld] = useState(false);
  // Where it starts, by a copy's first drag: under iOS's header, not at 0, and elsewhere once the phone is turned.
  const start = useRef<number | null>(null);
  useEffect(() => {
    if (copy) {
      start.current = null;
    }
  }, [copy]);
  useEffect(() => {
    if (!held || copy) {
      return;
    }
    const timer = setTimeout(() => setHeld(false), 500);
    return () => clearTimeout(timer);
  }, [held, copy]);
  return {
    onScrollBeginDrag: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => void (start.current ??= nativeEvent.contentOffset.y),
    onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => copy && start.current !== null && setHeld(nativeEvent.contentOffset.y - start.current > 20),
    // The first row: the list counts its header itself.
    maintainVisibleContentPosition: held ? { minIndexForVisible: 0 } : undefined,
  };
}

/** The time now, moved on every minute: the Inbox's ages and the offline note move on while nothing else changes. */
export function useMinutes() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(tick);
  }, []);
  return [now, setNow] as const;
}

/** The quiet note over what was kept: "Offline · updated 5 minutes ago". */
export const offlineNote = (at: number, now = Date.now()) => `Offline · updated ${spokenAgeOf(new Date(at).toISOString(), now)}`;
/** The same beside an error, where the server was reached: "Updated 5 minutes ago". */
export const updatedNote = (at: number, now = Date.now()) => `Updated ${spokenAgeOf(new Date(at).toISOString(), now)}`;
