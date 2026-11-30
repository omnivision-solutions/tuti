import { prisma } from "@tuti/db";
import { log } from "@tuti/shared";
import { z } from "zod";

import { isCloudInstallation, LICENSE_CLAIM } from "../license";
import { LICENSE_ID, licensePage, licensePrice } from "../license-sales";
import { createSubscriptionCheckout } from "../stripe";
import { defineOperation, OperationError } from "./define";

/**
 * Licence checkouts started a minute, across everyone: the page is public, so a flood of them can't use up
 * Stripe's rate limit, which plans and top-ups share. Over it, the buyer is asked to try again in a moment.
 * ponytail: counted per server process (tuti.so runs one web instance); a shared count once it runs several.
 */
const CHECKOUTS_PER_MINUTE = 20;
/** When the checkouts of the last minute started: a rolling minute, so no burst of twice the limit spans a reset. */
let checkouts: number[] = [];

function checkoutAllowed(now = Date.now()): boolean {
  checkouts = checkouts.filter((time) => now - time < 60_000);
  if (checkouts.length >= CHECKOUTS_PER_MINUTE) {
    return false;
  }
  checkouts.push(now);
  return true;
}

/** Where licences are sold without Stripe (as the page says). */
const LICENSE_EMAIL = "hello@tuti.so";
const LINK_BROKEN = "Open this page from your Tuti";
const NOT_NOW = "Couldn't open Stripe's checkout. Try again in a moment.";

/**
 * Internal: "Buy" on tuti.so/app/license (docs/plan.md, Licences), `access: "public"`: a Stripe Checkout page for the licence
 * of one project on one installation, billed each month or each year (`interval`). Anyone with the page may pay for it; what
 * they buy is named by the ids in the link "Get a licence" opened. The subscription carries both ids, and Stripe's webhook
 * turns the licence on once it's paid (server/subscriptions.ts). The link's `claim` (its installation's secret's hash) goes
 * with it, so only that installation can claim it. Never for Tuti's cloud itself, where hiding the badge is the add-on on a
 * paid plan.
 */
export const startLicenseCheckout = defineOperation({
  name: "licenseCheckout.start",
  title: "Start a licence's checkout",
  summary: "A Stripe Checkout page for a self-hosted installation's licence for one of its projects.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "public",
  errors: [404, 409, 429, 503],
  input: z.object({
    installation: z.string().regex(LICENSE_ID, LINK_BROKEN),
    // The project's id on that installation (not `project`, which names a project here).
    projectId: z.string().regex(LICENSE_ID, LINK_BROKEN),
    // A link from an older release has none.
    claim: z.string().regex(LICENSE_CLAIM, LINK_BROKEN).optional(),
    interval: z.enum(["month", "year"]),
  }),
  output: z.object({ url: z.string() }),
  run: async (_, { installation, projectId: project, claim, interval }) => {
    const price = licensePrice(interval);
    if (!price) {
      throw new OperationError(404, "not_sold", `To buy one, email ${LICENSE_EMAIL} with both IDs.`);
    }
    if (await isCloudInstallation(installation)) {
      throw new OperationError(409, "cloud", "Licences are for self-hosted Tuti");
    }
    const license = await prisma.license.findUnique({ where: { installationId_projectId: { installationId: installation, projectId: project } } });
    if (license?.active) {
      throw new OperationError(409, "licensed", "This project is licensed.");
    }
    if (!checkoutAllowed()) {
      log.warn("Licence checkouts over their limit a minute", { installation, project });
      throw new OperationError(429, "rate_limited", NOT_NOW);
    }
    // Back to the page with what the link said.
    const page = (extra?: Record<string, string>) => licensePage({ installation, project, ...(claim && { claim }) }, extra).toString();
    try {
      return await createSubscriptionCheckout({
        price,
        metadata: { licenseInstallation: installation, licenseProject: project, ...(claim && { licenseClaim: claim }) },
        description: `Tuti licence for project ${project} on installation ${installation}`,
        reference: installation,
        customer: null,
        email: null,
        successUrl: page({ paid: "1" }),
        cancelUrl: page(),
      }).then(({ url }) => ({ url }));
    } catch (error) {
      log.error("Couldn't start a licence's Stripe Checkout", { installation, project, error: String(error) });
      throw new OperationError(503, "stripe_unavailable", NOT_NOW);
    }
  },
});
