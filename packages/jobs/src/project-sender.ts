import { prisma } from "@tuti/db";
import type { SmtpLogin } from "@tuti/email";
import { planIncludes, plansEnabled } from "@tuti/shared";

import { sendsFrom, stepsAtSender } from "./email-domains";
import { emailProvider } from "./email-provider";
import { mailSubdomain, oldFormRefused, onHost, projectAddress } from "./mail-subdomain";

export type ProjectSender = { from?: string; replyTo?: string; headers?: Record<string, string>; smtp?: SmtpLogin };

/**
 * Who a project's own emails to its users come from (docs/plan.md, Support inbox, item 13): "shipped",
 * portal sign-in links and password resets, "<name> gave you access". From `"<Project>" <<name>@<SUPPORT_EMAIL_DOMAIN>>`
 * where the project's address is on the host (Email providers, EP7), else `<updates@<name>.<SUPPORT_EMAIL_DOMAIN>>`
 * (or `updates@` the team's own domain once the provider has it
 * verified, on a plan with it), over the provider's SMTP login and under the project's tenant there (`emailProvider`), Reply-To the project's support address
 * when its inbox is on and the Inbox product isn't off (so answers land there), else `replyTo` as before. Without SUPPORT_EMAIL_DOMAIN,
 * nothing changes: EMAIL_FROM and `replyTo`. Spread into sendEmail.
 */
export async function projectSender(projectId: string, replyTo?: string): Promise<ProjectSender> {
  const domain = process.env.SUPPORT_EMAIL_DOMAIN?.trim().toLowerCase();
  if (!domain) {
    return { replyTo };
  }
  const [project, subdomain] = await Promise.all([
    prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { name: true, plan: true, supportInbox: true, productsOff: true, emailDomain: { select: { domain: true, verifiedAt: true, keys: stepsAtSender() } } },
    }),
    mailSubdomain(projectId),
  ]);
  const provider = emailProvider();
  const own = sendsFrom(project.emailDomain) && provider.domains && planIncludes(project.plan, "emailDomain") ? project.emailDomain!.domain : null;
  const refused = !own && oldFormRefused(projectId, subdomain);
  if (refused) {
    throw new Error(refused);
  }
  return {
    from: `"${project.name.replace(/["\\\r\n]/g, "")}" <${own ? `updates@${own}` : onHost(subdomain) ? `${subdomain}@${domain}` : `updates@${subdomain}.${domain}`}>`,
    replyTo: project.supportInbox && !project.productsOff.includes("INBOX") ? projectAddress(subdomain, domain) : replyTo,
    ...(await provider.sending(projectId, domain, own)),
  };
}

/**
 * Whether a project's news (its "shipped" emails) waits: while its email is paused (its bounces or
 * complaints went over, packages/jobs/src/email-limits.ts), as its replies do. Sign-in links never
 * wait (people need to sign in).
 */
export async function projectEmailWaits(projectId: string): Promise<boolean> {
  // Only where projects are paused at all: a server that stops selling plans lets them all go.
  if (!plansEnabled()) {
    return false;
  }
  const { emailPausedAt } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { emailPausedAt: true } });
  return !!emailPausedAt;
}
