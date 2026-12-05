import { Analytics } from "@tuti/ui/analytics";
import { brandFonts } from "@tuti/ui/brand-fonts";
import { TutiMark, TutiWordmark } from "@tuti/ui/tuti-logo";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import Link from "next/link";

import { CONTACT_EMAIL } from "./legal";
import { DOCS, REPO_URL, SIGN_IN, SIGN_UP } from "./links";
import { FEATURES } from "./features";
import { HOME_DESCRIPTION, HOME_TITLE, SITE_URL } from "./metadata";
import { TutiWidget } from "./widget";

import "./globals.css";
import "./site.css";

// The site's own type (site.css): Inter, and Roboto Mono for code. Files, like the brand's (scripts/fetch-fonts.mjs).
const inter = localFont({ src: "../fonts/inter.woff2", weight: "100 900", variable: "--font-inter" });
const robotoMono = localFont({ src: "../fonts/roboto-mono.woff2", weight: "400", variable: "--font-roboto-mono", preload: false });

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

export const viewport: Viewport = { themeColor: "#ffffff" };

/**
 * Tuti's marketing site (tuti.so): its pages under one header and footer (their look in site.css). Light only (no theme:
 * the app's dark mode is a class this site never sets). The app is another app on the same domain (docs/self-hosting.md,
 * "Production routing"), so links into it are plain links.
 */
export default function MarketingLayout({ children }: LayoutProps<"/">) {
  // Tuti's own project, whose widget every page carries (tuti.so: "help"); unset (a self-hosted build), no widget.
  const widgetProject = process.env.WIDGET_PROJECT?.trim();
  return (
    <html lang="en" className={`${brandFonts} ${inter.variable} ${robotoMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <header className="site site-header">
          <div className="container header-inner">
            <Link href="/" className="brand" aria-label="Tuti home">
              <TutiMark className="size-7" />
              <span className="brand-wordmark">
                <TutiWordmark />
              </span>
            </Link>
            <nav className="nav-links" aria-label="Site">
              <Link href="/#features" className="nav-link link-draw">
                Features
              </Link>
              <Link href="/pricing" className="nav-link link-draw">
                Pricing
              </Link>
              <a href={SIGN_IN} className="nav-link link-draw">
                Sign in
              </a>
              <a href={SIGN_UP} className="btn btn-secondary">
                Start free trial
              </a>
            </nav>
          </div>
        </header>
        <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-6 py-10 has-data-wide:max-w-5xl has-data-full:max-w-none has-data-full:p-0">{children}</main>
        <footer className="site site-footer">
          <div className="container">
            <Link href="/" className="footer-brand" aria-label="Tuti home">
              <TutiMark className="size-8" />
              <span className="brand-wordmark">
                <TutiWordmark />
              </span>
            </Link>
            <p className="footer-tagline">The help center that stays in sync with your code.</p>
            <nav aria-label="Footer" className="footer-cols">
              <div>
                <h3 className="footer-col-head">Product</h3>
                <ul className="footer-links">
                  {FEATURES.map(({ slug, name }) => (
                    <li key={slug}>
                      <Link href={`/features/${slug}`}>{name}</Link>
                    </li>
                  ))}
                  <li>
                    <Link href="/pricing">Pricing</Link>
                  </li>
                </ul>
              </div>
              <div>
                <h3 className="footer-col-head">Resources</h3>
                <ul className="footer-links">
                  <li>
                    <a href={DOCS}>Docs</a>
                  </li>
                  <li>
                    <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
                      GitHub
                    </a>
                  </li>
                </ul>
              </div>
              <div>
                <h3 className="footer-col-head">Company</h3>
                <ul className="footer-links">
                  <li>
                    <Link href="/privacy">Privacy</Link>
                  </li>
                  <li>
                    <Link href="/terms">Terms</Link>
                  </li>
                  <li>
                    <a href={`mailto:${CONTACT_EMAIL}`} data-talk-to-us>
                      Talk to us
                    </a>
                  </li>
                </ul>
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
