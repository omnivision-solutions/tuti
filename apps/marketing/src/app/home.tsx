import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

import { GithubMark } from "@tuti/ui/github-mark";
import { TutiMark } from "@tuti/ui/tuti-logo";

import { HeroWindow, Questions, Reveal } from "./home-client";
import { CONTACT_EMAIL } from "./legal";
import { DOCS, REPO_URL, SIGN_UP } from "./links";
import "./home.css";

/**
 * The home page (page.tsx), in the site's look (site.css; its sections in home.css): the promise over a window onto each
 * part of Tuti, the problem, Autopilot's steps, a grid of the rest, switching, hosting, pricing, questions and the
 * closing call. The pictures are small made-up screens of a product called Lumen, hidden from screen readers.
 */

/** A piece's place among its siblings, for home.css to bring them in one after another. */
const nth = (i: number) => ({ "--i": i }) as CSSProperties;

function Svg({
  className = "icon-sm",
  stroke = "currentColor",
  width = 1.75,
  style,
  children,
}: {
  className?: string;
  stroke?: string;
  width?: number;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <svg className={className} style={style} viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

const Arrow = () => (
  <Svg>
    <line x1="5" y1="12" x2="19" y2="12" />
    <polyline points="12 5 19 12 12 19" />
  </Svg>
);

const Tick = ({ className = "icon-sm" }: { className?: string }) => (
  <Svg className={className} stroke="#2f9e44" width={2}>
    <polyline points="20 6 9 17 4 12" />
  </Svg>
);

/** The "verified" shield: green, or the text's colour (the Autopilot card's, which turns green). */
const Shield = ({ className = "icon-sm", fill = "#2f9e44" }: { className?: string; fill?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden>
    <path d="M12 2 4 5v6c0 5.2 3.4 9.9 8 11 4.6-1.1 8-5.8 8-11V5l-8-3z" fill={fill} />
    <polyline points="8.5 12.2 11 14.7 15.8 9.8" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

// Links into the app are plain links (another app on this domain), not client navigation.
const Start = () => (
  <a href={SIGN_UP} className="btn btn-primary">
    Start free trial
  </a>
);

/** Start free trial, then Tuti's own help center, on Tuti. */
const Ctas = ({ className }: { className: string }) => (
  <div className={className}>
    <Start />
    <a href={DOCS} className="btn btn-secondary btn-arrow">
      <span>See a live help center</span>
      <Arrow />
    </a>
  </div>
);

function Head({ title, centered, children }: { title: string; centered?: boolean; children?: ReactNode }) {
  return (
    <div className={centered ? "section-head is-centered" : "section-head"}>
      <h2 className="section-title">{title}</h2>
      {children && <p className="section-sub">{children}</p>}
    </div>
  );
}

/** `aiInEveryPlan`: whether every plan runs AI answers and Autopilot (the app's /api/plans); null without the app, then no pricing. */
export function Home({ aiInEveryPlan }: { aiInEveryPlan: boolean | null }) {
  return (
    <div data-full className="site home">
      <Hero />
      <Problem />
      <Autopilot />
      <Features />
      <Switching />
      <Hosting />
      {aiInEveryPlan !== null && <Pricing ai={aiInEveryPlan} />}
      <Faq />
      <Closing />
    </div>
  );
}

/** A row of a hero panel's list: a title over a line, and what's at its end. */
function Row({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="pw-list-row">
      <div>
        <div className="pw-article-title">{title}</div>
        <div className="pw-list-sub">{sub}</div>
      </div>
      {children}
    </div>
  );
}

const wide = { gridColumn: "1 / -1" };

function Hero() {
  const panels: { label: string; panel: ReactNode }[] = [
    {
      label: "Autopilot",
      panel: (
        <>
          <div className="anim-pw-col-1">
            <div className="pw-col-heading">Tuti watched the diff and updated every article it touches.</div>
            <div className="pw-article-card">
              <div className="pw-article-meta">
                <span className="pw-article-title">Calendar sync article</span>
                <span className="pw-article-badges">
                  <span className="status-ok">Verified</span>
                  <span>Just now</span>
                </span>
              </div>
              <p className="pw-article-copy">
                Two-way Google Calendar sync is now available on all plans. Events created in your calendar appear in Lumen automatically, and changes in Lumen
                update Google Calendar. Set it up from Settings → Integrations → Google Calendar.
              </p>
              <div className="pw-article-footer">
                <Shield />
                <span>Verified against main</span>
              </div>
            </div>
          </div>
          <div className="anim-pw-col-2">
            <div className="pw-diff-card">
              <span className="chip-merged">Merged</span>
              <div className="diff-block">
                <div className="diff-line diff-del">- Available on Pro and Enterprise plans.</div>
                <div className="diff-line diff-del">- Setup: Settings → Billing → Add-ons</div>
                <div className="diff-line diff-del">- Requires a separate add-on purchase.</div>
                <div className="diff-line diff-add">+ Available on all plans.</div>
                <div className="diff-line diff-add">+ Setup: Settings → Integrations → Google Calendar</div>
              </div>
            </div>
          </div>
        </>
      ),
    },
    {
      label: "Help center",
      panel: (
        <div className="pw-simple-grid" style={wide}>
          <div className="pw-sidebar-list">
            {["Getting started", "Google Calendar sync", "Plans and billing", "Exporting data", "Reminders"].map((article, i) => (
              <div key={article} className={i === 1 ? "pw-sidebar-item is-active" : "pw-sidebar-item"}>
                {article}
              </div>
            ))}
          </div>
          <div className="pw-article-card">
            <div className="pw-article-meta">
              <span className="pw-article-title">Two-way Google Calendar sync</span>
              <span className="pw-article-badges">
                <span className="status-ok">Verified</span>
                <span>Updated 2m ago</span>
              </span>
            </div>
            <p className="pw-article-copy">
              Connect your Google account in Settings → Integrations → Google Calendar. Both new events and edits sync automatically across all plans.
            </p>
          </div>
        </div>
      ),
    },
    {
      label: "Inbox",
      panel: (
        <div className="pw-list-card" style={wide}>
          <Row title="Does calendar sync require Pro?" sub="AI answered with citation: Google Calendar sync">
            <span className="chip-merged">Resolved by AI</span>
          </Row>
          <Row title="Where did Export move?" sub="AI answered with citation: Exporting data">
            <span className="pw-list-sub">Just now</span>
          </Row>
        </div>
      ),
    },
    {
      label: "Feedback",
      panel: (
        <div className="pw-list-card" style={wide}>
          <Row title="Two-way Google Calendar sync" sub="42 voters notified automatically">
            <span className="chip-merged">Shipped</span>
          </Row>
          <Row title="Slack digest for weekly updates" sub="28 votes · Next up">
            <span className="pw-list-sub">Planned</span>
          </Row>
        </div>
      ),
    },
    {
      label: "Changelog",
      panel: (
        <div className="pw-list-card" style={wide}>
          <Row title="Two-way Google Calendar sync is live on all plans" sub="Drafted from PR #230 · Ready to publish">
            <span className="pw-new-btn">Publish</span>
          </Row>
          <Row title="Export moved to Settings" sub="Published 3 days ago">
            <span className="pw-list-sub">Published</span>
          </Row>
        </div>
      ),
    },
  ];
  return (
    <section className="hero-section">
      <div className="container hero-content">
        <div className="hero-intro anim-hero-intro">
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="pill-badge">
            <GithubMark className="icon-sm" />
            <span>Open source</span>
          </a>
          <h1 className="hero-headline">Ship code. Your help center keeps up.</h1>
          <p className="hero-sub">Help center, AI answers and feedback board, updated every time you ship.</p>
          <Ctas className="hero-actions" />
        </div>
        <HeroWindow
          panels={panels}
          toolbar={
            <span className="pw-toolbar-icons">
              <Svg>
                <path d="M3 10.5 12 3l9 7.5" />
                <path d="M5 9.5V20h14V9.5" />
              </Svg>
              <Svg>
                <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
              </Svg>
              <Svg>
                <line x1="18" y1="20" x2="18" y2="10" />
                <line x1="12" y1="20" x2="12" y2="4" />
                <line x1="6" y1="20" x2="6" y2="14" />
              </Svg>
            </span>
          }
        />
      </div>
    </section>
  );
}

/** The problem Autopilot solves: the product moved on, the help center didn't. */
function Problem() {
  const changes = [
    {
      change: "Renamed “Pro” to “Team”",
      stale: "3 articles still say Pro",
      stroke: "#dba617",
      icon: (
        <>
          <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </>
      ),
    },
    { change: "Moved Export to Settings", stale: "Article shows the old menu", stroke: "#777777", icon: <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /> },
    {
      change: "Shipped Google Calendar sync",
      stale: "No article yet",
      stroke: "#35a045",
      icon: (
        <>
          <circle cx="12" cy="12" r="9" />
          <polyline points="8.5 12.5 11 15 16 9.5" />
        </>
      ),
    },
    {
      change: "Changed the reminder default",
      stale: "Still says 1 day",
      stroke: "#aaaaaa",
      icon: (
        <>
          <circle cx="12" cy="12" r="9" />
          <polyline points="12 7 12 12 15 14" />
        </>
      ),
    },
  ];
  return (
    <section className="problem-section">
      <div className="container">
        <Head title="Sound familiar?">
          <strong>This week, you renamed a plan.</strong>
          Your help center still says the old name.
        </Head>
        <Reveal className="problem-rows" threshold={0.15}>
          {changes.map(({ change, stale, stroke, icon }, i) => (
            <div key={change} className="problem-row anim-problem-row" style={nth(i)}>
              <div className="problem-left">
                <Svg className="problem-icon" stroke={stroke}>
                  {icon}
                </Svg>
                <span className="problem-change">{change}</span>
              </div>
              <span className="problem-stale">{stale}</span>
            </div>
          ))}
        </Reveal>
      </div>
    </section>
  );
}

function Autopilot() {
  const steps = [
    ["You merge", "A pull request lands on main."],
    ["Help center rewritten", "The article now says what shipped."],
    ["Feature request completed", "Every voter gets the news."],
    ["Changelog drafted", "Ready to publish, in your words."],
  ];
  const results = [
    {
      label: "Article updated",
      icon: (
        <Svg className="icon" stroke="#2f9e44">
          <circle cx="12" cy="12" r="9" />
          <polyline points="8.5 12.5 11 15 16 9.5" />
        </Svg>
      ),
    },
    { label: "Request completed", icon: <span className="result-dot" /> },
    {
      label: "Changelog entry",
      icon: (
        <Svg className="icon" stroke="#171717">
          <line x1="22" y1="2" x2="11" y2="13" />
          <polygon points="22 2 15 22 11 13 2 9 22 2" />
        </Svg>
      ),
    },
  ];
  return (
    <section className="autopilot-section" id="autopilot">
      <div className="container">
        <Head title="You ship code. Tuti does the rest.">One merge updates everything customers see.</Head>
        <div className="autopilot-grid">
          <ol className="autopilot-steps">
            {steps.map(([title, line], i) => (
              <li key={title} className="step-item">
                <span className="step-num" aria-hidden>
                  {i + 1}
                </span>
                <div>
                  <h3 className="step-title">{title}</h3>
                  <p className="step-desc">{line}</p>
                </div>
              </li>
            ))}
          </ol>
          {/* A picture of the steps: the merged pull request, its lines rewritten, and what came of it. */}
          <Reveal threshold={0.2}>
            <div aria-hidden>
              <div className="pr-card anim-pr-card">
                <div className="pr-meta">
                  <span className="pr-meta-left">
                    <GithubMark className="icon-sm" />
                    <span>lumen/app · Pull request #230</span>
                  </span>
                  <span className="chip-merged">Merged</span>
                </div>
                <div className="pr-title-row">
                  <div className="pr-title">Two-way Google Calendar sync</div>
                </div>
                <div className="pr-reactions">
                  <span className="pr-react-pill">+1 12</span>
                  <span className="pr-react-pill">🎉 4</span>
                  <span className="pr-react-pill">👀 31</span>
                </div>
                <div className="pr-diff">
                  {["- Available on Pro and Enterprise plans.", "- Setup: Settings → Billing → Add-ons", "- Requires a separate add-on purchase."].map((line, i) => (
                    <div key={line} className="sig-del" style={nth(i)}>
                      {line}
                    </div>
                  ))}
                  {["+ Available on all plans.", "+ Setup: Settings → Integrations → Google Calendar"].map((line, i) => (
                    <div key={line} className="sig-add" style={nth(i)}>
                      {line}
                    </div>
                  ))}
                </div>
                <div className="pr-verified-bar">
                  <span className="pr-verified-status">
                    <Shield className="icon-sm sig-shield" fill="currentColor" />
                    <span>Verified against main</span>
                  </span>
                  <span>3 outputs updated</span>
                </div>
              </div>
              <div className="result-cards">
                {results.map(({ label, icon }, i) => (
                  <div key={label} className="result-card anim-result-card" style={nth(i)}>
                    <span className="result-icon-wrap">{icon}</span>
                    <span className="result-label">{label}</span>
                  </div>
                ))}
              </div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}

const muted = (color: string, marginTop?: number) => ({ color, marginTop });

function Features() {
  // Each a small screen, its name (a link to its page, where it has one) and its line.
  const features: { name: string; line: string; page: string | null; dark?: boolean; screen: ReactNode }[] = [
    {
      name: "Help center",
      line: "Answers customers trust. Search and AI answers in one box, every answer cited.",
      page: "help-center",
      screen: (
        <div className="m-hc">
          <div className="m-hc-top">
            <span className="m-hc-search">Search docs or ask AI...</span>
            <span className="m-hc-tag">AI answers</span>
          </div>
          <div className="m-hc-body">
            <div className="m-hc-nav">
              {["Quickstart", "Calendar sync", "Plans", "Exports", "Webhooks", "API"].map((item, i) => (
                <span key={item} className={i === 1 ? "active" : undefined}>
                  {item}
                </span>
              ))}
            </div>
            <div>
              <div className="m-hc-art-title">
                <span>Two-way Google Calendar sync</span>
                <span className="m-chip-green">Verified</span>
              </div>
              <div className="m-hc-info">Available on all plans. Connect in Settings → Integrations.</div>
              <div className="m-hc-code">
                <span style={muted("#7c3aed")}>POST</span> <span style={muted("#059669")}>/v1/calendar/sync</span>
              </div>
            </div>
          </div>
        </div>
      ),
    },
    {
      name: "Widget",
      line: "All of it, in your app. One script tag.",
      page: "widget",
      screen: (
        <div className="m-widget-frame">
          <div className="m-widget-bar">
            <span className="m-dot" />
            <span className="m-dot" />
            <span className="m-dot" />
          </div>
          <div className="m-widget-app">
            <div className="m-widget-rail">
              <span className="m-rail-bar" />
              <span className="m-rail-bar" />
              <span className="m-rail-bar" />
            </div>
            <div className="m-widget-pop">
              <div className="m-hc-art-title" style={{ marginBottom: 6 }}>
                <span>Help &amp; Feedback</span>
                <span className="m-chip-yellow">Unverified</span>
              </div>
              <div className="m-hc-search" style={{ marginBottom: 6 }}>
                Ask a question...
              </div>
              <div style={muted("#777")}>Two-way Google Calendar sync</div>
              <div style={muted("#999", 3)}>Exporting workspace data</div>
            </div>
          </div>
        </div>
      ),
    },
    {
      name: "Inbox",
      line: "Every conversation, one inbox. AI answers first. Your team takes the rest.",
      page: "inbox",
      screen: (
        <div className="m-inbox">
          <div className="m-inbox-list">
            <div className="m-inbox-row is-sel">Alex · Sync</div>
            <div className="m-inbox-row">Priya · Export</div>
            <div className="m-inbox-row">Sam · SSO</div>
          </div>
          <div className="m-inbox-pane">
            <div className="m-bubble">Is Google Calendar sync included on Team?</div>
            <div className="m-bubble is-ai">Yes — available on all plans. Set it up in Settings → Integrations.</div>
          </div>
        </div>
      ),
    },
    {
      name: "Feedback",
      line: "Customers vote. See which feature requests matter most.",
      page: "feedback",
      screen: (
        <div className="m-feedback">
          {(
            [
              ["A", "Google Calendar sync", 42],
              ["P", "Custom domains", 29],
              ["M", "Linear integration", 18],
            ] as const
          ).map(([initial, request, votes]) => (
            <div key={request} className="m-fb-row">
              <div className="m-fb-left">
                <span className="m-avatar">{initial}</span>
                <span>{request}</span>
              </div>
              <span className="m-vote">▲ {votes}</span>
            </div>
          ))}
        </div>
      ),
    },
    {
      name: "Roadmap",
      line: "Show what's next.",
      page: "roadmap",
      screen: (
        <div className="m-roadmap">
          {[
            ["Backlog", "SAML SSO"],
            ["Next up", "Slack digest"],
            ["In progress", "Calendar sync"],
          ].map(([column, card]) => (
            <div key={column} className="m-rm-col">
              <div className="m-rm-head">{column}</div>
              <div className="m-rm-card">{card}</div>
            </div>
          ))}
        </div>
      ),
    },
    {
      name: "Changelog",
      line: "Tell everyone it shipped.",
      page: "changelog",
      screen: (
        <div className="m-changelog">
          {[
            ["May 14", "Two-way Google Calendar sync"],
            ["May 09", "Export moved to Settings"],
            ["May 02", "Team plan replaces Pro"],
          ].map(([date, entry]) => (
            <div key={date} className="m-cl-item">
              <div className="m-cl-date">{date}</div>
              <div className="m-cl-title">{entry}</div>
            </div>
          ))}
        </div>
      ),
    },
    {
      name: "Verify",
      line: "Checked against your code. Every article, on demand.",
      page: null,
      screen: (
        <div className="m-verify">
          <div className="m-verify-top">
            <span style={{ fontWeight: 500, color: "#171717" }}>Code check</span>
            <span className="m-verify-btn">Verify</span>
          </div>
          {["calendar-sync.mdx", "billing-plans.mdx", "export-data.mdx"].map((file) => (
            <div key={file} className="m-verify-row">
              <span>{file}</span>
              <span style={muted("#2f9e44")}>✓</span>
            </div>
          ))}
        </div>
      ),
    },
    {
      name: "Reporting",
      line: "See what customers can't find.",
      page: null,
      dark: true,
      screen: (
        <div className="m-report">
          <div className="m-report-top">
            <span style={{ color: "#ffffff", fontWeight: 500 }}>Unanswered searches</span>
            <span className="m-report-export">Export</span>
          </div>
          {(
            [
              ["webhook retries", 14],
              ["audit log csv", 9],
              ["ip allowlist", 7],
              ["scim provisioning", 5],
              ["custom smtp", 4],
              ["role permissions", 3],
            ] as const
          ).map(([search, times], i, all) => (
            <div key={search} className="m-report-row" style={i === all.length - 1 ? { border: "none" } : undefined}>
              <span>{search}</span>
              <span>{times}</span>
            </div>
          ))}
        </div>
      ),
    },
    {
      name: "AI tools",
      line: "Run it from your AI tools. Write and update articles from Claude Code, Cursor or ChatGPT.",
      page: null,
      screen: (
        <div className="m-aitools">
          {[
            ["Write an article", "Claude Code"],
            ["Update an article", "Cursor"],
            ["Create a feature request", "ChatGPT"],
          ].map(([task, tool]) => (
            <div key={task} className="m-ai-row">
              <span>{task}</span>
              <span className="m-ai-tool">{tool}</span>
            </div>
          ))}
        </div>
      ),
    },
  ];
  return (
    <section className="features-section" id="features">
      <div className="container">
        <Head title="One place for every customer question.">Help center, inbox, feedback and changelog, all connected.</Head>
        <Reveal className="features-grid" threshold={0.1}>
          {features.map(({ name, line, page, screen, dark }, i) => (
            <article key={name} className="feature-card anim-feature-card" style={nth(i)}>
              <div className={dark ? "mini-stage is-dark" : "mini-stage"} aria-hidden>
                {screen}
              </div>
              <h3 className="feature-title">
                {page ? (
                  <Link href={`/features/${page}`} className="link-draw">
                    {name}
                  </Link>
                ) : (
                  name
                )}
              </h3>
              <p className="feature-copy">{line}</p>
            </article>
          ))}
        </Reveal>
      </div>
    </section>
  );
}

function Switching() {
  return (
    <section className="switching-section" id="switching">
      <div className="container">
        <Head title="Bring everything with you.">Import from Intercom, Featurebase, Ferndesk, Canny, Frill, Nolt or any help center by URL. Old links redirect to the new pages.</Head>
        <ul className="switching-row">
          {["Intercom", "Featurebase", "Ferndesk", "Canny", "Frill", "Nolt", "Any help center by URL", "Old links redirect"].map((from) => (
            <li key={from}>{from}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// docs/self-hosting.md's Self-hosting steps, as it writes them: its web image, run with its variables in .env.
const SELF_HOST = [`git clone ${REPO_URL}`, "cd tuti", "docker build -f apps/web/Dockerfile -t tuti-web .", "docker run -p 3000:3000 --env-file .env tuti-web"];

function Hosting() {
  return (
    <section className="hosting-section" id="open-source">
      <div className="container">
        <Head title="Run it yourself, or let us.">The same Tuti, open source, either way.</Head>
        <div className="hosting-stack">
          <div className="hosting-card">
            <div className="hosting-text">
              <span className="hosting-kicker">Self-host</span>
              <h3 className="hosting-title">Your servers. No plan limits.</h3>
              <p className="hosting-copy">Free, with your data on your own servers.</p>
              <div className="hosting-actions">
                <a href={`${REPO_URL}/blob/main/docs/self-hosting.md#self-hosting`} target="_blank" rel="noopener noreferrer" className="btn btn-primary">
                  <TutiMark mono className="size-4" />
                  <span>Self-host free</span>
                </a>
                <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="pill-badge">
                  <GithubMark className="icon-sm" />
                  <span>View on GitHub</span>
                </a>
              </div>
            </div>
            <div className="terminal-panel">
              <div className="terminal-bar" aria-hidden>
                <span className="terminal-dot" />
                <span className="terminal-dot" />
                <span className="terminal-dot" />
              </div>
              <div className="terminal-body">
                {SELF_HOST.map((step) => (
                  <div key={step} className="term-line">
                    <span className="term-prompt" aria-hidden>
                      ›
                    </span>
                    <span>{step}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="hosting-card">
            <div className="hosting-text">
              <span className="hosting-kicker">Tuti cloud</span>
              <h3 className="hosting-title">We run it for you.</h3>
              <p className="hosting-copy">Hosting and updates, handled. Nothing to install. Your domain and brand. Never priced per seat.</p>
              <div className="hosting-actions">
                <Start />
              </div>
            </div>
            <Reveal className="cloud-panel" threshold={0.3}>
              <div className="cloud-emblem" aria-hidden>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                  <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                  <path d="M16 16h5v5" />
                </svg>
              </div>
              <span className="cloud-status" aria-hidden>
                Syncing...
              </span>
              <div className="sync-track" aria-hidden>
                <div className="sync-fill" />
              </div>
            </Reveal>
          </div>
        </div>
      </div>
    </section>
  );
}

function Pricing({ ai }: { ai: boolean }) {
  // AI answers and Autopilot are listed where every plan runs them.
  const included = ["Help center", ...(ai ? ["AI answers"] : []), "Inbox", "Feedback board", "Widget", "Roadmap", ...(ai ? ["Autopilot"] : []), "Changelog"];
  const more = [
    {
      title: "Your domain and brand",
      line: "Help center on your domain, your logo, colours and fonts.",
      icon: (
        <>
          <circle cx="12" cy="12" r="9" />
          <line x1="3" y1="12" x2="21" y2="12" />
          <path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </>
      ),
    },
    {
      title: "Redirects",
      line: "Old links point to the new pages.",
      icon: (
        <>
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </>
      ),
    },
    {
      title: "API key",
      line: "One key for the REST API and MCP.",
      icon: (
        <>
          <circle cx="7.5" cy="15.5" r="4.5" />
          <path d="m21 2-9.6 9.6" />
          <path d="m15.5 7.5 3 3" />
        </>
      ),
    },
    {
      title: "Open source",
      line: "Self-host free, or let us run it for you.",
      icon: (
        <>
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
        </>
      ),
    },
  ];
  return (
    <section className="pricing-section" id="pricing">
      <div className="container">
        <Head title="Try it free. Never per seat.">One price per project, not per seat.</Head>
        <div className="pricing-grid">
          <div>
            <div className="trial-badge-line">
              <span className="trial-pill">7 days</span>
              <span>free trial, no card needed</span>
            </div>
            <ul className="pricing-checklist" aria-label="Every plan includes">
              {included.map((item) => (
                <li key={item}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#2f9e44" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            <div className="pricing-actions">
              <Start />
              <Link href="/pricing" className="btn btn-secondary">
                See pricing
              </Link>
            </div>
          </div>
          <div className="pricing-rows">
            {more.map(({ title, line, icon }) => (
              <div key={title} className="pricing-row">
                <Svg className="icon" style={{ marginTop: 3, color: "#777" }}>
                  {icon}
                </Svg>
                <div>
                  <h3 className="pricing-row-title">{title}</h3>
                  <p className="pricing-row-copy">{line}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function Faq() {
  const questions: [string, string][] = [
    [
      "How does Autopilot work?",
      "Connect GitHub and pick your repositories. When a pull request merges, Tuti updates the help articles it changes, closes the feature requests it ships and adds it to your changelog draft.",
    ],
    ["Is Tuti open source?", "Yes. Self-host it free, with no plan limits, or let us run it for you."],
    ["Where do AI answers come from?", "From your help center. Every answer links the articles it used."],
    ["Can I move from another tool?", "Yes. Import from Intercom, Featurebase, Ferndesk, Canny, Frill, Nolt or any help center by URL. Old links can point to the new pages."],
    ["Can the help center use my domain?", "Yes, with your logo, colours and fonts."],
    ["How does the free trial work?", "Your first project gets 7 days free, no card needed. Pick a plan whenever you're ready."],
  ];
  return (
    <section className="faq-section" id="faq">
      <div className="container">
        <Head title="Questions, answered." centered />
        <Questions questions={questions} />
        <div className="faq-more">
          <a href={`mailto:${CONTACT_EMAIL}`} data-talk-to-us className="link-draw link-arrow-ur">
            <span>Another question? Talk to us</span>
            <Svg>
              <line x1="7" y1="17" x2="17" y2="7" />
              <polyline points="7 7 17 7 17 17" />
            </Svg>
          </a>
        </div>
      </div>
    </section>
  );
}

function Closing() {
  return (
    <section className="closing-section">
      <div className="container closing-inner">
        <h2 className="section-title">Stop writing docs after every release.</h2>
        <p className="section-sub">Tuti updates them as you ship, and you get your week back.</p>
        <Ctas className="closing-actions" />
        <ul className="closing-ticks">
          {["7-day free trial, no card", "Import from Intercom, Ferndesk and more", "Redirects for old links", "Open source"].map((item) => (
            <li key={item} className="closing-tick-item">
              <Tick />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
