import { aiEnabled, codeChangesEnabled } from "@tuti/shared";

import { portalPage } from "@/lib/portal-pages";

/** A setting on a page, for the menu's search: its name, and its card's id where the page has one to go to. */
export type SearchSetting = { name: string; id?: string };
export type SettingsPage = { title: string; href: string; settings: SearchSetting[]; words: string[] };
export type SettingsGroup = { title: string; pages: SettingsPage[] };

/**
 * What the menu's search finds each page by (SettingsSearch), by its path under /settings: the settings on it (its cards'
 * and rows' names) and the words a team might use for it. Every page in the menu has an entry (settings-pages.test.ts).
 */
const SEARCH: Record<string, { settings?: (string | SearchSetting)[]; words: string[] }> = {
  general: { settings: ["Project name", "What you use", "Portal address"], words: ["name", "rename", "products"] },
  team: { settings: [{ name: "Pending invites", id: "pending-invites" }], words: ["members", "invite", "roles", "admins", "owners", "people", "leave"] },
  billing: { settings: ["Plan", "Add-ons", "Usage", "Buy credits"], words: ["subscription", "invoices", "payment", "credits", "upgrade", "card", "license", "price"] },
  languages: { settings: ["Default language", "Other languages", "Translating"], words: ["translations", "translate", "locale", "glossary", "terms"] },
  properties: { words: ["attributes", "custom fields", "user data", "traits", "formats"] },
  groups: { words: ["segments", "audiences", "user data", "readers"] },
  branding: {
    settings: ["Theme", "Default theme", "Accent colour", "Logo", "Dark mode logo", "Favicon", "Fonts", "Header", "Links", "Footer", { name: "Powered by tuti", id: "powered-by" }],
    words: ["logo", "colours", "colors", "favicon", "dark mode", "brand", "look", "style"],
  },
  seo: { settings: ["Page title", "Share image"], words: ["search engines", "google", "meta", "social", "sharing", "og image"] },
  "custom-code": { words: ["css", "javascript", "script", "html", "analytics", "tracking", "styles"] },
  navigation: { settings: ["Home page", "Translations"], words: ["menu", "tabs", "links", "header", "nav"] },
  widget: {
    settings: ["Button", "Colour", "Position", "Icon", "Show on your portal", "Announcement popup", "Panel", "Greeting", "Heading", "Install"],
    words: ["launcher", "chat", "embed", "snippet", "messenger", "bubble", "popup"],
  },
  address: {
    settings: ["Portal address", "Your Tuti address", "Your site", "Path", { name: "Redirects", id: "redirects" }],
    words: ["domain", "custom domain", "dns", "cname", "subdomain", "url", "ssl"],
  },
  access: { settings: ["Who can see your portal", "Readers"], words: ["private", "public", "visibility", "permissions", "sign in", "login"] },
  sso: { settings: ["Single sign-on", "Return address", "Secret key", "Your app's sign-in page"], words: ["sso", "jwt", "login", "sign in", "authentication", "identify users"] },
  support: {
    settings: ["Support address", "Messages in the widget", "Translate conversations", "Team language", "Office hours", "Time zone", "Your address", "Receiving emails", "Sending emails"],
    words: ["smtp", "forwarding", "dkim", "spf", "dns", "email domain", "mailbox", "chat", "business hours", "support"],
  },
  workflows: { words: ["rules", "automation", "assign", "routing", "triggers", "auto close"] },
  spam: { settings: ["Block rules", "Try a message"], words: ["junk", "block", "filter", "blocklist", "allowed"] },
  feedback: {
    settings: ["Guests and approval", "Guests can post and vote", "Hold for approval", "Comments too", "Value of a post"],
    words: ["posts", "ideas", "voting", "votes", "moderation", "anonymous", "boards", "roadmap"],
  },
  tags: { words: ["labels", "categories"] },
  changelog: { settings: ["Drafting with AI", "Mark where screenshots go", "Cover"], words: ["release notes", "updates", "announcements", "covers", "style"] },
  "docs-home": { settings: ["Title", "Subtitle", "Popular articles", "Translations"], words: ["docs", "knowledge base", "articles", "home page"] },
  "content-actions": {
    settings: ["Page actions menu", "Copy as Markdown", "Open in ChatGPT", "Open in Claude", "Last updated date"],
    words: ["docs", "articles", "markdown"],
  },
  "inbox-ai": { settings: ["AI answers first", "Name on emails", "Drafts"], words: ["ai", "bot", "chatbot", "auto reply", "model", "instructions", "agent"] },
  "ai-answers": { settings: ["Answer length", "Add votes from chat", { name: "Sources", id: "sources" }], words: ["ai", "assistant", "knowledge", "chatbot", "ask ai", "website", "files"] },
  "code-changes": {
    settings: ["Does by itself", "Waits for your team when", "Emails", "Advanced tuning"],
    words: ["autopilot", "pull requests", "github", "commits", "automation"],
  },
  screenshots: { settings: ["Your app", "App address", "Sign in", "Window", "Use a residential proxy"], words: ["browser", "capture", "images", "login"] },
  integrations: { settings: ["GitHub", "Slack"], words: ["connect", "apps", "repositories"] },
  "mcp-api": { settings: ["API keys", "Webhooks"], words: ["keys", "webhooks", "token", "developers", "rest", "agents"] },
  "import-export": { settings: ["From", "Files"], words: ["import", "export", "migrate", "csv", "canny", "featurebase", "userjot", "backup"] },
};

/**
 * Settings' menu, in groups (docs/plan.md, Settings, renamed and regrouped): Project, then each product (Portal & widget,
 * Inbox, Feedback, Changelog, Help center), then Tuti AI and Connections. A page that will merge into another sits in that
 * page's group until it does. `admin`: owners and admins see every page, other team members Team.
 */
export function settingsGroups(slug: string, admin: boolean): SettingsGroup[] {
  const at = (path: string) => `/app/${slug}/settings/${path}`;
  const page = (title: string, path: string): SettingsPage => ({
    title,
    href: at(path),
    settings: (SEARCH[path]?.settings ?? []).map((setting) => (typeof setting === "string" ? { name: setting } : setting)),
    words: SEARCH[path]?.words ?? [],
  });
  // A page with a preview beside it (PORTAL_PAGES): its title is its own there.
  const portal = (path: string) => page(portalPage(path).title, path);
  const groups: SettingsGroup[] = [
    {
      title: "Project",
      pages: [
        page("General", "general"),
        page("Team", "team"),
        page("Billing", "billing"),
        page("Languages", "languages"),
        page("User properties", "properties"),
        page("Groups", "groups"),
      ],
    },
    {
      title: "Portal & widget",
      pages: [
        portal("branding"),
        portal("seo"),
        portal("custom-code"),
        portal("navigation"),
        portal("widget"),
        page("Address", "address"),
        page("Access", "access"),
        page("Single sign-on", "sso"),
      ],
    },
    {
      title: "Inbox",
      pages: [
        page("Inbox and email", "support"),
        page("Workflows", "workflows"),
        page("Spam", "spam"),
      ],
    },
    {
      title: "Feedback",
      pages: [
        page("Feedback", "feedback"),
        page("Tags", "tags"),
      ],
    },
    { title: "Changelog", pages: [page("Changelog", "changelog")] },
    { title: "Help center", pages: [portal("docs-home"), portal("content-actions")] },
    {
      title: "Tuti AI",
      pages: [
        // The inbox's AI model and instructions: only where the server has AI.
        ...(aiEnabled() ? [page("AI replies", "inbox-ai")] : []),
        // How it answers can be set before the server has AI (as it could in Customize).
        page("AI answers", "ai-answers"),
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
  return (admin ? groups : groups.map((group) => ({ ...group, pages: group.pages.filter((page) => page.href === at("team")) })))
    .filter((group) => group.pages.length > 0);
}
