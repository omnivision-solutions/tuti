import type { Plans } from "../links";
import { HOME_PLANS, HOME_TRIAL_DAYS } from "./plan-facts";

/**
 * What the home page says about the plans that the app's plans (links.ts, `appPlans`) don't: none when they agree. The
 * page states prices and limits itself (plan-facts.ts; it is converted from its design, not built from the app's answer
 * as the pricing page is), and promises for every plan what its words say: unlimited seats, AI answers, Code changes
 * and the help center on the team's own domain.
 */
export function planDifferences(plans: Plans) {
  const differences: string[] = [];
  const check = (what: string, page: number | boolean | null, app: number | boolean | null | undefined) => {
    if (page !== app) differences.push(`${what}: the page says ${page}, the app ${app}`);
  };
  check("trial days", HOME_TRIAL_DAYS, plans.trialDays);
  for (const { key, name, month, year, credits, answers, articles, boards, historyDays, privateHelpCenter } of HOME_PLANS) {
    const plan = plans.plans.find((candidate) => candidate.key === key);
    if (!plan) {
      differences.push(`${name}: the app has no such plan`);
      continue;
    }
    const { facts } = plan;
    check(`${name}, a month`, month, plan.price?.month);
    check(`${name}, a month billed yearly`, year, plan.price?.year);
    check(`${name}, credits`, credits, facts.credits);
    check(`${name}, AI answers`, answers, facts.creditsBuy?.answers);
    check(`${name}, articles`, articles, facts.articles);
    check(`${name}, boards`, boards, facts.boards);
    check(`${name}, days of inbox history`, historyDays, facts.historyDays);
    check(`${name}, a private help center`, privateHelpCenter, facts.features.privatePortal);
    check(`${name}, a limit on seats`, null, facts.team);
    check(`${name}, AI answers in the plan`, true, facts.aiAnswers);
    check(`${name}, Code changes`, true, facts.features.codeChanges);
    check(`${name}, its own domain`, true, facts.features.customDomain);
  }
  return differences;
}
