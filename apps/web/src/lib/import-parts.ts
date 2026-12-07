import type { ImportSource } from "@tuti/db";
import type { CSV_FIELDS, CsvKind } from "@tuti/jobs";

import type { ImportView } from "@/server/operations/imports";

/**
 * What an import can bring from another tool (docs/plan.md, Switching from Featurebase), as the setup step offers it:
 * only parts that are built. `needs`: parts it can't come without (Feedback and Inbox need Contacts, so the right people
 * wrote each post and message). `media`: it brings images or files, which need media storage. In the order the import
 * runs them (@tuti/jobs IMPORT_PARTS).
 */
export const IMPORT_PARTS = {
  team: {
    label: "Team",
    description: "Your {source} team, as invitations you review and send. They join as members; owners can change roles in Team.",
    brings: "Your team, as invitations to send",
    needs: [],
    media: false,
    see: { label: "See team", page: "settings/team" },
    steps: { team: "Team" },
    kinds: ["invitations"],
  },
  contacts: {
    label: "Contacts",
    description: "Your users, with their custom fields and company, as Users.",
    brings: "Your users, with their custom fields",
    needs: [],
    media: false,
    see: { label: "See users", page: "users" },
    steps: { contacts: "Contacts" },
    kinds: ["contacts", "companies"],
  },
  feedback: {
    label: "Feedback",
    description: "Boards, posts, votes and comments, with their dates; the team's private comments as notes.",
    brings: "Boards, posts, votes and comments",
    needs: ["contacts"],
    media: true,
    see: { label: "See feedback", page: "feedback" },
    steps: { posts: "Posts", votes: "Votes", comments: "Comments", embeddings: "Duplicate check" },
    kinds: ["boards", "posts", "votes", "comments", "notes", "images", "files", "videos"],
  },
  changelog: {
    label: "Changelog",
    description: "Your updates, published at their dates (drafts stay drafts), with their images; categories like New, Improved and Fixed become tags. Nothing is emailed.",
    brings: "Your updates, with their images",
    needs: [],
    media: true,
    see: { label: "See changelog", page: "changelog" },
    steps: { changelog: "Changelog" },
    kinds: ["changelogEntries", "heldEntries", "changelogImages", "changelogFiles", "changelogVideos", "changelogComments"],
  },
  docs: {
    label: "Help center",
    description: "Collections and articles, with their images, files and the links between them.",
    brings: "Collections and articles, with their images",
    needs: [],
    media: true,
    see: { label: "See help center", page: "help-center" },
    steps: { "docs-collections": "Collections", "docs-articles": "Articles", "docs-content": "Text and images", "docs-unreached": "Final check" },
    kinds: ["collections", "articles", "heldDrafts", "privateDrafts", "limitDrafts", "unpublishedChanges", "translations", "articleImages", "articleFiles", "articleVideos", "oldAddresses", "notRedirected"],
  },
  inbox: {
    label: "Inbox",
    description: "Conversations with their messages, notes and images, as the Inbox.",
    brings: "Conversations and their messages",
    needs: ["contacts"],
    media: true,
    see: { label: "See conversations", page: "inbox" },
    steps: { conversations: "Conversations" },
    kinds: ["conversations", "messages", "attachments"],
  },
  // Last, so nothing waits for it: the least of it, and the slowest.
  avatars: {
    label: "Profile pictures",
    description: "Your users' uploaded profile pictures, copied last so the rest doesn't wait for them.",
    brings: "Your users' profile pictures",
    needs: ["contacts"],
    media: true,
    // Contacts' See users is the way to them.
    see: null,
    steps: { avatars: "Profile pictures" },
    kinds: ["avatars"],
  },
} as const satisfies Record<string, ImportPartInfo>;

/**
 * `description`: as the setup step offers it, `{source}` the tool's name. `brings`: what it brings, in a few words, while it waits its turn. `see`: where what it brought is in the app, once the
 * import ends (null: another part's link goes there). `steps`: its steps (@tuti/jobs IMPORT_PARTS) and what each is called; `kinds`: what it counts (imports'
 * counts), in the order it brings them.
 */
export type ImportPartInfo = {
  label: string;
  description: string;
  brings: string;
  needs: readonly string[];
  media: boolean;
  see: { label: string; page: string } | null;
  steps: Record<string, string>;
  kinds: readonly string[];
};
export type ImportPart = keyof typeof IMPORT_PARTS;

/**
 * The tools an import brings from, as "Where are you coming from?" and Settings → Import & export list them, each with the parts
 * it has (in IMPORT_PARTS' order) and what the team gives it: an API key (`keysUrl`: where it's made) or a site's
 * address, by the import row's `source` (lowercase; typecheck fails till each has one). Its reading is @tuti/jobs
 * import-sources; adding one is an entry here and its file there.
 */
export const IMPORT_SOURCES = {
  featurebase: {
    name: "Featurebase",
    description: "Bring your team, users, feedback, help center and inbox across with an API key.",
    parts: ["team", "contacts", "feedback", "changelog", "docs", "inbox", "avatars"],
    credential: {
      kind: "key",
      // Its dashboard's Settings → API, after signing in.
      keysUrl: "https://auth.featurebase.app/login?redirect=/settings/api",
      help: "In Featurebase, Settings → API. It's kept only while the import runs.",
    },
  },
  intercom: {
    name: "Intercom",
    description: "Bring your users and help center across with an access token.",
    parts: ["contacts", "docs", "avatars"],
    credential: {
      kind: "key",
      // Its Developer Hub, where an app's access token is (Authentication).
      keysUrl: "https://app.intercom.com/a/apps/_/developer-hub",
      help: "In Intercom's Developer Hub, open or create an app; its access token is under Authentication. It's kept only while the import runs.",
    },
  },
  ferndesk: {
    name: "Ferndesk",
    description: "Bring your team, help center, changelog, users and your helpdesk's and AI assistant's conversations across with an API key.",
    parts: ["team", "contacts", "changelog", "docs", "inbox"],
    // Its users have no company, its changelog has tags (not categories) and may be several, and its conversations are its helpdesk's and its AI assistant's.
    partDescriptions: {
      contacts: "Your help center's users, with their attributes, as Users.",
      changelog: "Your changelog entries (from every changelog, into one) with their images and dates; published ones come as drafts or published, as you pick, and drafts stay drafts. Tags like New, Improved and Fixed become Tuti's. Nothing is emailed.",
      inbox: "Your helpdesk's conversations with their notes and files, and your AI assistant's chats, closed, as the Inbox. Nothing is emailed.",
    },
    partBrings: { contacts: "Your help center's users", changelog: "Your changelog entries, with their images", inbox: "Your helpdesk's and AI assistant's conversations" },
    askPublish: true,
    credential: {
      kind: "key",
      keysUrl: "https://ferndesk.com/app/settings/developers",
      // Drafts need Write content (Ferndesk's scopes); its Full access preset has every scope the import reads.
      help: "In Ferndesk, Developers → API → New API key, with Full access (it reads drafts, the helpdesk and AI conversations). It's kept only while the import runs.",
    },
  },
  canny: {
    name: "Canny",
    description: "Bring your users, feedback and changelog across with an API key.",
    parts: ["contacts", "feedback", "changelog", "avatars"],
    // Its changelog has types, not categories; scheduled entries come as drafts.
    partDescriptions: {
      changelog: "Your updates, published at their dates (drafts and scheduled ones as drafts), with their images; their types (New, Improved, Fixed) become tags, and each is linked to the posts it shipped (a published one only to those already completed) when Feedback comes in with it or before. Nothing is emailed.",
    },
    credential: {
      kind: "key",
      keysUrl: "https://canny.io/admin/settings/api",
      help: "In Canny, Settings → API. It's kept only while the import runs.",
    },
  },
  frill: {
    name: "Frill",
    description: "Bring your users, ideas and announcements across with an API key.",
    parts: ["contacts", "feedback", "changelog", "avatars"],
    // Its API gives followers no custom fields or company, doesn't say which boards or ideas are private, and calls posts ideas
    // and its changelog announcements.
    askPostVisibility: true,
    partDescriptions: {
      contacts: "Your Frill users, with their names and email addresses, as Users.",
      feedback:
        "Your ideas, with their statuses, votes, comments and images, in one board; the team's notes as notes. Bugs come as Private; ideas waiting for approval, rejected or archived stay out.",
      changelog:
        "Your announcements, published at their dates (drafts and scheduled ones as drafts), with their images; categories like New, Improved and Fixed become tags, and each is linked to the ideas it shipped (a published one only to those already completed) when Feedback comes in with it or before. Nothing is emailed.",
    },
    partBrings: { contacts: "Your users' names and email addresses", feedback: "Your ideas, votes and comments, in one board", changelog: "Your announcements, with their images" },
    credential: {
      kind: "key",
      keysUrl: "https://app.frill.co/settings/company",
      help: "In Frill, Settings → Company. It's kept only while the import runs.",
    },
  },
  website: {
    name: "your help center",
    description: "GitBook, Docusaurus, Intercom, Zendesk or your own: its articles come across from its address, no key needed.",
    parts: ["docs"],
    // Read from its pages, not an API: drafts, in collections from its folders.
    partDescriptions: {
      docs: "Its articles, as drafts, in collections from its folders, with their images and the links between them.",
    },
    partBrings: { docs: "Its articles, as drafts" },
    credential: {
      kind: "url",
      help: "Your help center's home page, like https://help.example.com. Tuti reads its public pages; articles arrive as drafts for you to review and publish, and up to 200 of their old addresses redirect to them once your help center's domain is your portal's own domain (on plans that have one).",
    },
  },
  nolt: {
    name: "Nolt",
    description: "Bring your users and feedback across with an API key.",
    parts: ["contacts", "feedback", "avatars"],
    // Its users have no custom fields or company; its API doesn't say who may see the board, nor who's on the team.
    partDescriptions: {
      contacts: "Your board's users, as Users.",
      feedback:
        "Your board, with its posts, upvotes and comments and their dates. It comes turned off (seen only by your team), as Nolt's API doesn't say who can see it: turn it on in Settings → Boards & tags once you've checked. Posts and comments waiting for moderation stay out.",
    },
    partBrings: { contacts: "Your board's users", feedback: "Your board's posts, upvotes and comments" },
    credential: {
      kind: "key",
      // Each board has its own settings; Nolt's API docs say where its key is.
      keysUrl: "https://nolt.io/docs/publicapi/authentication/",
      help: "In Nolt, your board's Settings → APIs. It's kept only while the import runs.",
    },
  },
  userjot: {
    name: "UserJot",
    description: "Bring your team, users, companies, feedback, changelog, help center and inbox across with an API token.",
    parts: ["team", "contacts", "feedback", "changelog", "docs", "inbox", "avatars"],
    // Its companies are records of their own, with their members; it holds posts and comments for approval, and has
    // guests; its entries have authors; its help center has languages and articles for the team.
    partDescriptions: {
      contacts: "Your users, with their traits, and their companies, as Users and Companies.",
      feedback:
        "Your boards, posts, votes and comments, with their dates, tags and images; internal comments as notes, merged posts as duplicates. Private boards come turned off, and posts and comments waiting for approval come held for you to approve, as far back as UserJot's activity list reaches.",
      changelog: "Your entries, published at their dates (drafts and scheduled ones as drafts), with their covers, images and videos, by their first author; tags like New, Improved and Fixed become Tuti's, and each is linked to the posts it shipped (a published one only to those already completed) when Feedback comes in with it or before. Nothing is emailed.",
      docs: "Collections and articles, with their images, the links between them and their translations in as many languages as your plan includes. Drafts stay drafts, and articles for your team stay for your team.",
      inbox: "Your conversations with their messages, notes and files, your AI agent's replies as the AI's, who each is assigned to and snoozes; spam stays out. Nothing is emailed.",
    },
    partBrings: { contacts: "Your users and their companies", feedback: "Your boards, posts, votes and comments", changelog: "Your entries, with their covers and images", docs: "Collections and articles, with their images", inbox: "Your conversations, with their notes and files" },
    credential: {
      kind: "key",
      // UserJot's help article on its API says where tokens are made.
      keysUrl: "https://feedback.userjot.com/help/articles/rest-api",
      help: "In UserJot, Settings → MCP & API (owners and admins). It's kept only while the import runs.",
    },
  },
  csv: {
    name: "CSV files",
    description: "Bring your people, posts with their votes, and comments across from a spreadsheet's CSV files.",
    parts: ["contacts", "feedback"],
    // A spreadsheet doesn't say who may see each post.
    askPostVisibility: true,
    partDescriptions: {
      contacts: "The people in your people file, with their company and other columns, as Users.",
      feedback: "Your posts with their boards, statuses, tags and voters, and their comments, with their dates. Nothing is emailed.",
    },
    partBrings: { contacts: "Your people", feedback: "Your posts, votes and comments" },
    credential: { kind: "file", help: "Up to three CSV files: people, posts and comments. They're deleted about a day after the import ends." },
  },
} as const satisfies Record<Lowercase<ImportSource>, ImportSourceInfo>;

export type ImportSourceInfo = {
  name: string;
  description: string;
  parts: readonly ImportPart[];
  /** What a part brings from it, where that isn't what IMPORT_PARTS says for every source (partDescription). */
  partDescriptions?: Partial<Record<ImportPart, string>>;
  /** The same in a few words, where IMPORT_PARTS' `brings` would promise what it hasn't (partBrings). */
  partBrings?: Partial<Record<ImportPart, string>>;
  /** Its API doesn't say who may read each article: picking the help center asks whether its published ones come published or as drafts. */
  askPublish?: true;
  /** Its API doesn't say who may see each post: picking Feedback asks whether its posts come onto a Public board or a Private one. */
  askPostVisibility?: true;
  /** An API key (`keysUrl`: where it's made), a site's address, or uploaded files (CSV: imports.start's `csv`). */
  credential: { kind: "key"; keysUrl: string; help: string } | { kind: "url"; help: string } | { kind: "file"; help: string };
};
export type ImportSourceKey = keyof typeof IMPORT_SOURCES;

/**
 * Settings → Import & export's CSV files: each kind's label, what it holds (its ⓘ), and what each field it maps a column to is
 * called (@tuti/jobs CSV_FIELDS; typecheck fails till each has one).
 */
export const CSV_FILES = {
  people: { label: "People", info: "Email, name and company; any other column is kept as a property.", fields: { email: "Email", name: "Name", company: "Company", property: "Property" } },
  posts: {
    label: "Posts",
    info: "Title, details, board, status, date, author's email, voters' emails and tags.",
    fields: { id: "Post id", title: "Title", details: "Details", board: "Board", status: "Status", createdAt: "Date", authorEmail: "Author's email", voters: "Voters' emails", tags: "Tags" },
  },
  comments: { label: "Comments", info: "The post's title or id, author's email, text and date.", fields: { post: "Post title or id", authorEmail: "Author's email", text: "Text", createdAt: "Date" } },
} as const satisfies { [K in CsvKind]: { label: string; info: string; fields: Record<keyof (typeof CSV_FIELDS)[K], string> } };

/**
 * The tools a screen offers: Settings → Import & export all of them, but CSV files only with media storage (they're uploaded);
 * the first run (`firstRun`) only those with a key or an address.
 */
export const offeredSources = (firstRun: boolean, mediaStorage: boolean) =>
  (Object.entries(IMPORT_SOURCES) as [ImportSourceKey, ImportSourceInfo][]).filter(([, source]) => source.credential.kind !== "file" || (!firstRun && mediaStorage));

/** The tool these imported records came from (their stored sources, `FERNDESK`), by name; null for none or more than one. */
export function oneTool(sources: string[]) {
  const names = new Set(sources.map((source) => IMPORT_SOURCES[source.toLowerCase() as ImportSourceKey].name));
  return names.size === 1 ? [...names][0]! : null;
}

/** What a part brings from a source, as the setup step and Settings → Import & export offer it. */
export const partDescription = (source: ImportSourceInfo, part: ImportPart): string => (source.partDescriptions?.[part] ?? IMPORT_PARTS[part].description).replace("{source}", source.name);

/** What a part brings from a source in a few words, as Settings → Import & export's checklist says it beside the part. */
export const partBrings = (source: ImportSourceInfo, part: ImportPart): string => source.partBrings?.[part] ?? IMPORT_PARTS[part].brings;

/**
 * The picked parts after ticking (`on`) or unticking one: ticking one ticks what it needs, unticking one unticks what
 * needs it, all the way along.
 */
export function pickPart<P extends string>(picked: readonly P[], part: P, on: boolean, parts: Record<P, { needs: readonly string[] }>): P[] {
  const keys = Object.keys(parts) as P[];
  const next = new Set(picked);
  const visit = (p: P) => {
    if (on ? next.has(p) : !next.has(p)) {
      return;
    }
    if (on) {
      next.add(p);
      parts[p].needs.forEach((need) => visit(need as P));
    } else {
      next.delete(p);
      keys.filter((other) => parts[other].needs.includes(p)).forEach(visit);
    }
  };
  visit(part);
  // In the list's order, whatever order they were ticked in.
  return keys.filter((p) => next.has(p));
}

/** A picked part whose needs aren't picked (null: none), as imports.start refuses it. */
export function missingNeed<P extends string>(picked: readonly P[], parts: Record<P, { needs: readonly string[] }>): { part: P; need: P } | null {
  for (const part of picked) {
    const need = parts[part].needs.find((n) => !picked.includes(n as P));
    if (need) {
      return { part, need: need as P };
    }
  }
  return null;
}

/** What each kind an import counts is called, one and many (imports' counts: contacts, …). */
const KINDS: Record<string, [string, string]> = {
  invitations: ["invitation", "invitations"],
  contacts: ["contact", "contacts"],
  companies: ["company", "companies"],
  boards: ["board", "boards"],
  posts: ["post", "posts"],
  votes: ["vote", "votes"],
  comments: ["comment", "comments"],
  notes: ["note", "notes"],
  collections: ["collection", "collections"],
  articles: ["article", "articles"],
  privateDrafts: ["article as a draft (only some people could see it)", "articles as drafts (only some people could see them)"],
  heldDrafts: ["article as a draft (published there; publish it once you've checked it)", "articles as drafts (published there; publish them once you've checked them)"],
  limitDrafts: ["article as a draft (past the plan's article limit)", "articles as drafts (past the plan's article limit)"],
  unpublishedChanges: ["article's unpublished changes", "articles' unpublished changes"],
  // Articles' versions in the help center's other languages.
  translations: ["article translation", "article translations"],
  images: ["image", "images"],
  files: ["file", "files"],
  videos: ["video", "videos"],
  avatars: ["profile picture", "profile pictures"],
  // The help center's, counted apart from feedback's.
  articleImages: ["image in an article", "images in articles"],
  articleFiles: ["file in an article", "files in articles"],
  articleVideos: ["video in an article", "videos in articles"],
  // A crawled help center's old paths, redirected to their new pages.
  oldAddresses: ["old address redirected", "old addresses redirected"],
  notRedirected: ["old address", "old addresses"],
  changelogEntries: ["changelog entry", "changelog entries"],
  heldEntries: ["changelog entry as a draft (published there; publish it once you've checked it)", "changelog entries as drafts (published there; publish them once you've checked them)"],
  // The changelog's, counted apart from feedback's and the help center's.
  changelogImages: ["image in the changelog", "images in the changelog"],
  changelogFiles: ["file in the changelog", "files in the changelog"],
  changelogVideos: ["video in the changelog", "videos in the changelog"],
  changelogComments: ["comment on the changelog", "comments on the changelog"],
  conversations: ["conversation", "conversations"],
  messages: ["new message in conversations already here", "new messages in conversations already here"],
  attachments: ["attachment", "attachments"],
};

/** An import's count of a kind, as its number and what it counts (["12", "contacts"]). */
const kindParts = (kind: string, n: number) => {
  const [one, many] = KINDS[kind] ?? [kind, kind];
  return [n.toLocaleString("en"), n === 1 ? one : many] as const;
};

/** An import's count of a kind, in words ("12 contacts"). */
export const kindCount = (kind: string, n: number) => kindParts(kind, n).join(" ");

/** Why an import skips what an earlier one brought: ALREADY_HERE in @tuti/jobs (which a page in the browser can't import). */
const ALREADY_HERE = "already brought across earlier";

/** An import's title, as the setup step and Home say it. */
export const importTitle = (run: ImportView) => {
  const { name } = IMPORT_SOURCES[run.source];
  return run.state === "running" ? `Importing from ${name}` : run.state === "done" ? `Imported from ${name}` : `The import from ${name} stopped`;
};

/**
 * What `counts` brought of `kinds` (["12", "contacts"]), what they left out and why ("2 contacts without a name") and
 * how many, in `kinds`' order; and how many they skipped as already brought across earlier, which isn't left out.
 */
function described(counts: ImportView["counts"], kinds: readonly string[]) {
  const present = kinds.filter((kind) => counts[kind]);
  const leftOut = present.flatMap((kind) => Object.entries(counts[kind]!.leftOut).filter(([reason]) => reason !== ALREADY_HERE).map(([reason, n]) => [kind, reason, n] as const));
  return {
    brought: present.flatMap((kind) => (counts[kind]!.imported > 0 ? [kindParts(kind, counts[kind]!.imported)] : [])),
    leftOut: leftOut.map(([kind, reason, n]) => `${kindCount(kind, n)} ${reason}`),
    leftOutCount: leftOut.reduce((sum, [, , n]) => sum + n, 0),
    skipped: present.reduce((sum, kind) => sum + (counts[kind]!.leftOut[ALREADY_HERE] ?? 0), 0),
  };
}

/** What was brought, in words ("12 contacts, 3 posts"). */
export const broughtWords = (brought: readonly (readonly [string, string])[]) => brought.map((count) => count.join(" ")).join(", ");

/** The kind counting old addresses an import redirected to their new pages: not brought across, said apart. */
const REDIRECTED = "oldAddresses";

/** What an import brought so far, and what it left out and why, in a sentence or two. */
export function importSummary(run: ImportView) {
  // In the order the import brings them (the database keeps them in its own); a kind only left out isn't "brought".
  const known = Object.values(IMPORT_PARTS).flatMap((part) => part.kinds as readonly string[]);
  const counts = described(run.counts, [...known, ...Object.keys(run.counts).filter((kind) => !known.includes(kind))].filter((kind) => kind !== REDIRECTED));
  const brought = broughtWords(counts.brought);
  // Old addresses aren't brought across: said apart ("…; 4 old addresses redirected").
  const redirected = run.counts[REDIRECTED]?.imported ? `; ${kindParts(REDIRECTED, run.counts[REDIRECTED].imported).join(" ")}` : "";
  const done =
    run.state === "running" ? (brought || redirected ? `${brought || "Nothing yet"} so far${redirected}.` : "Starting…") : `${brought || "Nothing"} brought across${redirected}.`;
  const leftOut = counts.leftOut.length > 0 && `Left out: ${counts.leftOut.join("; ")}.`;
  return [done, leftOut, counts.skipped > 0 && "Skipped what was already brought across earlier.", run.error].filter(Boolean).join(" ");
}

/**
 * Where each picked part of an import is, in the order it runs them: done, under way (`now`, at `step`, one of its
 * `steps`), `next`, waiting, or where a failed import `stopped` (and `waiting` after it); what it brought and left out.
 */
export function importProgress(run: ImportView) {
  const picked = (Object.keys(IMPORT_PARTS) as ImportPart[]).filter((part) => run.parts.includes(part));
  // One that stopped at Feedback's avatars, from before they were a part of their own: Feedback's, before its last step.
  // Feedback's read of which posts are approved (a source with an approvals list) is part of its posts.
  const step = run.step === "avatars" && !picked.includes("avatars") ? "embeddings" : run.step === "approvals" ? "posts" : run.step;
  const at = step ? picked.findIndex((part) => step in IMPORT_PARTS[part].steps) : -1;
  return picked.map((part, i) => {
    const state =
      run.state === "done" || i < at ? "done" : i === at ? (run.state === "running" ? "now" : "stopped") : run.state === "running" && i === at + 1 ? "next" : "waiting";
    // Imports from before the help center counted its media apart kept it as feedback's kinds: the help center's when
    // there's no feedback. Those from before profile pictures were a part of their own counted them in feedback.
    const kinds =
      part === "docs" && !picked.includes("feedback")
        ? [...IMPORT_PARTS.docs.kinds, "images", "files", "videos"]
        : part === "feedback" && !picked.includes("avatars")
          ? [...IMPORT_PARTS.feedback.kinds, "avatars"]
          : IMPORT_PARTS[part].kinds;
    return { part, state, step: i === at ? step : null, ...described(run.counts, kinds) } as const;
  });
}

/** Which part of how many is under way ("Part 2 of 5"), while an import runs (null: none). */
export function importAt(run: ImportView) {
  const parts = importProgress(run);
  const at = parts.findIndex((part) => part.state === "now");
  return at < 0 ? null : `Part ${at + 1} of ${parts.length}`;
}

/**
 * What's said under an import's title: the part under way, and that it's waiting when it is (the tool it reads asked
 * for a pause, or failed in a way that may pass: the import goes on by itself, so nobody starts it again), or why it stopped.
 */
export function importNote(run: ImportView) {
  if (run.state !== "running") {
    return run.state === "failed" ? run.error : null;
  }
  // Whatever it waits for: the tool's rate limit, its trouble or silence, or a failure of Tuti's own (the database).
  const waiting =
    run.resumesAt &&
    (IMPORT_SOURCES[run.source].credential.kind === "file"
      ? "Paused for now: Tuti couldn't read your files. It picks up again by itself."
      : `Paused for now, waiting for ${IMPORT_SOURCES[run.source].name} to answer again (or for a hiccup of Tuti's to pass). It picks up again by itself.`);
  return [importAt(run) && `${importAt(run)}.`, waiting].filter(Boolean).join(" ") || null;
}

/** An import in a line, as Home's card says it: the part under way, the parts it brought, or where it stopped and why. */
export function importBrief(run: ImportView) {
  const progress = importProgress(run);
  const at = progress.find(({ state }) => state === "now" || state === "stopped");
  const label = at && IMPORT_PARTS[at.part].label;
  if (run.state === "running") {
    const brought = at && broughtWords(at.brought);
    if (!at) {
      return "Starting…";
    }
    // What an earlier import brought (some of it maybe deleted here since), skipped, climbs while importing again brings nothing new: it's moving.
    const here = at.skipped > 0 ? ` (${at.skipped.toLocaleString("en")} skipped, brought earlier)` : "";
    return `${importAt(run)}: ${label}, ${brought ? `${brought} so far` : at.leftOut.length > 0 || at.skipped > 0 ? "nothing new so far" : "starting"}${here}.`;
  }
  if (run.state === "failed") {
    return [at && `Stopped at ${label}.`, run.error].filter(Boolean).join(" ");
  }
  // Only the parts that brought something: one that only left things out (all of them already here, on importing again) didn't.
  const brought = progress.filter((part) => part.brought.length > 0).map(({ part }) => IMPORT_PARTS[part].label);
  return brought.length > 0 ? `${new Intl.ListFormat("en").format(brought)} brought across.` : "Nothing new brought across.";
}

/** How long Home shows an import's result once it ended. */
const SHOWN_MS = 3 * 24 * 60 * 60_000;

/** Whether Home shows an import: while it runs, and for a few days after it ended. */
export const onHome = (run: ImportView, now = Date.now()) => run.state === "running" || now - new Date(run.finishedAt!).getTime() < SHOWN_MS;

/** How many invitations Home says wait to be sent, once an import ended: only to owners and admins, who can send them. */
export const homeInvitationsToSend = (run: ImportView, admin: boolean) => (admin && run.state !== "running" ? run.invitationsToSend : 0);
