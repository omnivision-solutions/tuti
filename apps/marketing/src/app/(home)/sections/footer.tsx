import Link from "next/link";

import { DOCS, REPO_URL, SIGN_IN } from "../../links";

/** The home page's own footer. Converted from the page's design (page.tsx). */
export function Footer() {
  return (
    <footer id="footer" className="footer" data-flow="grid" data-bg="dark">
      <div className="wrap footer-in">
        <nav aria-label="Footer">
          <ul className="footer-links">
            <li>
              <a href={DOCS}>See a live help center</a>
            </li>
            <li>
              <a href="#pricing">Pricing</a>
            </li>
            <li>
              <Link href="/features/help-center" prefetch={false}>Help center</Link>
            </li>
            <li>
              <Link href="/features/tuti-ai" prefetch={false}>AI answers</Link>
            </li>
            <li>
              <Link href="/features/inbox" prefetch={false}>Inbox</Link>
            </li>
            <li>
              <Link href="/features/widget" prefetch={false}>Widget</Link>
            </li>
            <li>
              <Link href="/features/feedback" prefetch={false}>Feedback</Link>
            </li>
            <li>
              <Link href="/features/roadmap" prefetch={false}>Roadmap</Link>
            </li>
            <li>
              <Link href="/features/changelog" prefetch={false}>Changelog</Link>
            </li>
            <li>
              <Link href="/features/tuti-ai" prefetch={false}>Code changes</Link>
            </li>
            <li>
              <a href={REPO_URL}>Self-host on GitHub</a>
            </li>
            <li>
              <a href={SIGN_IN}>Sign in</a>
            </li>
          </ul>
          <div className="footer-end">
            <Link href="/" className="footer-lockup" aria-label="Tuti home" prefetch={false}>
              <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                <path d="M16 3C9 3 4 8.5 4 15.5S9 29 15 29c1.5 0 2-1 2-2v-6c4 0 9-2.5 9-9C26 7 21.5 3 16 3Z" fill="#d7ff49" strokeLinejoin="round" />
                <path d="M24 10.5c3 .5 5 2.5 5 5.5-2.2-1.2-3.8-1.4-5.6-1.1Z" fill="#ffffff" />
                <circle cx="18.5" cy="10.5" r="2.2" fill="#1c2119" />
                <circle cx="19" cy="10.5" r="1.1" fill="#ffffff" />
              </svg>
              <span>tuti</span>
            </Link>
            {" "}
            <ul className="footer-legal">
              <li>
                <Link href="/privacy" prefetch={false}>Privacy</Link>
              </li>
              <li>
                <Link href="/terms" prefetch={false}>Terms</Link>
              </li>
            </ul>
          </div>
        </nav>
      </div>
    </footer>
  );
}
