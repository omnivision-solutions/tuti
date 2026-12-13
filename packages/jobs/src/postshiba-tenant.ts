import { prisma } from "@tuti/db";
import { DKIM_SELECTOR, log, projectEmailDkimKey } from "@tuti/shared";
import type { PostShiba } from "@tuti/shared/postshiba";

import { spend } from "./email-domains";

/**
 * PostShiba's tenants by domain (docs/plan.md, Email providers, EP8): one every project's mail from the default address
 * shares, holding the server's own mail host, and a project's own, made with its first own domain and holding all of
 * them. Named by slug, so a server finds tenants made by hand before it (tuti.so's) and makes none twice.
 */
export const SHARED_TENANT = "tuti-projects";
export const ownTenant = (projectId: string) => `project-${projectId}`;

/** The project a tenant is the own one of, from its slug (null: the shared one, or one Tuti didn't name). */
export const tenantProject = (slug: string) => /^project-([a-z0-9]+)$/.exec(slug)?.[1] ?? null;

/** What's written down (`email_tenant`) for a tenant set up on the team and cluster the settings name, and with `host`, for its host. */
const recordName = (slug: string, host?: string) => `${process.env.POSTSHIBA_TEAM_ID}/${process.env.POSTSHIBA_CLUSTER_ID}/${slug}${host ? `@${host}` : ""}`;

/**
 * PostShiba refused an email from the server's host as unverified (it stopped verifying it: a DNS blip at its own check, a
 * changed PROJECT_EMAIL_DKIM_KEY): the host's record is forgotten, never the tenant's (no second login), so the next email
 * checks it again (`hostReady`, paced) and logs its records.
 */
export const hostLapsed = (host: string) => prisma.emailTenant.deleteMany({ where: { provider: "postshiba", name: recordName(SHARED_TENANT, host) } });

/**
 * A tenant set up for sending, its slug: made where PostShiba hasn't it, with the SMTP login its API sends need (the
 * password, shown once, isn't kept: Tuti sends through the API alone), and for the shared one, `host` (SUPPORT_EMAIL_DOMAIN)
 * added and verified. Written down once done (`email_tenant`) for the team and cluster it was done on, so it's done once
 * there, and again on another the settings name (a login is the cluster's, a tenant the team's); a step that failed is
 * done again by the next email. The login is one of the API's hourly domain calls (`spend`): none left, it waits for the
 * next hour. Every step finds what's there first, so a tenant, login or host made by hand is taken as it is.
 * ponytail: no lock, so two first emails at once can each make a login (harmless, one more call); a lock if that bites.
 */
export async function postShibaTenant(api: PostShiba, slug: string, host?: string): Promise<string> {
  const name = recordName(slug);
  // The host it carries is written down apart from the tenant (and its login): a server whose host changes
  // (SUPPORT_EMAIL_DOMAIN) has the new one added and verified, without a second login.
  const hostName = host && recordName(slug, host);
  const done = async (record: string) => !!(await prisma.emailTenant.findUnique({ where: { provider_name: { provider: "postshiba", name: record } } }));
  const made = await done(name);
  if (made && (!hostName || (await done(hostName)))) {
    return slug;
  }
  const id = await api.tenant(slug, slug === SHARED_TENANT ? "Projects on the default address" : `Project ${tenantProject(slug) ?? slug}`);
  if (host) {
    await hostReady(api, host, id);
  }
  if (!made) {
    if (!(await spend("postshiba", new Date(), false))) {
      throw new Error(`PostShiba's API calls for this hour are spent: the tenant ${slug} gets its login next hour`);
    }
    await api.createLogin(id);
  }
  await prisma.emailTenant.createMany({ data: [{ provider: "postshiba", name }, ...(hostName ? [{ provider: "postshiba", name: hostName }] : [])], skipDuplicates: true });
  return slug;
}

/** How often the host is checked again while it isn't verified, whatever number of emails (and processes) wait on it. */
const HOST_CHECK_EVERY_MS = 5 * 60_000;

/**
 * The host's next check claimed for this email (`at`), in the database so every process (the web app, the worker, a
 * deploy's second containers) shares the pacing: a row whose time is the last claim, taken over once it's old enough.
 * Its key is unique, so of emails claiming at once one gets it.
 */
const hostCheck = (host: string) => `${recordName(SHARED_TENANT, host)}#check`;
async function claimHostCheck(host: string, at: Date) {
  const name = hostCheck(host);
  await prisma.emailTenant.deleteMany({ where: { provider: "postshiba", name, createdAt: { lte: new Date(at.getTime() - HOST_CHECK_EVERY_MS) } } });
  return (await prisma.emailTenant.createMany({ data: [{ provider: "postshiba", name, createdAt: at }], skipDuplicates: true })).count > 0;
}

/**
 * The server's own mail host on the shared tenant, verified: added (signing with the server's key where it's set, else
 * PostShiba's own records), and checked again while it isn't, since PostShiba stops checking on its own after a few
 * minutes: every few minutes at most, each check one of the hourly domain calls (`spend`), so emails waiting on it
 * never use up what teams' domains need. Its records are logged for the operator while it isn't (docs/support-email.md).
 */
async function hostReady(api: PostShiba, host: string, tenantId: string) {
  let domain = await api.domain(host);
  if (domain && domain.tenant !== SHARED_TENANT) {
    throw new Error(`PostShiba has ${host} on its tenant ${domain.tenant}: move it to ${SHARED_TENANT}, which projects' email from the default address goes under`);
  }
  if (!domain) {
    // One of the hourly calls, as its checks and the tenant's login are.
    if (!(await spend("postshiba", new Date(), false))) {
      throw new Error(`PostShiba's API calls for this hour are spent: ${host} is added next hour`);
    }
    const key = projectEmailDkimKey();
    domain = (await api.addDomain(host, tenantId, key ? { selector: DKIM_SELECTOR, privateKey: key.privateKey } : undefined)) ?? (await api.domain(host))!;
  }
  if (!domain.sendingAllowed) {
    const at = new Date();
    const claimed = await claimHostCheck(host, at);
    if (!claimed || !(await spend("postshiba", at, false))) {
      // Not asked after all (the hourly calls spent): the claim let go, so an email once calls are left asks.
      if (claimed) {
        await prisma.emailTenant.deleteMany({ where: { provider: "postshiba", name: hostCheck(host), createdAt: at } });
      }
      throw new Error(`PostShiba hasn't verified ${host} yet, so projects' email from the default address can't go out`);
    }
    domain = await api.verify(domain.id);
  }
  if (!domain.sendingAllowed) {
    const dkim = domain.manual ? { name: `${domain.selector}._domainkey.${host}`, value: `host.dkim.${host}` } : domain.dkimCname;
    log.warn(`PostShiba hasn't verified ${host}, projects' default address, yet: projects' email from it waits for its records`, {
      records: [dkim, domain.returnPath].filter(Boolean).map((record) => `${record!.name} CNAME ${record!.value}`),
    });
    throw new Error(`PostShiba hasn't verified ${host} yet, so projects' email from the default address can't go out`);
  }
}
