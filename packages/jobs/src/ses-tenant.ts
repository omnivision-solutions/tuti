import { type Prisma, prisma } from "@tuti/db";
import type { Ses } from "@tuti/shared/ses";

import { withEmailDomainLocks } from "./email-domains";

/**
 * The Amazon SES tenant a project's email is sent under, set up before its first email: by the domain
 * it's from (docs/plan.md, Email providers, EP4), the tenant every project's mail from the default address shares, or
 * the project's own for mail from its own domain (`teamDomain`). Each is made suppressing hard bounces alone (`createTenant`),
 * with the domain's identity and the configuration set associated, since SES refuses mail naming a tenant they aren't
 * associated with. Reached through `emailProvider` (email-provider.ts). Each step is safe to repeat, so a setup that failed
 * halfway is finished by the next email.
 */
export async function sesTenant(api: Ses, projectId: string, domain: string, teamDomain?: string | null): Promise<string> {
  const tenant = api.tenant(teamDomain ? projectId : null);
  // The identity of the domain it's from, kept on the project with its tenant (their ARNs name the account and region
  // too): another domain, or another SES account or region, sets it up again, and so does a value a release before EP4
  // wrote (its tenant has another name). A line per tenant the project sends under, the shared one and its own, so mail
  // switching between them (an inbox-off answer from the default address between replies from its own domain) sets each up once.
  const identities = [api.identityArn(teamDomain ?? domain)];
  // A team's domain's line names its row too (its token, new each time it's added): one removed and added back, by a
  // release that leaves the project's lines as they are (the release before, for a further domain), is set up again.
  const row = teamDomain ? await domainToken(teamDomain) : null;
  const setUp = [tenant, ...identities, ...(row ? [row] : [])].join(" ");
  const current = async (db: Prisma.TransactionClient) =>
    ((await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { sesTenant: true } })).sesTenant ?? "").split("\n");
  if (!(await current(prisma)).includes(setUp)) {
    // Not while the team's domain is being removed (SES won't delete an identity a tenant uses).
    await withEmailDomainLocks([projectId], async (tx) => {
      const lines = await current(tx);
      if (lines.includes(setUp)) {
        return;
      }
      await api.createTenant(tenant);
      // Every call settled before failing: a failed one mustn't leave the others retrying after the job is done.
      const associated = await Promise.allSettled([...identities, api.configurationSetArn].map((arn) => api.associate(tenant, arn)));
      const failed = associated.find((result) => result.status === "rejected");
      if (failed) {
        throw failed.reason;
      }
      // The other of this release's two tenants kept, and the project's own tenant's other domains (a kind of its mail can
      // go from each, EP9, so mail switching between them sets each up once); this one's earlier setup, and any a release before wrote, replaced.
      const other = api.tenant(teamDomain ? null : projectId);
      const kept = lines.filter((line) => line.split(" ")[0] === other || (teamDomain && line.split(" ")[0] === tenant));
      await tx.project.update({ where: { id: projectId }, data: { sesTenant: [...kept, setUp].join("\n") } });
    });
  }
  return tenant;
}

const domainToken = async (domain: string) => {
  const [first, further] = await Promise.all([
    prisma.emailDomain.findUnique({ where: { domain }, select: { token: true } }),
    prisma.projectEmailDomain.findUnique({ where: { domain }, select: { token: true } }),
  ]);
  return (first ?? further)?.token ?? null;
};
