import { ArrowRightIcon, CheckIcon } from "lucide-react";
import type { ReactNode } from "react";

import { TutiMark } from "@tuti/ui/tuti-logo";

import { DOCS, SIGN_UP } from "./links";
import "./landing.css";

/**
 * The pieces the feature pages (features/[slug]) share, in their look (landing.css): the buttons, a section's label and
 * the closing call to action. The home page has its own (home.tsx), in the site's new look.
 */

// Links into the app are plain links (another app on this domain), not client navigation.
function Start() {
  return (
    <a href={SIGN_UP} className="btn btn-p">
      Start free trial
      <ArrowRightIcon aria-hidden size={16} />
    </a>
  );
}

/** Start free trial, then `secondary` (by default Tuti's own help center, on Tuti). */
export function Ctas({ secondary }: { secondary?: ReactNode }) {
  return (
    <div className="ctas">
      <Start />
      {secondary ?? (
        <a className="btn btn-s" href={DOCS}>
          See a live help center
        </a>
      )}
    </div>
  );
}

export function Eyebrow({ icon: ic, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="eyebrow">
      {ic}
      {children}
    </div>
  );
}

/** The closing call to action: the home page's, or a page's own words and second button. */
export function Final({
  title = "Stop writing docs after every release.",
  sub = "Tuti updates them as you ship, and you get your week back.",
  secondary,
}: {
  title?: string;
  sub?: string;
  secondary?: ReactNode;
}) {
  return (
    <section className="final">
      <div className="wrap">
        <TutiMark className="mark" />
        <h2>{title}</h2>
        <p className="sub">{sub}</p>
        <Ctas secondary={secondary} />
        <ul className="ticks">
          {["7-day free trial, no card", "Import from Intercom, Ferndesk and more", "Redirects for old links", "Open source"].map((item) => (
            <li key={item}>
              <CheckIcon aria-hidden size={16} />
              {item}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
