import { parseVideoUrl, videoEmbedUrl } from "@tuti/content";
import { Marked, type Tokens } from "marked";

import type { FeaturebaseAdmin, FeaturebaseChangelog, FeaturebaseContact, FeaturebaseConversation, FeaturebasePart, FeaturebasePartAuthor, Page } from "../featurebase";
import type { ImportCompany, ImportSourceDefinition } from "./index";
import { retryAfterMs } from "./website";

/**
 * UserJot's REST API (v1), read-only, for imports (docs/plan.md, Import from UserJot): GETs with the API token as a
 * Bearer token, cursor pages (`cursor`, `limit` up to 100, `next_cursor`). Its address is USERJOT_API_URL, so tests
 * point it at the fake (@tuti/testkit); UserJot itself otherwise.
 */

const USERJOT_URL = "https://api.userjot.com/v1";

/** UserJot answered with an error (`status`), or couldn't be reached or read (0). `retryAfterMs`: how long it asked to be left. */
export class UserjotError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

const RETRIES = 4;
const MAX_WAIT_MS = 60_000;
const TIMEOUT_MS = 30_000;
const UNREACHABLE = "UserJot couldn't be reached.";
const PAGE = 100;
/** Companies a page: each with a read of its members, so a page's reads fit its time (imports.ts PAGE_READ_MS). */
const COMPANIES_PAGE = 25;

type Query = Record<string, string | number | string[] | null | undefined>;

/**
 * A client for one API token. What fails for a while (429, 5xx, no answer) is tried again, after Retry-After or 0.5s
 * doubling up to 8s; nothing starts, nor waits to be tried again, past `deadline` (epoch ms): a wait that doesn't fit
 * is on the error (`retryAfterMs`), and the import waits it out (imports.ts waitBefore). `wait` is how it sleeps.
 */
export function userjot(token: string, deadline: number, wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))) {
  const base = (process.env.USERJOT_API_URL || USERJOT_URL).replace(/\/$/, "");
  return async function get<T>(path: string, query: Query = {}): Promise<T> {
    const url = new URL(`${base}/${path}`);
    for (const [name, value] of Object.entries(query)) {
      // A list as the name repeated (statuses=open&statuses=spam).
      for (const one of Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]) {
        url.searchParams.append(name, String(one));
      }
    }
    let last: UserjotError | null = null;
    for (let attempt = 0; ; attempt++) {
      if (Date.now() >= deadline) {
        throw last ?? new UserjotError(0, UNREACHABLE);
      }
      let response: Response | null = null;
      try {
        response = await fetch(url, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(Math.max(0, Math.min(TIMEOUT_MS, deadline - Date.now()))),
        });
        if (response.ok) {
          return (await response.json()) as T;
        }
      } catch {
        // No answer, or one cut off: tried again.
        response = null;
      }
      // Its error envelope: { error: { code, message, details } }.
      const message = response && ((await response.json().catch(() => null)) as { error?: { message?: unknown } } | null)?.error?.message;
      const status = response?.status ?? 0;
      const asked = retryAfterMs(response?.headers.get("retry-after") ?? null) || undefined;
      const error = new UserjotError(status, typeof message === "string" ? message : response ? `UserJot answered ${status}` : UNREACHABLE, asked);
      if ((status === 0 || status === 429 || status >= 500) && attempt < RETRIES) {
        const ms = asked ?? Math.min(500 * 2 ** attempt, 8_000);
        if (ms <= MAX_WAIT_MS && Date.now() + ms < deadline) {
          last = error;
          await wait(ms);
          continue;
        }
      }
      throw error;
    }
  };
}

/** A member (GET /members, /companies/{id}/members). */
export type UserjotMember = {
  id: string;
  external_id: string | null;
  type: "user" | "admin" | "owner" | "guest" | "anonymous";
  email: string | null;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
  traits: Record<string, string | number | boolean | null>;
  created_at: string;
};
type UserjotCompany = { id: string; external_id: string | null; name: string; domain: string | null; traits: Record<string, string | number | boolean | null> };

const nameOf = (member: UserjotMember) => [member.first_name, member.last_name].map((part) => part?.trim()).filter(Boolean).join(" ") || null;

/**
 * A user as a contact: their external id (their id in the team's app) makes them a customer; without it their address
 * proves nothing (anyone can type one in UserJot's widget), so they're a lead, as other tools' are.
 */
export const userjotContact = (member: UserjotMember): FeaturebaseContact => ({
  id: member.id,
  userId: member.external_id,
  type: member.external_id?.trim() ? "customer" : "lead",
  email: member.email,
  name: nameOf(member),
  profilePicture: member.avatar_url,
  customFields: member.traits,
});

/** A changelog entry (GET /changelogs), with its first author and its tags. */
type UserjotChangelog = {
  id: string;
  title: string;
  body: string;
  cover: { url: string } | null;
  status: "draft" | "published";
  publish_at: string;
  created_at: string;
  updated_at: string;
  tags: { id: string; name: string }[];
  authors: UserjotMember[];
};

/**
 * Its Markdown as HTML: a video embed, a paragraph that is only a link to the video, as an embed (htmlToContent makes it
 * Tuti's). Judged on the parsed paragraphs, so a link alone on a line inside a code block stays as it's written.
 */
const markdown = new Marked({
  renderer: {
    paragraph(token) {
      const [link, ...rest] = token.tokens.filter((t) => !(t.type === "text" && t.raw.trim() === ""));
      const video = link?.type === "link" && rest.length === 0 ? parseVideoUrl((link as Tokens.Link).href) : null;
      return video ? `<iframe src="${videoEmbedUrl(video)}"></iframe>\n` : false;
    },
  },
});
export const userjotMarkdown = (body: string) => markdown.parse(body, { async: false });

/** Its linked requests, `postIds`, as "Shipped in"; one published for later (scheduled) comes as a draft. */
const entryOf = (entry: UserjotChangelog, requestIds: string[]): FeaturebaseChangelog => {
  const [author] = entry.authors;
  return {
    id: entry.id,
    title: entry.title,
    content: userjotMarkdown(entry.body),
    featuredImage: entry.cover?.url ?? null,
    date: entry.publish_at,
    state: entry.status === "published" && Date.parse(entry.publish_at) <= Date.now() ? "live" : "draft",
    categories: entry.tags,
    postIds: requestIds,
    author: author ? { id: author.id, name: nameOf(author), email: author.email } : null,
    createdAt: entry.created_at,
    updatedAt: entry.updated_at,
  };
};

/** Someone on a conversation (its participants, assignee, and its timeline's actors, whose member is a summary). */
type UserjotActor = {
  id: string;
  type: "customer" | "team" | "ai" | "system";
  name: string;
  email: string | null;
  member: (Pick<UserjotMember, "id" | "external_id" | "type"> & Partial<UserjotMember>) | null;
};
/** A conversation (GET /conversations). */
type UserjotConversation = {
  id: string;
  status: "open" | "resolved" | "archived" | "spam";
  source: string;
  subject: string | null;
  participants: UserjotActor[];
  assignee: UserjotActor | null;
  snoozed_until: string | null;
  created_at: string;
  updated_at: string;
};
/** A timeline entry (GET /conversations/{id}/timeline): only messages and notes are brought. */
type UserjotEntry = {
  id: string;
  type: string;
  actor: UserjotActor;
  created_at: string;
  visibility?: "public" | "internal";
  body?: string;
  attachments?: { name: string; url: string }[];
};

/** Someone without a member there (an email's sender, a visitor): a lead by this id, so two of them are never one. */
const IDENTITY = "identity:";
/** Their contact id: their member's, else their identity's. */
const personId = (actor: UserjotActor) => actor.member?.id ?? IDENTITY + actor.id;

/** Who wrote an entry: a customer (a contact), a teammate (an admin), else UserJot's AI agent or its automation (the AI's). */
const authorOf = (actor: UserjotActor): FeaturebasePartAuthor =>
  actor.type === "customer"
    ? { id: personId(actor), type: "customer", name: actor.name, email: actor.email }
    : actor.type === "team"
      ? { id: actor.member?.id ?? actor.id, type: "admin", name: actor.name, email: actor.email }
      : { type: "bot" };

/**
 * A message or note as a conversation part; any other entry (handoffs, assignments, resolved, reopened) isn't one. An
 * internal entry is a note, whatever its type, so the customer never sees it.
 */
function partOf(entry: UserjotEntry, channel: string): FeaturebasePart[] {
  const author = authorOf(entry.actor);
  const note = entry.type === "note" || (entry.type === "message" && entry.visibility === "internal");
  const partType = note ? "admin_note" : entry.type !== "message" ? null : author.type === "customer" ? "user_msg" : author.type === "admin" ? "admin_msg" : "bot_msg";
  if (!partType) {
    return [];
  }
  // Its attachments' addresses are signed and expire: the inbox step copies them as it reads the conversation.
  return [{ id: entry.id, partType, createdAt: entry.created_at, bodyHtml: userjotMarkdown(entry.body ?? ""), channel, author, files: (entry.attachments ?? []).map((a) => ({ url: a.url, name: a.name })) }];
}

/**
 * A conversation with its timeline: open (snoozed while it's snoozed), resolved and archived closed; spam marked so
 * the inbox step leaves it out. One the team started came to the person by email.
 */
const conversationOf = (c: UserjotConversation, timeline: UserjotEntry[]): FeaturebaseConversation => {
  const channel = c.source === "widget" ? "widget" : "email";
  return {
    id: c.id,
    title: c.subject,
    state: c.status !== "open" ? "closed" : c.snoozed_until && Date.parse(c.snoozed_until) > Date.now() ? "snoozed" : "open",
    spam: c.status === "spam",
    snoozedUntil: c.snoozed_until,
    adminAssigneeId: c.assignee?.type === "team" ? (c.assignee.member?.id ?? null) : null,
    participants: c.participants.filter((p) => p.type === "customer").map((p) => ({ id: personId(p), type: "customer" })),
    source: { channel, subject: c.subject },
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    lastActivityAt: c.updated_at,
    conversationParts: timeline.flatMap((entry) => partOf(entry, channel)),
  };
};

const adminOf = (member: UserjotMember): FeaturebaseAdmin => ({ id: member.id, name: nameOf(member), email: member.email, profilePicture: member.avatar_url });

export const userjotSource: ImportSourceDefinition = {
  name: "UserJot",
  credential: "key",
  status: (error) => (error instanceof UserjotError ? error.status : null),
  connect: (token, { deadline }) => {
    const get = userjot(token, deadline);
    /** A whole list, every page of it. */
    const all = async <K extends string, T>(path: string, key: K, query: Query = {}): Promise<T[]> => {
      const items: T[] = [];
      for (let cursor: string | null = null; ; ) {
        const body: Record<K, T[]> & { next_cursor: string | null } = await get(path, { ...query, limit: PAGE, cursor });
        items.push(...body[key]);
        if (!body.next_cursor || body.next_cursor === cursor || body[key].length === 0) {
          return items;
        }
        cursor = body.next_cursor;
      }
    };
    let admins: Promise<FeaturebaseAdmin[]> | null = null;
    type Members = { members: UserjotMember[]; next_cursor: string | null };
    const membersOf = (id: string, cursor: string | null) => get<Members>(`companies/${encodeURIComponent(id)}/members`, { limit: PAGE, cursor });
    // A company deleted in UserJot since it was listed: its members' read answers 404.
    const GONE: Members = { members: [], next_cursor: null };
    const gone = (error: unknown): Members => {
      if (error instanceof UserjotError && error.status === 404) {
        return GONE;
      }
      throw error;
    };
    /** Null for one deleted in UserJot since it was listed. */
    const unlessGone = <T>(read: Promise<T>) =>
      read.catch((error: unknown) => {
        if (error instanceof UserjotError && error.status === 404) {
          return null;
        }
        throw error;
      });
    // The people on the conversations read, by their contact id: a participant as their member, someone without a
    // member (an email's sender, a visitor) as a lead by their address, as Featurebase's leads come.
    const people = new Map<string, FeaturebaseContact>();
    const moreOf = (body: Members, cursor: string | null) => (body.members.length > 0 && body.next_cursor && body.next_cursor !== cursor ? body.next_cursor : null);
    return {
      checkCredential: () => get("workspace"),
      checks: {
        team: () => get("members", { type: "admin", limit: 1 }),
        // Its companies too: they're the part's last pages.
        contacts: () => Promise.all([get("members", { type: "user", limit: 1 }), get("companies", { limit: 1 })]),
        changelog: () => get("changelogs", { limit: 1 }),
        inbox: () => get("conversations", { limit: 1 }),
        // It reads only what's here: nothing to check.
        avatars: async () => undefined,
      },
      read: {
        admins: () =>
          (admins ??= Promise.all([all<"members", UserjotMember>("members", "members", { type: "owner" }), all<"members", UserjotMember>("members", "members", { type: "admin" })]).then(
            (lists) => lists.flat().map(adminOf),
          )),
        contacts: async (cursor) => {
          const body = await get<{ members: UserjotMember[]; next_cursor: string | null }>("members", { type: "user", limit: PAGE, cursor });
          return { items: body.members.map(userjotContact), next: body.members.length > 0 && body.next_cursor !== cursor ? body.next_cursor : null };
        },
        changelog: async (cursor, limit) => {
          // ponytail: its list promises no order, so every entry is read on each page and sorted oldest first (by
          // publish_at); read them by date if a changelog grows to thousands.
          const order = (a: [string, string], b: [string, string]) => Date.parse(a[0]) - Date.parse(b[0]) || a[1].localeCompare(b[1]);
          const keyOf = (entry: UserjotChangelog): [string, string] => [entry.publish_at, entry.id];
          const entries = (await all<"changelogs", UserjotChangelog>("changelogs", "changelogs")).sort((a, b) => order(keyOf(a), keyOf(b)));
          // The cursor is the last entry read (its date and id): those after it, so one deleted since skips none.
          // ponytail: one not yet brought that the team re-dates to before the cursor mid-import is missed (importing
          // again brings it); hand back what sorts before the cursor on the last page if that ever matters.
          const after = cursor ? (JSON.parse(cursor) as [string, string]) : null;
          const from = after ? entries.findIndex((entry) => order(keyOf(entry), after) > 0) : 0;
          const page = from < 0 ? [] : entries.slice(from, from + limit);
          const items: FeaturebaseChangelog[] = [];
          // One at a time, not all at once against its rate limit; one deleted since links nothing.
          for (const entry of page) {
            const linked = await get<{ requests: { id: string }[] }>(`changelogs/${encodeURIComponent(entry.id)}/requests`).catch((error: unknown) => {
              if (error instanceof UserjotError && error.status === 404) {
                return { requests: [] };
              }
              throw error;
            });
            items.push(entryOf(entry, linked.requests.map((request) => request.id)));
          }
          return { items, next: from >= 0 && from + limit < entries.length ? JSON.stringify(keyOf(page.at(-1)!)) : null };
        },
        // Every status asked for, as the default leaves spam out: spam is counted as left out.
        conversations: async (cursor, limit) => {
          const body = await get<{ conversations: UserjotConversation[]; next_cursor: string | null }>("conversations", {
            statuses: ["open", "resolved", "archived", "spam"],
            limit,
            cursor,
          });
          return { items: body.conversations.map((c) => conversationOf(c, [])), next: body.conversations.length > 0 && body.next_cursor !== cursor ? body.next_cursor : null };
        },
        // With its whole timeline, oldest first.
        conversation: async (id) => {
          const path = `conversations/${encodeURIComponent(id)}`;
          const found = await unlessGone(get<{ conversation: UserjotConversation }>(path));
          const timeline = found && (await unlessGone(all<"entries", UserjotEntry>(`${path}/timeline`, "entries", { types: ["message", "note"] })));
          if (!found || !timeline) {
            return null;
          }
          const c = found.conversation;
          for (const p of c.participants.filter((p) => p.type === "customer")) {
            people.set(personId(p), p.member ? userjotContact(p.member as UserjotMember) : { id: personId(p), type: "lead", email: p.email, name: p.name });
          }
          for (const { actor } of timeline.filter((entry) => entry.actor.type === "customer" && !people.has(personId(entry.actor)))) {
            // One with a member is read as one (contact), for their traits.
            if (!actor.member) {
              people.set(personId(actor), { id: personId(actor), type: "lead", email: actor.email, name: actor.name });
            }
          }
          return conversationOf(c, timeline);
        },
        // Someone on a conversation read, else a member.
        contact: async (id) => {
          const known = people.get(id);
          if (known || id.startsWith(IDENTITY)) {
            return known ?? null;
          }
          const found = await unlessGone(get<{ member: UserjotMember }>(`members/${encodeURIComponent(id)}`));
          return found && userjotContact(found.member);
        },
        // A page is a companies' page, each with its first page of members; then, a page each, the further members of
        // those with more. The cursor, as JSON: the companies' page after it (false: none) and those with more members,
        // each its id and members' cursor.
        companies: async (cursor): Promise<Page<ImportCompany>> => {
          const [at, pending] = (cursor ? JSON.parse(cursor) : [null, []]) as [string | null | false, [string, string][]];
          const [held, ...rest] = pending;
          if (held) {
            const [id, after] = held;
            // Deleted in UserJot since: its members so far are all there are.
            const members = await membersOf(id, after).catch(gone);
            const more = moreOf(members, after);
            const left = more ? [[id, more] as [string, string], ...rest] : rest;
            return {
              items: [{ id, externalId: null, name: "", domain: null, properties: {}, first: false, memberIds: members.members.map((member) => member.id) }],
              next: left.length > 0 || at !== false ? JSON.stringify([at, left]) : null,
            };
          }
          if (at === false) {
            return { items: [], next: null };
          }
          const page = await get<{ companies: UserjotCompany[]; next_cursor: string | null }>("companies", { limit: COMPANIES_PAGE, cursor: at });
          const following = page.companies.length > 0 && page.next_cursor && page.next_cursor !== at ? page.next_cursor : false;
          const items: ImportCompany[] = [];
          const more: [string, string][] = [];
          // One at a time, not all at once against its rate limit.
          for (const company of page.companies) {
            // Deleted in UserJot since the list was read: it's left out.
            const members = await membersOf(company.id, null).catch(gone);
            if (members === GONE) {
              continue;
            }
            const after = moreOf(members, null);
            if (after) {
              more.push([company.id, after]);
            }
            items.push({
              id: company.id,
              externalId: company.external_id,
              name: company.name,
              domain: company.domain,
              properties: company.traits,
              first: true,
              memberIds: members.members.map((member) => member.id),
            });
          }
          return { items, next: more.length > 0 || following !== false ? JSON.stringify([following, more]) : null };
        },
      },
    };
  },
};
