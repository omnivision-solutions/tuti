import { Analytics } from "@tuti/ui/analytics";

import { accountFonts } from "./fonts";

import "./account-look.css";

// Rendered for each request, never at build time: their pages read the server's settings (email, licences), which a build doesn't have.
export const dynamic = "force-dynamic";

/**
 * The app's pages for the signed out (sign-in, sign-up, invites, …) and the operator's links: Tuti's logo over a
 * centred page. In the look of tuti.so's home page, light and dark (account-look.css, which sets the app's tokens
 * again for everything inside the wrapper), since a visitor comes to them from it.
 */
export default function AccountPagesLayout({ children }: LayoutProps<"/app">) {
  return (
    // `contents`: the header and the page stay the body's own children (it centres the page down the window).
    <div data-account-look className={`${accountFonts} contents`}>
      <header className="mx-auto flex h-16 w-full max-w-[1240px] items-center px-5 md:px-8">
        {/* Home: the marketing site on Tuti's cloud (apps/marketing, another app, so not a client navigation), the app on a self-hosted server. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- `/` here is the app's only on a server without the site. */}
        <a href="/" aria-label="Tuti home" className="account-lockup">
          {/* The parrot in lime (its colours in account-look.css: an ink outline on paper, none on olive). */}
          <svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <path className="account-parrot-body" d="M16 3C9 3 4 8.5 4 15.5S9 29 15 29c1.5 0 2-1 2-2v-6c4 0 9-2.5 9-9C26 7 21.5 3 16 3Z" />
            <path className="account-parrot-beak" d="M24 10.5c3 .5 5 2.5 5 5.5-2.2-1.2-3.8-1.4-5.6-1.1Z" />
            <circle className="account-parrot-eye" cx="18.5" cy="10.5" r="2.2" />
            <circle className="account-parrot-glint" cx="19" cy="10.5" r="1.1" />
          </svg>
          <span>tuti</span>
        </a>
      </header>
      {/* Centred down the window: a short page (sign-in, forgot password) sits in the middle, not under the header. */}
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-6 py-10 has-data-wide:max-w-5xl has-data-full:max-w-none has-data-full:p-0">{children}</main>
      <Analytics under="/app" />
    </div>
  );
}
