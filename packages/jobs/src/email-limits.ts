import { Prisma, prisma, TRANSACTION_WAIT_MS } from "@tuti/db";
import { emailConfigured, emailLimitEmail, sendEmail } from "@tuti/email";
import { config, creditsEnabled, creditsPerEmail, emailsSpendCredits, freeCredits, lowCreditsAt, effectivePlan, emailsPerMonth, listedPlans, log, monthlyEmailLimit, planDisplay, type PlanKey, plansEnabled, trialEmailAllowance, trialTerms, upgradeFor } from "@tuti/shared";

import { balanceIn, chargeCredits, emailIfCreditsLow, giveBackCredits, giveFreeCreditsIn, grantCredits, toCredits } from "./credits";
import { grantLicenseCredits } from "./plan-licenses";
import { lockProject } from "./running-draft";

/** In its first week on a server selling plans, a project sends this many emails a day at most. */
export const NEW_PROJECT_EMAILS_PER_DAY = 200;
const NEW_FOR_MS = 7 * 24 * 60 * 60_000;

/** Today, UTC, as `project_email_day` keeps it. */
const today = (now: Date) => new Date(now.toISOString().slice(0, 10));

/** Whether the cap applies on this server at all: one selling plans, emailing from projects' addresses. */
const capping = () => plansEnabled() && !!process.env.SUPPORT_EMAIL_DOMAIN?.trim();

/** The calendar month (UTC) `now` is in, as `project_email_month` keeps it (its first day), and the next one's. */
const monthOf = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
/**
 * When what a new project's daily cap held is due: a minute past tomorrow's start (UTC), when the cap has reset. Never a
 * month's first instant, which marks what the monthly limit holds (dueAgain), so the two stay apart (a resume drops one).
 */
export const tomorrow = (now: Date) => new Date(today(now).getTime() + 24 * 60 * 60_000 + 60_000);
export const nextMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));

/**
 * A project's emails to its users each month (monthlyEmailLimit: its plan's emailsPerMonth, or a trial's allowance;
 * null: no limit). On a plan license (docs/plan.md, Plan licenses) they're email credits (credit_grant, kind EMAIL): the
 * month's allowance is given once per license month (its creditsThrough), to whichever project the license is on when
 * it's first needed, lasting the month, so moving a license to another project gives no more emails until its next
 * month; each email takes one. Otherwise they're counted against the limit each calendar month (UTC), so a plan or trial
 * that changes mid-month holds email at the new limit at once.
 */
type Sender = { plan: PlanKey; trialEndsAt: Date | null; planLicense: { id: string; revokedAt: Date | null; creditsThrough: Date | null } | null };
const SENDER = { plan: true, trialEndsAt: true, planLicense: { select: { id: true, revokedAt: true, creditsThrough: true } } } as const;

/** The project's license that gives its plan (assigned, not revoked), or null. */
const licenseOf = (project: Sender) => (project.planLicense && !project.planLicense.revokedAt ? project.planLicense : null);

/** Grants of `licenseId`'s email credits that still count at `now`. */
const licenseGrants = (licenseId: string, now: Date) => Prisma.sql`
  "planLicenseId" = ${licenseId} AND "kind" = 'EMAIL' AND ("expiresAt" IS NULL OR "expiresAt" > ${now})`;

/**
 * Emails past the included ones (the month's limit, or a license month's email credits) spend the project's shared
 * credits (the AI's, bought with top-ups) at credits.perEmail, on a plan that can buy them:
 * with credits on (from the config file, which the worker reads too: not the Stripe keys, which only the web app has),
 * on a plan of its own (bought, or a license's: SENDER reads the plan as stored), never the
 * default (free) plan, whose email waits at its limit, nor a free trial of another (its credits are given, not bought). Never on credit: one the
 * balance can't pay waits, as at the limit. The included ones stay apart, so AI use never takes them.
 */
const spendsCredits = (project: Sender) => emailsSpendCredits(project.plan);

/**
 * Pays for one email past the included ones with the project's credits (spendsCredits), counted apart (paidEmails), in
 * `tx` under the project's lock (chargeIn's): the credits it was charged and the balance left, or null when it can't pay.
 */
async function payForEmail(tx: Prisma.TransactionClient, projectId: string, project: Sender, now: Date): Promise<{ credits: number; after: number } | null> {
  if (!spendsCredits(project)) {
    return null;
  }
  const credits = toCredits(creditsPerEmail());
  // Its free credits first, if it hasn't had them (the same row, in this transaction).
  await giveFreeCreditsIn(tx, projectId);
  const balance = await balanceIn(tx, projectId);
  if (balance.lt(credits)) {
    return null;
  }
  await chargeCredits(tx, projectId, credits);
  await tx.$executeRaw`
    INSERT INTO "project_email_month" ("projectId", "month", "paidEmails", "paidCredits")
    VALUES (${projectId}, ${monthOf(now)}, 1, ${credits})
    ON CONFLICT ("projectId", "month") DO UPDATE SET "paidEmails" = "project_email_month"."paidEmails" + 1,
      "paidCredits" = "project_email_month"."paidCredits" + EXCLUDED."paidCredits"`;
  // It covered any debt too (the balance is net of it): what's left is the balance less the charge.
  return { credits: credits.toNumber(), after: balance.minus(credits).toNumber() };
}

/**
 * Of `projectIds`, those whose next email past the included ones would be paid (payForEmail), read without paying: on a
 * plan of their own, with the credits for one. One query for the lot (a server's capped projects can be many).
 */
async function canPayForEmails(projectIds: string[], now: Date): Promise<Set<string>> {
  if (!creditsEnabled() || projectIds.length === 0) {
    return new Set();
  }
  // The plan as stored (a raw read: no trial's plan), and the balance as balanceIn reads it, with the free credits a
  // project hasn't been given yet: payForEmail gives them before it pays.
  const rows = await prisma.$queryRaw<{ id: string; plan: string | null; balance: number }[]>`
    SELECT p."id", p."planKey" AS "plan",
      (COALESCE((SELECT SUM(g."remaining") FROM "credit_grant" g
        WHERE g."projectId" = p."id" AND g."kind" = 'AI' AND g."remaining" > 0 AND (g."expiresAt" IS NULL OR g."expiresAt" > ${now})), 0)
        - p."aiCreditDebt"
        + CASE WHEN p."freeCreditsGrantedAt" IS NULL THEN ${freeCredits()}::numeric ELSE 0 END)::float8 AS "balance"
    FROM "project" p WHERE p."id" = ANY(${projectIds})`;
  const perEmail = toCredits(creditsPerEmail()).toNumber();
  return new Set(rows.filter((row) => emailsSpendCredits(row.plan) && row.balance >= perEmail).map(({ id }) => id));
}

/** Takes one of the license's email credits, from one grant (its soonest-expiring with one left), in `tx`: false when none is left. */
async function takeEmailCredit(tx: Prisma.TransactionClient, licenseId: string, now: Date): Promise<boolean> {
  // A take at once may empty the grant picked: then the next is tried, while any has credits left (each miss is a grant
  // another emptied, so it ends).
  for (;;) {
    const taken = await tx.$queryRaw<unknown[]>`
      UPDATE "credit_grant" SET "remaining" = "remaining" - 1
      WHERE "remaining" >= 1 AND "id" = (
        SELECT "id" FROM "credit_grant" WHERE ${licenseGrants(licenseId, now)} AND "remaining" >= 1
        ORDER BY "expiresAt" ASC NULLS LAST, "id" ASC LIMIT 1 FOR UPDATE)
      RETURNING 1`;
    if (taken.length > 0) {
      return true;
    }
    if ((await tx.creditGrant.count({ where: { planLicenseId: licenseId, kind: "EMAIL", remaining: { gte: 1 }, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } })) === 0) {
      return false;
    }
  }
}

/** The license's email credits left, and those its month gives once they're first needed (0 once given). */
async function licenseEmails(licenseId: string, through: Date | null, limit: number, now: Date, db: Prisma.TransactionClient = prisma): Promise<{ left: number; due: number }> {
  const grants = await db.creditGrant.findMany({ where: { planLicenseId: licenseId, kind: "EMAIL", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { credits: true, remaining: true, expiresAt: true } });
  const left = Math.floor(grants.reduce((sum, grant) => sum + grant.remaining.toNumber(), 0));
  // Its plan's allowance, less what the month gave already (a license upgraded mid-month gives the difference); a month
  // not started yet (the license-credits job hasn't run since it was assigned, or since its last month ended) starts
  // when its emails are first needed, with the whole allowance.
  const given = grants.filter((grant) => grant.expiresAt?.getTime() === through?.getTime()).reduce((sum, grant) => sum + grant.credits.toNumber(), 0);
  const due = through && through > now ? Math.max(0, limit - given) : limit;
  return { left, due };
}

/** Whether the license's month gives email credits now (licenseEmails' `due`): its month over or not started, or more owed after an upgrade. */
const monthDue = async (license: NonNullable<ReturnType<typeof licenseOf>>, limit: number, now: Date, db: Prisma.TransactionClient = prisma) =>
  !license.creditsThrough || license.creditsThrough <= now || (await licenseEmails(license.id, license.creditsThrough, limit, now, db)).due > 0;

/** Gives the license's project its month's email credits (licenseEmails' `due`), under the license's lock. */
async function grantLicenseEmails(projectId: string, licenseId: string, now: Date) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM plan_license WHERE id = ${licenseId} FOR UPDATE`;
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: SENDER });
    const license = licenseOf(project);
    const limit = monthlyEmailLimit(project, now);
    // Only into a started month (the caller starts it first): a grant always ends with its month.
    if (license?.id !== licenseId || limit === null || !license.creditsThrough || license.creditsThrough <= now) {
      return;
    }
    const { due } = await licenseEmails(licenseId, license.creditsThrough, limit, now, tx);
    if (due > 0) {
      const name = planDisplay(effectivePlan(project.plan, project.trialEndsAt, now)).name;
      await grantCredits(projectId, "PLAN", due, { kind: "EMAIL", expiresAt: license.creditsThrough, note: `${name} license`, planLicenseId: licenseId }, tx);
    }
  });
}

/** The license's month's email credits, given at `now` (its month started first where it's over or hasn't begun), license-first and outside any charge's transaction. */
async function grantLicenseMonth(projectId: string, license: NonNullable<ReturnType<typeof licenseOf>>, now: Date) {
  if (!license.creditsThrough || license.creditsThrough <= now) {
    await grantLicenseCredits(license.id, now);
  }
  await grantLicenseEmails(projectId, license.id, now);
}

/**
 * How long a charge or give-back waits (its transaction under the project's lock): a project's go one at a time, so a
 * burst of its emails (a changelog's rows, replies and comment emails at once) queues behind the lock, longer than
 * Prisma's defaults (2 s for a connection, 5 s in all) allow.
 */
const CHARGE_WAIT = { maxWait: Math.max(10_000, TRANSACTION_WAIT_MS), timeout: 30_000 };

/** A charge's transaction rolled back: the email waits (`held`, `limit`: the month's limit, whose team is told), its row was lost, or the license's month is due first (`grant`). */
class Undone extends Error {
  constructor(readonly why: "held" | "limit" | "lost" | "grant") {
    super(why);
  }
}

/**
 * One email's charge, in `tx`: the project's lock first, before its month's row or any credit grant (every charge and
 * give-back takes it so, so a project's go one at a time and never wait on each other the other way round). Throws
 * Undone to roll the transaction back: nothing is charged then (the daily cap's refusal included). `granted`: the
 * license's month was given just before, so its being due again doesn't roll back twice.
 */
async function chargeIn(tx: Prisma.TransactionClient, projectId: string, now: Date, granted: boolean): Promise<{ claim: EmailClaim; low: boolean }> {
  await lockProject(tx, projectId);
  const { createdAt, emailPausedAt, ...sender } = await tx.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { createdAt: true, emailPausedAt: true, ...SENDER },
  });
  // Paused since the run began (it checks each email, so one paused mid-run stops there).
  if (capping() && emailPausedAt) {
    throw new Undone("held");
  }
  const limit = monthlyEmailLimit(sender, now);
  const license = limit === null ? null : licenseOf(sender);
  const month = monthOf(now);
  // Paid with the project's credits (payForEmail, counted there), past the included ones.
  let paid: { credits: number; after: number } | null = null;
  if (license && !(await takeEmailCredit(tx, license.id, now))) {
    // None left while the license's month is due (read at this transaction's time, never an earlier check's): its
    // month comes first, so neither purchased credits nor a held run stand in for it.
    if (!granted && (await monthDue(license, limit!, now, tx))) {
      throw new Undone("grant");
    }
    paid = await payForEmail(tx, projectId, sender, now);
    if (!paid) {
      throw new Undone("limit");
    }
  }
  // Counted on every plan (Billing shows it); limited here where there's a limit and no license (whose credits limit it).
  const countLimit = license ? null : limit;
  const counted = paid ? [{ emails: 0 }] : await tx.$queryRaw<{ emails: number }[]>`
    INSERT INTO "project_email_month" ("projectId", "month", "emails")
    SELECT ${projectId}, ${month}, 1 WHERE ${countLimit}::int IS NULL OR ${countLimit}::int > 0
    ON CONFLICT ("projectId", "month") DO UPDATE SET "emails" = "project_email_month"."emails" + 1
    WHERE ${countLimit}::int IS NULL OR "project_email_month"."emails" < ${countLimit}::int
    RETURNING "emails"`;
  if (counted.length === 0) {
    paid = await payForEmail(tx, projectId, sender, now);
    if (!paid) {
      // None left, nor credits to pay for it: this email waits, and the team hears (once a month). Never on the claim that
      // takes the last one, which the daily cap or its send may still give back.
      throw new Undone("limit");
    }
  }
  if (capping() && now.getTime() - createdAt.getTime() < NEW_FOR_MS) {
    const claimed = await tx.$queryRaw<unknown[]>`
      INSERT INTO "project_email_day" ("projectId", "day", "claimed") VALUES (${projectId}, ${today(now)}, 1)
      ON CONFLICT ("projectId", "day") DO UPDATE SET "claimed" = "project_email_day"."claimed" + 1
      WHERE "project_email_day"."claimed" < ${NEW_PROJECT_EMAILS_PER_DAY}
      RETURNING 1`;
    // Not sent after all: rolled back, the month's count and the license's credit with it.
    if (claimed.length === 0) {
      throw new Undone("held");
    }
  }
  // Only once it's out or under credits.low: a batch's every email above it skips emailIfCreditsLow's reads.
  return { claim: { month, paid: paid?.credits ?? null }, low: !!paid && (paid.after <= 0 || paid.after < lowCreditsAt()) };
}

/**
 * Takes one of a project's emails to its users from its limits, before it's sent: false when none is left (it waits
 * until more come), or the project's email is paused. The limits are for what a project sends its users (support
 * replies, "shipped" and changelog emails; sign-in links, invitations and the team's own email never wait), on a server
 * selling plans: its month's emails (above), and in its first week NEW_PROJECT_EMAILS_PER_DAY a day, so a new project's
 * spam reaches only so many before its bounces and complaints show. Taken in one transaction under the project's lock
 * (chargeIn), so sends at once can't pass it together. Every email is counted in its calendar month (Billing shows it).
 * The first email the month's limit holds tells the project's owners and admins. What it took (`included`, or `paid`
 * with credits: payForEmail), for releaseProjectEmail; null when it waits. `now`: a time, or a clock read once before
 * the charge's transaction and once in it (chargeProjectEmail).
 */
export async function claimProjectEmail(projectId: string, now: Date | (() => Date) = () => new Date()): Promise<EmailClaim | null> {
  const charged = await chargeProjectEmail(projectId, now);
  return typeof charged === "string" ? null : charged;
}

/**
 * claimProjectEmail, with `within` run in the charge's own transaction once it's charged (a changelog row put in flight
 * with its charge stored, EP8): false from it rolls the charge back ("lost"). "held" when the email waits.
 * A license's month due (its credits run to a date past, or a grant owed after an upgrade) is given before the
 * transaction and outside it, license-first; one found due only in the transaction (its time read there) rolls it back
 * without charging, is given then, outside any transaction, and the charge is tried again once, at that same time. The
 * owners' limit and low-credits emails go after the commit.
 */
export async function chargeProjectEmail(
  projectId: string,
  now: Date | (() => Date) = () => new Date(),
  within?: (tx: Prisma.TransactionClient, claim: EmailClaim) => Promise<boolean>,
): Promise<EmailClaim | "held" | "lost"> {
  const clock = typeof now === "function" ? now : () => now;
  if (!plansEnabled()) {
    const claim = { month: monthOf(clock()), paid: null };
    if (!within) {
      return claim;
    }
    // As with a charge: false from it rolls back what it wrote.
    return prisma
      .$transaction(async (tx) => {
        if (!(await within(tx, claim))) {
          throw new Undone("lost");
        }
      })
      .then(
        () => claim,
        (error: unknown) => {
          if (error instanceof Undone) {
            return "lost" as const;
          }
          throw error;
        },
      );
  }
  const sender = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: SENDER });
  const before = clock();
  const limit = monthlyEmailLimit(sender, before);
  const license = limit === null ? null : licenseOf(sender);
  if (license && (await licenseEmails(license.id, license.creditsThrough, limit!, before)).left === 0 && (await monthDue(license, limit!, before))) {
    await grantLicenseMonth(projectId, license, before);
  }
  let at: Date | null = null;
  const attempt = (granted: boolean) =>
    prisma.$transaction(async (tx) => {
      at ??= clock();
      const charged = await chargeIn(tx, projectId, at, granted);
      if (within && !(await within(tx, charged.claim))) {
        throw new Undone("lost");
      }
      return charged;
    }, CHARGE_WAIT);
  let charged: { claim: EmailClaim; low: boolean } | Undone;
  try {
    charged = await attempt(false);
  } catch (error) {
    if (!(error instanceof Undone)) {
      throw error;
    }
    charged = error;
  }
  if (charged instanceof Undone && charged.why === "grant") {
    const fresh = licenseOf(await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: SENDER }));
    if (fresh) {
      await grantLicenseMonth(projectId, fresh, at!);
    }
    try {
      charged = await attempt(true);
    } catch (error) {
      if (!(error instanceof Undone)) {
        throw error;
      }
      charged = error;
    }
  }
  if (charged instanceof Undone) {
    if (charged.why === "limit") {
      await tellEmailLimit(projectId, at!);
    }
    return charged.why === "lost" ? "lost" : "held";
  }
  if (charged.low) {
    await emailIfCreditsLow(projectId).catch((error: unknown) => log.error("Emailing that credits are low failed", { projectId, error }));
  }
  return charged.claim;
}

/**
 * What claimProjectEmail took for an email: the calendar month (UTC) it was counted in, its first day, and one of the
 * included ones (`paid` null) or one paid with the project's credits (`paid`: what it was charged). Given back against
 * that month, whenever the send fails.
 */
export type EmailClaim = { month: Date; paid: number | null };

/**
 * Gives back an email claimProjectEmail took (`claim`: counted in its month, even once the next has begun) when it wasn't
 * sent after all (nobody to send it to, sent by another run, or the send failed): the month's count is what was sent, and
 * on a license, its email credit comes back (to a grant of the license's that took one, so never one a refund emptied).
 * The first week's daily cap keeps it (it errs low). A paid one gives its credits back to the month it was charged in,
 * whatever the rate is now (giveBackCredits). Under the project's lock, taken first, as every charge takes it; in `tx`
 * where given (a changelog row's release, its stored charge cleared in the same transaction), else its own.
 */
export async function releaseProjectEmail(projectId: string, claim: EmailClaim, tx?: Prisma.TransactionClient) {
  if (!plansEnabled()) {
    return;
  }
  const giveBack = async (tx: Prisma.TransactionClient) => {
    await lockProject(tx, projectId);
    if (claim.paid !== null) {
      const credits = toCredits(claim.paid);
      const month = claim.month;
      const row = await tx.projectEmailMonth.findUnique({ where: { projectId_month: { projectId, month } }, select: { paidEmails: true, paidCredits: true } });
      if (!row || row.paidEmails === 0 || row.paidCredits.lt(credits)) {
        return;
      }
      await tx.projectEmailMonth.update({ where: { projectId_month: { projectId, month } }, data: { paidEmails: { decrement: 1 }, paidCredits: { decrement: credits } } });
      await giveBackCredits(tx, projectId, credits);
      return;
    }
    await tx.projectEmailMonth.updateMany({ where: { projectId, month: claim.month, emails: { gt: 0 } }, data: { emails: { decrement: 1 } } });
    // A license's credit goes back to a grant that still counts now (one that's ended since gives nothing).
    const now = new Date();
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: SENDER });
    const license = monthlyEmailLimit(project, now) === null ? null : licenseOf(project);
    if (!license?.creditsThrough) {
      return;
    }
    // To the license's month's grant first, else its last month's (in the hour both count, the email may have taken one
    // of that's); never what a refund took back. A give-back at once may fill the grant picked: then the next is tried,
    // while any has room (each miss is a grant another filled, so it ends).
    for (;;) {
      const given = await tx.$executeRaw`
        UPDATE "credit_grant" SET "remaining" = "remaining" + 1
        WHERE "remaining" + 1 <= "credits" - "takenBack" AND "id" = (
          SELECT "id" FROM "credit_grant"
          WHERE ${licenseGrants(license.id, now)} AND "remaining" + 1 <= "credits" - "takenBack"
          ORDER BY CASE WHEN "expiresAt" = ${license.creditsThrough} THEN 0 ELSE 1 END, "expiresAt" ASC NULLS LAST, "id" ASC LIMIT 1 FOR UPDATE)`;
      if (given > 0) {
        return;
      }
      const room = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM "credit_grant" WHERE ${licenseGrants(license.id, now)} AND "remaining" + 1 <= "credits" - "takenBack" LIMIT 1`;
      if (room.length === 0) {
        return;
      }
    }
  };
  await (tx ? giveBack(tx) : prisma.$transaction(giveBack, CHARGE_WAIT));
}

/**
 * How many emails a project sent its users this calendar month (UTC), its plan's monthly allowance (`limit`, null: no
 * limit), and how many more it can send now (`left`: on a license, its email credits and those its month gives once
 * they're needed; otherwise the limit less what the month sent; null without a limit), and on a license when its month
 * ends (`until`). Null without plans.
 */
export async function emailsThisMonth(projectId: string, now = new Date()): Promise<EmailsThisMonth | null> {
  const month = await includedEmails(projectId, now);
  if (!month) {
    return null;
  }
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: SENDER });
  const perEmail = spendsCredits(project) ? creditsPerEmail() : null;
  return { ...month, perEmail, held: month.left === 0 && !(await canPayForEmails([projectId], now)).has(projectId) };
}

/**
 * emailsThisMonth, and what one past the included ones costs (`perEmail`, in credits: null where they wait instead), and
 * whether email waits now (`held`: none left, nor credits to pay for one).
 */
export type EmailsThisMonth = { emails: number; limit: number | null; left: number | null; until: Date | null; perEmail: number | null; held: boolean };

async function includedEmails(projectId: string, now: Date): Promise<{ emails: number; limit: number | null; left: number | null; until: Date | null } | null> {
  if (!plansEnabled()) {
    return null;
  }
  const [project, row] = await Promise.all([
    prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: SENDER }),
    prisma.projectEmailMonth.findUnique({ where: { projectId_month: { projectId, month: monthOf(now) } }, select: { emails: true, paidEmails: true } }),
  ]);
  // Every email sent: the included ones (what the limit counts) and those paid with credits.
  const included = row?.emails ?? 0;
  const emails = included + (row?.paidEmails ?? 0);
  const limit = monthlyEmailLimit(project, now);
  const license = limit === null ? null : licenseOf(project);
  if (limit === null) {
    return { emails, limit, left: null, until: null };
  }
  if (!license) {
    return { emails, limit, left: Math.max(0, limit - included), until: null };
  }
  const { left, due } = await licenseEmails(license.id, license.creditsThrough, limit, now);
  return { emails, limit, left: left + due, until: license.creditsThrough };
}

/**
 * Whether a project's email to its users waits for more: it has a limit, nothing left this month (its license's month),
 * and no credits to pay for more.
 */
export async function monthlyLimitReached(projectId: string, now = new Date()): Promise<boolean> {
  return (await emailsThisMonth(projectId, now))?.held === true;
}

/**
 * When what a run held should be due again: when the cap that held it resets, so the safety nets (which look back only
 * a day or two, and leave capped projects out till then) find it then. Next month's first day where the monthly limit
 * held it (taken once that month comes, or before where the project has room again, after an upgrade), tomorrow (UTC)
 * where a new project's daily cap did, and now otherwise (a pause, whose resume lets it go or drops it).
 */
export async function dueAgain(projectId: string, now = new Date()): Promise<Date> {
  const paused = pausing() && (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { emailPausedAt: true } })).emailPausedAt;
  if (paused) {
    return now;
  }
  if (await monthlyLimitReached(projectId, now)) {
    return nextMonth(now);
  }
  return (await cappedProjects(now)).includes(projectId) ? tomorrow(now) : now;
}

/**
 * The due dates the monthly limit holds email to (dueAgain): next month's first day, this month's, and the year before's.
 * The safety nets take these whenever they're due (and next month's once the project has room), not only within their
 * short look-back, so what waited for a month that has since reset is never left behind.
 */
export const heldDueDates = (now = new Date()) =>
  Array.from({ length: 14 }, (_, back) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1 - back, 1)));

/**
 * The projects whose email to their users waits for more (monthlyLimitReached): those without a license whose month's
 * count reached their limit, and those on a license with no email credits left nor due.
 */
export async function monthCappedProjects(now = new Date()): Promise<string[]> {
  const limits = [...listedPlans().map(emailsPerMonth), trialTerms()?.emails ?? null].filter((limit) => limit !== null);
  const [months, licensed] = await Promise.all([
    limits.length > 0
      ? prisma.projectEmailMonth.findMany({
          where: { month: monthOf(now), emails: { gte: Math.min(...limits) }, project: { OR: [{ planLicense: null }, { planLicense: { revokedAt: { not: null } } }] } },
          select: { projectId: true, emails: true, project: { select: { plan: true, trialEndsAt: true } } },
        })
      : [],
    // Licenses with no email credits left: capped unless their month gives more (it hasn't given its plan's whole
    // allowance, as after an upgrade, or hasn't started).
    prisma.$queryRaw<{ projectId: string; plan: string; started: boolean; given: number }[]>`
      SELECT l."projectId", l."plan", (l."creditsThrough" IS NOT NULL AND l."creditsThrough" > ${now}) AS "started",
        COALESCE((SELECT SUM(g."credits") FROM "credit_grant" g WHERE g."planLicenseId" = l."id" AND g."kind" = 'EMAIL' AND g."expiresAt" = l."creditsThrough"), 0)::float8 AS "given"
      FROM "plan_license" l
      WHERE l."projectId" IS NOT NULL AND l."revokedAt" IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM "credit_grant" g
          WHERE g."planLicenseId" = l."id" AND g."kind" = 'EMAIL' AND g."remaining" >= 1 AND (g."expiresAt" IS NULL OR g."expiresAt" > ${now}))`,
  ]);
  const capped = months
    .filter(({ emails, project }) => {
      const limit = monthlyEmailLimit(project, now);
      return limit !== null && emails >= limit;
    })
    .map(({ projectId }) => projectId);
  // A licensed project's plan is its license's.
  const held = licensed.filter(({ plan, started, given }) => {
    const limit = emailsPerMonth(plan);
    // A month not started yet starts when its emails are first needed; none ever come on a plan sending none.
    return limit !== null && (limit === 0 || (started && given >= limit));
  });
  // Less those whose credits pay for more (payForEmail).
  const full = [...capped, ...held.map(({ projectId }) => projectId)];
  const paying = await canPayForEmails(full, now);
  return full.filter((projectId) => !paying.has(projectId));
}

/** The projects whose email waits: new ones whose daily cap is used up today, and any whose month's limit is. */
export async function cappedProjects(now = new Date()): Promise<string[]> {
  if (!plansEnabled()) {
    return [];
  }
  const days = capping()
    ? await prisma.projectEmailDay.findMany({
        where: { day: today(now), claimed: { gte: NEW_PROJECT_EMAILS_PER_DAY }, project: { createdAt: { gt: new Date(now.getTime() - NEW_FOR_MS) } } },
        select: { projectId: true },
      })
    : [];
  return [...new Set([...days.map((d) => d.projectId), ...(await monthCappedProjects(now))])];
}

/**
 * Tells a project's owners and admins, once a month, that it reached its plan's monthly email limit: what waits, until
 * when, and the plan with more room. Claimed before sending, and best-effort: it never throws, and a failed send isn't
 * tried again this month.
 */
export async function tellEmailLimit(projectId: string, now: Date) {
  try {
    await tellEmailLimitOnce(projectId, now);
  } catch (error) {
    // Best-effort: the team's notice never holds up or costs their users' email.
    log.error("Telling a team that its project reached its monthly email limit failed", { projectId, error });
  }
}

async function tellEmailLimitOnce(projectId: string, now: Date) {
  if (!emailConfigured() || !process.env.APP_URL) {
    return;
  }
  // On a license, once per license month too (it spans two calendar months): not if told since its month's emails came.
  const held = licenseOf(await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: SENDER }));
  const since = held?.creditsThrough && (await prisma.creditGrant.findFirst({ where: { planLicenseId: held.id, kind: "EMAIL", expiresAt: held.creditsThrough }, select: { createdAt: true } }));
  if (since && (await prisma.projectEmailMonth.count({ where: { projectId, limitToldAt: { gte: since.createdAt } } })) > 0) {
    return;
  }
  // Once a calendar month; on a license, once a license month, so a second one this calendar month is told too.
  const told = await prisma.$queryRaw<unknown[]>`
    INSERT INTO "project_email_month" ("projectId", "month", "limitToldAt") VALUES (${projectId}, ${monthOf(now)}, ${now})
    ON CONFLICT ("projectId", "month") DO UPDATE SET "limitToldAt" = EXCLUDED."limitToldAt"
    WHERE "project_email_month"."limitToldAt" IS NULL OR "project_email_month"."limitToldAt" < ${since ? since.createdAt : null}::timestamp
    RETURNING 1`;
  if (told.length === 0) {
    return;
  }
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { name: true, slug: true, ...SENDER, team: { where: { role: { in: ["OWNER", "ADMIN"] }, user: { emailVerified: true } }, select: { user: { select: { email: true } } } } },
  });
  const license = licenseOf(project);
  const email = emailLimitEmail({
    projectName: project.name,
    planName: planDisplay(effectivePlan(project.plan, project.trialEndsAt, now)).name,
    // The trial's own allowance is the limit: said as the trial's, not its plan's.
    trial: trialEmailAllowance(project, now) !== null,
    limit: monthlyEmailLimit(project, now) ?? 0,
    // A license's emails are its month's, wherever it is: this project may have sent none of them.
    license: Boolean(license),
    // When more come: the license's next month, or the calendar's.
    resets: (license?.creditsThrough ?? nextMonth(now)).toLocaleDateString("en", { month: "long", day: "numeric", timeZone: "UTC" }),
    // From its own plan (a trial's is the default), with its own limit (a trial's allowance, while it runs): the first plan
    // to buy with more room, which can be the trial's own plan. None on a license, which can't buy one.
    // On a plan that pays for more with credits (spendsCredits), what's missing is credits: buying them sends it now.
    upgrade: spendsCredits(project)
      ? `Past them, each email spends ${creditsPerEmail().toLocaleString("en")} credits, and this project doesn't have enough: buy credits on Billing to send it now.`
      : license
        ? ""
        : upgradeFor(project.plan, (plan) => (plan === project.plan ? monthlyEmailLimit(project, now) : emailsPerMonth(plan)), " for more."),
    url: `${new URL(process.env.APP_URL).origin}/app/${project.slug}/settings/billing`,
  });
  const sent = await Promise.allSettled(project.team.map(({ user }) => sendEmail({ to: user.email, ...email })));
  for (const result of sent) {
    if (result.status === "rejected") {
      log.error("Emailing a team that its project reached its monthly email limit failed", { projectId, error: result.reason });
    }
  }
}

const DAY_MS = 24 * 60 * 60_000;
/** Rates look back this many days, by the day each email was sent. */
const RATE_DAYS = 14;
/**
 * SES reviews an account at 5% bounces or 0.1% complaints: a project is paused at 30% of those. Bounces
 * once it has sent 100 (2 of 10 says little); complaints at 3 above the rate, or 5 at any rate.
 */
const MAX_BOUNCE_RATE = 0.015;
const MIN_SENT = 100;
const MAX_COMPLAINT_RATE = 0.0003;
const MIN_COMPLAINTS = 3;
const MAX_COMPLAINTS = 5;

/** Whether pausing applies: on a server selling plans, with an operator to resume a paused project. */
export const pausing = () => plansEnabled() && !!config().ownPortal.owner.trim();

/**
 * On a server selling plans, pauses a project's email to its users when its bounces or complaints
 * over the last two weeks pass the limits above, before they hurt everyone's delivery: its replies
 * and "shipped" emails wait (sign-in links still go) until the operator resumes it. Counted from the
 * day it was last resumed (resuming clears that day's counts so far, and nothing about emails sent
 * before it is counted: apps/web/src/server/email-events.ts). The
 * project's row is locked meanwhile, so a resume and other checks wait, and the totals read here are
 * the ones the pause is set on. The reason, when this call paused it; null otherwise.
 */
export async function pauseIfOverLimits(projectId: string, now = new Date()): Promise<string | null> {
  if (!pausing()) {
    return null;
  }
  return prisma.$transaction(async (tx) => {
    const [project] = await tx.$queryRaw<{ emailPausedAt: Date | null; emailResumedAt: Date | null }[]>`
      SELECT "emailPausedAt", "emailResumedAt" FROM "project" WHERE "id" = ${projectId} FOR UPDATE`;
    if (!project || project.emailPausedAt) {
      return null;
    }
    const since = Math.max(
      Date.parse(now.toISOString().slice(0, 10)) - (RATE_DAYS - 1) * DAY_MS,
      project.emailResumedAt ? Date.parse(project.emailResumedAt.toISOString().slice(0, 10)) : 0,
    );
    const { _sum } = await tx.projectEmailDay.aggregate({
      where: { projectId, day: { gte: new Date(since) } },
      _sum: { sent: true, bounced: true, complained: true },
    });
    const [sent, bounced, complained] = [_sum.sent ?? 0, _sum.bounced ?? 0, _sum.complained ?? 0];
    const reason =
      sent >= MIN_SENT && bounced / sent > MAX_BOUNCE_RATE
        ? `${((bounced / sent) * 100).toFixed(1)}% of emails bounced in the last 2 weeks (${bounced} of ${sent})`
        : complained >= MAX_COMPLAINTS || (complained >= MIN_COMPLAINTS && complained / Math.max(sent, 1) > MAX_COMPLAINT_RATE)
          ? `${complained} people marked emails as spam in the last 2 weeks`
          : null;
    if (reason) {
      await tx.project.update({ where: { id: projectId }, data: { emailPausedAt: now, emailPausedReason: reason, emailPauseToldAt: null } });
    }
    return reason;
  });
}
