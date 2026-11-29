import { prisma } from "@tuti/db";
import { creditBalance, emailsThisMonth, lockPlanLicense, releasePlanLicense } from "@tuti/jobs";
import { creditsEnabled } from "@tuti/shared";
import { z } from "zod";

import { endBadgeWithLicense } from "../subscriptions";
import { defineOperation, OperationError } from "./define";
import { person } from "./team";

/** Settings → Billing's own read and its license's Unassign. Internal: the page's, not the API's. */

const grantOutput = z.object({ id: z.string(), source: z.enum(["FREE", "TOPUP", "PLAN", "MANUAL"]), credits: z.number(), remaining: z.number(), expiresAt: z.string().nullable() });

/**
 * Internal: Settings → Billing: the plan as stored (its trial, subscription and add-on), the plan license on the project,
 * this month's emails, the credits (the balance, each grant that can still be spent, a license's month's apart), and
 * the notes that name a plan's grants ("Pro plan", "Starter trial").
 */
export const getBillingSettings = defineOperation({
  name: "settings.billing",
  title: "Get the billing",
  summary: "Settings → Billing: the plan, its license, this month's emails, and the credits with what gave each.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "admin",
  input: z.object({}),
  output: z.object({
    plan: z.object({
      plan: z.string().nullable(),
      planInterval: z.string().nullable(),
      planStatus: z.string().nullable(),
      planPeriodEnd: z.string().nullable(),
      planEndsAt: z.string().nullable(),
      badgeAddOn: z.boolean(),
      trialEndsAt: z.string().nullable(),
      planLicense: z.object({ id: z.string(), source: z.string(), revokedAt: z.string().nullable(), creditsThrough: z.string().nullable() }).nullable(),
    }),
    emails: z
      .object({ emails: z.number(), limit: z.number().nullable(), left: z.number().nullable(), until: z.string().nullable(), perEmail: z.number().nullable(), held: z.boolean() })
      .nullable(),
    balance: z.number(),
    grants: z.array(grantOutput),
    /** A license's credits for its month (they end with it): This month's, spent ones too. */
    monthly: z.array(z.object({ id: z.string(), credits: z.number(), remaining: z.number() })),
    /** A plan's grant's note, by its id, where Tuti wrote one. */
    titles: z.record(z.string(), z.string()),
  }),
  run: async ({ projectId }) => {
    const [{ balance, grants }, plan, emails] = await Promise.all([
      creditsEnabled() ? creditBalance(projectId) : { balance: 0, grants: [] },
      prisma.project.findUniqueOrThrow({
        where: { id: projectId },
        select: {
          plan: true,
          planInterval: true,
          planStatus: true,
          planPeriodEnd: true,
          planEndsAt: true,
          badgeAddOn: true,
          trialEndsAt: true,
          planLicense: { select: { id: true, source: true, revokedAt: true, creditsThrough: true } },
        },
      }),
      emailsThisMonth(projectId),
    ]);
    // The license's month while it runs: over and the next not given yet (the hourly job late), there's none.
    const license = plan.planLicense;
    const until = emails && license && !license.revokedAt && license.creditsThrough && license.creditsThrough > new Date() ? license.creditsThrough : null;
    const monthly =
      until && creditsEnabled()
        ? (
            await prisma.creditGrant.findMany({ where: { projectId, planLicenseId: license!.id, kind: "AI", expiresAt: until }, select: { id: true, credits: true, remaining: true } })
          ).map((grant) => ({ id: grant.id, credits: grant.credits.toNumber(), remaining: grant.remaining.toNumber() }))
        : [];
    const planGrants = grants.filter((grant) => grant.source === "PLAN" && !monthly.some(({ id }) => id === grant.id)).map(({ id }) => id);
    const titles = Object.fromEntries(
      (await prisma.creditGrant.findMany({ where: { id: { in: planGrants }, note: { not: "" } }, select: { id: true, note: true } })).map(({ id, note }) => [id, note]),
    );
    return {
      plan,
      emails,
      balance,
      grants: grants.map(({ id, source, credits, remaining, expiresAt }) => ({ id, source, credits, remaining, expiresAt })),
      monthly,
      titles,
    };
  },
});

/**
 * Internal: Settings → Billing's Unassign on the project's plan license: the project is back on its own plan (the
 * default, or its trial's), and an add-on bought with the license ends with it. Owners and admins of the project
 * (a license whose holder left the team, or that was revoked, mustn't keep it from buying a plan); Account → Licenses
 * is its holder's own way.
 */
export const unassignPlanLicense = defineOperation({
  name: "planLicenses.unassign",
  title: "Unassign the plan license",
  summary: "Take the plan license off the project: it's back on its own plan.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  input: z.object({ licenseId: z.string().max(100) }),
  output: z.object({}),
  run: async ({ actor, projectId }, { licenseId }) => {
    person(actor, "unassigns a license");
    await prisma.$transaction(
      async (tx) => {
        // That project's license only, should it have moved since the page loaded.
        if (!(await lockPlanLicense(tx, licenseId)) || !(await tx.planLicense.count({ where: { id: licenseId, projectId } }))) {
          throw new OperationError(409, "moved", "This license isn't on this project any more. Reload the page.");
        }
        await releasePlanLicense(tx, licenseId);
      },
      // As assigning and unassigning from Account → Licenses wait for the license's row.
      { timeout: 35_000 },
    );
    await endBadgeWithLicense(projectId);
    return {};
  },
});
