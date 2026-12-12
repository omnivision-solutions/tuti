import { type Prisma, prisma } from "@tuti/db";
import type { Ses } from "@tuti/shared/ses";

import { withEmailDomainLocks } from "./email-domains";

/**
 * The headers that send a project's email under its Amazon SES tenant, set up before its first email: by the domain
 * it's from (docs/plan.md, Email providers, EP4), the tenant every project's mail from the default address shares, or
 * the project's own for mail from its own domain (`teamDomain`). Each is made suppressing hard bounces alone (`createTenant`),
 * with the domain's identity and the configuration set associated, since SES refuses mail naming a tenant they aren't
 * associated with. Reached through `emailProvider` (email-provider.ts). Each step is safe to repeat, so a setup that failed
 * halfway is finished by the next email. Its tags come back on SES's events: the project (for its rates and pause rules,
 * apps/web/src/server/email-events.ts, which stay per project on the shared tenant too) and, on a reply from the support
 * inbox, `email=reply` (the events that mark the reply's message).
 */
export async function sesTenantHeaders(
  api: Ses,
  projectId: string,
  domain: string,
  teamDomain?: string | null,
  email: "reply" | "other" = "other",
): Promise<Record<string, string>> {
  const tenant = api.tenant(teamDomain ? projectId : null);
  // The identity of the domain it's from. Kept, on the project, with the tenant and identities set up for its last email
  // (their ARNs name the account and region too): another domain or tenant, or another SES account or region, sets it
  // up again, and so does a value a release before EP4 wrote (its tenant has another name).
  const identities = [api.identityArn(teamDomain ?? domain)];
  const setUp = [tenant, ...identities].join(" ");
  const current = async (db: Prisma.TransactionClient) => (await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { sesTenant: true } })).sesTenant;
  if ((await current(prisma)) !== setUp) {
    // Not while the team's domain is being removed (SES won't delete an identity a tenant uses).
    await withEmailDomainLocks([projectId], async (tx) => {
      if ((await current(tx)) === setUp) {
        return;
      }
      await api.createTenant(tenant);
      // Every call settled before failing: a failed one mustn't leave the others retrying after the job is done.
      const associated = await Promise.allSettled([...identities, api.configurationSetArn].map((arn) => api.associate(tenant, arn)));
      const failed = associated.find((result) => result.status === "rejected");
      if (failed) {
        throw failed.reason;
      }
      await tx.project.update({ where: { id: projectId }, data: { sesTenant: setUp } });
    });
  }
  return {
    "X-SES-TENANT": tenant,
    "X-SES-CONFIGURATION-SET": api.configurationSet,
    "X-SES-MESSAGE-TAGS": `project=${projectId}${email === "reply" ? ", email=reply" : ""}`,
  };
}
