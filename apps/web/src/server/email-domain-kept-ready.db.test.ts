import { prisma } from "@tuti/db";
import { handlers } from "@tuti/jobs";
import { log as serverLog } from "@tuti/shared";
import { startDnsFake } from "@tuti/testkit";
import { startPostShibaFake } from "@tuti/testkit/postshiba";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { createProject, signUp } from "@/test/helpers";
import { postEmail, rawEmail } from "@/test/inbound";
import { mailbox } from "@/test/mailbox";

import { mailSubdomain, supportAddress } from "./inbound";
import { replyToConversation } from "./operations/conversations";
import { checkEmailDomainOperation, removeEmailDomain, setEmailDomain } from "./operations/support";

/**
 * Every listed provider kept ready (docs/plan.md, Email providers, EP12): Amazon SES and PostShiba both listed, one sending.
 * A team's domain on the server's records is given to the one kept ready by the daily check, so changing the sender finds
 * it verified there, its records untouched.
 */

const DOMAIN = "tuti.email";
const log = { info: () => {}, warn: () => {} };
const ses = await startSesFake();
const postShiba = await startPostShibaFake();
const dns = await startDnsFake();
afterAll(() => Promise.all([ses.close(), postShiba.close(), dns.close()]));
beforeEach(async () => {
  await prisma.emailProviderHour.deleteMany();
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  vi.stubEnv("DNS_LOOKUP_URL", dns.url);
  for (const [name, value] of Object.entries({ ...postShiba.env, ...ses.env })) {
    vi.stubEnv(name, value);
  }
  // Both listed, SES sending, one server key (SES's fake's): PostShiba takes any RSA key.
  vi.stubEnv("PROJECT_EMAIL_PROVIDERS", "ses,postshiba");
  vi.stubEnv("PROJECT_EMAIL_SENDER", "ses");
  vi.stubEnv("PROJECT_EMAIL_ON_HOST", "true");
  dns.txt(`*.dkim.${DOMAIN}`, [ses.dkimRecord]);
  // The host, at PostShiba too.
  postShiba.findable.add(DOMAIN);
});
afterEach(() => vi.unstubAllEnvs());

const atPostShiba = (domain: string) => [...postShiba.domains.values()].find((d) => d.name === domain);
const tenantOf = (projectId: string) => [...postShiba.tenants.values()].find((t) => t.slug === `project-${projectId}`);

/** A project with a conversation by email and its own domain set, its two records published (`token`: another's). */
async function setup(token?: string) {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const name = await mailSubdomain(project.id);
  const kim = `e2e-kim-${project.slug}@example.com`;
  await postEmail(rawEmail({ from: kim, to: supportAddress(name, DOMAIN), subject: "Invoice missing" }), { recipient: supportAddress(name, DOMAIN) });
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  const at = token ?? (await prisma.emailDomain.findUniqueOrThrow({ where: { domain } })).token;
  dns.cname(`tuti._domainkey.${domain}`, `${at}.dkim.${DOMAIN}`);
  dns.cname(`rp.${domain}`, `${at}.rp.${DOMAIN}`);
  /** A reply, emailed: the From of the latest email to Kim. */
  const reply = async (body: string) => {
    await call(replyToConversation, team, { number: 1, body });
    await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${project.id}`;
    await handlers.sendConversationReplies({}, log);
    return mailbox.emails.filter((email) => email.to.includes(kim)).at(-1)!;
  };
  return { project, team, domain, name, reply };
}

/** Verified at the sender (SES), which finds its records as soon as it's given it. */
async function verifyAtSes(domain: string, team: Awaited<ReturnType<typeof setup>>["team"]) {
  ses.findable.add(domain);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null });
}

const notVerifiedThere = "An email provider kept ready hasn't verified a team's domain the sender has";

test("the provider kept ready gets a team's domain with the server's key from the daily check, is asked for its check, is logged while it lags; the team sees the sender's records and state; removed, it's gone from both", async () => {
  const { project, team, domain } = await setup();
  await verifyAtSes(domain, team);
  // A team's check reaches the sender alone.
  expect(atPostShiba(domain)).toBeUndefined();

  const warn = vi.spyOn(serverLog, "warn");
  await handlers.checkEmailDomains({}, log);
  // Into the project's own tenant there, made with it and its login, as the sender would; the host on the shared one.
  const tenant = tenantOf(project.id)!;
  expect(atPostShiba(domain)).toMatchObject({ tenantId: tenant.id, key: { selector: "tuti" }, verified: false });
  expect(postShiba.logins).toContain(tenant.id);
  expect(atPostShiba(DOMAIN)).toMatchObject({ tenantId: [...postShiba.tenants.values()].find((t) => t.slug === "tuti-projects")!.id, verified: true });
  expect(warn).toHaveBeenCalledWith(notVerifiedThere, expect.objectContaining({ domain, provider: "postshiba" }));
  // Its key written down as PostShiba's: no step there, nothing about the sender's.
  expect(await prisma.emailDomainKey.findMany({ where: { domain }, orderBy: { provider: "asc" } })).toMatchObject([
    { provider: "postshiba", openedAt: null, taken: expect.any(String) },
    { provider: "ses", openedAt: null },
  ]);

  // PostShiba finds the records now: the next daily check asks for its check (it doesn't run one on its own), and it passes.
  postShiba.findable.add(domain);
  warn.mockClear();
  await handlers.checkEmailDomains({}, log);
  expect(atPostShiba(domain)).toMatchObject({ verified: true });
  expect(warn).not.toHaveBeenCalledWith(notVerifiedThere, expect.anything());
  // The team: one set of records, the server's, and the sender's state.
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null, records: [{ type: "CNAME" }, { type: "CNAME" }] });

  // SES gave up on its MAIL FROM's MX: the daily check sets it again, which has SES look again.
  ses.identities.get(domain)!.mailFrom!.status = "FAILED";
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.get(domain)!.mailFrom).toEqual({ domain: `rp.${domain}`, behaviorOnMxFailure: "USE_DEFAULT_VALUE" });

  await call(removeEmailDomain, team, {});
  expect(ses.identities.has(domain)).toBe(false);
  expect(atPostShiba(domain)).toBeUndefined();
});

test("a domain whose record leads to another token reaches no provider, the sender or the one kept ready", async () => {
  const { domain } = await setup("0".repeat(20));
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.has(domain)).toBe(false);
  expect(atPostShiba(domain)).toBeUndefined();
});

test("changing the sender: a domain on the server's records keeps sending, its records untouched; one on the old sender's own records falls back to the default address", async () => {
  const kept = await setup();
  await verifyAtSes(kept.domain, kept.team);
  postShiba.findable.add(kept.domain);
  await handlers.checkEmailDomains({}, log);
  // Kept ready before the change: verified at PostShiba too.
  expect(atPostShiba(kept.domain)).toMatchObject({ tenantId: tenantOf(kept.project.id)!.id, verified: true });
  const records = (await call(checkEmailDomainOperation, kept.team, {})).email!.ownDomain!.records;

  // One added before EP3, on SES's own records, verified there.
  const old = await setup();
  await prisma.emailDomain.update({ where: { projectId: old.project.id }, data: { token: null, dkimTokens: ["a1", "b2", "c3"], verifiedAt: new Date() } });
  ses.identities.set(old.domain, { tags: { "tuti-project": old.project.id }, tokens: ["a1", "b2", "c3"], configurationSet: ses.env.SES_CONFIGURATION_SET, verified: true });
  expect((await old.reply("Before")).from).toContain(`<support@${old.domain}>`);

  vi.stubEnv("PROJECT_EMAIL_SENDER", "postshiba");
  await handlers.checkEmailDomains({}, log);

  // The server's records: still verified, the same records, no step opened, and its mail goes from it through PostShiba.
  expect((await call(checkEmailDomainOperation, kept.team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null, records });
  expect(await prisma.emailDomainKey.findMany({ where: { domain: kept.domain, openedAt: { not: null } } })).toEqual([]);
  const sent = postShiba.sent.length;
  expect((await kept.reply("After")).from).toContain(`<support@${kept.domain}>`);
  expect(postShiba.sent.slice(sent)).toMatchObject([{ from: expect.stringContaining(`support@${kept.domain}`), tenant: `project-${kept.project.id}` }]);

  // SES's own records: PostShiba doesn't have it, so it sends from the default address until it's removed and added again.
  expect((await call(checkEmailDomainOperation, old.team, {})).email!.ownDomain).toMatchObject({ verified: false });
  expect((await old.reply("After")).from).toContain(`<${old.name}@${DOMAIN}>`);
  expect(atPostShiba(old.domain)).toBeUndefined();
});
