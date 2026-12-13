import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { startDnsFake } from "@tuti/testkit";
import { startPostShibaFake } from "@tuti/testkit/postshiba";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";

import { checkEmailDomainOperation, setEmailDomain } from "./operations/support";

/**
 * A team's own domain on PostShiba (docs/plan.md, Email providers, EP8), on the server's own records (EP3): given into
 * the project's own tenant with the server's key once Tuti finds its record, then PostShiba asked for its check, which
 * it doesn't run again on its own; its domain calls kept under the API's hourly limit.
 */

const DOMAIN = "tuti.email";
const log = { info: () => {}, warn: () => {} };
const fake = await startPostShibaFake();
const dns = await startDnsFake();
afterAll(() => Promise.all([fake.close(), dns.close()]));
beforeEach(async () => {
  await prisma.emailProviderHour.deleteMany();
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("DNS_LOOKUP_URL", dns.url);
  for (const [name, value] of Object.entries(fake.env)) {
    vi.stubEnv(name, value);
  }
  dns.txt(`*.dkim.${DOMAIN}`, [fake.dkimRecord]);
});
afterEach(() => vi.unstubAllEnvs());

/** A project with its own domain set and its two records published. */
async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  const { token } = await prisma.emailDomain.findUniqueOrThrow({ where: { domain } });
  dns.cname(`tuti._domainkey.${domain}`, `${token}.dkim.${DOMAIN}`);
  dns.cname(`rp.${domain}`, `${token}.rp.${DOMAIN}`);
  return { project, team, domain };
}
const atFake = (domain: string) => [...fake.domains.values()].find((d) => d.name === domain);

test("PostShiba: a team's domain goes into its project's own tenant with the server's key, and the step asks PostShiba for its check until it passes", async () => {
  const { project, team, domain } = await setup();
  // Found by Tuti: given to PostShiba, which doesn't find the records at its first check.
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: false, error: null });
  const tenant = [...fake.tenants.values()].find((t) => t.slug === `project-${project.id}`)!;
  expect(atFake(domain)).toMatchObject({ tenantId: tenant.id, key: { selector: "tuti" }, verified: false });
  expect(fake.logins).toContain(tenant.id);

  // Its records found now, but PostShiba checks again only when asked: the short job asks, and the domain sends.
  fake.findable.add(domain);
  await handlers.workEmailKeySteps({}, log);
  expect(fake.calls).toContain(`POST /sending_domains/${atFake(domain)!.id}/verify`);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null });
});

test("PostShiba: domain calls stop at its API's hourly limit (60 a key, 10 of them kept), below the config file's", async () => {
  const { team, domain } = await setup();
  // This hour's steps' share spent: 45 of the 50 (a tenth of them kept for teams' own checks); the next hour's too, so
  // a check that runs as the hour turns finds it spent as well.
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  await prisma.emailProviderHour.createMany({ data: [0, 1].map((n) => ({ provider: "postshiba", hour: new Date(hour + n * 3_600_000), calls: 45 })) });
  await call(checkEmailDomainOperation, team, {});
  // Held back for the next hour: nothing given to PostShiba.
  expect(atFake(domain)).toBeUndefined();
  expect(await prisma.emailDomainKey.findFirst({ where: { domain } })).toMatchObject({ heldSince: expect.any(Date) });
});
