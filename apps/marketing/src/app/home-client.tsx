"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

/** The home page's moving parts (home.tsx): the hero's product window, the scroll reveals and the questions. */

const MODES = [
  ["Tuti cloud", "lumen / help-center"],
  ["Self-host", "localhost:3000 / help-center"],
] as const;

/**
 * The hero's switch and product window: Tuti cloud or self-hosted (the window's address follows), and a tab per part of
 * Tuti, one panel showing at a time. Both come in once the page has loaded (`is-in`; home.css, Motion).
 */
export function HeroWindow({ toolbar, panels }: { toolbar: ReactNode; panels: { label: string; panel: ReactNode }[] }) {
  const [mode, setMode] = useState(0);
  const [open, setOpen] = useState(0);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    // After the first paint, so the entrance has a hidden frame to start from.
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const isIn = shown ? " is-in" : "";
  return (
    <>
      <div className={`mode-switch-wrap anim-hero-switch${isIn}`}>
        <div className="mode-switch" role="group" aria-label="Hosting" data-active={mode === 1 ? "self-host" : "cloud"}>
          <span className="mode-switch-knob" aria-hidden />
          {MODES.map(([label], i) => (
            <button key={label} type="button" className={`mode-switch-btn${i === mode ? " is-active" : ""}`} aria-pressed={i === mode} onClick={() => setMode(i)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className={`product-window-wrap anim-hero-window${isIn}`}>
        <div className="product-window">
          <div className="pw-toolbar" aria-hidden>
            <div className="pw-toolbar-left">
              {toolbar}
              <span>{MODES[mode][1]}</span>
            </div>
            <div className="pw-toolbar-right">
              <span className="pw-search">
                <svg className="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="11" cy="11" r="7" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <span>Search articles...</span>
                <kbd>⌘K</kbd>
              </span>
              <span className="pw-verified">
                <svg className="icon-sm" viewBox="0 0 24 24" fill="none">
                  <path d="M12 2 4 5v6c0 5.2 3.4 9.9 8 11 4.6-1.1 8-5.8 8-11V5l-8-3z" fill="#2f9e44" />
                  <polyline points="8.5 12.2 11 14.7 15.8 9.8" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>Verified</span>
              </span>
              <span className="pw-new-btn">+ New article</span>
            </div>
          </div>
          <div className="pw-tabs" role="group" aria-label="Parts of Tuti">
            {panels.map(({ label }, i) => (
              <button key={label} type="button" className={`pw-tab${i === open ? " is-active" : ""}`} aria-pressed={i === open} onClick={() => setOpen(i)}>
                {label}
              </button>
            ))}
          </div>
          {/* Pictures of the product: a screen reader gets the tabs' names, not their made-up rows. */}
          <div className="pw-body" aria-hidden>
            {panels.map(({ label, panel }, i) => (
              <div key={label} className={`pw-panel${i === open ? " is-active" : ""}`}>
                {panel}
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

/** A block that gets `is-in` the first time `threshold` of it is on screen: home.css brings its pieces in from there. */
export function Reveal({ className, threshold, children }: { className?: string; threshold: number; children: ReactNode }) {
  const block = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setSeen(true);
        observer.disconnect();
      },
      { threshold },
    );
    observer.observe(block.current!);
    return () => observer.disconnect();
  }, [threshold]);
  return (
    <div ref={block} className={[className, seen && "is-in"].filter(Boolean).join(" ")}>
      {children}
    </div>
  );
}

/** The questions, each opening its answer; the first starts open. */
export function Questions({ questions }: { questions: [question: string, answer: string][] }) {
  const [open, setOpen] = useState<readonly number[]>([0]);
  return (
    <div className="faq-list">
      {questions.map(([question, answer], i) => {
        const isOpen = open.includes(i);
        return (
          <div key={question} className={`faq-item${isOpen ? " is-open" : ""}`}>
            <h3>
              <button
                type="button"
                className="faq-trigger"
                aria-expanded={isOpen}
                aria-controls={`faq-${i}`}
                onClick={() => setOpen(isOpen ? open.filter((other) => other !== i) : [...open, i])}
              >
                <span>{question}</span>
                <svg className="icon faq-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
            </h3>
            <div id={`faq-${i}`} className="faq-panel">
              <div className="faq-panel-inner">
                <p className="faq-answer">{answer}</p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
