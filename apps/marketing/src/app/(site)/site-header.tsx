"use client";

import { ChevronDownIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { FEATURES, GROUPS } from "../features";
import { REPO_URL, SIGN_IN, SIGN_UP } from "../links";

/**
 * The header of every page but the home page, in the home page's look (site.css): the logo, the Features menu,
 * Pricing, GitHub and Sign in on the page's middle, the trial button. On phones the logo, Sign in and the button,
 * as the home page's: the other pages are in the footer.
 */
export function SiteHeader() {
  return (
    <header className="site-wrap site-header">
      <Link href="/" className="site-lockup" aria-label="Tuti home">
        <svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <path d="M16 3C9 3 4 8.5 4 15.5S9 29 15 29c1.5 0 2-1 2-2v-6c4 0 9-2.5 9-9C26 7 21.5 3 16 3Z" fill="#d7ff49" stroke="#1c2119" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M24 10.5c3 .5 5 2.5 5 5.5-2.2-1.2-3.8-1.4-5.6-1.1Z" fill="#1c2119" />
          <circle cx="18.5" cy="10.5" r="2.2" fill="#1c2119" />
          <circle cx="19" cy="10.5" r="1.1" fill="#ffffff" />
        </svg>
        <span className="site-wordmark">tuti</span>
      </Link>
      <nav className="site-links" aria-label="Site">
        <FeaturesMenu />
        <Link href="/pricing">Pricing</Link>
        {/* Tuti is open source: its repository, from every page. */}
        <a href={REPO_URL}>GitHub</a>
        <a href={SIGN_IN}>Sign in</a>
      </nav>
      <a href={SIGN_UP} className="site-button">
        Start free trial
      </a>
    </header>
  );
}

// A pointer resting on Features opens it, one leaving closes it, each after a moment: passing over it, or crossing the
// gap to the panel, does neither.
const OPEN_DELAY_MS = 120;
const CLOSE_DELAY_MS = 250;
// A click this soon after hovering opened the panel is the same intent: it keeps it open rather than closing it.
const CLICK_AFTER_HOVER_MS = 600;

/**
 * "Features": a panel under the header with every feature page (features.ts), by group, each an icon, its name and a
 * line. Opens on hover (mouse only), a click, or Enter, Space or ↓ (↓ also focuses its first link); Tab goes through
 * its links. Escape closes it (focus back on the button if it was in the menu), as do a click outside, focus leaving it and going to another page.
 */
function FeaturesMenu() {
  // Open on the page it was opened on, so going anywhere else closes it.
  const pathname = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  if (openOn !== null && !open) setOpenOn(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const hoverOpenedAt = useRef(0);
  const focusFirst = useRef(false);
  const later = (run: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(run, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    if (focusFirst.current) {
      focusFirst.current = false;
      panel.current?.querySelector("a")?.focus();
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      window.clearTimeout(timer.current);
      setOpenOn(null);
      // Back to the button only from inside the menu: opened by hover, focus stays wherever it was.
      if (root.current?.contains(document.activeElement)) button.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (root.current?.contains(event.target as Node)) return;
      window.clearTimeout(timer.current);
      setOpenOn(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  // Calls off a pending hover open too, so it can't open the panel after focus has left.
  const close = () => {
    window.clearTimeout(timer.current);
    setOpenOn(null);
  };
  return (
    <div
      ref={root}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        // Back on it while open (from the panel, across the gap): only the pending close is called off.
        if (open) return window.clearTimeout(timer.current);
        later(() => {
          hoverOpenedAt.current = Date.now();
          setOpenOn(pathname);
        }, OPEN_DELAY_MS);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse") return;
        // With the keyboard in the panel it stays: hiding it would drop the focus; Escape, Tab out or a click closes it.
        later(() => {
          if (!panel.current?.contains(document.activeElement)) close();
        }, CLOSE_DELAY_MS);
      }}
      onBlur={(event) => {
        // Focus going nowhere (a click on the panel's background) leaves it open: a click outside closes it (pointerdown).
        if (event.relatedTarget && !root.current?.contains(event.relatedTarget as Node)) close();
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls="features-menu"
        onClick={() => {
          window.clearTimeout(timer.current);
          if (open && Date.now() - hoverOpenedAt.current < CLICK_AFTER_HOVER_MS) return;
          setOpenOn(open ? null : pathname);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          if (open) panel.current?.querySelector("a")?.focus();
          else {
            // Focused once the panel shows (the effect above).
            focusFirst.current = true;
            setOpenOn(pathname);
          }
        }}
        className="site-menu-button"
      >
        Features
        <ChevronDownIcon aria-hidden />
      </button>
      {/* Under the header (which holds it), on the page's middle. */}
      <div id="features-menu" ref={panel} hidden={!open} className="site-menu">
        {GROUPS.map((group) => (
          <div key={group}>
            <p className="site-label">{group}</p>
            <ul>
              {FEATURES.filter((f) => f.group === group).map((f) => (
                <li key={f.slug}>
                  <Link href={`/features/${f.slug}`} onClick={close} className="site-menu-item">
                    <span className="site-tile">
                      <f.icon aria-hidden />
                    </span>
                    <span>
                      <span className="site-menu-name">{f.name}</span>
                      <span className="site-menu-line">{f.line}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
