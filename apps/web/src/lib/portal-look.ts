/**
 * How a portal looks, as its pages show it (from branding.ts and the other look settings), and the
 * messages Customize's preview and the portal it frames send each other (components/portal-look.tsx,
 * components/customize-shell.tsx). No server imports here: both sides run in the browser.
 */

/**
 * The name of Customize's preview frame. A page in a frame of that name (the name stays as the frame
 * goes from page to page, redirects too) takes the app's messages: from the app's origin only, which
 * alone may frame portal pages (proxy.ts).
 */
export const PREVIEW_FRAME = "tuti-preview";

import { isPortalFont, type PortalFont } from "./portal-fonts";

export type LookImage = { url: string; width?: number; height?: number };
/** `lang`: its label's language where it's a translation (else the team's). */
export type LookLink = { label: string; url: string; lang?: string };

/** What readers can do with an article: the "Copy page" menu at all (`menu`), what's in it, and the "Updated" date. */
export type ContentActions = { menu: boolean; copyMarkdown: boolean; chatGpt: boolean; claude: boolean; updatedDate: boolean };

/** The docs' home: a title and subtitle at its top (empty: "Docs" and the default line), and its most-read articles (shown unless the team turns them off). */
/** `lang`: the language its title and subtitle are in, where they're a translation (else the team's). */
export type DocsHome = { title: string; subtitle: string; popular: boolean; lang?: string };

/** Light or dark mode for readers who haven't picked one; "system" is their device's. */
export const COLOR_SCHEMES = ["system", "light", "dark"] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];

/** The docs' home's heading without the team's own (Customize → Docs home). */
export const DOCS_HEADING = { title: "How can we help?", subtitle: "Guides and answers to common questions." };

export const DOCS_TITLE_MAX = 80;
/** The most the team's CSS and HTML can be (Customize → Custom code). */
export const CUSTOM_CODE_MAX = 50_000;
export const LOGO_TEXT_MAX = 40;
export const DOCS_SUBTITLE_MAX = 200;

export type PortalLook = {
  /** `#rrggbb`, or null for the brand green. */
  color: string | null;
  logo: LookImage | null;
  logoDark: LookImage | null;
  headerLinks: LookLink[];
  footerLinks: LookLink[];
  poweredBy: boolean;
  contentActions: ContentActions;
  docsHome: DocsHome;
  colorScheme: ColorScheme;
  /** The readers' light/dark switch in the footer (never on the app's own domain, where the theme is the app user's). */
  themeSwitch: boolean;
  /** Beside the logo (empty: none; without a logo, the project's name). */
  logoText: string;
  /** Where the logo goes; null for the portal's home. */
  logoLink: string | null;
  /** Above the docs' tree. */
  sidebarLinks: LookLink[];
  /** For headings and for text; null for the page's own. */
  fonts: { heading: PortalFont | null; body: PortalFont | null };
  /** The team's own CSS (Customize → Custom code), after everything else. */
  customCss: string;
};

/**
 * Where a portal's default colour scheme (ColorSchemeScript) marks what it put in next-themes'
 * "theme", so that a pick of the reader's own (which clears it) isn't taken for the default.
 */
export const THEME_DEFAULT_KEY = "tuti-theme-default";

/** A portal's look with nothing set (outside a portal's pages, what its parts fall back to). */
export const DEFAULT_LOOK: PortalLook = {
  color: null,
  logo: null,
  logoDark: null,
  headerLinks: [],
  footerLinks: [],
  poweredBy: true,
  contentActions: { menu: true, copyMarkdown: true, chatGpt: true, claude: true, updatedDate: true },
  docsHome: { title: "", subtitle: "", popular: true },
  colorScheme: "system",
  themeSwitch: false,
  logoText: "",
  logoLink: null,
  sidebarLinks: [],
  fonts: { heading: null, body: null },
  customCss: "",
};

/** Parts of the widget's panel the team can turn off: Home's card for each, and its tab (whatsNew's is Updates). */
export const WIDGET_PARTS = ["docs", "messages", "feedback", "whatsNew"] as const;
export type WidgetPart = (typeof WIDGET_PARTS)[number];
/**
 * The widget's Messages, the one switch for chat (docs/plan.md, ST14): on only while both of its stored halves are, the
 * support inbox and the tab (so a project that had either off doesn't open chat by itself). widget.update's `messages` turns both on, or hides the tab.
 */
export const messagesOn = (project: { supportInbox: boolean; widgetHidden: string[] }) => project.supportInbox && !project.widgetHidden.includes("messages");
/** The most Home's heading and greeting can be. */
export const MAX_WIDGET_HOME_TEXT = 60;

/**
 * The widget's panel as Customize → Widget sets it (in its preview, before it's saved): its Home's quick
 * links, heading and greeting (empty for the defaults), and the parts turned off.
 */
/**
 * The widget's panel (docs/design.md → Portals → Widget): one surface of rows split by hairlines (a list's `divide-y`), each
 * row a link with a muted hover reaching a little past the line; group labels 13px muted sentence case; a row's icon on a
 * neutral tile.
 */
export const WIDGET_ROW = "-mx-2 flex items-center gap-3 rounded-[0.625rem] px-2 py-3 text-left transition-colors hover:bg-muted";
export const WIDGET_LABEL = "text-[0.8125rem] font-medium text-muted-foreground";
export const WIDGET_TILE = "grid size-9 shrink-0 place-items-center rounded-[0.625rem] bg-secondary text-foreground [&_svg]:size-[1.0625rem]";
/**
 * One item read in the panel (an article or API operation, an update): its Back link's row pinned at the top of what
 * scrolls, on the panel's own surface, so a long item's way out stays in view (on a phone, where the panel is the whole
 * screen, as anywhere). It starts where the row stood and sticks at the very top, the scroller's padding taken into it.
 * One line (Back's label truncated, `WIDGET_BACK_LABEL`), so the scroller's fixed scroll padding clears it.
 */
export const WIDGET_PINNED = "sticky -top-4 z-10 -mx-4 -mt-4 flex items-center justify-between gap-2 self-stretch bg-card px-4 pt-4 pb-2";
/** The pinned row's Back label, cut short rather than wrapping (a long collection's name beside Open in new tab). */
export const WIDGET_BACK_LABEL = "block truncate";
/** The pinned row's other link: never shrunk or wrapped. */
export const WIDGET_PINNED_LINK = "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm text-muted-foreground transition-colors hover:text-foreground [&>svg]:size-4";

/** `titleLang`, `greetingLang`: their language where they're a translation (else the team's). */
export type WidgetLook = { links: LookLink[]; title: string; greeting: string; titleLang?: string; greetingLang?: string; hidden: WidgetPart[] };

/**
 * The app → the frame: a change not saved yet (`look`, merged over what's saved; `widget`, the widget's
 * panel's), or light or dark mode.
 */
export type ToPortal =
  | { type: "tuti:look"; look: Partial<PortalLook> }
  | { type: "tuti:widget"; widget: Partial<WidgetLook> }
  | { type: "tuti:theme"; theme: "light" | "dark" };

/** The frame → the app: a page is open (on load, and on each page after it), at `path`. */
export type FromPortal = { type: "tuti:ready"; path: string };

export function isToPortal(data: unknown): data is ToPortal {
  if (typeof data !== "object" || data === null) {
    return false;
  }
  const message = data as ToPortal;
  return (
    (message.type === "tuti:look" && typeof message.look === "object" && message.look !== null) ||
    (message.type === "tuti:widget" && typeof message.widget === "object" && message.widget !== null) ||
    (message.type === "tuti:theme" && (message.theme === "light" || message.theme === "dark"))
  );
}

export function isFromPortal(data: unknown): data is FromPortal {
  return typeof data === "object" && data !== null && (data as FromPortal).type === "tuti:ready" && typeof (data as FromPortal).path === "string";
}

const web = (url: unknown) => typeof url === "string" && /^https?:\/\//i.test(url);
const isLinks = (list: unknown): list is LookLink[] =>
  Array.isArray(list) && list.every((link) => typeof link?.label === "string" && typeof link?.url === "string");
const isImage = (value: unknown): value is LookImage | null => value === null || (typeof (value as LookImage)?.url === "string" && web((value as LookImage).url));
const booleans = <K extends string>(value: unknown, keys: readonly K[]) =>
  typeof value === "object" && value !== null && keys.every((key) => typeof (value as Record<string, unknown>)[key] === "boolean");

/**
 * A change from the app, as saving would allow it: only what a look has, web addresses for links and
 * images, a `#rrggbb` colour, text within its limits. Anything else is left out, so what's saved stays.
 */
export function webOnly(look: Partial<PortalLook>): Partial<PortalLook> {
  const checked: Partial<PortalLook> = {};
  if (look.color === null || (typeof look.color === "string" && /^#[0-9a-f]{6}$/i.test(look.color))) {
    checked.color = look.color;
  }
  for (const key of ["logo", "logoDark"] as const) {
    if (look[key] !== undefined) {
      checked[key] = isImage(look[key]) ? look[key] : null;
    }
  }
  for (const key of ["headerLinks", "footerLinks", "sidebarLinks"] as const) {
    if (isLinks(look[key])) {
      checked[key] = look[key].filter((link) => web(link.url));
    }
  }
  for (const key of ["poweredBy", "themeSwitch"] as const) {
    if (typeof look[key] === "boolean") {
      checked[key] = look[key];
    }
  }
  if (booleans(look.contentActions, ["menu", "copyMarkdown", "chatGpt", "claude", "updatedDate"] as const)) {
    checked.contentActions = look.contentActions;
  }
  const home = look.docsHome;
  if (home && typeof home.title === "string" && typeof home.subtitle === "string" && typeof home.popular === "boolean") {
    checked.docsHome = { title: home.title.slice(0, DOCS_TITLE_MAX), subtitle: home.subtitle.slice(0, DOCS_SUBTITLE_MAX), popular: home.popular };
  }
  if (COLOR_SCHEMES.includes(look.colorScheme as ColorScheme)) {
    checked.colorScheme = look.colorScheme;
  }
  if (typeof look.logoText === "string") {
    checked.logoText = look.logoText.slice(0, LOGO_TEXT_MAX);
  }
  if (look.logoLink === null || web(look.logoLink)) {
    checked.logoLink = look.logoLink;
  }
  const fonts = look.fonts;
  const font = (value: unknown) => value === null || isPortalFont(value);
  if (fonts && font(fonts.heading) && font(fonts.body)) {
    checked.fonts = { heading: fonts.heading, body: fonts.body };
  }
  if (typeof look.customCss === "string") {
    checked.customCss = look.customCss.slice(0, CUSTOM_CODE_MAX);
  }
  return checked;
}

/** A change to the widget's panel from the app, as saving would allow it: quick links with a label and an https:// address, text within its limit, known parts. */
export function widgetOnly(widget: Partial<WidgetLook>): Partial<WidgetLook> {
  const checked: Partial<WidgetLook> = {};
  if (isLinks(widget.links)) {
    checked.links = widget.links.filter((link) => link.label.trim() && /^https:\/\//i.test(link.url));
  }
  for (const key of ["title", "greeting"] as const) {
    if (typeof widget[key] === "string") {
      checked[key] = widget[key].trim().slice(0, MAX_WIDGET_HOME_TEXT);
    }
  }
  if (Array.isArray(widget.hidden)) {
    checked.hidden = WIDGET_PARTS.filter((part) => widget.hidden!.includes(part));
  }
  return checked;
}

/** CSS for a `<style>` element: as written, except that it can't close the element (and become HTML). */
export const styleText = (css: string) => css.replace(/<\/(style)/gi, "<\\/$1");
