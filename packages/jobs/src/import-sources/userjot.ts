import { randomUUID } from "node:crypto";

import { parseVideoUrl, videoEmbedUrl } from "@tuti/content";
import { Marked, type Tokens } from "marked";

import type { ArticleVersion, FeaturebaseAdmin, FeaturebaseArticle, FeaturebaseAuthor, FeaturebaseBoard, FeaturebaseChangelog, FeaturebaseCollection, FeaturebaseComment, FeaturebaseContact, FeaturebaseConversation, FeaturebasePart, FeaturebasePartAuthor, FeaturebasePost, FeaturebaseVoter, Page } from "../featurebase";
import { textHtml } from "./canny";
import type { ImportCompany, ImportSourceDefinition } from "./index";
import { keeper } from "./keep";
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
const markdownParser = new Marked({
  renderer: {
    paragraph(token) {
      const [link, ...rest] = token.tokens.filter((t) => !(t.type === "text" && t.raw.trim() === ""));
      const video = link?.type === "link" && rest.length === 0 ? parseVideoUrl((link as Tokens.Link).href) : null;
      return video ? `<iframe src="${videoEmbedUrl(video)}"></iframe>\n` : false;
    },
  },
});
export const userjotMarkdown = (body: string) => markdownParser.parse(body, { async: false });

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
type UserjotStatus = "draft" | "published" | "unpublished";
/** An article in one language, without its text (GET /help/articles), with every language it's in (`locales`). */
type UserjotArticleRow = {
  id: string;
  slug: string;
  url: string;
  title: string;
  description: string | null;
  locale: string;
  original_locale: string;
  default_locale: string;
  status: UserjotStatus;
  version: number;
  published_version: number | null;
  visibility: "public" | "unlisted" | "team";
  allow_indexing: boolean;
  collection_id: string | null;
  position: number | null;
  author: UserjotMember | null;
  content_updated_at: string | null;
  created_at: string;
  updated_at: string;
  locales: { locale: string; status: UserjotStatus; version: number; published_version: number | null }[];
};
/** One language of an article with its text (GET /help/articles/{id}): Markdown with UserJot's own blocks. */
type UserjotArticle = UserjotArticleRow & { body: string; keywords: string[] };
type UserjotCollection = { id: string; slug: string; name: string; description: string | null; icon: string | null; parent_id: string | null; position: number; locale: string; created_at: string };

/** UserJot's blocks in an article: callouts and an accordion, the innermost first (none of them inside). */
const BLOCK = /<(Note|Tip|Warning|Accordion)((?:\s+[\w-]+\s*=\s*"[^"]*")*)\s*>((?:(?!<(?:Note|Tip|Warning|Accordion)[\s>])[\s\S])*?)<\/\1\s*>/;

/**
 * An article's Markdown (GitHub's, with UserJot's <Note>, <Tip>, <Warning> and <Accordion title="…"> blocks, `{#id}`
 * after a heading and <kbd>) as HTML the import reads: callouts as quotes (Tuti has no callout of its own), an accordion
 * as collapsible details, keys as code, a heading's anchor left off (Tuti makes its own). Each block's Markdown is
 * rendered on its own and put back in its place, so what's inside it is never lost. Code (blocks and spans, as Markdown
 * parses them) is set aside first and put back as written, so an example of a block or an anchor stays one.
 */
export function userjotHtml(markdown: string): string {
  const blocks: string[] = [];
  const codes: string[] = [];
  // Where each block and each piece of code goes, by a mark no article's text can hold.
  const mark = randomUUID();
  let text = "";
  let from = 0;
  // ponytail: code nested in a list or an HTML block isn't set aside (its raw isn't the source's); set it aside too if help centers need it.
  markdownParser.walkTokens(markdownParser.lexer(markdown), (token) => {
    const at = token.type === "code" || token.type === "codespan" ? markdown.indexOf(token.raw, from) : -1;
    if (at >= 0) {
      text += `${markdown.slice(from, at)}${mark}c${codes.push(token.raw) - 1}c`;
      from = at + token.raw.length;
    }
  });
  text = (text + markdown.slice(from)).replace(/^(#{1,6}[ \t].*?)[ \t]*\{#[^}\s]+\}[ \t]*$/gm, "$1");
  const code = new RegExp(`${mark}c(\\d+)c`, "g");
  const restore = (part: string) => part.replace(code, (_, i: string) => codes[Number(i)]!);
  for (let match = BLOCK.exec(text); match; match = BLOCK.exec(text)) {
    const [whole, tag, attributes = "", inner = ""] = match;
    const html = userjotMarkdown(restore(inner.trim()));
    const title = (/title\s*=\s*"([^"]*)"/.exec(attributes)?.[1] ?? "").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    blocks.push(tag === "Accordion" ? `<details><summary>${title}</summary>${html}</details>` : `<blockquote>${html}</blockquote>`);
    text = `${text.slice(0, match.index)}\n\n<div data-userjot-block="${mark}-${blocks.length - 1}"></div>\n\n${text.slice(match.index + whole.length)}`;
  }
  // A block holds the ones inside it by their marks, always of lower numbers.
  const placed = new RegExp(`<div data-userjot-block="${mark}-(\\d+)"></div>`, "g");
  const expand = (html: string, below: number): string => html.replace(placed, (_, i: string) => (Number(i) < below ? expand(blocks[Number(i)]!, Number(i)) : ""));
  return expand(userjotMarkdown(restore(text)), blocks.length).replace(/<(\/?)kbd>/gi, "<$1code>");
}

/**
 * A help page by its address: `/articles/<slug>` or `/collections/<slug>` (under `/help/`, and after a language, as a
 * translation's: `/de/help/articles/<slug>`), as an article links it (no host) or on one of the help center's own
 * `hosts`. Another site's page of the same slug isn't one, nor another UserJot help center's.
 */
export function userjotDocsLink(path: string, url: URL, hosts: ReadonlySet<string>): { kind: "article" | "collection"; ref: string; language?: string } | null {
  const [, language, kind, slug] = /^\/(?:([a-z]{2}(?:[-_][A-Za-z]{2,4})?)\/)?(?:[\w-]+\/)?(articles|collections)\/([^/]+?)(?:\.md)?\/?$/.exec(path) ?? [];
  const ours = url.hostname === "source.invalid" || hosts.has(url.hostname);
  return slug && ours ? { kind: kind === "articles" ? "article" : "collection", ref: decodeURIComponent(slug), ...(language && { language }) } : null;
}

/** An icon as Tuti's (a Lucide name, kebab-case); an emoji is left out. */
const iconOf = (icon: string | null) => (icon && /^[A-Za-z][A-Za-z0-9-]*$/.test(icon) ? { type: "lucide", value: icon.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([a-zA-Z])(\d)/g, "$1-$2").toLowerCase() } : null);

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
/** Their member there, when it's a user's: a guest, an anonymous person or a teammate on a conversation is read as
 * someone without one (a lead by their identity), never a contact by their member, as `contact` reads members. */
const userOf = (actor: UserjotActor) => (actor.member?.type === "user" ? actor.member : null);
const personId = (actor: UserjotActor) => userOf(actor)?.id ?? IDENTITY + actor.id;

/** Who wrote an entry: a customer (a contact), a teammate (an admin), else UserJot's AI agent or its automation (the AI's). */
const partAuthorOf = (actor: UserjotActor): FeaturebasePartAuthor =>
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
  const author = partAuthorOf(entry.actor);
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
    // A teammate without a member there by their identity, as their messages' author (partAuthorOf): one placeholder.
    adminAssigneeId: c.assignee?.type === "team" ? (c.assignee.member?.id ?? c.assignee.id) : null,
    adminAssignee: c.assignee?.type === "team" ? { name: c.assignee.name, email: c.assignee.email } : null,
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
  docsLink: userjotDocsLink,
  connect: (token, { deadline, keep = keeper() }) => {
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
    /** Null for what UserJot no longer has, or a help center not started yet (404). */
    const unlessGone = <T>(read: Promise<T>): Promise<T | null> =>
      read.catch((error: unknown) => {
        if (error instanceof UserjotError && error.status === 404) {
          return null;
        }
        throw error;
      });
    // The people on the conversations read, by their contact id: a participant as their member, someone without a
    // member (an email's sender, a visitor) as a lead by their address, as Featurebase's leads come.
    const people = new Map<string, FeaturebaseContact>();
    const articlePath = (id: string) => `help/articles/${encodeURIComponent(id)}`;
    /** One language of an article, its draft or what readers see; null when it hasn't that. */
    const articleIn = async (id: string, locale: string | undefined, state: "draft" | "published") =>
      (await unlessGone(get<{ article: UserjotArticle }>(articlePath(id), { locale, state })))?.article ?? null;
    /** Each listed article's languages, the first its own (the help center's default, where it's in that), for reading its text. */
    const languagesOf = new Map<string, { own: string; locales: UserjotArticleRow["locales"] }>();
    /** The help center's hosts its listed articles' addresses are on (with the workspace's: docsHosts). */
    const hosts = new Set<string>();
    let workspace: Promise<{ url: string | null; modules?: Record<string, boolean> }> | undefined;
    /** The workspace, read once per connection: only a read that worked is kept, one that failed is tried again next time. */
    const readWorkspace = () =>
      (workspace ??= get<{ workspace: { url: string | null; modules?: Record<string, boolean> } }>("workspace").then(
        (body) => body.workspace,
        (error: unknown) => {
          workspace = undefined;
          throw error;
        },
      ));
    /** A part's check: refused (reason "off") when the workspace has turned its module off, from the workspace already read. */
    const moduleOn = (module: string) => async () => {
      if ((await readWorkspace()).modules?.[module] === false) {
        throw Object.assign(new UserjotError(403, `${module} is turned off in UserJot`), { reason: "off" });
      }
    };
    const addHost = (address: string | null | undefined) => {
      if (URL.canParse(address ?? "")) {
        hosts.add(new URL(address!).hostname);
      }
    };
    const articleOf = (row: UserjotArticleRow): FeaturebaseArticle => {
      addHost(row.url);
      const has = (locale: string) => row.locales.some((l) => l.locale === locale);
      const own = has(row.default_locale) ? row.default_locale : has(row.original_locale) ? row.original_locale : row.locale;
      languagesOf.set(row.id, { own, locales: row.locales });
      const at = row.locales.find((l) => l.locale === own) ?? row;
      const published = at.status === "published";
      return {
        id: row.id,
        parentId: row.collection_id,
        title: row.title,
        description: row.description,
        slug: row.slug,
        ref: row.slug,
        order: row.position,
        state: published ? "live" : "draft",
        isPublished: published,
        // Its draft's version past the one readers see: unpublished changes.
        isDraftDiffersFromLive: published && at.published_version !== null && at.version > at.published_version,
        author: row.author && { authorId: row.author.id, name: nameOf(row.author) },
        noindex: !row.allow_indexing,
        unlisted: row.visibility === "unlisted",
        teamOnly: row.visibility === "team",
        createdAt: row.created_at,
        updatedAt: row.content_updated_at ?? row.updated_at,
        url: row.url,
      };
    };
    const textOf = (a: UserjotArticle) => ({ title: a.title, description: a.description, body: userjotHtml(a.body), slug: a.slug, url: a.url });
    let listed: Promise<Set<string>> | undefined;
    let defaultLanguage: Promise<string | null> | undefined;
    const language = () =>
      (defaultLanguage ??= unlessGone(get<{ articles: UserjotArticleRow[] }>("help/articles", { limit: 1 })).then((body) => body?.articles[0]?.default_locale ?? null));
    const moreOf = (body: Members, cursor: string | null) => (body.members.length > 0 && body.next_cursor && body.next_cursor !== cursor ? body.next_cursor : null);
    return {
      checkCredential: readWorkspace,
      // A Free workspace may make 10 requests a minute, and starting waits on these: so the fewest. Its tokens can't be
      // limited to parts (its API has no scopes), so a part needs no read of its own: only whether the workspace has it on.
      checks: {
        team: async () => undefined,
        // Its approvals list: a token that can't read it would bring what's waiting for approval as published.
        feedback: async () => {
          await moduleOn("feedback")();
          await get("activity", { types: APPROVALS, limit: 1 });
        },
        contacts: async () => undefined,
        changelog: moduleOn("changelog"),
        inbox: moduleOn("conversations"),
        // The help center's language, read for the start anyway (a workspace that hasn't started it has nothing to bring).
        docs: language,
        avatars: async () => undefined,
      },
      read: {
        admins: () =>
          (admins ??= Promise.all([all<"members", UserjotMember>("members", "members", { type: "owner" }), all<"members", UserjotMember>("members", "members", { type: "admin" })]).then(
            (lists) => lists.flat().map(adminOf),
          )),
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
        language,
        // Its address (a verified custom domain, else its userjot.com subdomain) and those of the articles listed so far.
        // The workspace read once per connection.
        docsHosts: async () => {
          addHost((await readWorkspace()).url);
          return hosts;
        },
        // Every collection in one list, each with its name in the help center's other languages: those its articles are in.
        collections: async (): Promise<Page<FeaturebaseCollection>> => {
          const own = (await language()) ?? undefined;
          const read = async (locale?: string) => (await unlessGone(get<{ collections: UserjotCollection[] }>("help/collections", { locale })))?.collections ?? [];
          const listed = await read(own);
          // ponytail: the help center's languages are its articles', so each connection reads the whole list once; ask
          // UserJot for a languages endpoint if help centers grow to thousands of articles.
          const locales = listed.length === 0 ? [] : [...new Set((await all<"articles", UserjotArticleRow>("help/articles", "articles")).flatMap((a) => a.locales.map((l) => l.locale)))];
          const others: [string, UserjotCollection[]][] = [];
          for (const locale of locales.filter((l) => l !== own)) {
            others.push([locale, await read(locale)]);
          }
          return {
            items: listed.map((c) => ({
              id: c.id,
              parentId: c.parent_id,
              name: c.name,
              description: c.description,
              slug: c.slug,
              ref: c.slug,
              order: c.position,
              icon: iconOf(c.icon),
              createdAt: c.created_at,
              // Where it has its own words there: a name in another language falls back to the default's.
              versions: others.flatMap(([locale, list]) => {
                const there = list.find((t) => t.id === c.id);
                return there && there.locale === locale && (there.name !== c.name || (there.description ?? "") !== (c.description ?? "")) ? [{ locale, name: there.name, description: there.description }] : [];
              }),
            })),
            next: null,
          };
        },
        // Drafts, unpublished and published ones, each in its own language (its text is read with `article`).
        articles: async (cursor, limit) => {
          const body = await unlessGone(get<{ articles: UserjotArticleRow[]; next_cursor: string | null }>("help/articles", { limit: limit ?? PAGE, cursor }));
          const rows = body?.articles ?? [];
          return { items: rows.map(articleOf), next: rows.length > 0 && body?.next_cursor && body.next_cursor !== cursor ? body.next_cursor : null };
        },
        // What readers see of a published one; a draft's or an unpublished one's draft. One unpublished since the list was
        // read isn't gone: the page is read again (a failure that passes), and the list then says what it is.
        article: async (item) => {
          const own = languagesOf.get(item.id)?.own;
          const read = await articleIn(item.id, own, item.isPublished ? "published" : "draft");
          if (!read && item.isPublished && (await articleIn(item.id, own, "draft"))) {
            throw new UserjotError(0, "An article was unpublished in UserJot while it was read.");
          }
          return read && { ...item, ...textOf(read), keywords: read.keywords };
        },
        articleDraft: async (id) => {
          const read = await articleIn(id, languagesOf.get(id)?.own, "draft");
          return read && { id, ...textOf(read) };
        },
        // In the list (trashed ones aren't): an article's text read without its language would miss one not in the default.
        articleExists: async (id) => (await (listed ??= all<"articles", UserjotArticleRow>("help/articles", "articles").then((rows) => new Set(rows.map((row) => row.id))))).has(id),
        // Each other language's: what readers see where it's published there, else its draft (a draft translation, its
        // address not one readers reach).
        articleVersions: async (item) => {
          const languages = languagesOf.get(item.id);
          const versions: ArticleVersion[] = [];
          for (const { locale, status } of languages?.locales ?? []) {
            if (locale === languages!.own) {
              continue;
            }
            const live = status === "published";
            const read = await articleIn(item.id, locale, live ? "published" : "draft");
            if (read) {
              versions.push({ locale, ...textOf(read), ...(!live && { url: null, draft: true }) });
            }
          }
          return versions;
        },
        contacts: async (cursor) => {
          const body = await get<{ members: UserjotMember[]; next_cursor: string | null }>("members", { type: "user", limit: PAGE, cursor });
          return { items: body.members.map(userjotContact), next: body.members.length > 0 && body.next_cursor !== cursor ? body.next_cursor : null };
        },
        changelog: async (cursor, limit) => {
          // ponytail: its list promises no order, so every entry is read once in a run and sorted oldest first (by
          // publish_at); read them by date if a changelog grows to thousands.
          const order = (a: [string, string], b: [string, string]) => Date.parse(a[0]) - Date.parse(b[0]) || a[1].localeCompare(b[1]);
          const keyOf = (entry: UserjotChangelog): [string, string] => [entry.publish_at, entry.id];
          const entries = await keep("entries", async () => (await all<"changelogs", UserjotChangelog>("changelogs", "changelogs")).sort((a, b) => order(keyOf(a), keyOf(b))));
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
            people.set(personId(p), userOf(p) ? userjotContact(userOf(p) as UserjotMember) : { id: personId(p), type: "lead", email: p.email, name: p.name });
          }
          for (const { actor } of timeline.filter((entry) => entry.actor.type === "customer" && !people.has(personId(entry.actor)))) {
            // One with a member is read as one (contact), for their traits.
            if (!userOf(actor)) {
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
          return found && found.member.type === "user" ? userjotContact(found.member) : null;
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
