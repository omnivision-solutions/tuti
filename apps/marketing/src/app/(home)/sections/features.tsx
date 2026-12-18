import Image from "next/image";

import { SIGN_UP } from "../../links";
import customer1 from "../images/customer-1.webp";
import teammate1 from "../images/teammate-1.webp";
import { HOME_TRIAL_DAYS } from "../plan-facts";

/** The home page's features section. Converted from the page's design (page.tsx). */
export function Features() {
  return (
    <section id="features" className="section features" data-flow="grid" data-bg="dark">
      <div className="wrap">
        <div className="head" data-reveal>
          <h2>
            <span className="features-line">Everything your customers see,</span>
            {" "}
            <span className="accent">kept right.</span>
          </h2>
        </div>
        <div className="features-grid">
          <article className="card features-card is-lime features-cc">
            <div className="features-top">
              <span className="features-tile">
                <i className="features-ic">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="18" cy="18" r="3" />
                    <circle cx="6" cy="6" r="3" />
                    <path d="M13 6h3a2 2 0 0 1 2 2v7" />
                    <line x1="6" x2="6" y1="9" y2="21" />
                  </svg>
                </i>
              </span>
              <h3 className="features-title">Tracks code changes</h3>
            </div>
            <p className="features-body">
              Merge a pull request, and Tuti AI rewrites the help articles it changes. You can also have it check any article against your code.
            </p>
            <div className="features-pic">
              <div className="win vis vis-app features-visual features-visual-edit" role="img" aria-label="Code changes in Tuti: the edit Tuti AI proposes to the article Get an invoice, in Billing, from pull request #485. Removed: To get an invoice, email support. Added: To get an invoice, open Billing. Edit before publishing, Dismiss, or Approve and publish">
                <div className="features-visual-crumb">
                  <span>Code changes</span>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m9 18 6-6-6-6" />
                  </svg>
                  <b>Get an invoice</b>
                </div>
                <div className="features-visual-body">
                  <div className="features-visual-h">Get an invoice</div>
                  <div className="features-visual-meta">Billing</div>
                  {" "}
                  <span className="vis-app-chip">
                    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.83 1.19 3.09 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
                    </svg>
                    PR #485
                  </span>
                  {" "}
                  <div className="features-visual-box">
                    <div className="features-visual-tabs">
                      <span>
                        <i className="is-on">Changes</i>
                        <i>Article</i>
                      </span>
                    </div>
                    <div className="features-visual-diff">
                      <div className="is-del">To get an invoice, email support.</div>
                      <div className="is-ins">
                        {"To get an invoice, open "}
                        <b>Billing</b>
                        .
                      </div>
                    </div>
                  </div>
                </div>
                <div className="features-visual-foot">
                  <span className="features-visual-editlink">Edit before publishing</span>
                  <span className="vis-app-btn">Dismiss</span>
                  <span className="vis-app-btn is-green">Approve and publish</span>
                </div>
              </div>
            </div>
          </article>
          <article className="card features-card features-ai">
            <div>
              <div className="features-top">
                <span className="features-tile">
                  <i className="features-ic">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                      <path d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1" />
                    </svg>
                  </i>
                </span>
                <h3 className="features-title">AI answers and Inbox, in any language</h3>
              </div>
              <p className="features-body">
                Customers ask in your widget or by email, in their own words, and get an answer from your articles, with links. When it takes a person, a teammate picks up the same conversation. Each side reads and writes in their own language.
              </p>
            </div>
            <div className="features-pic fxa-pic">
              <div className="fxa-ai" data-play role="img" aria-label="One conversation in two windows, each side in its own language. In Acme's widget the customer, Mateo R., asks in Spanish: ¿Dónde descargo la factura del mes pasado? Tuti's Inbox shows it to the team in English: Where do I download last month's invoice?, translated from Español. The AI answers him in Spanish from the article Get an invoice, and the team reads it in English: Open Billing, then Invoices, and click Download next to the month you need. Mateo presses Ask a person, and in the Inbox the conversation is assigned to Maya Chen. Maya replies in English: I've emailed it to you as well, Mateo. It is sent in Español, and Mateo reads: También te la he enviado por correo, Mateo.">
                <div className="fxa-side">
                  <div className="fxa-cap">
                    <span className="vis-hc-logo">A</span>
                    Acme&apos;s widget · Spanish
                  </div>
                  <div className="win vis vis-app fxa-wg">
                    <div className="fxa-wg-bar">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m15 18-6-6 6-6" />
                      </svg>
                      <b>Messages</b>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M18 6 6 18" />
                        <path d="m6 6 12 12" />
                      </svg>
                    </div>
                    <div className="fxa-wg-thread">
                      <div className="fxa-wg-msg is-you fxa-s1">
                        <div className="fxa-who">You · just now</div>
                        <span lang="es">¿Dónde descargo la factura del mes pasado?</span>
                      </div>
                      <div className="fxa-wg-msg fxa-s3">
                        <div className="fxa-who">AI · just now</div>
                        <span lang="es">Abre Facturación, luego Facturas, y pulsa Descargar junto al mes que necesitas.</span>
                        <div className="fxa-wg-src">Sources</div>
                        <div className="fxa-wg-link">Get an invoice</div>
                      </div>
                      <div className="fxa-wg-ask fxa-s5">
                        <span className="fxa-wg-btn">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" />
                          </svg>
                          Ask a person
                        </span>
                        <svg className="fxa-cursor" viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M5 3.5 19 11l-6.2 1.6L9.6 18.8Z" fill="#1c2119" stroke="#ffffff" strokeWidth="1.5" strokeLinejoin="round" />
                        </svg>
                      </div>
                      <div className="fxa-wg-msg fxa-s9">
                        <div className="fxa-who">Maya Chen · just now</div>
                        <span lang="es">También te la he enviado por correo, Mateo.</span>
                        <div className="fxa-wg-orig">Show original</div>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="fxa-side">
                  <div className="fxa-cap">
                    <svg viewBox="0 0 32 32" fill="none">
                      <path d="M16 3C9 3 4 8.5 4 15.5S9 29 15 29c1.5 0 2-1 2-2v-6c4 0 9-2.5 9-9C26 7 21.5 3 16 3Z" fill="#d7ff49" stroke="#1c2119" strokeWidth="1.6" strokeLinejoin="round" />
                      <path d="M24 10.5c3 .5 5 2.5 5 5.5-2.2-1.2-3.8-1.4-5.6-1.1Z" fill="#1c2119" />
                      <circle cx="18.5" cy="10.5" r="2.2" fill="#1c2119" />
                      <circle cx="19" cy="10.5" r="1.1" fill="#ffffff" />
                    </svg>
                    Your Inbox in Tuti · English
                  </div>
                  <div className="win vis vis-app fxa-ib">
                    <div className="fxa-ib-conv">
                      <div className="fxa-ib-top fxa-s2">
                        <b className="fxa-ib-title">Where do I download last month&apos;s invoice?</b>
                        {" "}
                        <div className="fxa-ib-tri">
                          <span>Assignee</span>
                          <span className="fxa-ib-pick">
                            <span className="fxa-ib-val">
                              <span className="fxa-ib-un">
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                                  <circle cx="9" cy="7" r="4" />
                                  <path d="M19 8v6" />
                                  <path d="M22 11h-6" />
                                </svg>
                                Unassigned
                              </span>
                              <span className="fxa-ib-maya">
                                <Image src={teammate1} alt="" width={96} height={96} loading="lazy" unoptimized />
                                Maya Chen
                              </span>
                            </span>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="m6 9 6 6 6-6" />
                            </svg>
                          </span>
                        </div>
                      </div>
                      <div className="fxa-ib-thread">
                        <div className="fxa-ib-msg fxa-s2">
                          <Image className="fxa-av" src={customer1} alt="" width={96} height={96} loading="lazy" unoptimized />
                          <div className="fxa-ib-bub">
                            Where do I download last month&apos;s invoice?
                            <p className="fxa-tr">
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="m5 8 6 6" />
                                <path d="m4 14 6-6 2-3" />
                                <path d="M2 5h12" />
                                <path d="M7 2h1" />
                                <path d="m22 22-5-10-5 10" />
                                <path d="M14 18h6" />
                              </svg>
                              <span>Translated from Español ·</span>
                              <u>Show original</u>
                            </p>
                          </div>
                        </div>
                        <div className="fxa-ib-msg is-us fxa-s4">
                          <div className="fxa-ib-bub">Open Billing, then Invoices, and click Download next to the month you need.</div>
                          <span className="fxa-av is-ai">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
                              <path d="M20 3v4" />
                              <path d="M22 5h-4" />
                              <path d="M4 17v2" />
                              <path d="M5 18H3" />
                            </svg>
                          </span>
                        </div>
                        <div className="fxa-ib-msg is-us fxa-s8">
                          <div className="fxa-ib-bub">
                            I&apos;ve emailed it to you as well, Mateo.
                            <p className="fxa-tr">
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="m5 8 6 6" />
                                <path d="m4 14 6-6 2-3" />
                                <path d="M2 5h12" />
                                <path d="M7 2h1" />
                                <path d="m22 22-5-10-5 10" />
                                <path d="M14 18h6" />
                              </svg>
                              <span>Sent in Español ·</span>
                              <u>Show translation</u>
                            </p>
                          </div>
                          <Image className="fxa-av" src={teammate1} alt="" width={96} height={96} loading="lazy" unoptimized />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </article>
          <article className="card features-card features-cl">
            <div>
              <div className="features-top">
                <span className="features-tile">
                  <i className="features-ic">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M11 6a13 13 0 0 0 8.4-2.8A1 1 0 0 1 21 4v12a1 1 0 0 1-1.6.8A13 13 0 0 0 11 14H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" />
                      <path d="M6 14a12 12 0 0 0 2.4 7.2 2 2 0 0 0 3.2-2.4A8 8 0 0 1 10 14" />
                      <path d="M8 6v8" />
                    </svg>
                  </i>
                </span>
                <h3 className="features-title">Changelog</h3>
              </div>
              <p className="features-body">
                Drafted from your merges. It goes out on your help center, in your widget, and by email from your own domain.
              </p>
            </div>
            <div className="features-pic">
              <div className="win vis vis-hc features-visual features-visual-log" role="img" aria-label="Acme's public changelog: What's new, improved and fixed in Acme. The latest entry, 14 Dec 2026, New: Download your invoices. Every invoice is now in Billing, ready to download as a PDF. Built from an idea with 27 votes. Before it: Dark mode, Faster search">
                <div className="vis-hc-top">
                  <span className="vis-hc-logo" aria-hidden="true">A</span>
                  <b>Acme</b>
                  <span className="vis-hc-tab">Changelog</span>
                </div>
                <div className="features-visual-cl">
                  <div className="features-visual-h">Changelog</div>
                  <div className="features-visual-meta">What&apos;s new, improved and fixed in Acme.</div>
                  <div className="features-visual-entries">
                    <div className="features-visual-entry">
                      <span className="features-visual-date">14 Dec 2026</span>
                      <div>
                        <span className="features-visual-kind">New</span>
                        <div className="features-visual-title">Download your invoices</div>
                        <div className="features-visual-text">Every invoice is now in Billing, ready to download as a PDF.</div>
                        <span className="features-visual-idea">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
                            <path d="M9 18h6" />
                            <path d="M10 22h4" />
                          </svg>
                          Built from an idea · 27 votes
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M5 12h14" />
                            <path d="m12 5 7 7-7 7" />
                          </svg>
                        </span>
                      </div>
                    </div>
                    <div className="features-visual-entry vis-quiet">
                      <span className="features-visual-date">2 Dec 2026</span>
                      <div>
                        <span className="features-visual-kind">New</span>
                        <div className="features-visual-title">Dark mode</div>
                      </div>
                    </div>
                    <div className="features-visual-entry vis-quiet">
                      <span className="features-visual-date">20 Nov 2026</span>
                      <div>
                        <span className="features-visual-kind">Improved</span>
                        <div className="features-visual-title">Faster search</div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </article>
          <article className="card features-card features-hc">
            <div>
              <div className="features-top">
                <span className="features-tile">
                  <i className="features-ic">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 5v16" />
                      <path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z" />
                    </svg>
                  </i>
                </span>
                <h3 className="features-title">Help center and Widget</h3>
              </div>
              <p className="features-body">Your articles on your own domain, and inside your app with one script tag.</p>
            </div>
            <div className="features-pic fxb-pic">
              <div className="win vis fxb" data-play role="img" aria-label="Acme's app at app.acme.com, its Billing page blurred behind Acme's widget, open from its round button in the corner, on Home: Hi there, How can we help? Send us a message, usually replies in 2 hours, with a teammate's photo and a Write a message field. Search for help, with an Ask a question field and the articles Get an invoice, Invite your team and Change your plan. Share feedback. The tabs Home, Feedback, Updates, Help and Messages, and Powered by tuti">
                <div className="fxb-bar" aria-hidden="true">
                  <span className="fxb-dots">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="fxb-url">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                    </svg>
                    app.acme.com
                  </span>
                </div>
                <div className="fxb-view" aria-hidden="true">
                  <div className="fxb-app">
                    <div className="fxb-side">
                      <span className="fxb-logo">A</span>
                      <i style={{ width: "70%" }} />
                      <i className="is-on" style={{ width: "80%" }} />
                      <i style={{ width: "60%" }} />
                      <i style={{ width: "74%" }} />
                    </div>
                    <div className="fxb-main">
                      <div className="fxb-app-h">Billing</div>
                      <div className="fxb-app-plan">
                        <div>
                          <b>Pro plan</b>
                          <i style={{ width: "7em" }} />
                        </div>
                        <span>Change plan</span>
                      </div>
                      <div className="fxb-app-sub">Invoices</div>
                      <div className="fxb-app-rows">
                        <div>
                          <b>Dec 2026</b>
                          <i />
                          <span>Download</span>
                        </div>
                        <div>
                          <b>Nov 2026</b>
                          <i />
                          <span>Download</span>
                        </div>
                        <div>
                          <b>Oct 2026</b>
                          <i />
                          <span>Download</span>
                        </div>
                        <div>
                          <b>Sep 2026</b>
                          <i />
                          <span>Download</span>
                        </div>
                        <div>
                          <b>Aug 2026</b>
                          <i />
                          <span>Download</span>
                        </div>
                        <div>
                          <b>Jul 2026</b>
                          <i />
                          <span>Download</span>
                        </div>
                        <div>
                          <b>Jun 2026</b>
                          <i />
                          <span>Download</span>
                        </div>
                        <div>
                          <b>May 2026</b>
                          <i />
                          <span>Download</span>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="fxb-panel">
                    <div className="fxb-head">
                      <span className="fxb-logo">A</span>
                      <b>Acme</b>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M18 6 6 18" />
                        <path d="m6 6 12 12" />
                      </svg>
                    </div>
                    <div className="fxb-home">
                      <div className="fxb-hi">
                        <p>Hi there 👋</p>
                        <p>How can we help?</p>
                      </div>
                      <div className="fxb-card">
                        <div className="fxb-msg">
                          <div>
                            <b>Send us a message</b>
                            <span>Usually replies in 2 hours</span>
                          </div>
                          <Image src={teammate1} alt="" width={96} height={96} loading="lazy" unoptimized />
                        </div>
                        <div className="fxb-field">
                          Write a message…
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m5 12 7-7 7 7" />
                            <path d="M12 19V5" />
                          </svg>
                        </div>
                      </div>
                      <div className="fxb-card">
                        <b>Search for help</b>
                        {" "}
                        <div className="fxb-field">
                          Ask a question…
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="11" cy="11" r="8" />
                            <path d="m21 21-4.3-4.3" />
                          </svg>
                        </div>
                        <div className="fxb-docs">
                          <span>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
                              <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                              <path d="M10 9H8" />
                              <path d="M16 13H8" />
                              <path d="M16 17H8" />
                            </svg>
                            Get an invoice
                          </span>
                          {" "}
                          <span>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
                              <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                              <path d="M10 9H8" />
                              <path d="M16 13H8" />
                              <path d="M16 17H8" />
                            </svg>
                            Invite your team
                          </span>
                          {" "}
                          <span>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
                              <path d="M14 2v4a2 2 0 0 0 2 2h4" />
                              <path d="M10 9H8" />
                              <path d="M16 13H8" />
                              <path d="M16 17H8" />
                            </svg>
                            Change your plan
                          </span>
                        </div>
                      </div>
                      <div className="fxb-card fxb-share">
                        <span className="fxb-share-ic">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
                            <path d="M9 18h6" />
                            <path d="M10 22h4" />
                          </svg>
                        </span>
                        <b>Share feedback</b>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="m9 18 6-6-6-6" />
                        </svg>
                      </div>
                    </div>
                    <div className="fxb-foot">
                      <div className="fxb-tabs">
                        <span className="is-on">
                          <i>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
                              <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                            </svg>
                          </i>
                          Home
                        </span>
                        {" "}
                        <span>
                          <i>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
                              <path d="M9 18h6" />
                              <path d="M10 22h4" />
                            </svg>
                          </i>
                          Feedback
                        </span>
                        {" "}
                        <span>
                          <i>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M10.268 21a2 2 0 0 0 3.464 0" />
                              <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />
                            </svg>
                          </i>
                          Updates
                        </span>
                        {" "}
                        <span>
                          <i>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M12 7v14" />
                              <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
                            </svg>
                          </i>
                          Help
                        </span>
                        {" "}
                        <span>
                          <i>
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" />
                            </svg>
                          </i>
                          Messages
                        </span>
                      </div>
                      <div className="fxb-powered">
                        Powered by
                        <svg viewBox="0 0 32 32" fill="none">
                          <path d="M16 3C9 3 4 8.5 4 15.5S9 29 15 29c1.5 0 2-1 2-2v-6c4 0 9-2.5 9-9C26 7 21.5 3 16 3Z" fill="#d7ff49" stroke="#1c2119" strokeWidth="1.6" strokeLinejoin="round" />
                          <path d="M24 10.5c3 .5 5 2.5 5 5.5-2.2-1.2-3.8-1.4-5.6-1.1Z" fill="#1c2119" />
                          <circle cx="18.5" cy="10.5" r="2.2" fill="#1c2119" />
                          <circle cx="19" cy="10.5" r="1.1" fill="#ffffff" />
                        </svg>
                        <b>tuti</b>
                      </div>
                    </div>
                  </div>
                  {" "}
                  <span className="fxb-launch">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" />
                    </svg>
                  </span>
                </div>
              </div>
            </div>
          </article>
          <article className="card features-card features-fb">
            <div className="features-top">
              <span className="features-tile">
                <i className="features-ic">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
                    <path d="M9 18h6" />
                    <path d="M10 22h4" />
                  </svg>
                </i>
              </span>
              <h3 className="features-title">Feedback board and Roadmap</h3>
            </div>
            <p className="features-body">
              Customers post and vote. When a merge ships a request, Tuti proposes marking it complete, and the people who voted get an email.
            </p>
            <div className="features-pic">
              <div className="win vis vis-hc fxc-map" role="img" aria-label="Acme's public roadmap, with the tabs Feedback, Roadmap, Changelog and Help center. Planned, 3: Export reports to CSV, 22 votes; Slack notifications, 16 votes; Custom roles, 11 votes. In progress, 3: Two-factor login, 31 votes; Bulk edit, 12 votes; Zapier integration, 9 votes. Completed, 3: Download my invoices, 27 votes, in the changelog; Dark mode, 34 votes; Faster search, 18 votes.">
                <div className="vis-hc-top">
                  <span className="vis-hc-logo" aria-hidden="true">A</span>
                  <b>Acme</b>
                  <span className="vis-hc-link">Feedback</span>
                  <span className="vis-hc-tab">Roadmap</span>
                  <span className="vis-hc-link">Changelog</span>
                  <span className="vis-hc-link">Help center</span>
                </div>
                <div className="fxc-board" aria-hidden="true">
                  <div className="fxc-col fxc-col-planned">
                    <div className="fxc-head">
                      <svg className="fxc-ic fxc-planned" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M8 2v4" />
                        <path d="M16 2v4" />
                        <rect width="18" height="18" x="3" y="4" rx="2" />
                        <path d="M3 10h18" />
                      </svg>
                      Planned
                      <span className="fxc-n">3</span>
                    </div>
                    <div className="fxc-card">
                      <b className="fxc-title">Export reports to CSV</b>
                      <span className="fxc-foot">
                        <i className="fxc-av">P</i>
                        <span className="fxc-name">Pablo Ortiz</span>
                        <span className="fxc-vote">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m18 15-6-6-6 6" />
                          </svg>
                          22
                        </span>
                      </span>
                    </div>
                    <div className="fxc-card">
                      <b className="fxc-title">Slack notifications</b>
                      <span className="fxc-foot">
                        <i className="fxc-av">T</i>
                        <span className="fxc-name">Tom Becker</span>
                        <span className="fxc-vote">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m18 15-6-6-6 6" />
                          </svg>
                          16
                        </span>
                      </span>
                    </div>
                    <div className="fxc-card">
                      <b className="fxc-title">Custom roles</b>
                      <span className="fxc-foot">
                        <i className="fxc-av">J</i>
                        <span className="fxc-name">Jonas Weber</span>
                        <span className="fxc-vote">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m18 15-6-6-6 6" />
                          </svg>
                          11
                        </span>
                      </span>
                    </div>
                  </div>
                  <div className="fxc-col">
                    <div className="fxc-head">
                      <svg className="fxc-ic fxc-progress" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="12" cy="12" r="9" />
                        <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none" />
                      </svg>
                      In progress
                      <span className="fxc-n">3</span>
                    </div>
                    <div className="fxc-card">
                      <b className="fxc-title">Two-factor login</b>
                      <span className="fxc-foot">
                        <i className="fxc-av">S</i>
                        <span className="fxc-name">Sara Kim</span>
                        <span className="fxc-vote">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m18 15-6-6-6 6" />
                          </svg>
                          31
                        </span>
                      </span>
                    </div>
                    <div className="fxc-card">
                      <b className="fxc-title">Bulk edit</b>
                      <span className="fxc-foot">
                        <i className="fxc-av">A</i>
                        <span className="fxc-name">Amir Haddad</span>
                        <span className="fxc-vote">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m18 15-6-6-6 6" />
                          </svg>
                          12
                        </span>
                      </span>
                    </div>
                    <div className="fxc-card">
                      <b className="fxc-title">Zapier integration</b>
                      <span className="fxc-foot">
                        <i className="fxc-av">N</i>
                        <span className="fxc-name">Nina Kowalski</span>
                        <span className="fxc-vote">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m18 15-6-6-6 6" />
                          </svg>
                          9
                        </span>
                      </span>
                    </div>
                  </div>
                  <div className="fxc-col">
                    <div className="fxc-head">
                      <svg className="fxc-ic fxc-done" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10" />
                        <path d="m9 12 2 2 4-4" />
                      </svg>
                      Completed
                      <span className="fxc-n">3</span>
                    </div>
                    <div className="fxc-card">
                      <b className="fxc-title">Download my invoices</b>
                      <span className="fxc-foot">
                        <i className="fxc-av">H</i>
                        <span className="fxc-name">Hannah R.</span>
                        <span className="fxc-vote fxc-vote-done">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M20 6 9 17l-5-5" />
                          </svg>
                          27
                        </span>
                      </span>
                      <span className="fxc-shipped">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M20 6 9 17l-5-5" />
                        </svg>
                        In the changelog
                        <svg className="fxc-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M5 12h14" />
                          <path d="m12 5 7 7-7 7" />
                        </svg>
                      </span>
                    </div>
                    <div className="fxc-card">
                      <b className="fxc-title">Dark mode</b>
                      <span className="fxc-foot">
                        <i className="fxc-av">M</i>
                        <span className="fxc-name">Mei Lin</span>
                        <span className="fxc-vote fxc-vote-done">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M20 6 9 17l-5-5" />
                          </svg>
                          34
                        </span>
                      </span>
                    </div>
                    <div className="fxc-card">
                      <b className="fxc-title">Faster search</b>
                      <span className="fxc-foot">
                        <i className="fxc-av">L</i>
                        <span className="fxc-name">Leo Martins</span>
                        <span className="fxc-vote fxc-vote-done">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M20 6 9 17l-5-5" />
                          </svg>
                          18
                        </span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </article>
        </div>
        <div className="features-cta">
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
