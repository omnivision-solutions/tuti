import { type Prisma, prisma } from "@tuti/db";
import { applyPlanLicense, grantLicenseCredits, lockPlanLicense, lockProject, releasePlanLicense } from "@tuti/jobs";
import { onDefaultPlan } from "@tuti/shared";
import { z } from "zod";

import { verifyValue } from "@/lib/signed";

import { getSubscription, projectSubscriptions } from "../stripe";
import { badgeOnly, endBadgeWithLicense } from "../subscriptions";
import { type Actor, defineOperation, OperationError } from "./define";
import { person } from "./team";

/**
 * Plan licenses (docs/plan.md, Plan licenses; packages/jobs/src/plan-licenses.ts): an account's licenses, each assigned to
 * at most one project its owner owns or administers, and a project with at most one. Licenses belong to a person, not a
 * project: internal, and people only, so a project's API key can't move its creator's licenses.
 */

const userOf = (actor: Actor) => (actor as Extract<Actor, { kind: "user" }>).userId;

/** Internal: Account → Licenses: the account's licenses, and the projects one can go on (owned or administered, without one). */
export const getAccountLicenses = defineOperation({
  name: "account.licenses",
  title: "List your licenses",
  summary: "The signed-in account's plan licenses, with the project each is on, and the projects one can be assigned to.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "account",
  input: z.object({}),
  output: z.object({
    licenses: z.array(
      z.object({
        id: z.string(),
        source: z.string(),
        externalKey: z.string(),
        plan: z.string(),
        revoked: z.boolean(),
        project: z.object({ slug: z.string(), name: z.string(), badgeAddOn: z.boolean() }).nullable(),
      }),
    ),
    projects: z.array(z.object({ slug: z.string(), name: z.string() })),
  }),
  run: async ({ actor }) => {
    const userId = userOf(actor);
    const [licenses, memberships] = await Promise.all([
      prisma.planLicense.findMany({
        where: { userId },
        orderBy: [{ claimedAt: "asc" }, { id: "asc" }],
        select: { id: true, source: true, externalKey: true, plan: true, revokedAt: true, project: { select: { slug: true, name: true, badgeAddOn: true } } },
      }),
      prisma.teamMember.findMany({
        where: { userId, role: { in: ["OWNER", "ADMIN"] } },
        orderBy: { createdAt: "asc" },
        select: { project: { select: { slug: true, name: true, planLicense: { select: { id: true } } } } },
      }),
    ]);
    return {
      licenses: licenses.map(({ revokedAt, ...license }) => ({ ...license, revoked: revokedAt !== null })),
      // Those it can go on: the ones without a license.
      projects: memberships.flatMap(({ project: { planLicense, ...project } }) => (planLicense ? [] : [project])),
    };
  },
});

/** Stripe's statuses for a subscription that will never charge again. */
const ENDED = new Set(["canceled", "incomplete_expired"]);

/**
 * Whether any subscription Tuti started for the project can still charge (not canceled or expired): an unpaid one, a bank
 * debit still processing, one bought again since. Refused when Stripe can't say, so a license never lands on a project still paying.
 */
async function stillCharging(projectId: string, recorded: string | null): Promise<boolean> {
  if (!process.env.STRIPE_SECRET_KEY) {
    return false;
  }
  try {
    // Stripe's search lags by up to a minute; the subscription the webhook recorded last is read directly.
    // ponytail: two subscriptions started within the same minute could still hide one; a list per customer fixes that.
    const found = await projectSubscriptions(projectId);
    const last = recorded && !found.some(({ id }) => id === recorded) ? [await getSubscription(recorded)] : [];
    // One holding only the "Powered by tuti" add-on goes with a license (syncSubscription).
    return [...found, ...last].some((subscription) => !ENDED.has(subscription.status) && !badgeOnly(subscription));
  } catch {
    throw new OperationError(503, "stripe_unavailable", "We couldn't check this project's plan with Stripe. Try again in a minute.");
  }
}

/** Takes the change in a transaction holding the license's row, if `userId` holds it. */
async function change(userId: string, licenseId: string, run: (tx: Prisma.TransactionClient) => Promise<void>) {
  await prisma.$transaction(
    async (tx) => {
      if (!(await lockPlanLicense(tx, licenseId)) || !(await tx.planLicense.count({ where: { id: licenseId, userId } }))) {
        throw new OperationError(404, "not_found", "That license isn't on your account");
      }
      await run(tx);
    },
    // Assigning asks Stripe (up to 15s) while it holds the locks.
    { timeout: 35_000 },
  );
}

/**
 * "Assign" a license on the account to a project its holder owns or administers: the project's plan is the license's
 * from now on, and it gets the plan's credits for the month. Refused while the license is on another project or
 * revoked, while the project has a license, and while it pays for a plan through Stripe (cancel that first, so nobody
 * pays twice) or has a plan set by hand.
 */
export const assignPlanLicense = defineOperation({
  name: "planLicenses.assign",
  title: "Assign a plan license",
  summary: "Put one of the signed-in person's plan licenses on the project: its plan is the license's from now on.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "admin",
  errors: [404, 409, 503],
  input: z.object({ licenseId: z.string().max(100) }),
  output: z.object({}),
  run: async ({ actor, projectId }, { licenseId }) => {
    await change(person(actor, "assigns a license"), licenseId, async (tx) => {
      const license = await tx.planLicense.findUniqueOrThrow({ where: { id: licenseId }, select: { projectId: true, revokedAt: true } });
      if (license.projectId === projectId) {
        return;
      }
      if (license.revokedAt) {
        throw new OperationError(409, "revoked", "This license was revoked by where it came from, so it gives no plan");
      }
      if (license.projectId) {
        throw new OperationError(409, "on_another_project", "This license is on another project. Unassign it there first.");
      }
      // Stripe's webhook's lock for the project (syncSubscription), then its row, in the webhook's order: a subscription
      // starting now waits, and then finds the license. Stripe is asked before the row is locked (its calls take seconds,
      // and the row's lock would hold up every post, vote and message written for the project); the webhook's lock keeps
      // what it read from changing meanwhile.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(6, hashtext(${projectId}))`;
      const paying = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { planStatus: true, stripeSubscriptionId: true } });
      if (paying.planStatus === null && (await stillCharging(projectId, paying.stripeSubscriptionId))) {
        throw new OperationError(409, "still_charging", "This project has a Stripe subscription that can still be paid (a payment that failed or is processing). Contact support to cancel it, then assign the license.");
      }
      await lockProject(tx, projectId);
      // The plan as stored (trialEndsAt selected: see @tuti/db).
      const current = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { plan: true, planStatus: true, trialEndsAt: true, planLicense: { select: { id: true } } } });
      if (current.planLicense) {
        throw new OperationError(409, "has_license", "This project has a license already. Unassign it first.");
      }
      if (current.planStatus !== null) {
        throw new OperationError(409, "pays", "This project pays for a plan. Cancel it from Settings → Billing → Manage plan, and assign the license once it ends.");
      }
      if (!onDefaultPlan(current.plan)) {
        throw new OperationError(409, "has_plan", "This project has a plan already. Contact support to change it.");
      }
      await tx.planLicense.update({ where: { id: licenseId }, data: { projectId, assignedAt: new Date() } });
      await applyPlanLicense(tx, licenseId);
    });
    await grantLicenseCredits(licenseId);
    return {};
  },
});

/**
 * Account → Licenses' "Unassign": its holder takes the license off its project, which is back on its own plan (the
 * default, or its trial's). A project's owners and admins have Billing's (planLicenses.unassign).
 */
export const unassignAccountLicense = defineOperation({
  name: "account.unassignLicense",
  title: "Unassign your license",
  summary: "Take one of the signed-in account's plan licenses off its project: it's back on its own plan.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "account",
  errors: [404],
  input: z.object({ licenseId: z.string().max(100) }),
  output: z.object({}),
  run: async ({ actor }, { licenseId }) => {
    let from: string | null = null;
    await change(userOf(actor), licenseId, async (tx) => {
      from = (await tx.planLicense.findUniqueOrThrow({ where: { id: licenseId }, select: { projectId: true } })).projectId;
      await releasePlanLicense(tx, licenseId);
    });
    if (from) {
      await endBadgeWithLicense(from);
    }
    return {};
  },
});

/**
 * "Add to my account" on the redeem page: claims the license a claim names (claimToken: AppSumo's sign-in named it, an
 * hour ago at most) to the signed-in account, then on to Licenses to assign it. Refused when another account has it (each
 * license is one account's; support can move it), when it's revoked, or when its source hasn't told us of it yet.
 */
export const claimPlanLicense = defineOperation({
  name: "account.claimLicense",
  title: "Add a license to your account",
  summary: "Claim the plan license a redeem link names to the signed-in account.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "account",
  errors: [404, 409],
  input: z.object({ claim: z.string().max(2000) }),
  output: z.object({}),
  run: async ({ actor }, { claim }) => {
    const userId = userOf(actor);
    const [source, key] = verifyValue("plan-license-claim", claim) ?? [];
    if (!source || !key) {
      throw new OperationError(400, "expired", "This link has expired. Redeem the license from AppSumo again.");
    }
    const license = await prisma.planLicense.findUnique({ where: { source_externalKey: { source, externalKey: key } }, select: { id: true, userId: true, revokedAt: true } });
    if (!license) {
      throw new OperationError(404, "not_heard", "We haven't heard from AppSumo about this license yet. Try again in a minute.");
    }
    if (license.revokedAt) {
      throw new OperationError(409, "revoked", "This license was deactivated on AppSumo.");
    }
    if (license.userId !== userId) {
      // In one statement with the checks above (a refund or an upgrade's new key may have come since): still unclaimed,
      // not revoked, and still this key.
      const { count } = await prisma.planLicense.updateMany({ where: { id: license.id, source, externalKey: key, userId: null, revokedAt: null }, data: { userId, claimedAt: new Date() } });
      if (count === 0) {
        const now = await prisma.planLicense.findUnique({ where: { id: license.id }, select: { userId: true } });
        throw now?.userId && now.userId !== userId
          ? new OperationError(409, "claimed", "This license is on another Tuti account. Sign in to that one, or contact support.")
          : new OperationError(409, "changed", "This license changed on AppSumo just now. Redeem it from AppSumo again.");
      }
    }
    return {};
  },
});
