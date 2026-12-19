import { SIGN_UP } from "../../links";
import { HOME_TRIAL_DAYS } from "../plan-facts";

/** The home page's hero section. Converted from the page's design (page.tsx). */
export function Hero() {
  return (
    <section id="hero" data-flow="center" data-bg="background">
      <div className="wrap hero-top">
        <h1 className="hero-h1" data-reveal>
          <span>You ship every week.</span>
          {" "}
          <span>
            {"Your help center "}
            <span className="accent">doesn&apos;t.</span>
          </span>
        </h1>
        <p className="hero-sub" data-reveal>Tuti rewrites the help articles each merge touches, and asks you first when it isn&apos;t sure.</p>
        <ul className="ticks hero-ticks" data-reveal>
          <li>
            <i className="tick" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <path d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                <path d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1" />
              </svg>
            </i>
            AI answers from today&apos;s articles
          </li>
          {" "}
          <li>
            <i className="tick" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10.268 21a2 2 0 0 0 3.464 0" />
                <path d="M22 8c0-2.3-.8-4.3-2-6" />
                <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />
                <path d="M4 2C2.8 3.7 2 5.7 2 8" />
              </svg>
            </i>
            The people who asked hear when it&apos;s live
          </li>
          {" "}
          <li>
            <i className="tick" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <path d="M11 6a13 13 0 0 0 8.4-2.8A1 1 0 0 1 21 4v12a1 1 0 0 1-1.6.8A13 13 0 0 0 11 14H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" />
                <path d="M6 14a12 12 0 0 0 2.4 7.2 2 2 0 0 0 3.2-2.4A8 8 0 0 1 10 14" />
                <path d="M8 6v8" />
              </svg>
            </i>
            A changelog drafted from your merges
          </li>
        </ul>
        <div className="hero-actions" data-reveal>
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
        <div className="hero-stage hero-visual" data-play>
          <svg className="mark hero-bracket-tl" width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M21 3C13 3.5 5 3 3.5 4C2.8 8 3.2 15 3 21" stroke="#1c2119" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {" "}
          <svg className="mark hero-bracket-br" width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M21 3C13 3.5 5 3 3.5 4C2.8 8 3.2 15 3 21" stroke="#1c2119" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {" "}
          <svg className="mark hero-spark" width="30" height="30" viewBox="0 0 34 34" fill="none" aria-hidden="true">
            <path d="M17 3C17.5 11 20 16.5 31 17C20 17.5 17.5 23 17 31C16.5 23 14 17.5 3 17C14 16.5 16.5 11 17 3Z" stroke="#1c2119" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {" "}
          <div className="hero-visual-cause">
            <div className="win vis vis-gh" role="img" aria-label="A pull request on GitHub: Add invoice downloads to Billing, #485, Merged: priya-raman merged 1 commit into main">
              <div className="vis-gh-head">
                <p className="vis-gh-title">
                  {"Add invoice downloads to Billing "}
                  <span className="vis-gh-num">#485</span>
                </p>
                <p className="vis-gh-meta">
                  <span className="vis-gh-merged">
                    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                      <path d="M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z" />
                    </svg>
                    Merged
                  </span>
                  <span className="vis-gh-line">
                    <b>priya-raman</b>
                    {" merged 1 commit into "}
                    <code className="vis-gh-branch">main</code>
                  </span>
                </p>
              </div>
            </div>
            {" "}
            <span className="mark hero-visual-arrow-in" aria-hidden="true">
              <svg className="mark hero-visual-arrow" width="96" height="44" viewBox="0 0 96 44" fill="none">
                <path d="M92 6C78 4 66 10 62 20C58 31 70 36 74 28C78 19 62 12 46 18C32 23 20 32 8 36" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                <path d="M17 27L7 36.5L20 39" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              </svg>
            </span>
          </div>
          <div className="hero-visual-effect">
            <div className="win vis vis-hc hero-visual-art" role="img" aria-label="The help article Get an invoice on Acme's help center, updated today: To get an invoice, email support. The words email support are struck out, and open Billing comes in">
              <div className="hero-visual-body">
                <p className="vis-label">Billing</p>
                <p className="hero-visual-h">Get an invoice</p>
                <p className="hero-visual-updated">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" />
                    <path d="M12 6v6l4 2" />
                  </svg>
                  Updated today · 1 min read
                </p>
                <div className="vis-bars" aria-hidden="true">
                  <i style={{ width: "92%" }} />
                  <i style={{ width: "64%" }} />
                </div>
                <p className="hero-visual-sentence">
                  {"To get an invoice, "}
                  <del className="vis-del">
                    email support
                    <span className="vis-plain" aria-hidden="true">email support</span>
                  </del>
                  {" "}
                  <ins className="vis-ins">open Billing.</ins>
                </p>
                <div className="vis-bars hero-visual-end" aria-hidden="true">
                  <i className="is-head" style={{ width: "46%" }} />
                  <i style={{ width: "86%" }} />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div id="trust-line" className="wrap trust-line">
        <p className="trust-line-text">
          {"Built by a founder who answered "}
          <span className="accent">3,000+</span>
          {" customer requests in a year."}
        </p>
      </div>
    </section>
  );
}
