import { log } from "@tuti/shared/log";
import { ArrowRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { contact } from "../../legal";
import { appPlans, REPO_URL, SIGN_UP } from "../../links";
import { pageMetadata } from "../../metadata";
import { PricingTable } from "./pricing-table";

import "./pricing.css";

export const metadata = pageMetadata("/pricing", "Pricing", "Plans per project, never per seat or per end user. Self-host Tuti for free.");

/** tuti.so's pricing (docs/plan.md, Plans). */
export default async function PricingPage() {
  // Built without the app (CI's build check, development without it), the page still builds: start a trial, or ask. The
  // deploy's build sets PLANS_REQUIRED (.github/workflows/marketing.yml), so tuti.so never gets it without its plans.
  const loaded = await appPlans().catch((error: unknown) => {
    if (process.env.PLANS_REQUIRED) throw error;
    log.warn("The pricing page is shown without its plans: the app's plans didn't come", { error });
    return null;
  });

  const plans = loaded?.plans.every((plan) => plan.facts) ? loaded : null;
  const unlimitedTeams = plans?.plans.every(({ facts }) => facts.team === null);

  const head = (
    <>
      <h1 className="site-h1">
        Simple pricing, <span className="site-accent">per project</span>
      </h1>
      <p className="site-lede">
        {plans && (unlimitedTeams || plans.trialDays) ? (
          <>
            {unlimitedTeams && <b>Unlimited team members on every plan.</b>}
            {unlimitedTeams && plans.trialDays && " "}
            {plans.trialDays && `Try it free for ${plans.trialDays} days, no card.`}
          </>
        ) : (
          "Never per seat or per end user."
        )}
      </p>
    </>
  );
  return (
    // `data-full`: the page sets its own width, the header's (site.css). Its look is pricing.css.
    <div data-full className="pp">
      <div className="site-wrap">
        {plans ? (
          <>
            <PricingTable plans={plans.plans} yearlyNote={plans.yearlyNote}>
              {head}
            </PricingTable>
            <section className="pp-extras">
              {(plans.badgePerMonth ?? plans.badgeYearPerMonth) !== null && (
                <Extra title="Remove the Tuti badge">
                  {plans.badgePerMonth === null
                    ? `$${plans.badgeYearPerMonth} a month, billed yearly`
                    : `$${plans.badgePerMonth} a month${plans.badgeYearPerMonth !== null && plans.badgeYearPerMonth !== plans.badgePerMonth ? `, or $${plans.badgeYearPerMonth} a month billed yearly` : ""}`}
                  , on any paid plan.
                </Extra>
              )}
              <Extra title="Self-hosted" link={{ label: "Self-host Tuti", href: REPO_URL }}>
                Free and open source, on your server.
              </Extra>
              <Extra title="Enterprise" link={plans.enterprise.cta}>
                SAML SSO, audit logs, an SLA and invoices.
              </Extra>
            </section>
          </>
        ) : (
          <>
            {head}
            <section className="pp-noplans">
              <a href={SIGN_UP} className="site-cta">
                Start free trial
                <span className="site-cta-arrow" aria-hidden>
                  <ArrowRightIcon />
                </span>
              </a>
              <p>Questions about plans? {contact}</p>
            </section>
          </>
        )}
      </div>
    </div>
  );
}

/** One of what's beside the plans: the badge add-on, self-hosting, Enterprise. */
function Extra({ title, children, link }: { title: string; children: ReactNode; link?: { label: string; href: string } }) {
  return (
    <div className="pp-extra">
      <h3>{title}</h3>
      <p>{children}</p>
      {link && (
        <a href={link.href} data-talk-to-us={link.href.startsWith("mailto:") || undefined} className="site-link">
          {link.label} →
        </a>
      )}
    </div>
  );
}
