/** The home page's how it works section. Converted from the page's design (page.tsx). */
export function HowItWorks() {
  return (
    <section id="how-it-works" className="section how-it-works" data-flow="visual-right" data-bg="background">
      <div className="wrap">
        <div className="head" data-reveal>
          <h2>
            {"Set it up "}
            <span className="accent">once,</span>
            {" then keep shipping."}
          </h2>
        </div>
        <ol className="how-it-works-grid">
          <li className="how-it-works-step">
            <span className="how-it-works-num" aria-hidden="true">1</span>
            {" "}
            <div>
              <h3 className="how-it-works-title">Bring your help center over</h3>
              <p className="how-it-works-body">Import it from the tool you use now, or from its address.</p>
            </div>
            <div className="how-it-works-shot">
              <div className="win vis vis-app how-it-works-visual-import" role="img" aria-label="Import and export in Tuti's settings: import from Featurebase, Intercom, Ferndesk, Canny, Frill, Nolt, UserJot or CSV files; Your help center is picked, with the address help.acme.com">
                <div className="how-it-works-visual-head">
                  <div className="vis-app-label">Connections</div>
                  <div className="vis-app-title">{"Import & export"}</div>
                </div>
                <div className="how-it-works-visual-body">
                  <div className="vis-app-label">
                    {"From "}
                    <svg className="how-it-works-visual-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="10" />
                      <path d="M12 16v-4" />
                      <path d="M12 8h.01" />
                    </svg>
                  </div>
                  <div className="how-it-works-visual-box">
                    <ul className="how-it-works-visual-tools">
                      <li>
                        <span className="how-it-works-visual-tile is-logo">
                          <svg viewBox="0 0 32 32" aria-hidden="true">
                            <rect x="-100" y="-100" width="300" height="300" fill="#5048e5" />
                            <g transform="translate(6.5 6.5) scale(0.8636)" fill="#fff">
                              <path d="M19.1064 5.83416C20.158 6.56113 20.9798 7.5734 21.4753 8.75178C21.9708 9.93015 22.1194 11.2256 21.9034 12.4855C21.6875 13.7455 21.1159 14.9175 20.2564 15.8636C19.3966 16.8096 18.2845 17.4905 17.051 17.8257C16.5252 17.966 15.9676 17.9289 15.4649 17.7204C14.9622 17.5117 14.5422 17.1434 14.27 16.6719C13.9978 16.2007 13.8887 15.6527 13.9593 15.113C14.03 14.5733 14.2765 14.072 14.6609 13.6866L16.5655 11.7805C17.3635 10.9869 17.983 10.0324 18.3831 8.98044C18.783 7.92853 18.954 6.80343 18.8848 5.68018C18.954 5.73046 19.031 5.78073 19.1064 5.83416Z" />
                              <path d="M5.83416 2.89086C6.56162 1.83999 7.57408 1.01873 8.75243 0.523713C9.93076 0.0286976 11.226 -0.11949 12.4857 0.0965962C13.7454 0.312681 14.9172 0.884048 15.8633 1.74347C16.8093 2.6029 17.49 3.71462 17.8257 4.94786C17.9671 5.47402 17.9308 6.0321 17.7226 6.53556C17.5144 7.03903 17.1459 7.45973 16.6743 7.73243C16.2027 8.00514 15.6542 8.11461 15.114 8.04386C14.5738 7.97311 14.0721 7.7261 13.6866 7.34115L11.782 5.43658C10.9869 4.64077 10.0321 4.02268 8.98054 3.62315C7.92898 3.2236 6.80464 3.05167 5.68173 3.11872C5.73045 3.04329 5.7823 2.96629 5.83416 2.89086Z" />
                              <path d="M2.89086 16.1631C1.83999 15.4357 1.01873 14.4232 0.523713 13.2449C0.0286976 12.0665 -0.11949 10.7713 0.0965962 9.51164C0.312681 8.25193 0.884028 7.08015 1.74345 6.13414C2.60287 5.18812 3.71461 4.50723 4.94785 4.17159C5.47456 4.02776 6.03405 4.06225 6.53911 4.2697C7.04416 4.47713 7.46641 4.84585 7.73998 5.31836C8.01353 5.79087 8.12306 6.34062 8.0515 6.8819C7.97992 7.42318 7.73126 7.92556 7.34428 8.31074L5.43972 10.2153C5.17872 10.4773 4.93564 10.7566 4.71213 11.0513C3.57219 12.5614 3.00831 14.4285 3.12186 16.3171C3.04486 16.2668 2.96786 16.2165 2.89086 16.1631Z" />
                              <path d="M16.1648 19.1064C15.4374 20.1578 14.4249 20.9795 13.2463 21.4748C12.0678 21.9701 10.7722 22.1185 9.51222 21.9024C8.2522 21.6862 7.08014 21.1147 6.134 20.2549C5.18786 19.3952 4.50702 18.2831 4.1716 17.0494C4.02861 16.5228 4.06372 15.9635 4.27149 15.4588C4.47927 14.9541 4.84802 14.5323 5.32039 14.2589C5.79276 13.9855 6.34227 13.876 6.88338 13.9472C7.42449 14.0185 7.92685 14.2666 8.31233 14.653L10.2169 16.5575C10.4778 16.8198 10.7572 17.063 11.0529 17.2851C12.562 18.4258 14.429 18.9898 16.3172 18.8754C16.2685 18.9524 16.2167 19.0309 16.1648 19.1064Z" />
                            </g>
                          </svg>
                        </span>
                        Featurebase
                      </li>
                      <li>
                        <span className="how-it-works-visual-tile is-logo">
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="-100" y="-100" width="300" height="300" fill="#000" />
                            <g fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round">
                              <path d="M7 8.5v5M9.5 7v8M12 6.5v9M14.5 7v8M17 8.5v5" />
                              <path d="M6.5 17.2q5.5 3.6 11 0" />
                            </g>
                          </svg>
                        </span>
                        Intercom
                      </li>
                      <li>
                        <span className="how-it-works-visual-tile is-logo">
                          <svg viewBox="6 6 88 88" aria-hidden="true">
                            <rect x="-100" y="-100" width="300" height="300" fill="#F2CFA8" />
                            <path d="M106-6v58.5c-8.5 1.1-13.8.1-15.2-5-1.2-5-1.5-10.5-3.8-15.5-2-4.2-5-6.8-8.5-7.5-2-1-4.2-1.3-6.5-1-8 1.5-13.5 5-16.5 10.5-2.5 4.5-7.5 6.5-12 6.5-3 0-5.1 1.2-7 3.5-3 2.5-8 7.5-11 11.5-2 2.7-5.9 3.9-8 1-2.5-4.5-9.5-9.5-23.5-11.5V-6Z" fill="#A6D924" />
                            <path d="M37 63.2q13-9.3 26 0" fill="none" stroke="#B07A55" strokeWidth="6.7" strokeLinecap="round" />
                            <g fill="#fff" stroke="#B07A55" strokeWidth="7.4" strokeLinejoin="round" paintOrder="stroke">
                              <path d="M10 66c0-14.5 2.3-16.7 16.8-16.7a16.7 16.7 0 1 1-16.8 16.7Z" />
                              <path d="M90 66c0-14.5-2.3-16.7-16.8-16.7a16.7 16.7 0 1 0 16.8 16.7Z" />
                            </g>
                            <rect x="29.9" y="56.5" width="9.8" height="15.8" rx="4.9" fill="#2A1A14" />
                            <rect x="60.4" y="56.5" width="9.8" height="15.8" rx="4.9" fill="#2A1A14" />
                          </svg>
                        </span>
                        Ferndesk
                      </li>
                      <li>
                        <span className="how-it-works-visual-tile is-logo">
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="-100" y="-100" width="300" height="300" fill="#525DF9" />
                            <path d="M16.67 10.6A4.8 6 0 1 0 16.67 13.4M10.8 10.8a1.6 1.6 0 0 1 3.2 0" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
                          </svg>
                        </span>
                        Canny
                      </li>
                      <li>
                        <span className="how-it-works-visual-tile is-logo">
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="-100" y="-100" width="300" height="300" fill="#EE5C80" />
                            <path d="M4.5 9.2l6.3-4.4q1-.3.4.8l-2.8 7.2q-.2.8.6.3l7.5-2.5q1-.2.5.8l-2.7 6.2q-.1.8.7.7h3.6" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </span>
                        Frill
                      </li>
                      <li className="is-picked">
                        <span className="how-it-works-visual-tile">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="10" />
                            <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
                            <path d="M2 12h20" />
                          </svg>
                        </span>
                        Your help center
                      </li>
                      <li>
                        <span className="how-it-works-visual-tile is-logo">
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="-100" y="-100" width="300" height="300" fill="#FD7672" />
                            <rect x="6" y="6" width="12" height="6" fill="#fff" />
                            <rect x="12" y="12" width="6" height="6" fill="#fff" fillOpacity="0.6" />
                          </svg>
                        </span>
                        Nolt
                      </li>
                      <li>
                        <span className="how-it-works-visual-tile is-logo">
                          <svg viewBox="0 0 128 128" aria-hidden="true">
                            <rect x="-100" y="-100" width="300" height="300" fill="#fff" />
                            <g transform="translate(64 64) scale(0.64) translate(-64 -64)">
                              <path d="M5.89913 90.8654C8.0522 95.5121 10.6368 100.378 9.13098 105.618C8.06985 109.311 5.75106 112.334 5.42471 116.308C4.86915 123.072 10.8259 128.553 17.5205 127.438C23.7626 126.398 29.7626 120.467 36.339 122.014C36.9967 122.168 39.1761 122.939 44.4944 124.841C50.4386 126.967 56.7724 128 64 128C99.3462 128 128 99.3462 128 64C128 28.6538 99.3462 0 64 0C28.6538 0 0 28.6538 0 64C0 73.5861 2.11243 82.6911 5.89913 90.8654Z" fill="#1F1F1F" />
                              <path d="M86 82.6663C80.9833 89.3457 72.9962 93.6663 64 93.6663C55.0038 93.6663 47.0167 89.3457 42 82.6663" fill="none" stroke="#fff" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round" />
                            </g>
                          </svg>
                        </span>
                        UserJot
                      </li>
                      <li>
                        <span className="how-it-works-visual-tile">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
                            <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                            <path d="M8 13h2" />
                            <path d="M14 13h2" />
                            <path d="M8 17h2" />
                            <path d="M14 17h2" />
                          </svg>
                        </span>
                        CSV files
                      </li>
                    </ul>
                    <div className="how-it-works-visual-address">
                      <span>
                        {"Address "}
                        <svg className="how-it-works-visual-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="10" />
                          <path d="M12 16v-4" />
                          <path d="M12 8h.01" />
                        </svg>
                      </span>
                      <span className="how-it-works-visual-field">help.acme.com</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </li>
          {" "}
          <li className="how-it-works-step">
            <span className="how-it-works-num" aria-hidden="true">2</span>
            {" "}
            <div>
              <h3 className="how-it-works-title">Connect GitHub</h3>
              <p className="how-it-works-body">Pick the repository you ship from.</p>
            </div>
            <div className="how-it-works-shot">
              <div className="win vis vis-app how-it-works-visual-github" role="img" aria-label="GitHub in Tuti's settings: connected to acme, with one repository, acme/acme-app">
                <div className="how-it-works-visual-head is-row">
                  <div>
                    <div className="how-it-works-visual-back">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m15 18-6-6 6-6" />
                      </svg>
                      Integrations
                    </div>
                    <div className="vis-app-title">
                      <svg className="how-it-works-visual-mark" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.83 1.19 3.09 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
                      </svg>
                      GitHub
                    </div>
                  </div>
                  {" "}
                  <span className="vis-app-pill is-green">Connected · acme</span>
                </div>
                <div className="how-it-works-visual-body">
                  <div className="how-it-works-visual-reporow">
                    <span className="vis-app-label">Repositories 1</span>
                    <span className="how-it-works-visual-btn">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M5 12h14" />
                        <path d="M12 5v14" />
                      </svg>
                      Add repository
                    </span>
                  </div>
                  <div className="how-it-works-visual-repo">
                    <code>acme/acme-app</code>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="1" />
                      <circle cx="19" cy="12" r="1" />
                      <circle cx="5" cy="12" r="1" />
                    </svg>
                  </div>
                </div>
              </div>
            </div>
          </li>
          {" "}
          <li className="how-it-works-main">
            <div className="how-it-works-main-head">
              <span className="how-it-works-num" aria-hidden="true">3</span>
              {" "}
              <div>
                <h3 className="how-it-works-title is-main">Ship as usual</h3>
                <p className="how-it-works-body is-main">
                  {"Each merge updates the articles, the feature requests and the changelog. Tuti "}
                  <span className="how-it-works-word">auto-publishes</span>
                  {" when it's sure and drafts the rest for your approval."}
                </p>
              </div>
            </div>
            <div className="how-it-works-stage">
              <svg className="mark how-it-works-bracket" width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M21 3C13 3.5 5 3 3.5 4C2.8 8 3.2 15 3 21" stroke="#1c2119" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {" "}
              <svg className="mark how-it-works-spark" width="30" height="30" viewBox="0 0 34 34" fill="none" aria-hidden="true">
                <path d="M17 3C17.5 11 20 16.5 31 17C20 17.5 17.5 23 17 31C16.5 23 14 17.5 3 17C14 16.5 16.5 11 17 3Z" stroke="#1c2119" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {" "}
              <div className="win vis vis-app how-it-works-visual-updates" role="img" aria-label="Code changes in Tuti, Activity: 10 auto-published, 3 waiting for approval. Add invoice downloads to Billing, #485, updated the article Get an invoice: auto-published. Rename Workspace settings to Team settings, #486, Invite your team: waiting for approval. Add dark mode, #483, Change your theme: auto-published. Speed up search, #484: nothing to update">
                <div className="how-it-works-visual-top">
                  <b>Code changes</b>
                  <span className="how-it-works-visual-tabs">
                    <span>
                      To review
                      <small>3</small>
                    </span>
                    <span>Reviewed</span>
                    <span className="is-on">Activity</span>
                  </span>
                </div>
                <div className="how-it-works-visual-count">
                  <div className="how-it-works-visual-stat is-auto">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="10" />
                      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
                      <path d="M2 12h20" />
                    </svg>
                    <span>
                      <b>10</b>
                      {" auto-published"}
                    </span>
                  </div>
                  <div className="how-it-works-visual-stat">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="10" />
                      <path d="M12 6v6l4 2" />
                    </svg>
                    <span>
                      <b>3</b>
                      {" waiting for approval"}
                    </span>
                  </div>
                </div>
                <ul className="how-it-works-visual-rows">
                  <li className="how-it-works-visual-row is-open">
                    <span className="how-it-works-visual-pr">
                      <b>
                        {"Add invoice downloads to Billing "}
                        <span>#485</span>
                      </b>
                      <span>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M12 5v16" />
                          <path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z" />
                        </svg>
                        Get an invoice
                      </span>
                    </span>
                    <span className="vis-app-pill is-green">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" />
                        <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
                        <path d="M2 12h20" />
                      </svg>
                      Auto-published
                    </span>
                  </li>
                  {" "}
                  <li className="how-it-works-visual-row">
                    <span className="how-it-works-visual-pr">
                      <b>
                        {"Rename Workspace settings to Team settings\u00a0"}
                        <span>#486</span>
                      </b>
                      <span>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M12 5v16" />
                          <path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z" />
                        </svg>
                        Invite your team
                      </span>
                    </span>
                    <span className="vis-app-pill is-wait">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" />
                        <path d="M12 6v6l4 2" />
                      </svg>
                      Waiting for approval
                    </span>
                  </li>
                  {" "}
                  <li className="how-it-works-visual-row">
                    <span className="how-it-works-visual-pr">
                      <b>
                        {"Add dark mode "}
                        <span>#483</span>
                      </b>
                      <span>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M12 5v16" />
                          <path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z" />
                        </svg>
                        Change your theme
                      </span>
                    </span>
                    <span className="vis-app-pill is-green">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" />
                        <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
                        <path d="M2 12h20" />
                      </svg>
                      Auto-published
                    </span>
                  </li>
                  {" "}
                  <li className="how-it-works-visual-row">
                    <span className="how-it-works-visual-pr">
                      <b>
                        {"Speed up search "}
                        <span>#484</span>
                      </b>
                    </span>
                    <span className="vis-app-pill is-none">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" />
                        <path d="M8 12h8" />
                      </svg>
                      Nothing to update
                    </span>
                  </li>
                </ul>
              </div>
            </div>
          </li>
        </ol>
      </div>
    </section>
  );
}
