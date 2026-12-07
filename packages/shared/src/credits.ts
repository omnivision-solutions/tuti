import { config } from "./config";

/**
 * Credits (docs/plan.md, AI usage per project): on Tuti's cloud, projects pay for AI with prepaid credits. Off unless
 * the config file's credits.enabled, so a self-hosted server's AI is as unlimited as its own keys.
 */
export function creditsEnabled(): boolean {
  return config().credits.enabled;
}

const FEATURES = ["Tuti AI answers", "Ask a person summaries", "inbox drafts and summaries", "changelog drafts", "Code changes", "Verify", "AI images"];

/**
 * Everything that spends credits, as one phrase for the out-of-credits banner and the credits emails: with `emails`, for
 * a project whose emails past its plan's allowance spend them too (emailsSpendCredits).
 */
export function creditFeatures(emails = false): string {
  const all = emails ? [...FEATURES, "emails past the plan's monthly allowance"] : FEATURES;
  return `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
}

/** Credits a dollar paid buys (credits.perTopupDollar). */
export const creditsPerTopupDollar = () => config().credits.perTopupDollar;

/** Credits a dollar of model cost spends (credits.perUsageDollar). */
export const creditsPerUsageDollar = () => config().credits.perUsageDollar;

/** Credits each email past the plan's monthly allowance spends (credits.perEmail). */
export const creditsPerEmail = () => config().credits.perEmail;

/** Credits each website page read through Firecrawl spends (credits.perWebsitePage). */
export const creditsPerWebsitePage = () => config().credits.perWebsitePage;

/** Whole days a top-up's credits last (credits.topupExpiryDays); null: for good (0). */
export function topupExpiryDays(): number | null {
  return config().credits.topupExpiryDays || null;
}

/** Below this balance owners and admins are emailed that credits are running low (credits.low); 0 emails only once they're out. */
export const lowCreditsAt = () => config().credits.low;

/** Credits every project is given once (credits.free), lasting like a top-up. */
export const freeCredits = () => config().credits.free;

/** Top-ups through Stripe Checkout: with credits on, STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET (the webhook's signing secret). */
export function topupsEnabled(): boolean {
  return creditsEnabled() && Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET);
}
