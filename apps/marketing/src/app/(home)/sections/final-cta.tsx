import { SIGN_UP } from "../../links";
import { HOME_TRIAL_DAYS } from "../plan-facts";

/** The home page's final cta section. Converted from the page's design (page.tsx). */
export function FinalCta() {
  return (
    <section id="final-cta" className="final-cta" data-flow="center" data-bg="dark" aria-labelledby="final-cta-title">
      <div className="wrap">
        <h2 id="final-cta-title" data-reveal>
          {"Shipping a better product shouldn't make your "}
          <span className="accent">support worse.</span>
        </h2>
        <div className="final-cta-act">
          <a href={SIGN_UP} className="btn-main">
            Start free trial
            <span className="btn-arrow" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <line x1="5" y1="12" x2="19" y2="12" />
                <polyline points="12 5 19 12 12 19" />
              </svg>
            </span>
          </a>
          {" "}
          <span className="meta">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <polyline points="8.5 12.5 11 15 15.5 9.5" />
            </svg>
            {`${HOME_TRIAL_DAYS} days free, no card`}
          </span>
        </div>
      </div>
    </section>
  );
}
