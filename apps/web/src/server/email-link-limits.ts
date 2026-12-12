import { createHmac } from "node:crypto";

import { type Prisma, prisma } from "@tuti/db";
import { type EmailBlocked, emailBlocks, lockProject } from "@tuti/jobs";
import { log } from "@tuti/shared";

import { auth } from "@/server/auth/auth";
import { clientKey, trustedClientIp } from "@/lib/client-ip";
import { hashSecret } from "@/server/auth/portal-handoff";
import {
  BLOCKED_ADDRESS_LINKS_PER_DAY,
  SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR,
  SIGN_IN_LINKS_PER_CLIENT_PER_HOUR,
  SIGN_IN_LINKS_PER_PORTAL_PER_HOUR,
} from "@/lib/sign-in-link";

/**
 * Counts a request for an emailed link (a portal sign-in link or a password reset
 * link) against the hourly limits, which both kinds share: per address on any
 * host, per visitor, and per site (a portal, or the app host when `projectId` is
 * null). Returns the new sign_in_link row's id, an error to show, or no id when
 * the visitor, or for links the site, is over its limit (which isn't shown: send nothing, answer as usual).
 *
 * `emails` is who the request emails: the address (the default), nobody (a reset for an
 * address with no account: counted against the address all the same, so the answer can't
 * tell, but not against the site, so requests that send nothing can't use it up), or the
 * team (a conversation started with the address, never verified: counted against the address
 * on this site only, so it can't use up the address's own links elsewhere). `language`: the page's it was asked on, for
 * an email sent later from the row (a password reset's).
 *
 * An address on the project's block list (docs/plan.md EP2) gets no link after a bounce for good, and after a complaint
 * BLOCKED_ADDRESS_LINKS_PER_DAY a day at most, per address and per visitor on the site (anyone can type an address), so
 * a complaint never shuts them out of a portal for good. Over it, quietly: send nothing, answer as usual.
 */
export async function countEmailedLink(
  projectId: string | null,
  email: string,
  requestHeaders: Headers,
  emails: "address" | "nobody" | "team" = "address",
  language: string | null = null,
): Promise<{ error: string } | { id: string | null }> {
  const emailHash = hashSecret(emails === "team" ? `${projectId}:${email}` : email);
  const client = await clientHash(requestHeaders);
  const since = new Date(Date.now() - 60 * 60 * 1000);
  // Kept an hour; a link to a blocked address a day, for its daily limit.
  const day = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await prisma.signInLink.deleteMany({ where: { OR: [{ createdAt: { lt: day } }, { createdAt: { lt: since }, blocked: false }] } });
  return prisma.$transaction(async (tx) => {
    // One at a time per site, address and visitor (always in that order), so concurrent
    // requests can't overrun the limits together.
    if (projectId) {
      await lockProject(tx, projectId);
    } else {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(3, 0)`;
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(1, hashtext(${emailHash}))`;
    if (client) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(2, hashtext(${client}))`;
    }
    const [byAddress, byClient, bySite] = await Promise.all([
      tx.signInLink.count({ where: { emailHash, createdAt: { gt: since } } }),
      client ? tx.signInLink.count({ where: { clientHash: client, createdAt: { gt: since } } }) : 0,
      tx.signInLink.count({ where: { projectId, sent: true, createdAt: { gt: since } } }),
    ]);
    if (byAddress >= SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR) {
      return { error: "We've sent a lot of emails to this address in the last hour. Try again later." };
    }
    // Before the site's limit, so one visitor can't use it up for everyone.
    if (byClient >= SIGN_IN_LINKS_PER_CLIENT_PER_HOUR) {
      return { id: null };
    }
    // Quiet for links: only requests that send count toward it, so an error would tell whether this one would have.
    // A conversation's answer tells nothing of the kind, so it says why.
    if (bySite >= SIGN_IN_LINKS_PER_PORTAL_PER_HOUR) {
      return emails === "team" ? { error: "This site has sent a lot of emails in the last hour. Try again later." } : { id: null };
    }
    const blocked = projectId && emails === "address" ? (await emailBlocks(projectId, [email], tx)).get(email.toLowerCase()) : undefined;
    if (blocked && !(await blockedLinkAllowed(tx, projectId!, blocked, emailHash, client, day))) {
      // Counted all the same (sending nothing), so the hourly limit answers as it does for any address: it can't tell
      // whether this one is blocked, nor whether it has an account.
      await tx.signInLink.create({ data: { projectId, emailHash, clientHash: client, sent: false, language, blocked: true } });
      return { id: null };
    }
    return tx.signInLink.create({ data: { projectId, emailHash, clientHash: client, sent: emails !== "nobody", language, blocked: !!blocked }, select: { id: true } });
  });
}

/**
 * Whether a link may go to an address on the project's block list: never after a bounce for good; after a complaint, while
 * the day's links to it, and the visitor's to blocked addresses on the portal, are under the limit.
 */
async function blockedLinkAllowed(tx: Prisma.TransactionClient, projectId: string, blocked: EmailBlocked, emailHash: string, client: string | null, day: Date) {
  if (blocked === "bounce") {
    return false;
  }
  const [byAddress, byClient] = await Promise.all([
    tx.signInLink.count({ where: { projectId, emailHash, blocked: true, sent: true, createdAt: { gt: day } } }),
    client ? tx.signInLink.count({ where: { projectId, clientHash: client, blocked: true, sent: true, createdAt: { gt: day } } }) : 0,
  ]);
  return byAddress < BLOCKED_ADDRESS_LINKS_PER_DAY && byClient < BLOCKED_ADDRESS_LINKS_PER_DAY;
}

let warnedNoIpHeader = false;
let warnedBadIp = false;

/**
 * Who's asking, for the per-visitor limit: an HMAC of their IP address (an IPv6 address's /64, keyed with the
 * auth secret, so the stored hash can't be matched against a list of addresses), read
 * only from TRUSTED_IP_HEADER, a header the proxy sets. Without it there's no
 * per-visitor limit: X-Forwarded-For and the like can be anything the visitor sends.
 */
export async function clientHash(requestHeaders: Headers): Promise<string | null> {
  const header = process.env.TRUSTED_IP_HEADER?.trim();
  if (!header) {
    if (!warnedNoIpHeader) {
      warnedNoIpHeader = true;
      log.warn("TRUSTED_IP_HEADER is not set: emailed sign-in and password reset links have no per-visitor limit");
    }
    return null;
  }
  const ip = trustedClientIp(requestHeaders);
  if (!ip) {
    return null;
  }
  // One visitor per IPv4 address or IPv6 /64.
  const key = clientKey(ip);
  if (!key) {
    if (!warnedBadIp) {
      warnedBadIp = true;
      log.warn("TRUSTED_IP_HEADER doesn't hold an IP address: no per-visitor limit for such requests", { header });
    }
    return null;
  }
  return createHmac("sha256", (await auth.$context).secret).update(key).digest("hex");
}
