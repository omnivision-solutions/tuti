import { articleLimit, articleVersionsKept, badgePerMonth, boardLimit, creditsEnabled, creditsPerUsageDollar, defaultPlanKey, emailsPerMonth, freeCredits, historyDays, listedPlans, planCredits, planDisplay, type PlanFeature, planIncludes, type PlanKey, planTerms, projectEmailSender, reportingDays, teamLimit, topupsEnabled, trialTerms } from "@tuti/shared";

import { appUrl } from "@/lib/hosts";
import type { PlanLine, PricingPlan } from "@tuti/ui/plan-line";

const SALES_EMAIL = "hello@tuti.so";

export type { PlanLine, PricingPlan } from "@tuti/ui/plan-line";

// What a Tuti AI answer and a shipped change checked by Tuti AI cost in model use, in dollars: a cautious estimate, from
// Tuti's own projects (2026-11, with Haiku deciding and Sonnet writing help-center edits). An answer is allowed for
// generously, as it has little use yet. Credits are worth what credits.perUsageDollar (the config file) says, so the estimates follow it.
const ANSWER_COST = 0.004;
const CHANGE_COST = 0.08;

/** How many times `cost` fits in `credits`, rounded down to two significant figures: 2,000, 410, 40. */
export function about(credits: number, cost: number): number {
  const count = credits / (cost * creditsPerUsageDollar());
  const step = count >= 100 ? 10 ** (Math.floor(Math.log10(count)) - 1) : 1;
  return Math.floor(count / step) * step;
}

const number = (value: number) => value.toLocaleString("en");

/** About how many checked changes `count` credits pay for on `plan`: null without Code changes, or when it's not even one. */
function changesFor(plan: PlanKey, count: number): number | null {
  const changes = about(count, CHANGE_COST);
  return planIncludes(plan, "codeChanges") && changes >= 1 ? changes : null;
}

/** "1,000 credits a month", opening what they buy on `plan`; nothing where AI isn't paid with credits. */
function credits(plan: PlanKey, count: number, per: string): PlanLine[] {
  if (!creditsEnabled() || count <= 0) {
    return [];
  }
  const answers = about(count, ANSWER_COST);
  const changes = changesFor(plan, count);
  const points = [
    ...(answers >= 1 ? [`About ${number(answers)} Tuti AI ${answers === 1 ? "answer" : "answers"} for your customers`] : []),
    ...(changes === null ? [] : [`Or about ${number(changes)} ${changes === 1 ? "change" : "changes"} you ship, checked by Tuti AI against your help center and feedback`]),
    ...(topupsEnabled() ? ["Need more? Top up any time."] : []),
  ];
  // Nothing to say they buy: the line alone, not an empty card.
  return [{ text: `${number(count)} credits ${per}`, ...(points.length > 0 && { more: { title: "What credits buy", points } }) }];
}

const CODE_CHANGES: PlanLine = {
  text: "Code changes",
  more: {
    title: "Tuti AI keeps up with what you ship",
    points: [
      "Rewrites help articles that went stale",
      "Marks feedback you shipped complete, and tells everyone who asked",
      "Adds what customers will notice to your next changelog entry",
      "You approve, or it goes live after a review window",
    ],
  },
};

/** Code changes, on the plans that include it. */
const codeChanges = (plan: PlanKey) => (planIncludes(plan, "codeChanges") ? [CODE_CHANGES] : []);

const boards = (plan: PlanKey): PlanLine => {
  const limit = boardLimit(plan);
  return { text: limit === null ? "Unlimited boards" : `Up to ${limit} boards` };
};

const articles = (plan: PlanKey): PlanLine => {
  const limit = articleLimit(plan);
  return { text: limit === null ? "Unlimited articles" : `Up to ${number(limit)} published articles` };
};

/** "7 days of inbox history": how far back closed conversations and AI conversations show (none without plans: all of it). */
const history = (plan: PlanKey): PlanLine[] => {
  const days = historyDays(plan);
  return days === null ? [] : [{ text: `${days} days of inbox history` }];
};

/** "1,000 emails a month to your users": support replies, "it shipped" and changelog emails (emailsPerMonth; changelog emails only from an own domain where the server offers one: EP5). */
const emails = (plan: PlanKey): PlanLine => {
  const limit = emailsPerMonth(plan);
  return { text: limit === null ? "No monthly email limit" : `${number(limit)} emails a month to your users` };
};

const versions = (plan: PlanKey): PlanLine => {
  const kept = articleVersionsKept(plan);
  return { text: kept === 1 ? "1 version kept per help article" : `${kept} versions kept per help article` };
};

/** A plan's name and price as a card shows them: null for a plan not sold either way. */
function shown(plan: PlanKey): Pick<PricingPlan, "name" | "price"> {
  const { name, price } = planDisplay(plan);
  return { name, price: price.month === null && price.year === null ? null : price };
}

const seats = (plan: PlanKey): PlanLine => {
  const limit = teamLimit(plan);
  return { text: limit === null ? "Unlimited team members" : `${limit} team ${limit === 1 ? "member" : "members"}` };
};

/** Reporting's line: "Reporting, up to a month", "…up to 90 days" or "…every range"; none on a plan without it. */
const reporting = (plan: PlanKey): PlanLine[] => {
  if (!planIncludes(plan, "reporting")) {
    return [];
  }
  const days = reportingDays(plan);
  return [{ text: days === null ? "Reporting, every range" : days === 31 ? "Reporting, up to a month" : `Reporting, up to ${days} days` }];
};

/** A feature's line where the plan includes it. Email from the team's domain (support replies and changelog emails, which go only from it there) only where the server has support email and a provider for projects' email (as Settings → Inbox › Email offers it). */
const feature = (plan: PlanKey, name: PlanFeature, text: string): PlanLine[] =>
  planIncludes(plan, name) && (name !== "emailDomain" || (process.env.SUPPORT_EMAIL_DOMAIN?.trim() && projectEmailSender())) ? [{ text }] : [];

// The plans shown: a hidden one (a default nobody picks) is left off, and the first shown lists everything.
const shownPlans = () => listedPlans().filter((plan) => !planTerms(plan).hidden);

/**
 * The plans the billing file lists, as the pricing page shows them (and Settings → Billing compares them), cheapest first:
 * the first lists everything, each next one what it has more of ("Everything in Pro, plus:"). Server only: it reads the
 * server's settings.
 */
export function pricingPlans(): PricingPlan[] {
  const plans = shownPlans();
  return plans.map((plan, index) => {
    const previous = plans[index - 1];
    // Its lines that the plan before it doesn't have (all of them on the first).
    const more = (lines: (plan: PlanKey) => PlanLine[]) => {
      const own = lines(plan);
      const before = previous ? lines(previous).map(({ text }) => text) : [];
      return own.filter(({ text }) => !before.includes(text));
    };
    const { name, price } = shown(plan);
    const { extras, featured } = planTerms(plan);
    const isDefault = plan === defaultPlanKey();
    return {
      key: plan.toLowerCase(),
      name,
      price,
      // A plan's credits come with its paid invoices: none on one sold by quote.
      highlights: [...codeChanges(plan), ...(isDefault ? credits(plan, freeCredits(), "to start") : price ? credits(plan, planCredits(plan), "a month") : [])],
      ...(previous && { intro: `Everything in ${planDisplay(previous).name}, plus:` }),
      features: [
        ...(previous ? [] : [{ text: "Unlimited end users" }]),
        ...more((key) => [seats(key)]),
        ...(previous ? [] : [{ text: "Help center, roadmap and changelog" }, { text: "Unlimited feedback posts" }]),
        ...more((key) => [boards(key)]),
        ...more((key) => [articles(key)]),
        ...more(history),
        ...more((key) => [emails(key)]),
        ...more((key) => feature(key, "customDomain", "Your own domain")),
        ...more((key) => feature(key, "emailDomain", "Support and changelog emails from your own domain")),
        ...more((key) => [versions(key)]),
        ...more(reporting),
        ...more((key) => feature(key, "privatePortal", "A private help center, with reader groups")),
        ...more((key) => feature(key, "sitePath", "Your help center under a path of your site")),
        ...extras.map((text) => ({ text })),
      ],
      // A plan without prices is free where it's the default, and otherwise sold by quote.
      ...(price === null && !isDefault
        ? { byQuote: true, cta: { label: "Contact us", href: `mailto:${SALES_EMAIL}?subject=${encodeURIComponent(`Tuti ${name}`)}` } }
        : // With a free trial, signing up starts one: every plan sold starts with it.
          { cta: { label: price === null ? "Start free" : trialTerms() ? "Start free trial" : `Start with ${name}`, href: "/app/auth/sign-up" } }),
      ...(featured && { featured }),
    };
  });
}

/** What a plan has, as numbers and yes/no, for tuti.so's comparison table. Limits: null is no limit. */
export type PlanFacts = {
  /** Credits each paid month gives; null where AI isn't paid with credits or the plan gets none a month (free, by quote). */
  credits: number | null;
  /** The credits a free default plan starts with (the config file's credits.free), once; null elsewhere or where there are none. */
  startCredits: number | null;
  /** About how many Tuti AI answers, and changes it checks (where the plan has Code changes), those credits pay for. */
  creditsBuy: { answers: number; changes: number | null } | null;
  articles: number | null;
  versions: number;
  boards: number | null;
  emails: number | null;
  historyDays: number | null;
  team: number | null;
  /** Tuti AI answers run: AI isn't paid with credits, the plan comes with some, or it's sold by quote (its credits agreed with it). */
  aiAnswers: boolean;
  /** The yes/no features the table compares, by the same rules as the cards (email from your domain needs SES and a support email domain). */
  features: Record<"customDomain" | "sitePath" | "privatePortal" | "codeChanges" | "aiTuning" | "emailDomain", boolean>;
  /** The billing file's extra lines ("Priority support"), the plan's and the plans' before it. */
  extras: string[];
};

/** Each plan pricingPlans() shows, in its order, as PlanFacts. Server only. */
export function planFacts(): PlanFacts[] {
  const plans = shownPlans();
  const has = (plan: PlanKey, name: PlanFeature) => feature(plan, name, name).length > 0;
  return plans.map((plan, index) => {
    const priced = shown(plan).price !== null;
    const credits = creditsEnabled() && priced ? planCredits(plan) : null;
    const start = plan === defaultPlanKey() ? freeCredits() : (credits ?? 0);
    // A plan sold by quote has its credits agreed with it, so AI comes with it.
    const byQuote = !priced && plan !== defaultPlanKey();
    // Tuti AI's answers and its checks of code changes both spend credits, so they come together.
    const ai = !creditsEnabled() || start > 0 || (credits ?? 0) > 0 || byQuote;
    return {
      credits,
      startCredits: creditsEnabled() && plan === defaultPlanKey() && start > 0 ? start : null,
      // Not even one answer's worth: nothing to estimate (as Billing's lines leave it out).
      creditsBuy: credits && about(credits, ANSWER_COST) >= 1 ? { answers: about(credits, ANSWER_COST), changes: changesFor(plan, credits) } : null,
      articles: articleLimit(plan),
      versions: articleVersionsKept(plan),
      boards: boardLimit(plan),
      emails: emailsPerMonth(plan),
      historyDays: historyDays(plan),
      team: teamLimit(plan),
      aiAnswers: ai,
      features: {
        customDomain: has(plan, "customDomain"),
        sitePath: has(plan, "sitePath"),
        privatePortal: has(plan, "privatePortal"),
        codeChanges: ai && has(plan, "codeChanges"),
        aiTuning: has(plan, "aiTuning"),
        emailDomain: has(plan, "emailDomain"),
      },
      extras: [...new Set(plans.slice(0, index + 1).flatMap((key) => planTerms(key).extras))],
    };
  });
}

/** pricingPlans() with each plan's facts (planFacts()), as tuti.so's pricing page and Billing's cards show them. Server only. */
export function plansWithFacts(): (PricingPlan & { facts: PlanFacts })[] {
  const facts = planFacts();
  return pricingPlans().map((plan, index) => ({ ...plan, facts: facts[index]! }));
}

/** Tuti's pricing page (apps/marketing), where the app is Tuti's cloud: every feature, plan by plan. Null elsewhere, where none is. */
export const pricingPage = () => (appUrl().hostname === "tuti.so" ? new URL("/pricing", appUrl()).href : null);

/** The "Powered by tuti" add-on's price a month (and a month billed yearly), and the free trial's length: null where not offered. */
export const pricingTerms = () => ({ badgePerMonth: badgePerMonth("month"), badgeYearPerMonth: badgePerMonth("year"), trialDays: trialTerms()?.days ?? null });

/** Enterprise, beside the plans: by quote. */
export const ENTERPRISE = {
  features: ["SAML single sign-on for your team", "Audit logs", "An SLA", "Invoices"],
  cta: { label: "Contact us", href: `mailto:${SALES_EMAIL}?subject=${encodeURIComponent("Tuti Enterprise")}` },
};
