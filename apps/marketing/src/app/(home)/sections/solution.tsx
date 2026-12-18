/** The home page's solution section. Converted from the page's design (page.tsx). */
export function Solution() {
  return (
    <section id="solution" className="section solution" data-flow="visual-left" data-bg="dark">
      <div className="wrap solution-grid">
        <div className="solution-text" data-reveal>
          <h2>
            <span className="solution-line">Ship as fast as you like.</span>
            {" Your customers still get the "}
            <span className="accent">right answer.</span>
          </h2>
          <p className="solution-sub">
            {"Tuti is customer support software for small SaaS teams. It keeps your help center "}
            <span className="solution-nw">in sync</span>
            {" with the product you ship."}
          </p>
          {" "}
          <svg className="mark solution-curl" width="96" height="44" viewBox="0 0 96 44" fill="none" aria-hidden="true">
            <path d="M92 6C78 4 66 10 62 20C58 31 70 36 74 28C78 19 62 12 46 18C32 23 20 32 8 36" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M17 27L7 36.5L20 39" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div className="solution-shot">
          <div className="win vis vis-hc solution-win solution-visual" role="img" aria-label="Acme's help center: How can we help?, a search box with Ask AI, the articles Get an invoice, Invite your team and Change your plan, and the collections Getting started, Billing, Account and team, and Integrations">
            <div className="solution-visual-in">
              <div className="vis-hc-top">
                <span className="vis-hc-logo" aria-hidden="true">A</span>
                <b>Acme</b>
                <span className="vis-hc-tab">Help center</span>
              </div>
              <div className="solution-visual-page">
                <div className="solution-visual-h">How can we help?</div>
                <div className="solution-visual-sub">Guides and answers to common questions.</div>
                <div className="solution-visual-search">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <span className="solution-visual-ph">Search or ask AI</span>
                  <span className="solution-visual-key">Ctrl K</span>
                  <span className="solution-visual-ask">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
                      <path d="M20 3v4" />
                      <path d="M22 5h-4" />
                      <path d="M4 17v2" />
                      <path d="M5 18H3" />
                    </svg>
                    Ask AI
                  </span>
                </div>
                <div className="solution-visual-chips">
                  <span>Get an invoice</span>
                  <span>Invite your team</span>
                  <span>Change your plan</span>
                </div>
                <div className="solution-visual-cols">
                  <div className="solution-visual-col">
                    <span className="solution-visual-ic">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09" />
                        <path d="M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
                        <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" />
                        <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
                      </svg>
                    </span>
                    <span>
                      <b>Getting started</b>
                      <span className="solution-visual-desc">Set up Acme in a few minutes.</span>
                      <span className="solution-visual-n">2 articles</span>
                    </span>
                  </div>
                  <div className="solution-visual-col">
                    <span className="solution-visual-ic">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect width="20" height="14" x="2" y="5" rx="2" />
                        <line x1="2" x2="22" y1="10" y2="10" />
                      </svg>
                    </span>
                    <span>
                      <b>Billing</b>
                      <span className="solution-visual-desc">Your plan, payments and invoices.</span>
                      <span className="solution-visual-n">3 articles</span>
                    </span>
                  </div>
                  <div className="solution-visual-col">
                    <span className="solution-visual-ic">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                        <circle cx="9" cy="7" r="4" />
                        <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                      </svg>
                    </span>
                    <span>
                      <b>Account and team</b>
                      <span className="solution-visual-desc">Your profile, your team and your sign-in.</span>
                      <span className="solution-visual-n">2 articles</span>
                    </span>
                  </div>
                  <div className="solution-visual-col">
                    <span className="solution-visual-ic">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 22v-5" />
                        <path d="M9 8V2" />
                        <path d="M15 8V2" />
                        <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
                      </svg>
                    </span>
                    <span>
                      <b>Integrations</b>
                      <span className="solution-visual-desc">Connect Acme to the tools you use.</span>
                      <span className="solution-visual-n">2 articles</span>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
