import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** The API token the fake accepts (as a Bearer token); any other is refused as UserJot refuses one (401 invalid_api_token). */
export const FAKE_USERJOT_KEY = "uj_live_fake_userjot_key";

type Row = Record<string, unknown>;

/**
 * What the fake serves, made up from the shapes in UserJot's OpenAPI document; change it freely. Lists in the order
 * UserJot keeps them; `companyMembers`, `votes`, `comments`, `changelogRequests` and `timeline` by their parent's id
 * (company members by member id).
 */
export type UserjotFixtures = {
  workspace: Row;
  members: Row[];
  companies: Row[];
  companyMembers: Record<string, string[]>;
  boards: Row[];
  tags: Row[];
  requests: Row[];
  votes: Record<string, Row[]>;
  comments: Record<string, Row[]>;
  changelogs: Row[];
  changelogRequests: Record<string, string[]>;
  collections: Row[];
  /** A collection's name and description in another language, by `<id>:<locale>` (without one, it falls back to its own). */
  collectionNames: Record<string, Row>;
  /**
   * Each in its default language, with its `body` and `html` (the single article's; lists leave them out): what readers
   * see of a published one, and its draft unless `articleTexts` has another.
   */
  articles: Row[];
  /** An article's text in a language and state, by `<id>:<locale>:<published|draft>`, over its row (a language in its `locales`). */
  articleTexts: Record<string, Row>;
  conversations: Row[];
  timeline: Record<string, Row[]>;
  /** Requests and comments held for approval: left out of the activity list. */
  held: string[];
  /** When a request or comment was approved (its `created` event's date there), by id; else when it was made. */
  approvedAt: Record<string, string>;
  /** How far back the activity list reaches (its window starts no earlier); null: as far as asked. */
  activityFrom: string | null;
};

/** Where the fixtures' images are: written into what the fake sends as its own `<url>/files/`. */
const FILES = "https://files.userjot-fake.invalid/";
/** A small green PNG (96×64). */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAIAAABqVuVZAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAaUlEQVR42u3QMQ0AAAgDsInDE55QiQNujiZV0NQ0hygQJEiQIEGCBAlCkCBBggQJEiQIQYIECRIkSJAgBAkSJEiQIEGCBCFIkCBBggQJEoQgQYIECRIkSBCCBAkSJEiQIEGCECRIkKB/Flv/efAam8K1AAAAAElFTkSuQmCC",
  "base64",
);

const CREATED = "2025-01-01T00:00:00.000Z";
const member = (id: string, type: string, first: string | null, last: string | null, email: string | null, rest: Row = {}): Row => ({
  id,
  external_id: null,
  type,
  email,
  first_name: first,
  last_name: last,
  avatar_url: null,
  traits: {},
  created_at: CREATED,
  ...rest,
});
const OWNER = member("mem_owner", "owner", "Olive", "Owner", "e2e-userjot-olive@example.com");
const ADMIN = member("mem_admin", "admin", "Arlo", "Admin", "e2e-userjot-arlo@example.com");
const MIRA = member("mem_mira", "user", "Mira", "Fenwick", "e2e-userjot-mira@example.com", {
  external_id: "app-user-42",
  avatar_url: `${FILES}mira.png`,
  traits: { plan: "pro", monthlySpend: 120, isTrialing: false, seats: 5 },
});
const TOBIAS = member("mem_tobias", "user", "Tobias", "Quill", "e2e-userjot-tobias@example.com", { traits: { plan: null } });
const JUNO = member("mem_juno", "user", "Juno", null, null);
const GUEST = member("mem_guest", "guest", "Gale", null, "e2e-userjot-guest@example.com");
/** Not in the members' list either: someone who left no name or address. */
const ANON = member("mem_anon", "anonymous", null, null, null);
const brief = ({ id, external_id, type, email, first_name, last_name, avatar_url, traits, created_at }: Row) => ({ id, external_id, type, email, first_name, last_name, avatar_url, traits, created_at });

const BOARD = { id: "board_features", name: "Features", slug: "features", color: "blue", type: "public", order: 0 };
const BUGS = { id: "board_bugs", name: "Bugs", slug: "bugs", color: "red", type: "private", order: 1 };
const boardOf = ({ id, name, slug, color, type }: Row) => ({ id, name, slug, color, type });
const TAG = { id: "tag_mobile", name: "Mobile" };
const request = (id: string, title: string, board: Row, author: Row, created_at: string, rest: Row = {}): Row => ({
  id,
  identifier: id.replace("req_", "UJ-"),
  slug: id,
  url: `https://example.userjot.com/p/${id}`,
  title,
  body: "",
  status: "pending",
  board: boardOf(board),
  visibility: "public",
  author: brief(author),
  tags: [],
  attachments: [],
  created_at,
  updated_at: created_at,
  status_updated_at: created_at,
  version: 1,
  vote_count: 0,
  comment_count: 0,
  merged_into: null,
  merged_request_count: 0,
  ...rest,
});
const comment = (id: string, requestId: string, author: Row, body: string, created_at: string, rest: Row = {}): Row => ({
  id,
  request_id: requestId,
  body,
  parent_id: null,
  visibility: "public",
  pinned: false,
  author: brief(author),
  attachments: [],
  created_at,
  updated_at: created_at,
  vote_count: 0,
  merged_from_request_id: null,
  replies: [],
  ...rest,
});
const article = (id: string, title: string, collectionId: string, body: string, rest: Row = {}): Row => ({
  id,
  slug: id.replace("art_", ""),
  path: `/articles/${id.replace("art_", "")}`,
  url: `https://example.userjot.com/help/articles/${id.replace("art_", "")}`,
  markdown_url: `https://example.userjot.com/help/articles/${id.replace("art_", "")}.md`,
  title,
  description: null,
  icon: null,
  locale: "en",
  original_locale: "en",
  default_locale: "en",
  status: "published",
  version: 1,
  published_version: 1,
  visibility: "public",
  allow_indexing: true,
  collection_id: collectionId,
  position: 0,
  author: null,
  published_at: CREATED,
  content_updated_at: CREATED,
  created_at: CREATED,
  updated_at: CREATED,
  locales: [{ locale: "en", status: "published", version: 1, published_version: 1, published_at: CREATED }],
  state: "published",
  body,
  html: `<p>${body}</p>`,
  keywords: [],
  live: true,
  ...rest,
});
const changelog = (id: string, title: string, publish_at: string, rest: Row): Row => ({
  id,
  title,
  slug: id.replace("cl_", ""),
  url: `https://example.userjot.com/updates/${id.replace("cl_", "")}`,
  body: "",
  html: "",
  short: null,
  cover: null,
  status: "published",
  publish_at,
  created_at: CREATED,
  updated_at: CREATED,
  tags: [],
  authors: [],
  ...rest,
});
const collection = (id: string, slug: string, name: string, rest: Row = {}): Row => ({
  id,
  slug,
  path: `/collections/${slug}`,
  url: `https://example.userjot.com/help/collections/${slug}`,
  name,
  description: null,
  icon: null,
  parent_id: null,
  position: 0,
  article_count: 1,
  locale: "en",
  original_locale: "en",
  created_at: CREATED,
  updated_at: CREATED,
  ...rest,
});
const locales = (...rows: [string, string, number, number | null][]) =>
  rows.map(([locale, status, version, published_version]) => ({ locale, status, version, published_version, published_at: published_version ? CREATED : null }));

const actor = (type: string, who: Row | null, name: string, email: string | null = null) => ({
  id: who ? `ident_${String(who.id)}` : `ident_${name.toLowerCase()}`,
  type,
  name,
  email: who?.email ?? email,
  avatar_url: null,
  member: who && { id: who.id, external_id: who.external_id, type: who.type },
});
/** A conversation's customer: with their whole member, or none (an email's sender). */
const participant = (who: Row | null, email: string | null = null, name = "") => ({ ...actor("customer", who, name || [who?.first_name, who?.last_name].filter(Boolean).join(" "), email), member: who && brief(who) });
const SAM = participant(null, "e2e-userjot-sam@example.com", "Sam Sender");
const SAM_ACTOR = actor("customer", null, "Sam Sender", "e2e-userjot-sam@example.com");
const conversation = (id: string, source: string, status: string, subject: string, participants: Row[], created_at: string, rest: Row = {}): Row => ({
  id,
  identifier: id.replace("conv_", "CHAT-"),
  status,
  inbox_state: status === "open" ? "needs_team" : null,
  source,
  subject,
  preview: null,
  participants,
  assignee: null,
  snoozed_until: null,
  resolved_at: null,
  last_customer_message_at: created_at,
  last_reply_at: null,
  created_at,
  updated_at: created_at,
  version: 1,
  ...rest,
});
const entry = (id: string, conversationId: string, type: string, by: Row, created_at: string, body?: string, attachments: Row[] = []): Row => ({
  id,
  conversation_id: conversationId,
  sequence: Number(id.replace("tl_", "")),
  visibility: type === "note" ? "internal" : "public",
  actor: by,
  created_at,
  type,
  ...(body !== undefined && { body, attachments, edited_at: null }),
});

/**
 * Made-up UserJot data: an owner and an admin (the team), three users (one with an id in the team's app, traits and an
 * avatar; one with an address only; one with neither), a guest and an anonymous person (not in the members' list); two
 * companies, one with an external id and traits; two boards (one private), a tag, requests (one merged into another)
 * with votes and comments, all approved (`held`: none); changelog entries linked to a request, one scheduled and a
 * draft; a help center (two collections, one inside the other, with a name in German; a published article with
 * UserJot's blocks, an image, keywords, unpublished changes, a German version and a French draft; an unlisted one kept
 * from search engines that links to the others; one for the team; a draft); conversations (widget, email, the team's
 * and spam) with their timelines.
 */
export function userjotFixtures(): UserjotFixtures {
  return {
    workspace: {
      id: "ws_fake",
      name: "Fake workspace",
      url: "https://example.userjot.com",
      website: null,
      plan: "starter",
      modules: { feedback: true, roadmap: true, changelog: true, conversations: true, help_center: true },
      setup: { open_steps: [] },
    },
    members: [OWNER, ADMIN, MIRA, TOBIAS, JUNO, GUEST, ANON],
    companies: [
      {
        id: "co_acme",
        external_id: "acme",
        name: "Acme",
        domain: "acme.example",
        logo_url: null,
        traits: { plan: "enterprise", monthlySpend: 4800, industry: "Software", companySize: 120 },
        created_at: CREATED,
      },
      { id: "co_globex", external_id: null, name: "Globex", domain: null, logo_url: null, traits: {}, created_at: CREATED },
    ],
    // Acme has a user, another user and a teammate (who isn't a contact); Globex one user.
    companyMembers: { co_acme: ["mem_mira", "mem_tobias", "mem_admin"], co_globex: ["mem_juno"] },
    boards: [BOARD, BUGS],
    tags: [TAG],
    requests: [
      request("req_dark", "Dark mode", BOARD, MIRA, "2025-02-01T10:00:00.000Z", {
        body: `Night owls need **it**.`,
        status: "planned",
        tags: [TAG],
        attachments: [{ id: "att_dark", url: `${FILES}dark.png` }],
        vote_count: 4,
        comment_count: 3,
        merged_request_count: 1,
      }),
      request("req_crash", "Crash on login", BUGS, TOBIAS, "2025-02-02T10:00:00.000Z", { visibility: "private", status: "in_progress" }),
      request("req_guest", "Guest idea", BOARD, GUEST, "2025-02-03T10:00:00.000Z", { status: "review" }),
      // Merged into Dark mode: its vote and comment are listed there.
      request("req_dupe", "Night theme", BOARD, JUNO, "2025-02-04T10:00:00.000Z", { merged_into: { id: "req_dark", identifier: "UJ-dark", slug: "req_dark", url: "https://example.userjot.com/p/req_dark", title: "Dark mode" } }),
    ],
    votes: {
      req_dark: [
        { id: "vote_1", request_id: "req_dark", voter: brief(MIRA), created_at: "2025-02-01T10:00:00.000Z", merged_from_request_id: null },
        { id: "vote_2", request_id: "req_dark", voter: brief(TOBIAS), created_at: "2025-02-05T10:00:00.000Z", merged_from_request_id: null },
        { id: "vote_3", request_id: "req_dark", voter: brief(JUNO), created_at: "2025-02-04T10:00:00.000Z", merged_from_request_id: "req_dupe" },
        { id: "vote_4", request_id: "req_dark", voter: brief(GUEST), created_at: "2025-02-08T10:00:00.000Z", merged_from_request_id: null },
      ],
      // Its own list too: Tobias voted on both, counted once.
      req_dupe: [
        { id: "vote_3", request_id: "req_dupe", voter: brief(JUNO), created_at: "2025-02-04T10:00:00.000Z", merged_from_request_id: null },
        { id: "vote_5", request_id: "req_dupe", voter: brief(TOBIAS), created_at: "2025-02-04T12:00:00.000Z", merged_from_request_id: null },
      ],
    },
    comments: {
      req_dark: [
        comment("cmt_plan", "req_dark", ADMIN, "Planned for June.", "2025-02-06T10:00:00.000Z", {
          pinned: true,
          replies: [comment("cmt_reply", "req_dark", MIRA, "Thanks!", "2025-02-07T10:00:00.000Z", { parent_id: "cmt_plan" })],
        }),
        comment("cmt_note", "req_dark", OWNER, "Big customer asked too.", "2025-02-06T11:00:00.000Z", { visibility: "internal" }),
        // Made on Night theme, pinned there, and moved here by the merge.
        comment("cmt_dupe", "req_dark", JUNO, "Same here.", "2025-02-04T11:00:00.000Z", { pinned: true, merged_from_request_id: "req_dupe" }),
      ],
      req_dupe: [comment("cmt_dupe", "req_dupe", JUNO, "Same here.", "2025-02-04T11:00:00.000Z", { pinned: true })],
      req_guest: [comment("cmt_anon", "req_guest", ANON, "Me too.", "2025-02-09T10:00:00.000Z")],
    },
    changelogs: [
      {
        id: "cl_dark",
        title: "Dark mode is here",
        slug: "dark-mode-is-here",
        url: "https://example.userjot.com/updates/dark-mode-is-here",
        body: `Easy on the eyes.\n\n![Dark mode](${FILES}dark.png)`,
        html: `<p>Easy on the eyes.</p><p><img src="${FILES}dark.png" alt="Dark mode"></p>`,
        short: null,
        cover: null,
        status: "published",
        publish_at: "2025-03-01T09:00:00.000Z",
        created_at: "2025-02-28T09:00:00.000Z",
        updated_at: "2025-03-01T09:00:00.000Z",
        tags: [{ id: "cltag_new", name: "New" }],
        authors: [brief(OWNER)],
      },
      // Published for later (scheduled), with a cover, a video and two authors.
      changelog("cl_soon", "Faster sync", "2099-01-01T09:00:00.000Z", {
        body: "Sync is twice as fast.\n\n[YouTube video](https://www.youtube.com/embed/dQw4w9WgXcQ)",
        cover: { id: "asset_cover", url: `${FILES}cover.png`, name: "cover.png", content_type: "image/png", size_bytes: 120, kind: "image", image: { width: 96, height: 64 }, created_at: CREATED },
        short: "Sync, faster.",
        tags: [{ id: "cltag_improved", name: "Improved" }],
        authors: [brief(ADMIN), brief(OWNER)],
      }),
      // A draft dated before the others, by someone no longer on the team.
      changelog("cl_draft", "Login fix", "2025-02-15T09:00:00.000Z", {
        status: "draft",
        body: "Logging in works again.",
        tags: [{ id: "cltag_fixed", name: "Fixed" }],
        authors: [brief(member("mem_former", "admin", "Fern", "Former", "e2e-userjot-fern@example.com"))],
      }),
    ],
    changelogRequests: { cl_dark: ["req_dark"], cl_soon: ["req_dark"], cl_draft: ["req_crash"] },
    collections: [
      collection("col_start", "getting-started", "Getting started", { icon: "Rocket", description: "The basics." }),
      collection("col_advanced", "advanced", "Advanced", { icon: "⚙️", parent_id: "col_start" }),
    ],
    collectionNames: { "col_start:de": { name: "Erste Schritte", description: "Die Grundlagen.", locale: "de" } },
    articles: [
      article("art_welcome", "Welcome", "col_start", `Start here.\n\n<Note>\nRead **this** first.\n</Note>\n\n![The dashboard](${FILES}guide.png)\n\nThen see [setup](/articles/setup).`, {
        description: "Where to begin.",
        keywords: ["intro", "first steps"],
        version: 2,
        locales: locales(["en", "published", 2, 1], ["de", "published", 1, 1], ["fr", "draft", 1, null]),
      }),
      article("art_setup", "Setup", "col_advanced", `<Accordion title="Before you start">\nHave your <kbd>API</kbd> key.\n</Accordion>\n\nBack to [the basics](https://example.userjot.com/help/collections/getting-started).`, {
        visibility: "unlisted",
        allow_indexing: false,
        position: 1,
      }),
      article("art_internal", "Internal runbook", "col_start", "For the team only.", { visibility: "team", position: 2 }),
      article("art_draft", "Coming soon", "col_start", "Not ready.", { status: "draft", published_version: null, published_at: null, position: 3, locales: locales(["en", "draft", 1, null]) }),
    ],
    articleTexts: {
      "art_welcome:en:draft": { title: "Welcome!", body: "Start here, now with more." },
      "art_welcome:fr:draft": { title: "Bienvenue", slug: "bienvenue", body: "Commencez ici." },
      "art_welcome:de:published": { title: "Willkommen", slug: "willkommen", description: "Wo man anfängt.", body: "Fang hier an.", url: "https://example.userjot.com/de/help/articles/willkommen" },
    },
    conversations: [
      // Open, snoozed, assigned to the admin.
      conversation("conv_hello", "widget", "open", "Exporting", [participant(MIRA)], "2025-04-01T10:00:00.000Z", { assignee: actor("team", ADMIN, "Arlo Admin"), snoozed_until: "2099-01-01T09:00:00.000Z" }),
      // By email from someone without a member there, resolved.
      conversation("conv_email", "email", "resolved", "Invoice", [SAM], "2025-04-02T10:00:00.000Z"),
      // Started by the team, archived.
      conversation("conv_team", "team", "archived", "Your trial", [participant(TOBIAS)], "2025-04-03T10:00:00.000Z"),
      conversation("conv_spam", "email", "spam", "Cheap watches", [participant(null, "e2e-userjot-spam@example.com", "Spammer")], "2025-04-04T10:00:00.000Z"),
    ],
    held: [],
    approvedAt: {},
    activityFrom: null,
    timeline: {
      conv_hello: [
        entry("tl_1", "conv_hello", "message", actor("customer", MIRA, "Mira Fenwick"), "2025-04-01T10:00:00.000Z", "Can I **export**?", [
          { id: "att_1", name: "screenshot.png", content_type: "image/png", size_bytes: 120, url: `${FILES}screenshot.png`, url_expires_at: "2099-01-01T00:00:00.000Z" },
        ]),
        entry("tl_2", "conv_hello", "message", actor("ai", null, "Juno"), "2025-04-01T10:00:05.000Z", "Yes: Settings → Export."),
        { ...entry("tl_3", "conv_hello", "ai_handoff", actor("ai", null, "Juno"), "2025-04-01T10:01:00.000Z"), handoff_reason: "user_requested_human", handoff_trigger: "customer_button" },
        entry("tl_4", "conv_hello", "note", actor("team", OWNER, "Olive Owner"), "2025-04-01T10:02:00.000Z", "Mira is on the Pro plan."),
        { ...entry("tl_5", "conv_hello", "assigned", actor("team", OWNER, "Olive Owner"), "2025-04-01T10:02:30.000Z"), assignee: actor("team", ADMIN, "Arlo Admin"), previous_assignee: null },
        entry("tl_6", "conv_hello", "message", actor("team", ADMIN, "Arlo Admin"), "2025-04-01T10:03:00.000Z", "It's under Settings → Export, as CSV."),
      ],
      conv_email: [
        // Its file's signed address has expired: it can't be copied.
        entry("tl_7", "conv_email", "message", SAM_ACTOR, "2025-04-02T10:00:00.000Z", "Could you resend my invoice?", [
          { id: "att_2", name: "invoice.pdf", content_type: "application/pdf", size_bytes: 120, url: `${FILES}expired.pdf`, url_expires_at: "2025-04-02T11:00:00.000Z" },
        ]),
        entry("tl_8", "conv_email", "message", actor("team", OWNER, "Olive Owner"), "2025-04-02T11:00:00.000Z", "Here it is."),
        { ...entry("tl_9", "conv_email", "resolved", actor("team", OWNER, "Olive Owner"), "2025-04-02T11:00:01.000Z"), resolution_reason: "manual" },
      ],
      conv_team: [entry("tl_10", "conv_team", "message", actor("team", OWNER, "Olive Owner"), "2025-04-03T10:00:00.000Z", "How is your trial going?")],
      conv_spam: [entry("tl_11", "conv_spam", "message", actor("customer", null, "Spammer"), "2025-04-04T10:00:00.000Z", "Buy now")],
    },
  };
}

export type UserjotFake = {
  url: string;
  env: { USERJOT_API_URL: string };
  fixtures: UserjotFixtures;
  /** A page holds at most this many (UserJot: 100), so a few fixtures make several pages. */
  pageSize: number;
  /** Requests made, as `GET /v1/members?type=user&limit=100`. */
  requests: string[];
  /** The next `times` requests answer `status` (429, 500, …) with these headers (Retry-After), in UserJot's error envelope. */
  failNext(status: number, times?: number, headers?: Record<string, string>): void;
  /** Runs as each request arrives, before it's answered (to change the fixtures between two reads). */
  onRequest?: (request: string) => void;
  close(): Promise<void>;
};

type Send = (code: number, body: unknown) => void;
/** A route: its path's pattern (its groups the path's ids) and what it answers. */
type Route = [RegExp, (match: string[], query: URLSearchParams, fixtures: UserjotFixtures, send: Send, paged: (key: string, rows: Row[]) => void, pageSize: number) => void];

const notFound = (send: Send, what: string) => send(404, { error: { code: "not_found", message: `${what} not found` } });
const byId = (rows: Row[], id: string | undefined): Row | undefined => rows.find((row) => row.id === id);
/** Leaves out what UserJot's lists leave out of an article (its text: GET /help/articles/{id} has it). */
const listed = ({ body: _body, html: _html, keywords: _keywords, live: _live, state: _state, author: _author, ...rest }: Row) => rest;

/** What the fake answers, by path under /v1; add a route for each endpoint a later part reads. */
const ROUTES: Route[] = [
  [/^\/workspace$/, (_, __, f, send) => send(200, { workspace: f.workspace })],
  [/^\/members$/, (_, q, f, __, paged) => paged("members", f.members.filter((row) => (q.get("type") ? row.type === q.get("type") : ["user", "admin", "owner"].includes(String(row.type)))))],
  // Guests and anonymous people aren't returned, as UserJot's own GET /members/{id}.
  [/^\/members\/([^/]+)$/, ([id], _, f, send) => {
    const member = byId(f.members, id);
    return member && ["user", "admin", "owner"].includes(String(member.type)) ? send(200, { member }) : notFound(send, "Member");
  }],
  [/^\/companies$/, (_, __, f, ___, paged) => paged("companies", f.companies)],
  [
    /^\/companies\/([^/]+)\/members$/,
    ([id], _, f, send, paged) => (byId(f.companies, id) ? paged("members", (f.companyMembers[id!] ?? []).flatMap((m) => [byId(f.members, m)].filter((row) => row !== undefined))) : notFound(send, "Company")),
  ],
  [/^\/boards$/, (_, __, f, send) => send(200, { boards: f.boards })],
  [/^\/requests\/tags$/, (_, __, f, send) => send(200, { tags: f.tags })],
  // Newest first unless asked otherwise; merged ones only when asked.
  [
    /^\/requests$/,
    (_, q, f, __, paged) => {
      const rows = f.requests.filter((row) => q.get("include_merged") === "true" || !row.merged_into);
      paged("requests", q.get("sort") === "oldest" ? rows : [...rows].reverse());
    },
  ],
  [/^\/requests\/([^/]+)$/, ([id], _, f, send) => (byId(f.requests, id) ? send(200, { request: byId(f.requests, id) }) : notFound(send, "Request"))],
  [/^\/requests\/([^/]+)\/votes$/, ([id], _, f, send, paged) => (byId(f.requests, id) ? paged("votes", f.votes[id!] ?? []) : notFound(send, "Request"))],
  [/^\/requests\/([^/]+)\/comments$/, ([id], _, f, send, paged) => (byId(f.requests, id) ? paged("comments", f.comments[id!] ?? []) : notFound(send, "Request"))],
  // Only requests' and comments' `created` events here, approved ones, dated when they were approved, in the window asked
  // (a cursor keeps its window).
  [
    /^\/activity$/,
    (_, q, f, send, __, pageSize) => {
      const cursor = q.get("cursor") ? (JSON.parse(Buffer.from(q.get("cursor")!, "base64url").toString()) as { at: number; since: string; until: string }) : null;
      const until = cursor?.until ?? new Date(Math.min(Date.parse(q.get("until") ?? "9999-01-01"), Date.now())).toISOString();
      const asked = q.get("since") ?? new Date(Date.parse(until) - 86_400_000).toISOString();
      const since = cursor?.since ?? (f.activityFrom && f.activityFrom > asked ? f.activityFrom : asked);
      const types = q.getAll("types");
      const dated = (row: Row) => f.approvedAt[String(row.id)] ?? String(row.created_at);
      const events = [
        ...f.requests.map((row) => ({ id: `act_${String(row.id)}`, type: "request.created", created_at: dated(row), data: { request: row } })),
        ...Object.values(f.comments)
          .flat()
          .flatMap((row) => [row, ...((row.replies as Row[] | undefined) ?? [])])
          .filter((row) => row.visibility === "public")
          .map((row) => ({ id: `act_${String(row.id)}`, type: "request.comment.created", created_at: dated(row), data: { comment: row } })),
      ]
        .filter((event) => !f.held.includes(String((event.data as { request?: Row; comment?: Row }).request?.id ?? (event.data as { comment?: Row }).comment?.id)))
        .filter((event) => (types.length === 0 || types.includes(event.type)) && event.created_at >= since && event.created_at < until)
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
      const start = cursor?.at ?? 0;
      const end = start + Math.min(Number(q.get("limit") ?? 25), 100, pageSize);
      send(200, {
        window: { since, until },
        events: events.slice(start, end),
        next_cursor: end < events.length ? Buffer.from(JSON.stringify({ at: end, since, until })).toString("base64url") : null,
      });
    },
  ],
  [/^\/changelogs$/, (_, q, f, __, paged) => paged("changelogs", f.changelogs.filter((row) => !q.get("status") || row.status === q.get("status")))],
  [
    /^\/changelogs\/([^/]+)\/requests$/,
    ([id], _, f, send) => (byId(f.changelogs, id) ? send(200, { requests: (f.changelogRequests[id!] ?? []).flatMap((r) => [byId(f.requests, r)].filter((row) => row !== undefined)) }) : notFound(send, "Changelog")),
  ],
  [/^\/help\/collections$/, (_, q, f, send) => send(200, { collections: f.collections.map((row) => ({ ...row, ...f.collectionNames[`${String(row.id)}:${q.get("locale")}`] })) })],
  [/^\/help\/articles$/, (_, q, f, __, paged) => paged("articles", f.articles.filter((row) => !q.get("collection_id") || row.collection_id === q.get("collection_id")).map(listed))],
  // A language it's in (its default without one), its draft unless asked for what readers see (404 when that isn't published).
  [
    /^\/help\/articles\/([^/]+)$/,
    ([id], q, f, send) => {
      const row = byId(f.articles, id);
      const locale = q.get("locale") ?? String(row?.default_locale);
      const state = q.get("state") ?? "draft";
      const there = (row?.locales as Row[] | undefined)?.find((l) => l.locale === locale);
      if (!row || !there || (state === "published" && there.status !== "published")) {
        return notFound(send, "Article");
      }
      send(200, { article: { ...row, ...f.articleTexts[`${id}:${locale}:${state}`], locale, state } });
    },
  ],
  // Spam only when asked for (its default leaves it out).
  [/^\/conversations$/, (_, q, f, __, paged) => paged("conversations", f.conversations.filter((row) => (q.getAll("statuses").length > 0 ? q.getAll("statuses") : ["open", "resolved", "archived"]).includes(String(row.status))))],
  [/^\/conversations\/([^/]+)$/, ([id], _, f, send) => (byId(f.conversations, id) ? send(200, { conversation: byId(f.conversations, id) }) : notFound(send, "Conversation"))],
  [/^\/conversations\/([^/]+)\/timeline$/, ([id], _, f, send, paged) => (byId(f.conversations, id) ? paged("entries", f.timeline[id!] ?? []) : notFound(send, "Conversation"))],
];

/** A local stand-in for UserJot's API: it checks the token and serves fixtures, paged by cursor as UserJot pages its lists. */
export async function startUserjotFake(): Promise<UserjotFake> {
  const files = new Map([
    ["mira.png", PNG],
    ["dark.png", PNG],
    ["cover.png", PNG],
    ["screenshot.png", PNG],
    ["guide.png", PNG],
  ]);
  let failing: { status: number; times: number; headers: Record<string, string> } | undefined;
  const server = createServer((req, res) => {
    const send: Send = (code, body) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(body).replaceAll(FILES, `${fake.url}/files/`));
    const url = new URL(req.url ?? "/", "http://fake");
    const path = url.pathname;
    if (path.startsWith("/files/")) {
      const file = files.get(path.slice("/files/".length));
      return file ? res.writeHead(200, { "Content-Type": "image/png" }).end(file) : notFound(send, "File");
    }
    fake.requests.push(`${req.method} ${path}${url.search}`);
    fake.onRequest?.(`${req.method} ${path}${url.search}`);
    if (failing) {
      const { status: code, headers } = failing;
      failing = --failing.times > 0 ? failing : undefined;
      return res.writeHead(code, { "Content-Type": "application/json", ...headers }).end(JSON.stringify({ error: { code: code === 429 ? "rate_limited" : "internal_error", message: "fake failure" } }));
    }
    if (req.headers.authorization !== `Bearer ${FAKE_USERJOT_KEY}`) {
      return send(401, { error: { code: "invalid_api_token", message: "Invalid API token" } });
    }
    const query = url.searchParams;
    // Cursors are opaque: here, the next row's index, base64url.
    const paged = (key: string, rows: Row[]) => {
      const limit = Math.min(Number(query.get("limit") ?? 50), 100, fake.pageSize);
      const cursor = query.get("cursor");
      const start = cursor ? Number(Buffer.from(cursor, "base64url").toString()) : 0;
      const end = start + limit;
      return send(200, { [key]: rows.slice(start, end), next_cursor: end < rows.length ? Buffer.from(String(end)).toString("base64url") : null });
    };
    const route = path.startsWith("/v1/") && req.method === "GET" ? ROUTES.find(([pattern]) => pattern.test(path.slice(3))) : undefined;
    if (!route) {
      return notFound(send, `the fake doesn't serve ${req.method} ${path}:`);
    }
    route[1](route[0].exec(path.slice(3))!.slice(1).map(decodeURIComponent), query, fake.fixtures, send, paged, fake.pageSize);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const fake: UserjotFake = {
    url,
    env: { USERJOT_API_URL: `${url}/v1` },
    fixtures: userjotFixtures(),
    pageSize: 100,
    requests: [],
    failNext: (code, times = 1, headers = {}) => void (failing = { status: code, times, headers }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  return fake;
}
