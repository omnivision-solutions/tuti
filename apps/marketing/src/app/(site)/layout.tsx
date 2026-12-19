import { Analytics } from "@tuti/ui/analytics";
import { brandFonts } from "@tuti/ui/brand-fonts";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { HOME_DESCRIPTION, HOME_TITLE, SITE_URL } from "../metadata";
import { TutiWidget } from "../widget";
import { siteFonts } from "./fonts";
import { SiteFooter } from "./site-footer";
import { SiteHeader } from "./site-header";

import "../globals.css";
import "./site.css";

// Every page sets its own (pageMetadata); these are the defaults (a 404) and the title's template.
export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: HOME_TITLE, template: "%s · Tuti" },
  description: HOME_DESCRIPTION,
  applicationName: "Tuti",
  openGraph: { type: "website", siteName: "Tuti", locale: "en_US" },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = { themeColor: "#f6f8f2" };

/**
 * Tuti's marketing site (tuti.so): its pages under one header and footer, all but the home page, which has its own
 * document ((home)/layout.tsx), and the earlier home page at /old, kept with the frame it had ((old)/layout.tsx).
 * The header and footer are in the home page's look (site.css), with its fonts (fonts.ts); the pages between them get it one
 * at a time, so the earlier brand's fonts stay loaded for those not there yet. Light only (no theme: the app's dark
 * mode is a class this site never sets). The app is another app on the same domain (docs/self-hosting.md,
 * "Production routing").
 */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  // Tuti's own project, whose widget every page carries (tuti.so: "support"); unset (a self-hosted build), no widget.
  const widgetProject = process.env.WIDGET_PROJECT?.trim();
  return (
    <html lang="en" className={`${brandFonts} ${siteFonts} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-6 py-10 has-data-wide:max-w-5xl has-data-full:max-w-none has-data-full:p-0">{children}</main>
        <SiteFooter />
        <Analytics />
        {widgetProject && <TutiWidget project={widgetProject} />}
      </body>
    </html>
  );
}
