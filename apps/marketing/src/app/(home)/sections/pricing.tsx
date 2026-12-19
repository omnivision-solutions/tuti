import { SIGN_UP } from "../../links";
import { HOME_PLANS, HOME_TRIAL_DAYS } from "../plan-facts";

/** The home page's pricing section. Converted from the page's design (page.tsx). */
export function Pricing() {
  return (
    <section id="pricing" className="section pricing" data-flow="grid" data-bg="surface" aria-labelledby="pricing-title">
      <div className="wrap">
        <div className="pricing-row">
          <div className="head" data-reveal>
            <h2 id="pricing-title">
              {"Every plan has "}
              <span className="accent">everything.</span>
            </h2>
            <p>All plans include unlimited seats and end users.</p>
          </div>
          <fieldset className="pricing-switch">
            <legend className="pricing-sr">Billing</legend>
            <input type="radio" name="pricing-billing" id="pricing-monthly" value="monthly" defaultChecked />
            <label htmlFor="pricing-monthly">Monthly</label>
            <input type="radio" name="pricing-billing" id="pricing-annual" value="annual" />
            <label htmlFor="pricing-annual">Annual</label>
          </fieldset>
        </div>
        <div className="pricing-plans">
          <article className="pricing-card">
            <div className="pricing-top">
              <h3 className="pricing-name">Starter</h3>
              <p className="pricing-price">
                <span className="pricing-m">
                  <b>{`$${HOME_PLANS[0].month}`}</b>
                  {" "}
                  <span className="pricing-per">a month</span>
                </span>
                {" "}
                <span className="pricing-y">
                  <b>{`$${HOME_PLANS[0].year}`}</b>
                  {" "}
                  <span className="pricing-per">
                    {"a month, "}
                    <span className="pricing-per2">billed annually</span>
                  </span>
                </span>
              </p>
            </div>
            <ul className="pricing-list">
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="coins">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M13.744 17.736a6 6 0 1 1-7.48-7.48" />
                      <path d="M15 6h1v4" />
                      <path d="m6.134 14.768.866-.5 2 3.464" />
                      <circle cx="16" cy="8" r="6" />
                    </svg>
                  </i>
                </span>
                <span className="pricing-crw">
                  <span className="pricing-cr" tabIndex={0} aria-describedby="pricing-tip-starter">{`${HOME_PLANS[0].credits.toLocaleString("en")} credits a month`}</span>
                  <span className="pricing-tip" role="tooltip" id="pricing-tip-starter">{`About ${HOME_PLANS[0].answers.toLocaleString("en")} AI answers a month.`}</span>
                </span>
              </li>
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="book-open">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 5v16" />
                      <path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z" />
                    </svg>
                  </i>
                </span>
                <span>{`Up to ${HOME_PLANS[0].articles} published articles`}</span>
              </li>
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="lightbulb">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
                      <path d="M9 18h6" />
                      <path d="M10 22h4" />
                    </svg>
                  </i>
                </span>
                <span>{`${HOME_PLANS[0].boards} boards`}</span>
              </li>
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="inbox">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                    </svg>
                  </i>
                </span>
                <span>{`${HOME_PLANS[0].historyDays} days of inbox history`}</span>
              </li>
            </ul>
          </article>
          <article className="pricing-card is-up">
            <div className="pricing-top">
              <h3 className="pricing-name">Growth</h3>
              <p className="pricing-price">
                <span className="pricing-m">
                  <b>{`$${HOME_PLANS[1].month}`}</b>
                  {" "}
                  <span className="pricing-per">a month</span>
                </span>
                {" "}
                <span className="pricing-y">
                  <b>{`$${HOME_PLANS[1].year}`}</b>
                  {" "}
                  <span className="pricing-per">
                    {"a month, "}
                    <span className="pricing-per2">billed annually</span>
                  </span>
                </span>
              </p>
            </div>
            <ul className="pricing-list">
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="coins">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M13.744 17.736a6 6 0 1 1-7.48-7.48" />
                      <path d="M15 6h1v4" />
                      <path d="m6.134 14.768.866-.5 2 3.464" />
                      <circle cx="16" cy="8" r="6" />
                    </svg>
                  </i>
                </span>
                <span className="pricing-crw">
                  <span className="pricing-cr" tabIndex={0} aria-describedby="pricing-tip-growth">{`${HOME_PLANS[1].credits.toLocaleString("en")} credits a month`}</span>
                  <span className="pricing-tip" role="tooltip" id="pricing-tip-growth">{`About ${HOME_PLANS[1].answers.toLocaleString("en")} AI answers a month.`}</span>
                </span>
              </li>
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="book-open">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 5v16" />
                      <path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z" />
                    </svg>
                  </i>
                </span>
                <span>{`Up to ${HOME_PLANS[1].articles} published articles`}</span>
              </li>
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="lightbulb">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
                      <path d="M9 18h6" />
                      <path d="M10 22h4" />
                    </svg>
                  </i>
                </span>
                <span>{`${HOME_PLANS[1].boards} boards`}</span>
              </li>
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="inbox">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                    </svg>
                  </i>
                </span>
                <span>{`${HOME_PLANS[1].historyDays} days of inbox history`}</span>
              </li>
            </ul>
          </article>
          <article className="pricing-card">
            <div className="pricing-top">
              <h3 className="pricing-name">Scale</h3>
              <p className="pricing-price">
                <span className="pricing-m">
                  <b>{`$${HOME_PLANS[2].month}`}</b>
                  {" "}
                  <span className="pricing-per">a month</span>
                </span>
                {" "}
                <span className="pricing-y">
                  <b>{`$${HOME_PLANS[2].year}`}</b>
                  {" "}
                  <span className="pricing-per">
                    {"a month, "}
                    <span className="pricing-per2">billed annually</span>
                  </span>
                </span>
              </p>
            </div>
            <ul className="pricing-list">
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="coins">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M13.744 17.736a6 6 0 1 1-7.48-7.48" />
                      <path d="M15 6h1v4" />
                      <path d="m6.134 14.768.866-.5 2 3.464" />
                      <circle cx="16" cy="8" r="6" />
                    </svg>
                  </i>
                </span>
                <span className="pricing-crw">
                  <span className="pricing-cr" tabIndex={0} aria-describedby="pricing-tip-scale">{`${HOME_PLANS[2].credits.toLocaleString("en")} credits a month`}</span>
                  <span className="pricing-tip" role="tooltip" id="pricing-tip-scale">{`About ${HOME_PLANS[2].answers.toLocaleString("en")} AI answers a month.`}</span>
                </span>
              </li>
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="book-open">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 5v16" />
                      <path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z" />
                    </svg>
                  </i>
                </span>
                <span>Unlimited articles</span>
              </li>
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="lightbulb">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
                      <path d="M9 18h6" />
                      <path d="M10 22h4" />
                    </svg>
                  </i>
                </span>
                <span>{`${HOME_PLANS[2].boards} boards`}</span>
              </li>
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="inbox">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                    </svg>
                  </i>
                </span>
                <span>{`${HOME_PLANS[2].historyDays} days of inbox history`}</span>
              </li>
              <li className="pricing-line">
                <span className="pricing-tile">
                  <i className="pricing-ic" data-icon="lock">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                    </svg>
                  </i>
                </span>
                <span>A private help center</span>
              </li>
            </ul>
          </article>
        </div>
        <div className="pricing-foot">
          <p className="pricing-body">
            {"Each price is for one project. Hosting the "}
            <span className="pricing-nw">open-source</span>
            {" version yourself is free."}
          </p>
          <div className="pricing-actions">
            <a href={SIGN_UP} className="btn-main">
              Start free trial
              <span className="btn-arrow" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="5" y1="12" x2="19" y2="12" />
                  <polyline points="12 5 19 12 12 19" />
                </svg>
              </span>
            </a>
            <span className="meta">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <polyline points="8.5 12.5 11 15 15.5 9.5" />
              </svg>
              {`${HOME_TRIAL_DAYS} days free, no card`}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
