import { type Prisma, prisma } from "@tuti/db";

/** Why a project's email doesn't go to an address (docs/plan.md EP2): it marked one as spam, or it bounced for good. */
export type EmailBlocked = "complaint" | "bounce";

/**
 * Of `emails`, those on the project's block list (`email_block`), lowercase, each with why. Every send to a project's
 * users leaves them out, whichever provider sends; only a link someone asks for gets past a complaint
 * (apps/web/src/server/email-link-limits.ts).
 */
export async function emailBlocks(projectId: string, emails: string[], db: Prisma.TransactionClient = prisma): Promise<Map<string, EmailBlocked>> {
  if (emails.length === 0) {
    return new Map();
  }
  const rows = await db.emailBlock.findMany({ where: { projectId, email: { in: [...new Set(emails.map((email) => email.toLowerCase()))] } }, select: { email: true, reason: true } });
  // Unset: a complaint, as the release before wrote them.
  return new Map(rows.map((row) => [row.email, row.reason === "BOUNCE" ? "bounce" : "complaint"]));
}

/** Why replies aren't emailed to an address that bounced for good (a mistyped one, say), never shown as a complaint. */
export const BOUNCED_ADDRESS = "Their address doesn't take email (it bounced), so replies aren't emailed to it any more";
