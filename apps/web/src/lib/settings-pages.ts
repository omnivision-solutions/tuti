import type { Product } from "@tuti/db";
import { aiEnabled, codeChangesEnabled } from "@tuti/shared";

import { portalPage } from "@/lib/portal-pages";

/**
 * A setting on a page, for the menu's search: its name, and its card's id where the page has one to go to, or the page
 * under it that holds it (`href`: its path under /settings in SEARCH, its address once listed).
 */
export type SearchSetting = { name: string; id?: string; href?: string };
export type SettingsPage = { title: string; href: string; settings: SearchSetting[]; words: string[] };
export type SettingsGroup = { title: string; pages: SettingsPage[] };

/**
 * What the menu's search finds each page by (SettingsSearch), by its path under /settings: the settings on it (its cards'
 * and rows' names, only those every server and project shows; the rest are words) and the words a team might use for it.
 * Every page in the menu has an entry (settings-pages.test.ts).
 */
const SEARCH: Record<string, { settings?: (string | SearchSetting)[]; words: string[] }> = {
  general: { settings: ["Products", "Project name", "Portal address"], words: ["name", "rename", "switch off", "turn off", "disable", "enable", "delete project", "remove project"] },
  team: { settings: [{ name: "Roles", id: "roles" }], words: ["members", "invites", "admins", "owners", "people", "leave", "permissions"] },
  billing: { settings: [{ name: "Usage", id: "usage" }], words: ["plan", "add-ons", "buy credits", "top up", "subscription", "invoices", "payment", "credits", "upgrade", "card", "license", "lifetime", "appsumo", "trial", "price"] },
  languages: {
    settings: ["Default language", "Other languages"],
    // Each language's labels on its own page. The Inbox card's settings while the project has an inbox: INBOX_LANGUAGES.
    words: ["translating", "translations", "translate", "locale", "glossary", "terms", "labels"],
  },
  "user-data": {
    settings: [
      { name: "Properties", id: "properties" },
      { name: "Groups", id: "groups" },
    ],
    words: ["user properties", "attributes", "custom fields", "traits", "formats", "segments", "audiences", "readers"],
  },
  branding: {
    settings: [
      "Theme",
      "Default theme",
      "Accent colour",
      "Logo",
      "Dark mode logo",
      "Favicon",
      "Fonts",
      "Header",
      { name: "Powered by tuti", id: "powered-by" },
      { name: "Search & sharing", id: "search-sharing" },
      { name: "Page title", id: "search-sharing" },
      { name: "Meta description", id: "search-sharing" },
      { name: "Share image", id: "search-sharing" },
      { name: "Custom code", id: "custom-code" },
    ],
    words: [
      "logo", "colours", "colors", "favicon", "dark mode", "brand", "look", "style", "badge",
      "seo", "search engines", "google", "meta", "social", "sharing", "og image",
      "css", "javascript", "script", "html", "analytics", "tracking", "styles",
    ],
  },
  navigation: {
    settings: [
      { name: "Home page", id: "home-page" },
      { name: "Links", id: "links" },
    ],
    words: ["menu", "tabs", "header", "footer", "sidebar", "docs sidebar", "nav"],
  },
  widget: {
    settings: [
      "Button",
      "Colour",
      "Position",
      "Icon",
      "Show on your portal",
      "Panel",
      "Greeting",
      "Heading",
      "Install",
      { name: "Tabs", id: "tabs" },
      { name: "Messages", id: "tabs" },
    ],
    words: ["launcher", "chat", "embed", "snippet", "messenger", "bubble", "ask a person", "live chat"],
  },
  address: {
    settings: ["Portal address", { name: "Old addresses", id: "redirects" }, { name: "Redirects", id: "redirects" }],
    words: ["tuti address", "your site", "path", "sub-folder", "domain", "custom domain", "dns", "cname", "subdomain", "url", "ssl", "moved", "links"],
  },
  "access-sign-in": {
    settings: [
      { name: "Access", id: "access" },
      { name: "Who can see your portal", id: "access" },
      { name: "Sign-in", id: "sso" },
      { name: "Single sign-on", id: "sso" },
      "Let your coding agent set it up",
      "Return address",
    ],
    words: ["readers", "private", "public", "visibility", "permissions", "login", "secret key", "sign-in page", "sso", "jwt", "authentication", "identify users"],
  },
  support: {
    settings: [{ name: "Office hours", id: "office-hours" }],
    words: ["time zone", "business hours", "opening hours", "away", "support", "status", "set up"],
  },
  // Only where the server receives email (its page is): its own address only with Amazon SES, a word.
  email: {
    settings: [{ name: "Support address", id: "address" }],
    words: ["send from your own address", "own address", "sending emails", "receiving emails", "smtp", "forwarding", "dkim", "spf", "dns", "email domain", "mailbox", "replies", "paused"],
  },
  workflows: {
    settings: [
      { name: "Spam filter", href: "workflows/spam" },
      { name: "Block rules", href: "workflows/spam" },
      { name: "Test a message", href: "workflows/spam" },
    ],
    // The AI spam check only where the server has a model for it: words.
    words: ["rules", "automation", "assign", "routing", "triggers", "auto close", "spam", "junk", "block", "blocklist", "allowed", "spam check", "answers first"],
  },
  feedback: {
    settings: [
      { name: "Posting and voting", id: "posting-and-voting" },
      { name: "Guests can post and vote", id: "posting-and-voting" },
      { name: "Moderation", id: "moderation" },
      { name: "Hold for approval", id: "moderation" },
      { name: "A post's value", id: "value" },
    ],
    words: ["comments", "posts", "ideas", "voting", "votes", "approval", "anonymous", "guests", "roadmap", "value", "who's asking", "mrr"],
  },
  "boards-tags": {
    settings: [
      { name: "Boards", id: "boards" },
      { name: "New board", id: "boards" },
      { name: "Tags", id: "tags" },
    ],
    words: ["boards", "feature requests", "bug reports", "turn off", "post button", "placeholders", "labels", "categories"],
  },
  changelog: {
    settings: [
      { name: "Cover", id: "cover" },
      { name: "Announcements", id: "announcements" },
      { name: "Announcement popup", id: "announcements" },
    ],
    // Drafting with AI's card only where the server has AI: words.
    words: ["drafting with ai", "instructions", "style examples", "screenshots", "release notes", "updates", "covers", "style", "writing style", "popup", "what's new"],
  },
  "help-center": {
    settings: [
      { name: "Home", id: "home" },
      { name: "Title", id: "home" },
      { name: "Subtitle", id: "home" },
      { name: "Popular articles", id: "home" },
      { name: "Article page", id: "article-page" },
      { name: "Page actions menu", id: "article-page" },
      { name: "Copy as Markdown", id: "article-page" },
      { name: "Open in ChatGPT", id: "article-page" },
      { name: "Open in Claude", id: "article-page" },
      { name: "Last updated date", id: "article-page" },
    ],
    words: ["docs", "documentation", "knowledge base", "articles", "home page", "markdown"],
  },
  "tuti-ai": {
    // The AI level and What's sent while the server has AI: TUTI_AI.
    settings: [{ name: "Usage", id: "usage" }],
    words: ["ai model", "models", "affordable", "balanced", "best", "custom", "openrouter", "privacy", "data", "ai provider", "credits", "cost"],
  },
  // Where it answers while the project has an inbox and the server AI (ANSWERS_WHERE); Websites and files while it has
  // answers: words too, so the page is found without them.
  answers: {
    settings: [
      { name: "How it writes", id: "writing" },
      { name: "Answer length", id: "writing" },
      { name: "Instructions", id: "writing" },
      { name: "Off-limits topics", id: "writing" },
      { name: "Knowledge", id: "knowledge" },
      { name: "Votes from chat", id: "votes" },
      { name: "Add votes from chat", id: "votes" },
    ],
    words: ["where it answers", "answers first", "name on emails", "websites and files", "ai answers", "ai replies", "ai", "bot", "chatbot", "assistant", "ask ai", "agent", "tone", "drafts", "sources", "articles", "api reference", "website", "files"],
  },
  // Its cards past the first only while it reads merged pull requests: words, not settings.
  "code-changes": {
    settings: ["Analyse merged pull requests", "Advanced tuning"],
    words: ["does by itself", "link posts", "write drafts", "complete posts", "waits for your team when", "hold", "emails", "checks", "autopilot", "pull requests", "github", "commits", "automation"],
  },
  // Its settings only where the server can take screenshots: words, not settings.
  screenshots: {
    words: ["your app", "app address", "sign-in link", "magic link", "demo account", "window", "residential proxy", "about your app", "other domains", "test", "browser", "capture", "images", "login"],
  },
  integrations: { settings: ["GitHub", "Slack"], words: ["connect", "apps", "repositories"] },
  "mcp-api": {
    settings: [
      { name: "API keys", id: "api-keys" },
      { name: "Connect an AI tool", id: "connect-ai" },
      { name: "Server address", id: "connect-ai" },
      { name: "Webhooks", id: "webhooks" },
    ],
    words: ["keys", "webhooks", "token", "developers", "rest", "agents", "claude", "codex", "cursor", "model context protocol"],
  },
  "import-export": { words: ["from", "files", "import", "export", "migrate", "csv", "canny", "featurebase", "userjot", "backup"] },
};

/** Answers' Where it answers (docs/plan.md, ST25), shown while the project has an inbox and the server has AI. */
const ANSWERS_WHERE: SearchSetting[] = [
  { name: "Where it answers", id: "where" },
  { name: "AI answers first", id: "where" },
  { name: "Name on emails", id: "where" },
];

/** Tuti AI › General's cards that need AI on the server (docs/plan.md, ST23). */
const TUTI_AI: SearchSetting[] = [
  { name: "AI level", id: "level" },
  { name: "What's sent", id: "sent" },
];

/** Languages' Inbox card (docs/plan.md, ST11), shown while the project has an inbox. */
const INBOX_LANGUAGES: SearchSetting[] = [
  { name: "Translate conversations", id: "inbox" },
  { name: "Team language", id: "inbox" },
];

/**
 * The Settings pages that are a product's, by their path: they go from the menu (and its search) while the project has it
 * off, and their addresses answer as not found (each product's route group in settings/(admin)) (docs/plan.md, ST39).
 * The rest serve the whole project, the portal and widget as a whole and Tuti AI.
 */
export const PRODUCT_SETTINGS: Record<Product, string[]> = {
  INBOX: ["support", "email", "workflows"],
  FEEDBACK: ["feedback", "boards-tags"],
  CHANGELOG: ["changelog"],
  HELP_CENTER: ["help-center"],
};

/**
 * Settings' menu, in groups (docs/plan.md, Settings, renamed and regrouped): Project, then each product (Portal & widget,
 * Inbox, Feedback, Changelog, Help center), then Tuti AI and Connections. A page that will merge into another sits in that
 * page's group until it does. `admin`: owners and admins see every page, other team members Team. None of the pages of a
 * product in `productsOff` (PRODUCT_SETTINGS), nor its group.
 */
export function settingsGroups(slug: string, admin: boolean, productsOff: readonly Product[] = []): SettingsGroup[] {
  const at = (path: string) => `/app/${slug}/settings/${path}`;
  const page = (title: string, path: string): SettingsPage => ({
    title,
    href: at(path),
    settings: (SEARCH[path]?.settings ?? []).map((setting) => (typeof setting === "string" ? { name: setting } : setting.href ? { ...setting, href: at(setting.href) } : setting)),
    words: SEARCH[path]?.words ?? [],
  });
  // A page with a preview beside it (PORTAL_PAGES): its title is its own there.
  const portal = (path: string) => page(portalPage(path).title, path);
  const languages = page("Languages", "languages");
  if (!productsOff.includes("INBOX")) {
    languages.settings.push(...INBOX_LANGUAGES);
  }
  const tutiAi = page("General", "tuti-ai");
  const answers = page("Answers", "answers");
  if (aiEnabled()) {
    tutiAi.settings.unshift(...TUTI_AI);
    if (!productsOff.includes("INBOX")) {
      answers.settings.unshift(...ANSWERS_WHERE);
    }
  }
  const groups: SettingsGroup[] = [
    {
      title: "Project",
      pages: [
        page("General", "general"),
        page("Team", "team"),
        page("Billing", "billing"),
        languages,
        page("User data", "user-data"),
      ],
    },
    {
      title: "Portal & widget",
      pages: [
        portal("branding"),
        portal("navigation"),
        portal("widget"),
        page("Address", "address"),
        page("Access & sign-in", "access-sign-in"),
      ],
    },
    {
      title: "Inbox",
      pages: [
        page("General", "support"),
        // Only where the server receives email.
        ...(process.env.SUPPORT_EMAIL_DOMAIN?.trim() ? [page("Email", "email")] : []),
        page("Workflows", "workflows"),
      ],
    },
    {
      title: "Feedback",
      pages: [
        page("General", "feedback"),
        page("Boards & tags", "boards-tags"),
      ],
    },
    { title: "Changelog", pages: [page("Changelog", "changelog")] },
    { title: "Help center", pages: [portal("help-center")] },
    {
      title: "Tuti AI",
      pages: [
        // The level for everything it does, what's sent, and its usage (or, without AI on the server, that it isn't set up).
        tutiAi,
        // Where it answers, how it writes, what it knows: how it writes can be set before the server has AI (as it could in Customize).
        answers,
        // Analysing merged pull requests needs AI (codeChangesEnabled says).
        ...(codeChangesEnabled() ? [page("Code changes", "code-changes")] : []),
        // Its own key (Browser Use), not the AI provider's: the page says when this server has none.
        page("Screenshots", "screenshots"),
      ],
    },
    {
      title: "Connections",
      pages: [
        page("Integrations", "integrations"),
        page("MCP & API", "mcp-api"),
        page("Import & export", "import-export"),
      ],
    },
  ];
  const off = new Set(productsOff.flatMap((product) => PRODUCT_SETTINGS[product].map(at)));
  return groups
    .map((group) => ({ ...group, pages: group.pages.filter((page) => (admin || page.href === at("team")) && !off.has(page.href)) }))
    .filter((group) => group.pages.length > 0);
}
