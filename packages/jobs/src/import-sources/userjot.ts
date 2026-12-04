import { parseVideoUrl, videoEmbedUrl } from "@tuti/content";
import { Marked, type Tokens } from "marked";

import type { FeaturebaseAdmin, FeaturebaseAuthor, FeaturebaseBoard, FeaturebaseChangelog, FeaturebaseComment, FeaturebaseContact, FeaturebasePost, FeaturebaseVoter, Page } from "../featurebase";
import { textHtml } from "./canny";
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

/** A list's values go as the parameter repeated (`types=a&types=b`). */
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
      for (const one of value === null || value === undefined ? [] : Array.isArray(value) ? value : [value]) {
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

/** Owners and admins are the team; users contacts (as userjotContact); guests and anonymous people Tuti's guests. */
function authorOf(member: UserjotMember | null | undefined): FeaturebaseAuthor {
  if (!member) {
    return null;
  }
  const who = { id: member.id, name: nameOf(member), email: member.email };
  if (member.type === "owner" || member.type === "admin") {
    return { ...who, type: "admin" };
  }
  return member.type === "user" ? { ...who, type: userjotContact(member).type as "customer" | "lead" } : { ...who, type: "guest", guest: true };
}

type Attachment = { id: string; url: string };
type UserjotRequest = {
  id: string;
  title: string;
  /** Markdown. */
  body: string;
  status: "pending" | "review" | "planned" | "in_progress" | "completed" | "closed";
  board: { id: string };
  visibility: "public" | "private";
  author: UserjotMember | null;
  tags: { name: string }[];
  attachments: Attachment[];
  created_at: string;
  status_updated_at: string;
  merged_into: { id: string } | null;
  merged_request_count: number;
};
type UserjotComment = {
  id: string;
  body: string;
  parent_id: string | null;
  visibility: "public" | "internal";
  pinned: boolean;
  author: UserjotMember | null;
  attachments: Attachment[];
  created_at: string;
  /** The request merged into this one that it was made on. */
  merged_from_request_id: string | null;
};
type Threads = { comments: (UserjotComment & { replies: UserjotComment[] })[]; next_cursor: string | null };
type Activity = { type: string; data: { request?: { id: string }; comment?: { id: string } } };

/** Its Markdown as HTML (userjotMarkdown), its attachments as images after it. */
const markdownHtml = (markdown: string, attachments: Attachment[]) => userjotMarkdown(markdown ?? "") + textHtml("", attachments.map((file) => file.url));

/** Its statuses by Tuti's names (postStatus reads them). */
const STATUS: Record<UserjotRequest["status"], string> = { pending: "open", review: "under review", planned: "planned", in_progress: "in progress", completed: "completed", closed: "closed" };

export const userjotPost = (request: UserjotRequest): FeaturebasePost => ({
  id: request.id,
  title: request.title,
  content: markdownHtml(request.body, request.attachments),
  boardId: request.board.id,
  status: { name: STATUS[request.status] ?? "open" } as FeaturebasePost["status"],
  author: authorOf(request.author),
  createdAt: request.created_at,
  updatedAt: request.status_updated_at ?? request.created_at,
  eta: null,
  inReview: false,
  portalHidden: false,
  // Only its author and the team see a private one: Private (one without an author, for nobody else, stays out).
  access: request.visibility === "private" ? { userIds: [request.author?.id ?? ""] } : null,
  tags: request.tags,
  duplicateOf: request.merged_into?.id ?? null,
  hasDuplicates: request.merged_request_count > 0,
});

/** `postId`: the request it's listed on (one merged into it lists what it moved, `merged_from_request_id`). */
export const userjotComment = (comment: UserjotComment, postId: string): FeaturebaseComment => ({
  id: comment.id,
  content: markdownHtml(comment.body, comment.attachments),
  postId,
  author: authorOf(comment.author),
  createdAt: comment.created_at,
  // Internal ones are the team's notes.
  isPrivate: comment.visibility === "internal",
  inReview: false,
  isSpam: false,
  isDeleted: false,
  parentId: comment.parent_id,
  // One a merge moved was pinned on the request merged, not this one.
  pinned: comment.pinned && !comment.merged_from_request_id,
});

/** Only these events: a request's or public comment's, listed once it's approved. */
const APPROVALS = ["request.created", "request.comment.created"];
/** A comments page reads at most this many requests' comments. */
export const USERJOT_PAGE = { commentRequests: 20 };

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
    const moreOf = (body: Members, cursor: string | null) => (body.members.length > 0 && body.next_cursor && body.next_cursor !== cursor ? body.next_cursor : null);
    return {
      checkCredential: () => get("workspace"),
      checks: {
        team: () => get("members", { type: "admin", limit: 1 }),
        // Its approvals list too: a token that can't read it would bring what's waiting for approval as published.
        feedback: () => Promise.all([get("requests", { limit: 1 }), get("activity", { types: APPROVALS, limit: 1 })]),
        // Its companies too: they're the part's last pages.
        contacts: () => Promise.all([get("members", { type: "user", limit: 1 }), get("companies", { limit: 1 })]),
        changelog: () => get("changelogs", { limit: 1 }),
        // It reads only what's here: nothing to check.
        avatars: async () => undefined,
      },
      read: {
        admins: () =>
          (admins ??= Promise.all([all<"members", UserjotMember>("members", "members", { type: "owner" }), all<"members", UserjotMember>("members", "members", { type: "admin" })]).then(
            (lists) => lists.flat().map(adminOf),
          )),
        contact: async (id) => {
          const body = await get<{ member: UserjotMember }>(`members/${encodeURIComponent(id)}`).catch((error: unknown) => {
            if (error instanceof UserjotError && error.status === 404) {
              return null;
            }
            throw error;
          });
          return body && body.member.type === "user" ? userjotContact(body.member) : null;
        },
        // A private board (only some people see it there) comes turned off: the team's until they turn it on.
        boards: async () =>
          (await get<{ boards: { id: string; name: string; type: string }[] }>("boards")).boards.map((board): FeaturebaseBoard => ({ id: board.id, name: board.name, off: board.type === "private" })),
        // From `since` (none: its oldest request's date), or on from `cursor`, which keeps its read's period.
        approvals: async (cursor, since) => {
          let from = since;
          if (!cursor && !from) {
            const { requests } = await get<{ requests: UserjotRequest[] }>("requests", { sort: "oldest", include_merged: "true", limit: 1 });
            from = requests[0]?.created_at ?? new Date().toISOString();
          }
          const body = await get<{ window: { since: string; until: string }; events: Activity[]; next_cursor: string | null }>("activity", {
            types: APPROVALS,
            limit: PAGE,
            ...(cursor ? { cursor } : { since: from }),
          });
          const ids = body.events.flatMap((event) => (event.type === "request.comment.created" ? [event.data.comment?.id] : event.type === "request.created" ? [event.data.request?.id] : []).filter((id): id is string => Boolean(id)));
          return { ids, next: body.next_cursor && body.next_cursor !== cursor ? body.next_cursor : null, window: body.window };
        },
        posts: async (cursor) => {
          const body = await get<{ requests: UserjotRequest[]; next_cursor: string | null }>("requests", { sort: "oldest", include_merged: "true", limit: PAGE, cursor });
          return { items: body.requests.map(userjotPost), next: body.requests.length > 0 && body.next_cursor !== cursor ? body.next_cursor : null };
        },
        voters: async (postId, cursor) => {
          const body = await get<{ votes: { voter: UserjotMember | null; created_at: string }[]; next_cursor: string | null }>(`requests/${encodeURIComponent(postId)}/votes`, { limit: PAGE, cursor }).catch(
            (error: unknown) => {
              if (error instanceof UserjotError && error.status === 404) {
                return null;
              }
              throw error;
            },
          );
          if (!body) {
            return null;
          }
          // Dated when they were cast.
          const items = body.votes.flatMap((vote): FeaturebaseVoter[] => {
            const author = authorOf(vote.voter);
            return vote.voter && author ? [{ ...userjotContact(vote.voter), type: author.type, guest: author.guest, createdAt: vote.created_at }] : [];
          });
          return { items, next: body.votes.length > 0 && body.next_cursor !== cursor ? body.next_cursor : null };
        },
        /**
         * The comments, with their replies, of the requests (oldest first) from the cursor's on, USERJOT_PAGE.commentRequests
         * of them a page, each with its first page of comments; one with more ends the page, and its further comments
         * come a page each, so a page's reads fit its time (imports.ts PAGE_READ_MS). The cursor, as JSON: the requests'
         * page, the request to go on from (its id and date) and, if it has more, its comments' cursor (never `{…`, which
         * the comments step reads as its own). The request is found again by its id, else (deleted since) the first after
         * its date, so one deleted meanwhile moves nothing; never by its place, which a deletion shifts. One merged into
         * another is skipped: its comments are listed on that one. ponytail: a deletion on an earlier page can move a
         * request across the pages' edge, past the page read; read the pages by date if UserJot's cursor isn't keyed.
         */
        comments: async (cursor): Promise<Page<FeaturebaseComment>> => {
          const [page, nextId = null, nextAt = null, saved = null] = (cursor ? JSON.parse(cursor) : [null]) as [string | null, (string | null)?, (string | null)?, (string | null)?];
          const body = await get<{ requests: UserjotRequest[]; next_cursor: string | null }>("requests", { sort: "oldest", include_merged: "true", limit: PAGE, cursor: page });
          const found = nextId === null ? 0 : body.requests.findIndex((request) => request.id === nextId);
          const after = (request: UserjotRequest) => request.created_at > nextAt! || (request.created_at === nextAt && request.id > nextId!);
          const from = found >= 0 ? found : body.requests.findIndex(after) >= 0 ? body.requests.findIndex(after) : body.requests.length;
          // Its further comments only while it's the same request.
          const continued = found >= 0 && nextId !== null ? saved : null;
          const items: FeaturebaseComment[] = [];
          const end = Math.min(body.requests.length, continued ? from + 1 : from + USERJOT_PAGE.commentRequests);
          let index = from;
          let more: string | null = null;
          for (; index < end; index++) {
            const request = body.requests[index]!;
            if (request.merged_into) {
              continue;
            }
            const at = index === from ? continued : null;
            // Deleted in UserJot since: none.
            const threads: Threads = await get<Threads>(`requests/${encodeURIComponent(request.id)}/comments`, { limit: PAGE, cursor: at }).catch((error: unknown) => {
              if (error instanceof UserjotError && error.status === 404) {
                return { comments: [], next_cursor: null };
              }
              throw error;
            });
            items.push(...threads.comments.flatMap((thread) => [thread, ...thread.replies].map((comment) => userjotComment(comment, request.id))));
            if (threads.comments.length > 0 && threads.next_cursor && threads.next_cursor !== at) {
              more = threads.next_cursor;
              break;
            }
          }
          items.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
          const following = body.requests.length > 0 && body.next_cursor && body.next_cursor !== page ? body.next_cursor : null;
          const going = body.requests[index];
          const next = going ? [page, going.id, going.created_at, ...(more ? [more] : [])] : following ? [following] : null;
          return { items, next: next && JSON.stringify(next) };
        },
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
