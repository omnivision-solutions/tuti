import { BookOpenIcon, CodeIcon, ListIcon, type LucideIcon, MessageSquareIcon, NavigationIcon, PaletteIcon, SearchIcon } from "lucide-react";

/**
 * Settings' Portal pages (how the portal looks, each beside a preview of it), in the menu's order. `slug`: the page's
 * path under /settings. Customize's before (/customize/<slug> sends people on to them). No server imports: AppWidget
 * reads it in the browser.
 */
export const PORTAL_PAGES: { slug: string; title: string; icon: LucideIcon }[] = [
  { slug: "branding", title: "Branding", icon: PaletteIcon },
  { slug: "navigation", title: "Navigation", icon: NavigationIcon },
  { slug: "docs-home", title: "Docs home", icon: BookOpenIcon },
  { slug: "content-actions", title: "Content actions", icon: ListIcon },
  { slug: "widget", title: "Widget", icon: MessageSquareIcon },
  { slug: "seo", title: "SEO", icon: SearchIcon },
  { slug: "custom-code", title: "Custom code", icon: CodeIcon },
];

/** A Portal page, by its slug. */
export function portalPage(slug: string) {
  return PORTAL_PAGES.find((page) => page.slug === slug)!;
}

/** Settings' Portal pages, whose previews show the project's own widget (AppWidget keeps Tuti's own out of them). */
export const PORTAL_PAGE_PATH = new RegExp(`^/app/[^/]+/settings/(${PORTAL_PAGES.map((page) => page.slug).join("|")})(/|$)`);
