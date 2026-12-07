import { Analytics } from "@tuti/ui/analytics";
import { brandFonts } from "@tuti/ui/brand-fonts";
import { TutiLogo } from "@tuti/ui/tuti-logo";
import type { Metadata, Viewport } from "next";
import Link from "next/link";

import { CONTACT_EMAIL } from "./legal";
import { DOCS, REPO_URL } from "./links";
import { FEATURES } from "./features";
import { HOME_DESCRIPTION, HOME_TITLE, SITE_URL } from "./metadata";
import { MobileNav, SignedOutLinks, SiteNav } from "./site-nav";
import { TutiWidget } from "./widget";

import "./globals.css";

// Rendered per request, so analytics follows the config file's analytics section (@tuti/ui/analytics), not the build's.
export const dynamic = "force-dynamic";

// Every page sets its own (pageMetadata); these are the defaults (a 404) and the title's template.
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: HOME_TITLE, template: "%s · Tuti" },
  description: HOME_DESCRIPTION,
  applicationName: "Tuti",
  openGraph: { type: "website", siteName: "Tuti", locale: "en_US" },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = { themeColor: "#faf8f3" };

/**
 * Tuti's marketing site (tuti.so): its pages under one header and footer. Light only (no theme: the app's dark mode is
 * a class this site never sets). The app is another app on the same domain (docs/self-hosting.md, "Production routing").
 */
export default function MarketingLayout({ children }: LayoutProps<"/">) {
  // Tuti's own project, whose widget every page carries (tuti.so: "support"); unset (a self-hosted build), no widget.
  const widgetProject = process.env.WIDGET_PROJECT?.trim();
  return (
    <html lang="en" className={`${brandFonts} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <header data-marketing-header className="sticky top-0 z-50 border-b border-border/70 bg-background/85 backdrop-blur-md backdrop-saturate-150">
          <div className="mx-auto flex h-16 w-full max-w-[1240px] items-center gap-9 px-5 md:px-8">
            <Link href="/" aria-label="Tuti home">
              <TutiLogo />
            </Link>
            <SiteNav />
            <div className="ml-auto flex items-center gap-2">
              <SignedOutLinks />
              <MobileNav />
            </div>
          </div>
        </header>
        <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-6 py-10 has-data-wide:max-w-5xl has-data-full:max-w-none has-data-full:p-0">{children}</main>
        <footer>
          <div className="mx-auto flex w-full max-w-[1240px] flex-wrap items-start gap-10 px-5 pt-14 pb-16 text-sm text-muted-foreground md:px-8">
            <div>
              <TutiLogo />
              <p className="mt-3 max-w-72">The help center that stays in sync with your code.</p>
            </div>
            <nav aria-label="Footer" className="flex flex-wrap gap-16 md:ml-auto max-md:gap-9">
              <div className="flex flex-col gap-2.5">
                <p className="mb-1 font-semibold text-foreground">Product</p>
                {FEATURES.map(({ slug, name }) => (
                  <Link key={slug} href={`/features/${slug}`} className="hover:text-foreground">
                    {name}
                  </Link>
                ))}
                <Link href="/pricing" className="hover:text-foreground">
                  Pricing
                </Link>
              </div>
              <div className="flex flex-col gap-2.5">
                <p className="mb-1 font-semibold text-foreground">Resources</p>
                <a href={DOCS} className="hover:text-foreground">
                  Tuti&apos;s help center
                </a>
                <a href={REPO_URL} className="hover:text-foreground">
                  GitHub
                </a>
              </div>
              <div className="flex flex-col gap-2.5">
                <p className="mb-1 font-semibold text-foreground">Company</p>
                <Link href="/privacy" className="hover:text-foreground">
                  Privacy
                </Link>
                <Link href="/terms" className="hover:text-foreground">
                  Terms
                </Link>
                <a href={`mailto:${CONTACT_EMAIL}`} data-talk-to-us className="hover:text-foreground">
                  Talk to us
                </a>
              </div>
            </nav>
          </div>
        </footer>
        <Analytics />
        {widgetProject && <TutiWidget project={widgetProject} />}
      </body>
    </html>
  );
}
