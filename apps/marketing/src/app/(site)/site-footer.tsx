import Link from "next/link";

import { DOCS, REPO_URL, SIGN_IN } from "../links";

/**
 * The footer of every page but the home page: the home page's ((home)/sections/footer.tsx, which is converted from
 * its design), link for link, but Pricing goes to the pricing page here (there, to that page's own plans).
 */
export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-wrap site-footer-in">
        <nav aria-label="Footer">
          <ul className="site-footer-links">
            <li>
              <a href={DOCS}>See a live help center</a>
            </li>
            <li>
              <Link href="/pricing">Pricing</Link>
            </li>
            <li>
              <Link href="/features/help-center">Help center</Link>
            </li>
            <li>
              <Link href="/features/tuti-ai">AI answers</Link>
            </li>
            <li>
              <Link href="/features/inbox">Inbox</Link>
            </li>
            <li>
              <Link href="/features/widget">Widget</Link>
            </li>
            <li>
              <Link href="/features/feedback">Feedback</Link>
            </li>
            <li>
              <Link href="/features/roadmap">Roadmap</Link>
            </li>
            <li>
              <Link href="/features/changelog">Changelog</Link>
            </li>
            <li>
              <Link href="/features/tuti-ai">Code changes</Link>
            </li>
            <li>
              <a href={REPO_URL}>Self-host on GitHub</a>
            </li>
            <li>
              <a href={SIGN_IN}>Sign in</a>
            </li>
          </ul>
          <div className="site-footer-end">
            <Link href="/" className="site-footer-lockup" aria-label="Tuti home">
              {/* On olive the parrot's body is lime without the outline, and its beak white. */}
              <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
                <path d="M16 3C9 3 4 8.5 4 15.5S9 29 15 29c1.5 0 2-1 2-2v-6c4 0 9-2.5 9-9C26 7 21.5 3 16 3Z" fill="#d7ff49" strokeLinejoin="round" />
                <path d="M24 10.5c3 .5 5 2.5 5 5.5-2.2-1.2-3.8-1.4-5.6-1.1Z" fill="#ffffff" />
                <circle cx="18.5" cy="10.5" r="2.2" fill="#1c2119" />
                <circle cx="19" cy="10.5" r="1.1" fill="#ffffff" />
              </svg>
              <span>tuti</span>
            </Link>
            <ul className="site-footer-legal">
              <li>
                <Link href="/privacy">Privacy</Link>
              </li>
              <li>
                <Link href="/terms">Terms</Link>
              </li>
            </ul>
          </div>
        </nav>
      </div>
    </footer>
  );
}
