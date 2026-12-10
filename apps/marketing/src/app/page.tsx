import { log } from "@tuti/shared/log";

import { Landing } from "./landing";
import { appPlans } from "./links";
import { HOME_DESCRIPTION, HOME_TITLE, pageMetadata } from "./metadata";

export const metadata = pageMetadata("/", HOME_TITLE, HOME_DESCRIPTION);

export default async function Home() {
  // Built without the app (CI's build check, development without it), the page still builds, without its pricing card;
  // never the deploy's build (PLANS_REQUIRED, as the pricing page's).
  const plans = await appPlans().catch((error: unknown) => {
    if (process.env.PLANS_REQUIRED) throw error;
    log.warn("The home page's pricing card is left out: the app's plans didn't come", { error });
    return null;
  });
  return <Landing aiInEveryPlan={plans?.aiInEveryPlan ?? null} />;
}
