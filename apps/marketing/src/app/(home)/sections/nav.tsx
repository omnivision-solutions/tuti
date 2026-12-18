import Link from "next/link";

import { SIGN_IN, SIGN_UP } from "../../links";

/** The home page's own header. Converted from the page's design (page.tsx). */
export function Nav() {
  return (
    <header id="nav" className="wrap nav">
      <Link href="/" className="lockup" aria-label="Tuti home" prefetch={false}>
        <svg width="26" height="26" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path d="M16 3C9 3 4 8.5 4 15.5S9 29 15 29c1.5 0 2-1 2-2v-6c4 0 9-2.5 9-9C26 7 21.5 3 16 3Z" fill="#d7ff49" stroke="#1c2119" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M24 10.5c3 .5 5 2.5 5 5.5-2.2-1.2-3.8-1.4-5.6-1.1Z" fill="#1c2119" />
          <circle cx="18.5" cy="10.5" r="2.2" fill="#1c2119" />
          <circle cx="19" cy="10.5" r="1.1" fill="#ffffff" />
        </svg>
        {" "}
        <span className="wordmark">tuti</span>
      </Link>
      {" "}
      <nav className="nav-links" aria-label="Primary">
        <a href="#how-it-works">How it works</a>
        {" "}
        <a href="#pricing">Pricing</a>
        {" "}
        <a href="#faq">FAQ</a>
        {" "}
        <a href={SIGN_IN}>Sign in</a>
      </nav>
      {" "}
      <a href={SIGN_UP} className="btn-small">Start free trial</a>
    </header>
  );
}
