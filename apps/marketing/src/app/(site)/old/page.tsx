import { log } from "@tuti/shared/log";
import type { Metadata } from "next";

import { Landing } from "../../landing";
import { appPlans } from "../../links";
import { pageMetadata } from "../../metadata";

const TITLE = "Tuti: the open-source help center that stays in sync with your code";
const DESCRIPTION =
  "Tuti is an open-source knowledge base, inbox, feedback board, roadmap and changelog. Tuti AI answers customers and keeps your help center, feedback and changelog in sync with the code you ship.";

// The home page before the one of 2026-12, kept as it was to compare the two. Not for search results: the home page is the one to find.
export const metadata: Metadata = { ...pageMetadata("/old", TITLE, DESCRIPTION), title: { absolute: TITLE }, robots: { index: false } };

export default async function OldHome() {
  // Built without the app (CI's build check, development without it), the page still builds, without its pricing card;
  // never the deploy's build (PLANS_REQUIRED, as the pricing page's).
  const plans = await appPlans().catch((error: unknown) => {
    if (process.env.PLANS_REQUIRED) throw error;
    log.warn("The old home page's pricing card is left out: the app's plans didn't come", { error });
    return null;
  });
  return <Landing aiInEveryPlan={plans?.aiInEveryPlan ?? null} />;
}
