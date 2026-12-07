import { BookOpenIcon, CodeIcon, ListIcon, type LucideIcon, MessageSquareIcon, NavigationIcon, PaletteIcon, SearchIcon } from "lucide-react";

/**
 * Settings' pages with a live preview beside them (how the portal looks). `slug`: the page's path under /settings.
 * Customize's before (/customize/<slug> sends people on to them). Settings' menu has them in two groups (Portal &
 * widget, Help center: `settingsGroups`). No server imports: AppWidget reads it in the browser.
 */
export const PORTAL_PAGES: { slug: string; title: string; icon: LucideIcon }[] = [
  { slug: "branding", title: "Branding", icon: PaletteIcon },
  { slug: "navigation", title: "Navigation", icon: NavigationIcon },
  { slug: "docs-home", title: "Docs home", icon: BookOpenIcon },
  { slug: "content-actions", title: "Article page", icon: ListIcon },
  { slug: "widget", title: "Widget", icon: MessageSquareIcon },
  { slug: "seo", title: "SEO", icon: SearchIcon },
  { slug: "custom-code", title: "Custom code", icon: CodeIcon },
];

/** A page with a preview, by its slug. */
export function portalPage(slug: string) {
  return PORTAL_PAGES.find((page) => page.slug === slug)!;
}

/** Settings' pages with a preview, whose previews show the project's own widget (AppWidget keeps Tuti's own out of them). */
export const PORTAL_PAGE_PATH = new RegExp(`^/app/[^/]+/settings/(${PORTAL_PAGES.map((page) => page.slug).join("|")})(/|$)`);
