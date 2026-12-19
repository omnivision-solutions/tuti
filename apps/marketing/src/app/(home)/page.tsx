import { log } from "@tuti/shared/log";

import { appPlans } from "../links";
import { HOME_DESCRIPTION, HOME_TITLE, pageMetadata } from "../metadata";
import { planDifferences } from "./plans";
import { EVENTS, MOTION } from "./scripts";
import { Comparison } from "./sections/comparison";
import { Faq } from "./sections/faq";
import { Features } from "./sections/features";
import { FinalCta } from "./sections/final-cta";
import { Footer } from "./sections/footer";
import { Hero } from "./sections/hero";
import { HowItWorks } from "./sections/how-it-works";
import { Integrations } from "./sections/integrations";
import { Nav } from "./sections/nav";
import { Pricing } from "./sections/pricing";
import { Problem } from "./sections/problem";
import { PromiseStrip } from "./sections/promise-strip";
import { Solution } from "./sections/solution";
import { STRUCTURED_DATA } from "./structured-data";

export const metadata = pageMetadata("/", HOME_TITLE, HOME_DESCRIPTION);

/**
 * tuti.so's home page. Its sections, styles, scripts and questions (sections/, home.css, scripts.ts, faq.ts) are
 * converted from the page's design, one HTML file kept outside this repository, so that the page is that design to the
 * pixel: a hand edit to them is lost at the next conversion. The earlier home page is at /old.
 */
export default async function Home() {
  // The page states the plans' prices and limits itself, so the build checks them against the app's. Built without
  // the app (CI's build check, development without it), it builds unchecked; never the deploy's build (PLANS_REQUIRED,
  // as the pricing page's), which also stops when the two disagree: the site keeps its last build until the page is right.
  const plans = await appPlans().catch((error: unknown) => {
    if (process.env.PLANS_REQUIRED) throw error;
    log.warn("The home page's plans are unchecked: the app's plans didn't come", { error });
    return null;
  });
  const differences = plans ? planDifferences(plans) : [];
  if (differences.length > 0) {
    if (process.env.PLANS_REQUIRED) throw new Error(`The home page's plans aren't the app's: ${differences.join("; ")}`);
    log.warn("The home page's plans aren't the app's", { differences });
  }
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(STRUCTURED_DATA).replace(/</g, "\\u003c") }} />
      <Nav />
      <main>
        <Hero />
        <Problem />
        <Solution />
        <HowItWorks />
        <PromiseStrip />
        <Features />
        <Integrations />
        <Comparison />
        <Pricing />
        <Faq />
        <FinalCta />
      </main>
      <Footer />
      <script dangerouslySetInnerHTML={{ __html: MOTION }} />
      <script dangerouslySetInnerHTML={{ __html: EVENTS }} />
    </>
  );
}
