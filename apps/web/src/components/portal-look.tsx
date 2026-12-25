"use client";

import { LinkIcon, MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import Link from "@/components/link";
import { useLocale, useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { createContext, useContext, useId, useSyncExternalStore } from "react";

import { usePortalPath } from "@/components/portal-base";
import { TutiMark, TutiWordmark } from "@tuti/ui/tuti-logo";
import { type ColorScheme, DEFAULT_LOOK, type LookImage, type PortalLook, PREVIEW_FRAME, THEME_DEFAULT_KEY } from "@/lib/portal-look";
import { cn } from "@/lib/utils";

/** In Customize's preview: a frame named PREVIEW_FRAME (its own page, or the widget's panel in it). */
export const inPreview = () => window.name === PREVIEW_FRAME && window.parent !== window;

/**
 * Light or dark mode in the preview only: on the page, not where next-themes keeps a reader's pick
 * (the frame shares the portal's storage with the team member's own visits to it).
 */
export function showTheme(scheme: ColorScheme) {
  const mode = scheme === "system" ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : scheme;
  const html = document.documentElement;
  html.classList.remove("light", "dark");
  html.classList.add(mode);
  html.style.colorScheme = mode;
  // For the preview's footer switch, whichever showed it (the switch, the team trying a default, the app's own mode),
  // and a switch that mounts later (another page's footer).
  shownScheme = scheme;
  window.dispatchEvent(new Event(PREVIEW_THEME_EVENT));
}

const PREVIEW_THEME_EVENT = "tuti:preview-theme";
/** What showTheme last showed in the preview; null until it has. */
let shownScheme: ColorScheme | null = null;
const onShown = (changed: () => void) => {
  window.addEventListener(PREVIEW_THEME_EVENT, changed);
  return () => window.removeEventListener(PREVIEW_THEME_EVENT, changed);
};

export const LookContext = createContext<PortalLook | null>(null);

/** How the portal looks on this page: what's saved, or in Customize's preview what the team is trying. */
export function usePortalLook(): PortalLook {
  return useContext(LookContext) ?? DEFAULT_LOOK;
}

/**
 * The header's logo (one for dark mode too, if there is one) and its text, or without a logo the
 * project's name; it opens the portal's home, or the team's own address (Customize → Branding).
 */
export function PortalLogo({ name, href }: { name: string; href: string }) {
  const { logo, logoDark, logoText, logoLink } = usePortalLook();
  const image = (image: LookImage, className?: string) => (
    // Narrower on phones, so the header's buttons stay on its first line beside it.
    // eslint-disable-next-line @next/next/no-img-element -- from media storage, already resized
    <img src={image.url} alt={logoText ? "" : name} width={image.width} height={image.height} className={cn("h-8 w-auto max-w-32 object-contain object-left sm:max-w-48", className)} />
  );
  const contents = logo ? (
    <>
      {image(logo, logoDark ? "dark:hidden" : undefined)}
      {logoDark && image(logoDark, "hidden dark:block")}
      {logoText && <span className="truncate">{logoText}</span>}
    </>
  ) : (
    <>
      {/* Without a logo, a mark of the name's first letter, so the header has the brand's square as every portal's does. */}
      <LetterMark name={logoText || name} className="size-8 rounded-lg text-[0.9375rem]" />
      <span className="truncate">{logoText || name}</span>
    </>
  );
  // It gives way (a long name is cut short with "…") rather than the header's buttons.
  const className = "flex min-w-0 items-center gap-2.5 font-heading text-lg font-bold tracking-[-0.02em]";
  return logoLink ? (
    <a href={logoLink} className={className}>
      {contents}
    </a>
  ) : (
    <Link href={href} className={className}>
      {contents}
    </Link>
  );
}

/** A square in the brand's colour with the name's first letter: the portal's mark where it has no logo. */
function LetterMark({ name, className }: { name: string; className?: string }) {
  return (
    <span aria-hidden className={cn("grid shrink-0 place-items-center bg-primary font-bold text-primary-foreground", className)}>
      {name.trim().slice(0, 1).toUpperCase()}
    </span>
  );
}

/** The portal's mark over its sign-in: its logo (and dark one), or the letter mark. */
export function PortalMark({ name }: { name: string }) {
  const { logo, logoDark, logoText } = usePortalLook();
  if (!logo) {
    return <LetterMark name={logoText || name} className="mb-2 size-12 rounded-xl text-xl" />;
  }
  // eslint-disable-next-line @next/next/no-img-element -- from media storage, already resized
  const image = (image: LookImage, className?: string) => <img src={image.url} alt="" className={cn("mb-2 h-12 w-auto max-w-48 object-contain", className)} />;
  return (
    <>
      {image(logo, logoDark ? "dark:hidden" : undefined)}
      {logoDark && image(logoDark, "hidden dark:block")}
    </>
  );
}

/** The team's links above the docs' tree, or alone beside a tab's overview (Customize → Navigation). */
export function DocsSidebarLinks({ className }: { className?: string }) {
  const { sidebarLinks } = usePortalLook();
  const t = useTranslations("header");
  const lang = useLocale();
  const team = useTeamLanguage();
  if (sidebarLinks.length === 0) {
    return null;
  }
  return (
    // Named in the reader's language, the team's links in theirs (as the header's).
    <ul data-sidebar-links lang={lang} aria-label={t("links")} className={cn("flex flex-col gap-0.5 text-sm", className)}>
      {sidebarLinks.map((link, i) => (
        <li key={i}>
          <a href={link.url} lang={link.lang ?? team} className="flex items-center gap-2 py-1 break-words text-muted-foreground transition-colors hover:text-foreground">
            <LinkIcon aria-hidden className="size-3.5 shrink-0" />
            {link.label}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** `children` only where the team has docs sidebar links (beside a tab's overview, which has no tree). */
export function IfSidebarLinks({ children }: { children: React.ReactNode }) {
  return usePortalLook().sidebarLinks.length > 0 ? children : null;
}

/**
 * The language the team writes the portal's own words in (its default): their links' labels and boards' names carry it,
 * inside landmarks named in the reader's language (`lang` on those), until <html lang> follows the reader (L3).
 */
export const TeamLanguageContext = createContext<string | undefined>(undefined);
export const useTeamLanguage = () => useContext(TeamLanguageContext);

/** The team's links in the header. On phones they get a line of their own. */
export function PortalHeaderLinks() {
  const { headerLinks } = usePortalLook();
  const t = useTranslations("header");
  const lang = useLocale();
  const team = useTeamLanguage();
  if (headerLinks.length === 0) {
    return null;
  }
  return (
    // On phones and tablets they're in the header's menu (PortalMenu).
    <nav lang={lang} aria-label={t("links")} className="flex flex-wrap gap-x-4 gap-y-1 max-md:hidden">
      {headerLinks.map((link, i) => (
        <a key={i} href={link.url} lang={link.lang ?? team} className="text-sm text-muted-foreground hover:text-foreground">
          {link.label}
        </a>
      ))}
    </nav>
  );
}

/** Without JavaScript (where the header's menu can't open), on phones and tablets: the team's header links in a row of their own. */
export function PortalLinksRow() {
  const { headerLinks } = usePortalLook();
  const t = useTranslations("header");
  const lang = useLocale();
  const team = useTeamLanguage();
  if (headerLinks.length === 0) {
    return null;
  }
  return (
    <nav lang={lang} aria-label={t("links")} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-6 py-2 md:hidden">
      {headerLinks.map((link, i) => (
        <a key={i} href={link.url} lang={link.lang ?? team} className="text-sm text-muted-foreground hover:text-foreground">
          {link.label}
        </a>
      ))}
    </nav>
  );
}

/**
 * The footer: the team's links, and "Powered by tuti" unless the project has a licence to hide it.
 * The attribution (here and on the emails sent on a project's behalf) is required by Tuti's additional licence terms (AGPL section 7(b)): see
 * ADDITIONAL-TERMS.md at the root of the repository.
 */
export function PortalFooter({ docs = false }: { docs?: boolean }) {
  const { footerLinks, poweredBy, themeSwitch } = usePortalLook();
  const path = usePortalPath();
  const t = useTranslations("footer");
  const lang = useLocale();
  const team = useTeamLanguage();
  // Docs pages have it under the page, beside the tree (DocsLayout): under the tree's column it would push the tree up as it scrolls into view.
  const onDocs = path === "/help" || path.startsWith("/help/");
  if ((footerLinks.length === 0 && !poweredBy && !themeSwitch) || (docs && !onDocs)) {
    return null;
  }
  return (
    // Inside <main> on Docs, where a footer isn't the page's footer landmark unless it says so. The usual one at a /help
    // address shows only on its page not found (not drawn in DocsLayout), from the first paint (data-portal-not-found).
    <footer
      role={docs ? "contentinfo" : undefined}
      className={cn(
        "portal-footer flex flex-col items-center gap-3",
        docs ? "mt-auto pt-10" : "border-t px-6 py-6",
        // Hidden with !important, but for the page not found: the team's Custom code (unlayered, so above Tailwind's
        // utilities) styling the footer can't show it beside DocsLayout's, and styles it there as on any page.
        !docs && onDocs && "[:root:not(:has([data-portal-not-found]))_&]:hidden!",
      )}
    >
      {footerLinks.length > 0 && (
        <nav lang={lang} aria-label={t("label")} className="flex flex-wrap justify-center gap-x-4 gap-y-1">
          {footerLinks.map((link, i) => (
            <a key={i} href={link.url} lang={link.lang ?? team} className="text-xs text-muted-foreground hover:text-foreground">
              {link.label}
            </a>
          ))}
        </nav>
      )}
      {poweredBy && (
        <PoweredByTuti source="portal" lang={lang}>
          {(logo) => t.rich("poweredBy", { logo })}
        </PoweredByTuti>
      )}
      {themeSwitch && <ThemeSwitch />}
    </footer>
  );
}

const THEMES = [
  ["system", MonitorIcon],
  ["light", SunIcon],
  ["dark", MoonIcon],
] as const;
const noStore = () => () => {};

/**
 * The reader's light or dark mode (Customize → Branding lets the team hide it): three quiet icons, native radios, so arrow
 * keys move between them. Kept where next-themes keeps it, as the reader's own pick (not the portal's default; see
 * ColorSchemeScript). None shows as picked until the page has run: the server doesn't know the pick. In Customize's
 * preview, only on the page (showTheme).
 */
function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  const tried = useSyncExternalStore(onShown, () => shownScheme, () => null);
  const name = useId();
  const hydrated = useSyncExternalStore(noStore, () => true, () => false);
  const t = useTranslations("footer");
  return (
    // In the reader's language, until <html lang> follows it (L3).
    <div role="radiogroup" lang={useLocale()} aria-label={t("theme")} className="flex gap-0.5">
      {THEMES.map(([value, Icon]) => {
        const label = t(value);
        return (
        <label
          key={value}
          title={label}
          className="grid size-7 cursor-pointer place-items-center rounded-full text-muted-foreground transition-colors hover:text-foreground has-checked:bg-muted has-checked:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring/50"
        >
          <input
            type="radio"
            name={name}
            value={value}
            aria-label={label}
            checked={hydrated && (tried ?? theme ?? "system") === value}
            onChange={() => {
              if (inPreview()) {
                showTheme(value);
                return;
              }
              try {
                localStorage.removeItem(THEME_DEFAULT_KEY);
              } catch {
                // Storage blocked (privacy settings): the pick still applies to this page.
              }
              setTheme(value);
            }}
            className="sr-only"
          />
          <Icon aria-hidden className="size-3.5" />
        </label>
        );
      })}
    </div>
  );
}

/**
 * "Powered by tuti", linking to tuti.so: under the portal's pages and the widget's tabs (see PortalFooter). The link says
 * where it was (utm_*): the badge sends no referrer, so otherwise every click would read as a direct visit. Never which
 * project: on a self-hosted installation that would tell tuti.so what it runs (docs/self-hosting.md lists what it sends).
 * `children` words it around the logo; by default the page's language's (footer.poweredBy), as the widget's.
 */
export function PoweredByTuti({
  source,
  className,
  lang,
  children,
}: {
  source: "portal" | "widget";
  className?: string;
  lang?: string;
  children?: (logo: () => React.ReactNode) => React.ReactNode;
}) {
  const logo = () => (
    <>
      <TutiMark mono className="size-4" />
      <TutiWordmark className="text-foreground" />
    </>
  );
  const t = useTranslations("footer");
  const words = children ?? ((logo: () => React.ReactNode) => t.rich("poweredBy", { logo }));
  const href = `https://tuti.so/?utm_source=${source}&utm_medium=powered_by&utm_campaign=badge`;
  return (
    <a
      // Tuti's own site on every installation, self-hosted too: it's the badge's whole point.
      href={href}
      target="_blank"
      rel="noreferrer"
      lang={lang}
      className={cn("inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground", className)}
    >
      {words(logo)}
    </a>
  );
}

