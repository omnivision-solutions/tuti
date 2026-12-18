import type { Plans } from "../links";

/**
 * The plans as the home page states them: its Pricing section and its structured data are written out (the page is
 * converted from its design), not built from the app's answer as the pricing page is. `planDifferences` keeps them true.
 */
export const HOME_PLANS = [
  { key: "starter", name: "Starter", month: 29, year: 23, credits: 1000, answers: 500, articles: 50, boards: 2, historyDays: 30 },
  { key: "growth", name: "Growth", month: 49, year: 39, credits: 3000, answers: 1500, articles: 100, boards: 5, historyDays: 90 },
  { key: "scale", name: "Scale", month: 99, year: 79, credits: 8000, answers: 4000, articles: null, boards: 15, historyDays: 365 },
] as const;

export const HOME_TRIAL_DAYS = 7;

/** What the home page says that the app's plans (links.ts, `appPlans`) don't: none when they agree. */
export function planDifferences(plans: Plans) {
  const differences: string[] = [];
  const check = (what: string, page: number | null, app: number | null | undefined) => {
    if (page !== app) differences.push(`${what}: the page says ${page}, the app ${app}`);
  };
  check("trial days", HOME_TRIAL_DAYS, plans.trialDays);
  for (const { key, name, month, year, credits, answers, articles, boards, historyDays } of HOME_PLANS) {
    const plan = plans.plans.find((candidate) => candidate.key === key);
    if (!plan) {
      differences.push(`${name}: the app has no such plan`);
      continue;
    }
    check(`${name}, a month`, month, plan.price?.month);
    check(`${name}, a month billed yearly`, year, plan.price?.year);
    check(`${name}, credits`, credits, plan.facts.credits);
    check(`${name}, AI answers`, answers, plan.facts.creditsBuy?.answers);
    check(`${name}, articles`, articles, plan.facts.articles);
    check(`${name}, boards`, boards, plan.facts.boards);
    check(`${name}, days of inbox history`, historyDays, plan.facts.historyDays);
  }
  return differences;
}
