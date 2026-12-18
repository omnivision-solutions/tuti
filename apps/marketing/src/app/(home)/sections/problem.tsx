import Image from "next/image";

import asker1 from "../images/asker-1.webp";
import asker2 from "../images/asker-2.webp";
import asker3 from "../images/asker-3.webp";
import asker4 from "../images/asker-4.webp";
import asker5 from "../images/asker-5.webp";

/** The home page's problem section. Converted from the page's design (page.tsx). */
export function Problem() {
  return (
    <section id="problem" className="section problem" data-flow="grid" data-bg="surface">
      <div className="wrap">
        <div className="head" data-reveal>
          <h2>
            {"Shipping is the "}
            <span className="accent">easy</span>
            {" part."}
          </h2>
          <p>Keeping everything else right is a whole second job.</p>
        </div>
        <div className="problem-grid" data-reveal-row>
          <article className="card pain problem-card problem-lead">
            <div>
              <h3 className="pain-title">The help page describes last month&apos;s app</h3>
              <p className="pain-body">You changed how something works. The article still describes the old way, and customers follow it.</p>
            </div>
            <div className="win pic vis-hc problem-visual-art" role="img" aria-label="Acme's help center: the article Get an invoice, in Billing, edited 2 months ago, still says: We make an invoice for every payment. To get an invoice, email support. The app changed 3 weeks ago: Billing, then Invoices, has a Download button">
              <div className="vis-hc-top">
                <span className="vis-hc-logo" aria-hidden="true">A</span>
                <b>Acme</b>
                <span className="vis-hc-tab">Help center</span>
              </div>
              <div className="problem-visual-page">
                <div className="vis-label">Billing</div>
                <div className="problem-visual-h">Get an invoice</div>
                <div className="problem-visual-meta">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" />
                    <path d="M12 6v6l4 2" />
                  </svg>
                  Edited 2 months ago
                </div>
                <div className="problem-visual-lead">We make an invoice for every payment.</div>
                <div className="problem-visual-sentence">
                  {"To get an invoice, "}
                  <span className="problem-visual-stale">email support</span>
                  .
                </div>
              </div>
              <div className="problem-visual-app">
                <span>Changed in the app 3 weeks ago</span>
                <span className="problem-visual-path">
                  {"Billing → Invoices → "}
                  <span className="problem-visual-btn">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 15V3" />
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <path d="m7 10 5 5 5-5" />
                    </svg>
                    Download
                  </span>
                </span>
              </div>
            </div>
          </article>
          <article className="card pain problem-card">
            <div>
              <h3 className="pain-title">Your AI bot repeats it</h3>
              <p className="pain-body">It reads the same article, so it gives the old steps until a customer catches it.</p>
            </div>
            <div className="win pic problem-visual-chat" role="img" aria-label="A chat with an AI bot. The customer: I need last month's invoice. Where do I get it? Support AI: Email support and we'll send it to you. From: Get an invoice. The customer: Billing has a Download button now, though.">
              <div className="problem-visual-bar">
                <span className="problem-visual-bar-l">
                  <span className="problem-visual-av">
                    <svg className="problem-visual-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 8V4H8" />
                      <rect width="16" height="12" x="4" y="8" rx="2" />
                      <path d="M2 14h2" />
                      <path d="M20 14h2" />
                      <path d="M15 13v2" />
                      <path d="M9 13v2" />
                    </svg>
                  </span>
                  Chat
                </span>
                <span className="problem-visual-count">AI bot</span>
              </div>
              <div className="problem-visual-thread">
                <div className="problem-visual-msg is-them">I need last month&apos;s invoice. Where do I get it?</div>
                <div className="problem-visual-msg is-bot">
                  <div className="problem-visual-who">Support AI</div>
                  <div className="problem-visual-steps">
                    <span className="problem-visual-stale">Email support</span>
                    {" and we'll send it to you."}
                  </div>
                  <div className="problem-visual-source">
                    <svg className="problem-visual-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 5v16" />
                      <path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z" />
                    </svg>
                    From: Get an invoice
                  </div>
                </div>
                <div className="problem-visual-msg is-them">Billing has a Download button now, though.</div>
              </div>
            </div>
          </article>
          <article className="card pain problem-card">
            <div>
              <h3 className="pain-title">The same 4 or 5 questions, every day</h3>
              <p className="pain-body">You stop coding to answer them. Tomorrow they are back.</p>
            </div>
            <div className="win pic problem-visual-inbox" role="img" aria-label="An inbox with 5 open conversations, one question asked five ways: Can I get an invoice for March? (4 minutes ago), Invoice for my accountant, please (1 hour), Where do I download my invoices? (3 hours), Need last month's invoice (1 day), Please send our invoice as a PDF (2 days)">
              <div className="problem-visual-bar">
                <span className="problem-visual-bar-l">Inbox</span>
                <span className="problem-visual-count">5 open</span>
              </div>
              <div className="problem-visual-rows">
                <div className="problem-visual-row is-new">
                  <span className="problem-visual-av">
                    <Image src={asker1} alt="" width={96} height={96} loading="lazy" unoptimized />
                  </span>
                  <span className="problem-visual-q">Can I get an invoice for March?</span>
                  <span className="problem-visual-t">4m</span>
                </div>
                <div className="problem-visual-row is-new">
                  <span className="problem-visual-av">
                    <Image src={asker2} alt="" width={96} height={96} loading="lazy" unoptimized />
                  </span>
                  <span className="problem-visual-q">Invoice for my accountant, please</span>
                  <span className="problem-visual-t">1h</span>
                </div>
                <div className="problem-visual-row is-new">
                  <span className="problem-visual-av">
                    <Image src={asker3} alt="" width={96} height={96} loading="lazy" unoptimized />
                  </span>
                  <span className="problem-visual-q">Where do I download my invoices?</span>
                  <span className="problem-visual-t">3h</span>
                </div>
                <div className="problem-visual-row">
                  <span className="problem-visual-av">
                    <Image src={asker4} alt="" width={96} height={96} loading="lazy" unoptimized />
                  </span>
                  <span className="problem-visual-q">Need last month&apos;s invoice</span>
                  <span className="problem-visual-t">1d</span>
                </div>
                <div className="problem-visual-row">
                  <span className="problem-visual-av">
                    <Image src={asker5} alt="" width={96} height={96} loading="lazy" unoptimized />
                  </span>
                  <span className="problem-visual-q">Please send our invoice as a PDF</span>
                  <span className="problem-visual-t">2d</span>
                </div>
              </div>
            </div>
          </article>
          <article className="card pain problem-card">
            <div>
              <h3 className="pain-title">The person who asked never hears back</h3>
              <p className="pain-body">Their request went live weeks ago. Nobody told them.</p>
            </div>
            <div className="win pic problem-visual-board" role="img" aria-label="The request Download my invoices in Feature requests, 27 votes, still marked Planned. It shipped 3 weeks ago and is live; the voters were not told">
              <div className="problem-visual-bar">
                <span className="problem-visual-bar-l">Feedback</span>
                <span className="problem-visual-count">Feature requests</span>
              </div>
              <div className="problem-visual-post">
                <span className="problem-visual-vote">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m18 15-6-6-6 6" />
                  </svg>
                  27
                </span>
                {" "}
                <div>
                  <div className="problem-visual-req">Download my invoices</div>
                  <span className="problem-visual-planned">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M16 14v2.2l1.6 1" />
                      <path d="M16 2v3" />
                      <path d="M21 7.338V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2h2.338" />
                      <path d="M3 9h5.859" />
                      <path d="M8 2v3" />
                      <circle cx="16" cy="16" r="6" />
                    </svg>
                    Planned
                  </span>
                  <div className="vis-bars" aria-hidden="true">
                    <i style={{ width: "96%" }} />
                    <i style={{ width: "70%" }} />
                  </div>
                </div>
              </div>
              <div className="problem-visual-facts">
                <div className="problem-visual-fact">
                  <svg className="problem-visual-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
                    <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09" />
                    <path d="M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2z" />
                    <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05" />
                  </svg>
                  <span>Shipped 3 weeks ago</span>
                  <b>Live</b>
                </div>
                <div className="problem-visual-fact">
                  <svg className="problem-visual-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M10.268 21a2 2 0 0 0 3.464 0" />
                    <path d="M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742" />
                    <path d="m2 2 20 20" />
                    <path d="M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05" />
                  </svg>
                  <span>Voters</span>
                  <b>Not told</b>
                </div>
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
