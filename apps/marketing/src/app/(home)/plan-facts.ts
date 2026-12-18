/**
 * The plans' prices and limits as the home page states them: its Pricing section, its other sections, its questions and its
 * structured data all read them from here, and the build checks them against the app's plans (plans.ts). Converted from
 * the page's design (page.tsx).
 */
export const HOME_PLANS = [
  { key: "starter", name: "Starter", month: 29, year: 23, credits: 1000, answers: 500, articles: 50, boards: 2, historyDays: 30, privateHelpCenter: false },
  { key: "growth", name: "Growth", month: 49, year: 39, credits: 3000, answers: 1500, articles: 100, boards: 5, historyDays: 90, privateHelpCenter: false },
  { key: "scale", name: "Scale", month: 99, year: 79, credits: 8000, answers: 4000, articles: null, boards: 15, historyDays: 365, privateHelpCenter: true },
] as const;

/** The free trial's length, in days. */
export const HOME_TRIAL_DAYS = 7;
