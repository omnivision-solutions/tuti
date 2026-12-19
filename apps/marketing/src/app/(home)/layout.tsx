import { Analytics } from "@tuti/ui/analytics";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { HOME_DESCRIPTION, HOME_TITLE, SITE_URL } from "../metadata";
import { TutiWidget } from "../widget";
import { homeFonts } from "./fonts";
import { BEFORE_PAINT } from "./scripts";

import "./home.css";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: HOME_TITLE,
  description: HOME_DESCRIPTION,
  applicationName: "Tuti",
  openGraph: { type: "website", siteName: "Tuti", locale: "en_US" },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = { themeColor: "#f6f8f2" };

// What the page sends besides its page view (scripts.ts, EVENTS): a click on a "Start free trial" button with where the
// button is, and each section once when it is seen. Nothing is stored in the browser for them either (the privacy page).
const HOME_EVENTS = ["cta_click", "section_view"] as const;

/**
 * The home page's own document: its styles and fonts only, with its own header and footer in the page, so it loads none
 * of the other pages' (their layout is (site)/layout.tsx). Going between the two is a full page load.
 */
export default function HomeLayout({ children }: { children: ReactNode }) {
  // Tuti's own widget, as on the site's other pages ((site)/layout.tsx).
  const widgetProject = process.env.WIDGET_PROJECT?.trim();
  return (
    // BEFORE_PAINT adds a class to <html> before React starts.
    <html lang="en" className={homeFonts} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BEFORE_PAINT }} />
      </head>
      <body className="lp">
        {children}
        <Analytics events={HOME_EVENTS} />
        {widgetProject && <TutiWidget project={widgetProject} />}
      </body>
    </html>
  );
}
