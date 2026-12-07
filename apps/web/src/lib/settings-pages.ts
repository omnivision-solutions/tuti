import type { Product } from "@tuti/db";
import { aiEnabled, codeChangesEnabled } from "@tuti/shared";

import { portalPage } from "@/lib/portal-pages";

export type SettingsGroup = { title: string; pages: { title: string; href: string }[] };

/**
 * The Settings pages that are a product's, by their path: they go from the menu (and its search) while the project has it
 * off, and their addresses answer as not found (each product's route group in settings/(admin)) (docs/plan.md, ST39).
 * The rest serve the whole project, the portal and widget as a whole and Tuti AI.
 */
export const PRODUCT_SETTINGS: Record<Product, string[]> = {
  // AI replies: the AI's answers and drafts in the inbox, its model and instructions for them.
  INBOX: ["support", "workflows", "spam", "inbox-ai"],
  FEEDBACK: ["feedback", "tags"],
  CHANGELOG: ["changelog"],
  HELP_CENTER: ["docs-home", "content-actions"],
};

/**
 * Settings' menu, in groups (docs/plan.md, Settings, renamed and regrouped): Project, then each product (Portal & widget,
 * Inbox, Feedback, Changelog, Help center), then Tuti AI and Connections. A page that will merge into another sits in that
 * page's group until it does. `admin`: owners and admins see every page, other team members Team. None of the pages of a
 * product in `productsOff` (PRODUCT_SETTINGS), nor its group.
 */
export function settingsGroups(slug: string, admin: boolean, productsOff: readonly Product[] = []): SettingsGroup[] {
  const at = (path: string) => `/app/${slug}/settings/${path}`;
  // A page with a preview beside it (PORTAL_PAGES): its title is its own there.
  const portal = (page: string) => ({ title: portalPage(page).title, href: at(page) });
  const groups: SettingsGroup[] = [
    {
      title: "Project",
      pages: [
        { title: "General", href: at("general") },
        { title: "Team", href: at("team") },
        { title: "Billing", href: at("billing") },
        { title: "Languages", href: at("languages") },
        { title: "User properties", href: at("properties") },
        { title: "Groups", href: at("groups") },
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
        { title: "Address", href: at("address") },
        { title: "Access", href: at("access") },
        { title: "Single sign-on", href: at("sso") },
      ],
    },
    {
      title: "Inbox",
      pages: [
        { title: "Inbox and email", href: at("support") },
        { title: "Workflows", href: at("workflows") },
        { title: "Spam", href: at("spam") },
      ],
    },
    {
      title: "Feedback",
      pages: [
        { title: "Feedback", href: at("feedback") },
        { title: "Tags", href: at("tags") },
      ],
    },
    { title: "Changelog", pages: [{ title: "Changelog", href: at("changelog") }] },
    { title: "Help center", pages: [portal("docs-home"), portal("content-actions")] },
    {
      title: "Tuti AI",
      pages: [
        // The inbox's AI model and instructions: only where the server has AI.
        ...(aiEnabled() ? [{ title: "AI replies", href: at("inbox-ai") }] : []),
        // How it answers can be set before the server has AI (as it could in Customize).
        { title: "AI answers", href: at("ai-answers") },
        // Analysing merged pull requests needs AI (codeChangesEnabled says).
        ...(codeChangesEnabled() ? [{ title: "Code changes", href: at("code-changes") }] : []),
        // Its own key (Browser Use), not the AI provider's: the page says when this server has none.
        { title: "Screenshots", href: at("screenshots") },
      ],
    },
    {
      title: "Connections",
      pages: [
        { title: "Integrations", href: at("integrations") },
        { title: "MCP & API", href: at("mcp-api") },
        { title: "Import & export", href: at("import-export") },
      ],
    },
  ];
  const off = new Set(productsOff.flatMap((product) => PRODUCT_SETTINGS[product].map(at)));
  return groups
    .map((group) => ({ ...group, pages: group.pages.filter((page) => (admin || page.href === at("team")) && !off.has(page.href)) }))
    .filter((group) => group.pages.length > 0);
}
