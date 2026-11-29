import type { Inputs, Outputs } from "./trpc";

/**
 * The Inbox's list, as the router gives it (apps/web/src/server/operations/conversations.ts): `conversations.views` for
 * the filter chips and `conversations.list` for the rows, a page at a time.
 */

export type InboxView = Outputs["conversations"]["views"]["views"][number];
/** The server's views; the chips are whatever it lists. */
export type ViewName = InboxView["view"];
export type Page = Outputs["conversations"]["list"];
export type Row = Page["conversations"][number];
type ListInput = Inputs["conversations"]["list"];

/**
 * Who has a conversation, the AI or the team, and whether it's marked priority. Neither is in an answer from a server
 * older than them, nor in a list or conversation kept on the phone from before: then it's the team's, and not priority.
 */
export type Owned = { handledBy?: "ai" | "team"; priority?: boolean };

/** In the Inbox's With AI view: the AI has it, till it's closed or spam (as the server's view). */
export const withAi = (conversation: { handledBy?: string; status: string; spam?: boolean }) => conversation.handledBy === "ai" && conversation.status !== "closed" && !conversation.spam;

export const PAGE_SIZE = 25;

/** One page of a view, or of a search (every view but spam, as the web's search). */
export function listInput(project: string | undefined, { view, q, cursor = 0, limit = PAGE_SIZE }: { view: ViewName; q?: string; cursor?: number | string; limit?: number }): ListInput {
  return { project, ...(q ? { q } : { view }), limit, cursor };
}

/**
 * Where to look for one conversation as the view lists it: its number as a search within the view (a number finds that
 * conversation). Not in the answer: no longer in the view.
 */
// ponytail: a number also finds conversations with "#12" in their text; 100 covers it unless that many do.
export const rowInput = (project: string | undefined, view: ViewName, number: number): ListInput => ({ project, view, q: `#${number}`, limit: 100 });

/** Who it's with, as the web's row says. */
export const personOf = (row: Row) => row.user.name ?? row.user.email ?? "Unknown";

/** The line under the subject: in a search, the message it was found by; otherwise the latest, with who wrote it when it isn't the person. */
export function lineOf(row: Row): string | null {
  if (row.match) {
    return `${row.match.note ? "Note: " : ""}${row.match.snippet}`;
  }
  const message = row.latestMessage;
  if (!message?.line) {
    return null;
  }
  const by = byOf(message);
  return by ? `${by}: ${message.line}` : message.line;
}

/** As the web's `rowBy`: "AI", "You", another teammate's first name, "Tuti", or someone else on the email thread. */
function byOf(message: NonNullable<Row["latestMessage"]>) {
  if (message.author === "ai") {
    return "AI";
  }
  if (message.author === "user") {
    return message.fromAddress;
  }
  return message.fromYou ? "You" : message.name?.trim().split(/\s+/)[0] || "Tuti";
}

/** How long ago, short, as the web's row: "5m", "3h", "2d" (under a minute is "1m"). */
export function ageOf(at: string, now = Date.now()) {
  const minutes = Math.max(1, Math.floor((now - Date.parse(at)) / 60_000));
  const hours = Math.floor(minutes / 60);
  return minutes < 60 ? `${minutes}m` : hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** `ageOf` in words, to be read out: "5 minutes ago", "1 hour ago", "2 days ago". */
export function spokenAgeOf(at: string, now = Date.now()) {
  const [, n, unit] = /^(\d+)([mhd])$/.exec(ageOf(at, now))!;
  const word = { m: "minute", h: "hour", d: "day" }[unit as "m" | "h" | "d"];
  return `${n} ${word}${n === "1" ? "" : "s"} ago`;
}

export const STATUS = { open: "Open", waiting: "Waiting", closed: "Closed" } as const;
/** A search finds every status, and the AI's among the team's: the row says which, before its age. */
export const searchStatusOf = (row: Row) => (withAi(row) ? "With AI" : STATUS[row.status]);
export const searchAgeOf = (row: Row, now = Date.now()) => `${searchStatusOf(row)} · ${ageOf(row.lastMessageAt, now)}`;

/** Initials for the face beside a row: "Maya Chen" → "MC", "sam@example.com" → "S". */
export const initialsOf = (name: string) =>
  name
    .split(/[\s@]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0]!.toUpperCase())
    .join("") || "?";

/**
 * The list from its start, at least `keep` rows (so a reload keeps as many as are shown), in pages of up to 100, the
 * server's most.
 */
export async function firstRows(list: (input: ListInput) => Promise<Page>, project: string | undefined, view: ViewName, q: string, keep = 0): Promise<Page> {
  const want = Math.max(PAGE_SIZE, keep);
  let asked = Math.min(100, want);
  let page = await list(listInput(project, { view, q, limit: asked }));
  let rows = page.conversations;
  while (asked < want && page.nextCursor) {
    const limit = Math.min(100, Math.max(PAGE_SIZE, want - asked));
    page = await list(listInput(project, { view, q, cursor: page.nextCursor, limit }));
    rows = appendPage(rows, page.conversations);
    asked += limit;
  }
  return { conversations: rows, nextCursor: page.nextCursor, total: page.total };
}

/** A page after the rows already shown, without those it repeats (offset pages shift as conversations move up). */
export const appendPage = (rows: Row[], page: Row[]) => [...rows, ...page.filter((row) => !rows.some((shown) => shown.number === row.number))];

/**
 * The list once one conversation is fetched again: in place and in order, or gone (`found` null: it left the view).
 * `complete`: every row of the view is shown (no next page).
 */
export function withRow(rows: Row[], number: number, found: Row | null, complete = false) {
  const others = rows.filter((row) => row.number !== number);
  if (!found) {
    return others;
  }
  // Latest message first, as the server orders them.
  const after = others.findIndex((row) => row.lastMessageAt < found.lastMessageAt || (row.lastMessageAt === found.lastMessageAt && row.number < found.number));
  // Older than every row shown: last, unless it's on a page not loaded yet.
  if (after === -1) {
    return complete || rows.some((row) => row.number === number) ? [...others, found] : others;
  }
  return [...others.slice(0, after), found, ...others.slice(after)];
}

/**
 * The latest of a run of loads: `start()` before each, `isLatest(n)` when it answers. A load that a newer one replaced
 * (a refresh still running when the view, the search or the project changed) is dropped. What adds to the list shown
 * (a page, a row) takes `current()`, so it's dropped too once the list is loaded again.
 */
export function latestOnly() {
  let latest = 0;
  return { start: () => ++latest, current: () => latest, isLatest: (n: number) => n === latest };
}
