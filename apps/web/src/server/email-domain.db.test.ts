import { createPrivateKey, generateKeyPairSync } from "node:crypto";

import { billingFile, configFile, startDnsFake } from "@tuti/testkit";
import { prisma } from "@tuti/db";
import { checkEmailDomain, dropEmailDomain, fixBy, handlers, projectSender, withEmailDomainLocks, workEmailKeySteps } from "@tuti/jobs";
import { formatDeadline } from "@tuti/shared/dates";
import { jobs, log as serverLog } from "@tuti/shared";
import { startSesFake } from "@tuti/testkit/ses";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import { actAs, callerNow, createProject, signUp } from "@/test/helpers";
import { said } from "@/test/team";
import { postEmail, rawEmail } from "@/test/inbound";
import { mailbox } from "@/test/mailbox";

import { mailSubdomain, supportAddress } from "./inbound";
import { createChangelogEntry } from "./operations/changelog";
import { addChangelogSubscribers } from "./operations/changelog-subscribers";
import { replyToConversation } from "./operations/conversations";
import { checkEmailDomainOperation, getSupportSettings, removeEmailDomain, setEmailDomain, setEmailSender } from "./operations/support";

/** Settings → Inbox › Email's "Send a test email" (support.testEmailDomain), as the person acting. */
const sendEmailDomainTest = async (slug: string) => said((await callerNow()).support.testEmailDomain({ project: slug }));

/**
 * Replies by email from the team's own domain (docs/plan.md, Support inbox, item 11; Pro), on two CNAMEs into the
 * server's own mail host (Email providers, EP3): Tuti finds them itself, then Amazon SES signs with the server's key.
 */

// Domain Connect's link, as the provider would get it: where the team comes back to, and (after #) the template applied to which domain, with its variables.
vi.mock("./domain-connect", () => ({
  oneClickDns: async (domain: string, template: string, variables: unknown, returnTo: string) => ({ provider: "Fake DNS", url: `${returnTo}#${JSON.stringify({ domain, template, variables })}` }),
}));

const DOMAIN = "tuti.email";
const log = { info: () => {}, warn: () => {} };
const ses = await startSesFake();
const dns = await startDnsFake();
afterAll(() => Promise.all([ses.close(), dns.close()]));
beforeEach(async () => {
  // The provider's hourly limit is the server's: each test starts with this hour's calls unspent, whatever ran before it.
  await prisma.emailProviderHour.deleteMany();
  // The jobs check every domain there is: without this, each test's run also checks all the earlier tests' domains, and the last ones take seconds.
  await prisma.$transaction([prisma.projectEmailDomain.deleteMany(), prisma.emailDomain.deleteMany()]);
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", DOMAIN);
  vi.stubEnv("INBOUND_SECRET", "test-inbound-secret");
  vi.stubEnv("DNS_LOOKUP_URL", dns.url);
  for (const [name, value] of Object.entries(ses.env)) {
    vi.stubEnv(name, value);
  }
  // The operator's wildcard record, holding the server key's public half.
  dns.txt(`*.dkim.${DOMAIN}`, [ses.dkimRecord]);
});
afterEach(() => vi.unstubAllEnvs());

/** A domain's row, in whichever table it's in (a project's first, or one added after it). */
const rowOf = async (domain: string) => (await prisma.emailDomain.findUnique({ where: { domain } })) ?? (await prisma.projectEmailDomain.findUniqueOrThrow({ where: { domain } }));
const tokenOf = async (domain: string) => (await rowOf(domain)).token!;

/** The team adds its two records (`token`: as another domain's left behind, leading to that one's token). */
async function publish(domain: string, token?: string) {
  const at = token ?? (await tokenOf(domain));
  dns.cname(`tuti._domainkey.${domain}`, `${at}.dkim.${DOMAIN}`);
  dns.cname(`rp.${domain}`, `${at}.rp.${DOMAIN}`);
}

/** Its records added and found, SES given it and finding them as soon as it is (the step's read in the same run): it sends. */
async function verify(domain: string, team: { actor: { kind: "user"; userId: string }; projectId: string }) {
  await publish(domain);
  ses.findable.add(domain);
  await call(checkEmailDomainOperation, team, { domain });
  ses.findable.delete(domain);
}

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const subdomain = await mailSubdomain(project.id);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const kim = `e2e-kim-${project.slug}@example.com`;
  await postEmail(rawEmail({ from: kim, to: supportAddress(subdomain, DOMAIN), subject: "Invoice missing" }), { recipient: supportAddress(subdomain, DOMAIN) });
  /** Replies, emailed a minute on: the From of the latest email to Kim. */
  const reply = async (body: string) => {
    await call(replyToConversation, team, { number: 1, body });
    await prisma.$executeRaw`UPDATE "conversation_message" SET "createdAt" = "createdAt" - interval '2 minutes' WHERE "projectId" = ${project.id}`;
    await handlers.sendConversationReplies({}, log);
    return mailbox.emails.filter((email) => email.to.includes(kim)).at(-1)!;
  };
  return { owner, project, subdomain, team, reply };
}

test("its two CNAMEs lead to the server's own host; SES gets the domain, with the server's key and return path, once Tuti finds them", async () => {
  const { project, subdomain, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  const settings = await call(setEmailDomain, team, { address: `Support@${domain}` });
  const token = await tokenOf(domain);
  expect(token).toMatch(/^[0-9a-f]{20}$/);
  expect(settings.email!.ownDomain).toMatchObject({ included: true, address: `support@${domain}`, verified: false });
  expect(settings.email!.ownDomain!.records).toEqual([
    { type: "CNAME", name: `tuti._domainkey.${domain}`, value: `${token}.dkim.${DOMAIN}` },
    { type: "CNAME", name: `rp.${domain}`, value: `${token}.rp.${DOMAIN}` },
  ]);
  // Not at SES until Tuti finds the records itself.
  expect(ses.identities.has(domain)).toBe(false);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: false, error: null });
  expect(ses.identities.has(domain)).toBe(false);

  await publish(domain);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: false, error: null });
  expect(ses.identities.get(domain)).toMatchObject({
    tags: { "tuti-project": project.id },
    configurationSet: "tuti-test",
    // The server's key, as SES takes it: base64 of its PKCS #1 form.
    signing: { selector: "tuti", privateKey: createPrivateKey(ses.env.PROJECT_EMAIL_DKIM_KEY!).export({ type: "pkcs1", format: "der" }).toString("base64") },
    mailFrom: { domain: `rp.${domain}`, behaviorOnMxFailure: "USE_DEFAULT_VALUE" },
  });
  // Not verified yet: from the project's support address.
  expect((await reply("First")).from).toBe(`"Olive Owner at ${project.name}" <support@${subdomain}.${DOMAIN}>`);

  // The team's check shows what the last run stored during the step's hour; the short job reads SES each minute.
  ses.identities.get(domain)!.verified = true;
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: false });
  await handlers.workEmailKeySteps({}, log);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null });
  const email = await reply("Second");
  expect(email.from).toBe(`"Olive Owner at ${project.name}" <support@${domain}>`);
  // Replies still come back to the conversation's own address.
  expect(email.replyTo).toContain(`@${subdomain}.${DOMAIN}`);
  const tenant = `tuti-test_${project.id}`;
  expect(ses.sentAs(email.headers["message-id"])?.tenant).toBe(tenant);
  expect(ses.tenants.get(tenant)!.resources).toContain(`arn:aws:ses:us-east-1:000000000000:identity/${domain}`);
  // Its return path set once: SES has it since.
  expect(ses.calls.filter((c) => c === `PUT /v2/email/identities/${domain}/mail-from`)).toHaveLength(1);
});

test("a domain added by name alone (Settings' Add domain): its address is support@ it, and one the project has keeps its own", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  // Pasted as a link: the domain it names.
  const settings = await call(setEmailDomain, team, { domain: `https://${domain.toUpperCase()}/`, adding: true, first: true });
  expect(settings.email!.ownDomain).toMatchObject({ address: `support@${domain}`, domains: [{ domain, address: `support@${domain}` }] });
  // A second, beside the first, the same way; a link with a query or a fragment names its domain too.
  await call(setEmailDomain, team, { domain: `news.${domain}`, adding: true });
  await call(setEmailDomain, team, { domain: `https://help.${domain}?source=email#contact`, adding: true });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.domains.map((own) => own.domain)).toContain(`help.${domain}`);
  expect((await rowOf(`news.${domain}`)).address).toBe(`support@news.${domain}`);
  // One it has: refused when adding, and its address unchanged otherwise.
  await call(setEmailDomain, team, { address: `help@${domain}` });
  await expect(call(setEmailDomain, team, { domain, adding: true })).rejects.toMatchObject({ status: 409, code: "domain_added" });
  expect((await call(setEmailDomain, team, { domain })).email!.ownDomain!.address).toBe(`help@${domain}`);
  // Not a domain, or the server's own: said in words.
  await expect(call(setEmailDomain, team, { domain: "not a domain" })).rejects.toMatchObject({ status: 400, message: "Enter a domain like yourcompany.com" });
  await expect(call(setEmailDomain, team, {})).rejects.toMatchObject({ status: 400, message: "Enter a domain like yourcompany.com" });
  await expect(call(setEmailDomain, team, { domain: `x.${DOMAIN}` })).rejects.toMatchObject({ status: 400, message: "Use your own domain" });
});

test("replies' sender (or the default one, while replies have none) becomes its domain's address, to forward; another kind's doesn't", async () => {
  const { project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { domain });
    await verify(domain, team);
  }
  const addresses = async () => (await call(getSupportSettings, team, {})).email!.ownDomain!.domains.map((own) => [own.address, own.receivedAt]);
  // The part before the @ is 64 characters at most, as mail allows.
  await expect(call(setEmailSender, team, { kind: "changelog", address: `${"e".repeat(65)}@${a}` })).rejects.toMatchObject({ status: 400 });
  await call(setEmailSender, team, { kind: "changelog", address: `e2e-news@${a}` });
  expect(await addresses()).toEqual([[`support@${a}`, null], [`support@${b}`, null]]);
  // The default one: its domain's address, not yet forwarded.
  await call(setEmailSender, team, { kind: "default", address: `e2e-hello@${a}` });
  expect(await addresses()).toEqual([[`e2e-hello@${a}`, null], [`support@${b}`, null]]);
  // Replies' own, on the other domain: that one's; then the default one no longer moves an address.
  await call(setEmailSender, team, { kind: "conversations", address: `e2e-help@${b}` });
  await call(setEmailSender, team, { kind: "default", address: `e2e-team@${a}` });
  expect(await addresses()).toEqual([[`e2e-hello@${a}`, null], [`e2e-help@${b}`, null]]);
  // Replies' own cleared: they come from the default one, so its domain's address moves to it.
  await call(setEmailSender, team, { kind: "conversations", address: null });
  expect(await addresses()).toEqual([[`e2e-team@${a}`, null], [`e2e-help@${b}`, null]]);
  // Replies' own on a domain no longer verified isn't used: setting the default one moves its domain's address.
  await call(setEmailSender, team, { kind: "conversations", address: `e2e-desk@${b}` });
  await prisma.projectEmailDomain.update({ where: { domain: b }, data: { verifiedAt: null } });
  await call(setEmailSender, team, { kind: "default", address: `e2e-crew@${a}` });
  expect(await addresses()).toEqual([[`e2e-crew@${a}`, null], [`e2e-desk@${b}`, null]]);
});

test("replies' own sender's domain removed: replies come from the default one, whose domain's address follows it", async () => {
  const { project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { domain });
    await verify(domain, team);
  }
  await call(setEmailSender, team, { kind: "conversations", address: `e2e-desk@${b}` });
  await call(setEmailSender, team, { kind: "default", address: `e2e-team@${a}` });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.domains.map((own) => own.address)).toEqual([`support@${a}`, `e2e-desk@${b}`]);
  // Removed by the daily job (its records missing a week), which goes through the same removal as Settings' Remove.
  await dropEmailDomain(project.id, undefined, b);
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.domains.map((own) => own.address)).toEqual([`e2e-team@${a}`]);
});

test("a sender set while its domain is held back (a key step) still becomes that domain's address", async () => {
  const { project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { domain });
    await verify(domain, team);
  }
  // b taking a new key: it doesn't send until the step ends, but replies will come from it then.
  await prisma.projectEmailDomainKey.update({ where: { domain_provider: { domain: b, provider: "ses" } }, data: { openedAt: new Date(), hourEndsAt: new Date(Date.now() + 3_600_000) } });
  await call(setEmailSender, team, { kind: "conversations", address: `e2e-desk@${b}` });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.domains.map((own) => own.address)).toEqual([`support@${a}`, `e2e-desk@${b}`]);
});

test("a domain added back by name takes the address replies' stored sender has on it", async () => {
  const { project, team } = await setup();
  const a = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { domain: a });
  await verify(a, team);
  await call(setEmailSender, team, { kind: "default", address: `e2e-hello@${a}` });
  await call(removeEmailDomain, team, { domain: a });
  await call(setEmailDomain, team, { domain: a });
  await verify(a, team);
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.domains.map((own) => own.address)).toEqual([`e2e-hello@${a}`]);
  // Replies' own sender on a domain that's gone: replies come from the default one, so that's the address it takes.
  const b = `${project.slug}.example.org`;
  await call(setEmailDomain, team, { domain: b });
  await verify(b, team);
  await call(setEmailSender, team, { kind: "conversations", address: `e2e-desk@${b}` });
  await call(removeEmailDomain, team, { domain: b });
  await call(removeEmailDomain, team, { domain: a });
  await call(setEmailDomain, team, { domain: a });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.domains.map((own) => own.address)).toEqual([`e2e-hello@${a}`]);
});

test("a domain's address the team typed (support@ it too), or one already forwarded, stays as senders change", async () => {
  const { project, team } = await setup();
  const [a, b, c, d] = [`${project.slug}.example.com`, `${project.slug}.example.org`, `${project.slug}.example.net`, `${project.slug}.example.dev`];
  await call(setEmailDomain, team, { address: `e2e-help@${a}` });
  await call(setEmailDomain, team, { domain: b });
  await call(setEmailDomain, team, { address: `support@${c}` });
  // Added by name, then an address typed on it: it stops following.
  await call(setEmailDomain, team, { domain: d });
  await call(setEmailDomain, team, { address: `e2e-typed@${d}` });
  for (const domain of [a, b, c, d]) {
    await verify(domain, team);
  }
  await prisma.projectEmailDomain.update({ where: { domain: b }, data: { receivedAt: new Date() } });
  await call(setEmailSender, team, { kind: "default", address: `e2e-news@${a}` });
  await call(setEmailSender, team, { kind: "conversations", address: `e2e-desk@${b}` });
  await call(setEmailSender, team, { kind: "conversations", address: `e2e-desk@${c}` });
  await call(setEmailSender, team, { kind: "conversations", address: `e2e-desk@${d}` });
  const domains = (await call(getSupportSettings, team, {})).email!.ownDomain!.domains;
  expect(domains.map((own) => [own.address, own.receivedAt])).toEqual([
    [`e2e-help@${a}`, null],
    [`support@${b}`, expect.any(Date)],
    [`support@${c}`, null],
    [`e2e-typed@${d}`, null],
  ]);
});

test("a domain is one project's alone, and none SES has for anything else (or under it) can be taken", async () => {
  const { project, team } = await setup();
  const other = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });

  await expect(call(setEmailDomain, other.team, { address: `help@${domain}` })).rejects.toMatchObject({ status: 409, code: "domain_taken" });
  await verify(domain, team);
  await expect(call(setEmailDomain, other.team, { address: `help@${domain}` })).rejects.toMatchObject({ status: 409, code: "domain_taken" });
  // A domain SES has for something else, or one under it, sends as that: refused.
  ses.identities.set("operator.example.com", { tags: {}, tokens: [], configurationSet: undefined, verified: true });
  await expect(call(setEmailDomain, other.team, { address: "help@operator.example.com" })).rejects.toMatchObject({ status: 409 });
  await expect(call(setEmailDomain, other.team, { address: "help@mail.operator.example.com" })).rejects.toMatchObject({ status: 409 });
  // The support domain is everyone's.
  await expect(call(setEmailDomain, other.team, { address: `help@x.${DOMAIN}` })).rejects.toMatchObject({ status: 400 });
  expect(await prisma.emailDomain.findMany({ where: { projectId: other.project.id } })).toEqual([]);
});

test("checked again daily: one SES no longer has verified falls back to the support address, saying why", async () => {
  const { project, subdomain, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await publish(domain);
  await handlers.checkEmailDomains({}, log);
  ses.identities.get(domain)!.verified = true;
  await handlers.checkEmailDomains({}, log);
  expect((await reply("Verified")).from).toContain(`<support@${domain}>`);

  ses.identities.get(domain)!.verified = false;
  await handlers.checkEmailDomains({}, log);
  expect((await call(getSupportSettings, team, {})).email!.ownDomain).toMatchObject({ verified: false, error: expect.stringContaining("DKIM record is no longer found") });
  expect((await reply("Fallen back")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);
});

test("removing it has SES forget the domain, and replies come from the support address", async () => {
  const { project, subdomain, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  // Sent from it: the project's tenant uses it, which SES won't delete it from under.
  expect((await reply("Before")).from).toContain(`<support@${domain}>`);

  expect((await call(removeEmailDomain, team, {})).email!.ownDomain).toMatchObject({ address: null, records: [] });
  expect(ses.identities.has(domain)).toBe(false);
  expect((await reply("After")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);
});

test("on a server selling plans, it needs Pro; without SES it isn't offered", async () => {
  const { team } = await setup();
  vi.stubEnv("BILLING_CONFIG", billingFile());
  expect((await call(getSupportSettings, team, {})).email!.ownDomain).toMatchObject({ included: false });
  await expect(call(setEmailDomain, team, { address: "support@pro-only.example.com" })).rejects.toMatchObject({ status: 402 });

  vi.stubEnv("BILLING_CONFIG", "");
  vi.stubEnv("PROJECT_EMAIL_PROVIDERS", "");
  expect((await call(getSupportSettings, team, {})).email!.ownDomain).toBeNull();
  await expect(call(setEmailDomain, team, { address: "support@no-ses.example.com" })).rejects.toMatchObject({ status: 409 });
});

test("removed and added back, the same domain is associated with the tenant again before its next email", async () => {
  const { project, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  const tenant = `tuti-test_${project.id}`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  await reply("Before");
  await call(removeEmailDomain, team, {});
  expect(ses.tenants.get(tenant)!.resources).not.toContain(`arn:aws:ses:us-east-1:000000000000:identity/${domain}`);

  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  expect((await reply("Again")).from).toContain(`<support@${domain}>`);
  expect(ses.tenants.get(tenant)!.resources).toContain(`arn:aws:ses:us-east-1:000000000000:identity/${domain}`);
});

test("nobody can hold a domain they don't own: its record not in within a week of its first miss, it's let go", async () => {
  const { project, team } = await setup();
  const other = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });

  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ missedAt: expect.any(Date) });
  await rewind(project.id, 6);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);
  await rewind(project.id, 1);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(0);
  expect(ses.identities.has(domain)).toBe(false);
  await call(setEmailDomain, other.team, { address: `help@${domain}` });
});

test("a domain whose record Tuti found is its team's: an unverified one at SES doesn't block a domain under it, and isn't let go after a week", async () => {
  const { project, team } = await setup();
  const other = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await publish(domain);
  await call(checkEmailDomainOperation, team, {});
  expect(ses.identities.get(domain)!.verified).toBe(false);
  // Someone else's subdomain of it: fine while it doesn't send.
  await call(setEmailDomain, other.team, { address: `help@help.${domain}` });
  await call(removeEmailDomain, other.team, {});

  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) } });
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);
  expect(ses.identities.get(domain)!.tags).toEqual({ "tuti-project": project.id });
});

test("a return path SES refused to set is set again at the next check, and the domain is given meanwhile", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await publish(domain);
  ses.failing.add(`/v2/email/identities/${domain}/mail-from`);
  try {
    expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: false, error: null });
  } finally {
    ses.failing.clear();
  }
  expect(ses.identities.get(domain)!.mailFrom).toBeUndefined();
  ses.identities.get(domain)!.verified = true;
  await handlers.workEmailKeySteps({}, log);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain!.verified).toBe(true);
  expect(ses.identities.get(domain)!.mailFrom).toEqual({ domain: `rp.${domain}`, behaviorOnMxFailure: "USE_DEFAULT_VALUE" });
});

test("a domain left in SES by a project since deleted can be taken", async () => {
  const gone = await setup();
  const { team, project } = await setup();
  const domain = `${gone.project.slug}.example.com`;
  await call(setEmailDomain, gone.team, { address: `support@${domain}` });
  await publish(domain);
  await call(checkEmailDomainOperation, gone.team, {});
  await prisma.project.delete({ where: { id: gone.project.id } });

  await call(setEmailDomain, team, { address: `support@${domain}` });
  expect(ses.identities.has(domain)).toBe(false);
  await publish(domain);
  await call(checkEmailDomainOperation, team, {});
  expect(ses.identities.get(domain)!.tags).toEqual({ "tuti-project": project.id });
});

test("a domain that was verified and stopped says why until it's fixed, and is never let go as never verified", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  ses.identities.get(domain)!.verified = false;
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { createdAt: new Date(Date.now() - 30 * 24 * 60 * 60_000) } });
  await handlers.checkEmailDomains({}, log);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({
    verifiedAt: null,
    error: expect.stringContaining("DKIM record is no longer found"),
  });
  expect(ses.identities.has(domain)).toBe(true);
  // SES loses it too, and its record leads elsewhere: it says what to change, and is still kept.
  ses.identities.delete(domain);
  await publish(domain, "0123456789abcdef0123");
  await handlers.checkEmailDomains({}, log);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({
    verifiedAt: null,
    error: `It stopped sending: its record tuti._domainkey.${domain} points elsewhere: change it to the value shown`,
  });
});

test("a verified domain SES no longer has (another SES account) is given again with its record found, saying nothing's wrong, and sends once SES verifies it", async () => {
  const { project, subdomain, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  ses.identities.delete(domain);
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.get(domain)!.tags).toEqual({ "tuti-project": project.id });
  // Its step stands: it keeps its verifiedAt, and nothing is sent from it meanwhile.
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ verifiedAt: expect.any(Date), error: null });
  expect((await reply("Meanwhile")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);
  ses.identities.get(domain)!.verified = true;
  await handlers.workEmailKeySteps({}, log);
  expect((await reply("Again")).from).toContain(`<support@${domain}>`);
});

test("a domain SES holds for something else when Tuti finds its record: not given, says so, and kept (its record at its token shows it's its team's)", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  ses.identities.set(domain, { tags: {}, tokens: [], configurationSet: undefined, verified: true });
  await publish(domain);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({
    verifiedAt: null,
    error: "This domain is set up for sending elsewhere",
  });
  expect((await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).missedAt).toBeNull();
  await age(project.id, 8);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);
  expect(ses.identities.get(domain)!.tags).toEqual({});
});

test("two setups of a project's domain at once: one after the other, and the domain kept", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  const results = await Promise.allSettled([
    call(setEmailDomain, team, { address: `support@${domain}` }),
    call(setEmailDomain, team, { address: `help@${domain}` }),
  ]);
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);
});

test("Send a test email: from the verified address, to the admin who asked, under the project's tenant", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  actAs(owner);
  await call(setEmailDomain, team, { address: `support@${domain}` });
  expect(await sendEmailDomainTest(project.slug)).toEqual({ error: "Your address isn't verified yet: check it first" });

  await verify(domain, team);
  expect(await sendEmailDomainTest(project.slug)).toEqual({});
  const email = mailbox.emails.filter((e) => e.to.includes(owner.email)).at(-1)!;
  // Through the provider, as replies go.
  expect(email).toMatchObject({ from: `"${project.name}" <support@${domain}>`, subject: `A test from support@${domain}` });
  expect(ses.sentAs(email.headers["message-id"])?.tenant).toBe(`tuti-test_${project.id}`);
});

test("Send a test email only when replies do come from it: not on a plan without it; a failed send says why", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  actAs(owner);
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);

  ses.failing.add("/v2/email/tenants/resources");
  expect(await sendEmailDomainTest(project.slug)).toEqual({ error: expect.stringContaining("The test email couldn't be sent") });
  ses.failing.clear();

  // No mail server: nothing would go out.
  vi.stubEnv("SMTP_HOST", "");
  expect(await sendEmailDomainTest(project.slug)).toEqual({ error: "This server doesn't send email (SMTP_HOST isn't set)" });
  vi.unstubAllEnvs();
  for (const [name, value] of Object.entries({ ...ses.env, SUPPORT_EMAIL_DOMAIN: DOMAIN })) {
    vi.stubEnv(name, value);
  }

  vi.stubEnv("BILLING_CONFIG", billingFile());
  expect(await sendEmailDomainTest(project.slug)).toEqual({ error: expect.stringContaining("Pro plan") });
});

test("another address on the domain isn't forwarded yet: its Receiving starts over", async () => {
  const { project, subdomain, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: `support@${domain}` }), { recipient: supportAddress(subdomain, DOMAIN) });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.receivedAt).toBeInstanceOf(Date);

  // The same address again keeps it; another one starts over.
  expect((await call(setEmailDomain, team, { address: `support@${domain}` })).email!.ownDomain!.receivedAt).toBeInstanceOf(Date);
  expect((await call(setEmailDomain, team, { address: `help@${domain}` })).email!.ownDomain!.receivedAt).toBeNull();
});

test("one-click DNS adds each waiting domain's records, and brings the team back to Inbox › Email, where they're checked", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  actAs(owner);
  const link = async () => new URL((await (await callerNow()).settings.emailDomainConnect({ project: project.slug })).oneClick!.url);
  // The server's two records: their own template.
  await call(setEmailDomain, team, { address: `support@${domain}` });
  let url = await link();
  expect(url.pathname).toBe(`/app/${project.slug}/settings/email`);
  expect(JSON.parse(decodeURIComponent(url.hash.slice(1)))).toEqual({ domain, template: "email-records", variables: { token: await tokenOf(domain), mailhost: DOMAIN } });

  // Each further domain: its own records, while it waits; none once it's verified, or for a domain the project hasn't.
  const other = `news.${domain}`;
  await call(setEmailDomain, team, { domain: other, adding: true });
  const caller = await callerNow();
  const { oneClick } = await caller.settings.emailDomainConnect({ project: project.slug, domain: other });
  expect(JSON.parse(decodeURIComponent(new URL(oneClick!.url).hash.slice(1)))).toEqual({ domain: other, template: "email-records", variables: { token: await tokenOf(other), mailhost: DOMAIN } });
  await prisma.projectEmailDomain.update({ where: { domain: other }, data: { verifiedAt: new Date() } });
  expect(await caller.settings.emailDomainConnect({ project: project.slug, domain: other })).toEqual({ oneClick: null });
  expect(await caller.settings.emailDomainConnect({ project: project.slug, domain: `else.${domain}` })).toEqual({ oneClick: null });

  // A domain added before EP3, on SES's own three records: theirs.
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { token: null, dkimTokens: ["a1", "b2", "c3"] } });
  url = await link();
  expect(JSON.parse(decodeURIComponent(url.hash.slice(1)))).toEqual({ domain, template: "email-domain", variables: { dkim1: "a1", dkim2: "b2", dkim3: "c3" } });
});

const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;
/** The daily check that lets a miss due at `due` go: its cron's first run at or after an hour before (its slack). */
const removingRun = (due: number) => {
  const [minute, hour] = jobs.checkEmailDomains.cron.split(" ").map(Number);
  const at = new Date(due - HOUR);
  const run = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), hour, minute);
  return run >= due - HOUR ? run : run + DAY;
};
/** What the team is told to fix that miss before: an hour before that run, on the hour. */
const fixMoment = (due: number) => new Date(Math.floor((removingRun(due) - HOUR) / HOUR) * HOUR);
const day = (at: number) => new Date(at).toLocaleDateString("en", { month: "long", day: "numeric", timeZone: "UTC" });
const age = (projectId: string, days: number) => prisma.emailDomain.update({ where: { projectId }, data: { createdAt: new Date(Date.now() - days * DAY) } });
/** `days` pass for a domain's first-missed day and the emails sent for it. */
const rewind = (projectId: string, days: number) =>
  prisma.$executeRaw`UPDATE "email_domain" SET "missedAt" = "missedAt" - make_interval(days => ${days}), "missedMailedAt" = "missedMailedAt" - make_interval(days => ${days}), "missedWarnedAt" = "missedWarnedAt" - make_interval(days => ${days}) WHERE "projectId" = ${projectId}`;

test("a server without its DKIM key refuses new domains, and keeps sending from the ones it has", async () => {
  const { project, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  // Added before EP3, on SES's own records, and verified there.
  await prisma.emailDomain.create({ data: { projectId: project.id, domain, address: `support@${domain}`, dkimTokens: ["a1", "b2", "c3"] } });
  ses.identities.set(domain, { tags: { "tuti-project": project.id }, tokens: ["a1", "b2", "c3"], configurationSet: "tuti-test", verified: true });
  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", "");

  await expect(call(setEmailDomain, (await setup()).team, { address: "support@another.example.com" })).rejects.toMatchObject({
    status: 409,
    code: "dkim_key_missing",
    message: expect.stringContaining("PROJECT_EMAIL_DKIM_KEY"),
  });
  // Its records are SES's own, as they were, and it sends.
  const own = (await call(checkEmailDomainOperation, team, {})).email!.ownDomain!;
  expect(own).toMatchObject({ verified: true, records: ["a1", "b2", "c3"].map((t) => ({ type: "CNAME", name: `${t}._domainkey.${domain}`, value: `${t}.dkim.amazonses.com` })) });
  expect((await reply("Still")).from).toContain(`<support@${domain}>`);
  // Its address can still change: no new domain, so no key needed.
  await call(setEmailDomain, team, { address: `help@${domain}` });
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ address: `help@${domain}` });  // SES loses it: it isn't told to remove it and add it again, which this server couldn't.
  ses.identities.delete(domain);
  await call(checkEmailDomainOperation, team, {});
  expect((await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).error).toContain("until its operator sets its DKIM key");
});

test("a record another project's removed domain left behind, at its token, isn't this one's: SES never gets the domain", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await publish(domain, "0123456789abcdef0123");
  await call(setEmailDomain, team, { address: `support@${domain}` });

  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.has(domain)).toBe(false);
  expect((await call(getSupportSettings, team, {})).email!.ownDomain).toMatchObject({ verified: false, error: `Its record tuti._domainkey.${domain} points elsewhere: change it to the value shown` });
  // Its own record in: given.
  await publish(domain);
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.get(domain)!.tags).toEqual({ "tuti-project": project.id });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.error).toBeNull();
});

test("the server's own record holding another key: not given, the server's error rather than the team's, logged, and never let go for it", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  const warn = vi.spyOn(serverLog, "warn");
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
  dns.txt(`*.dkim.${DOMAIN}`, [`v=DKIM1; k=rsa; p=${other}`]);
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await publish(domain);

  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.has(domain)).toBe(false);
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.error).toContain("This server's own mail records aren't set up yet");
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(`*.dkim.${DOMAIN}`), expect.anything());
  await age(project.id, 8);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);

  // The operator publishes the key: given, and not let go meanwhile (its team's record was right all along).
  dns.txt(`*.dkim.${DOMAIN}`, [ses.dkimRecord]);
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.get(domain)!.tags).toEqual({ "tuti-project": project.id });
  warn.mockRestore();
});

test("a verified domain whose record is later flattened, once SES loses it, says to turn off flattening, and is kept", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  ses.identities.delete(domain);
  // Its DNS provider now answers with what the CNAME leads to.
  dns.cname(`tuti._domainkey.${domain}`, null);
  dns.txt(`tuti._domainkey.${domain}`, [ses.dkimRecord]);
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) } });
  await handlers.checkEmailDomains({}, log);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({
    verifiedAt: null,
    error: `It stopped sending: your DNS provider answers for tuti._domainkey.${domain} with what it points to, not the record: turn off CNAME flattening for it`,
  });
  // SES has it for this project again, not yet verified: the daily lookup still finds it flattened.
  ses.identities.set(domain, { tags: { "tuti-project": project.id }, tokens: [], configurationSet: undefined, verified: false });
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({
    verifiedAt: null,
    error: `It stopped sending: your DNS provider answers for tuti._domainkey.${domain} with what it points to, not the record: turn off CNAME flattening for it`,
  });
});

test("a verified domain SES now holds for something else (another account), its record still right: says so, and is kept", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  ses.identities.set(domain, { tags: {}, tokens: [], configurationSet: undefined, verified: true });
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) } });
  await handlers.checkEmailDomains({}, log);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({
    verifiedAt: null,
    error: "It stopped sending: this domain is set up for sending elsewhere",
  });
  expect(ses.identities.get(domain)!.tags).toEqual({});
});

test("a DNS provider that flattens the CNAME hides its token: it says so, and isn't given", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  // What the CNAME leads to, answered at its own name.
  dns.txt(`tuti._domainkey.${domain}`, [ses.dkimRecord]);

  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain!.error).toBe(
    `Your DNS provider answers for tuti._domainkey.${domain} with what it points to, not the record: turn off CNAME flattening for it`,
  );
  expect(ses.identities.has(domain)).toBe(false);
});

test("with no clear DNS answer, a domain SES no longer verifies stops sending, and isn't let go for it", async () => {
  const { project, subdomain, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  ses.identities.get(domain)!.verified = false;
  dns.fail(true);
  try {
    await handlers.checkEmailDomains({}, log);
    expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ verifiedAt: null, missedAt: null });
    expect((await reply("No answer")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);
  } finally {
    dns.fail(false);
  }
});

test("a lookup with no clear answer changes nothing", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  dns.fail(true);
  try {
    expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain!.verified).toBe(true);
    await handlers.checkEmailDomains({}, log);
    expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ verifiedAt: expect.any(Date), missedAt: null });
    await call(removeEmailDomain, team, {});
    await call(setEmailDomain, team, { address: `support@${domain}` });
    // Past its week: a check with no answer doesn't let it go either.
    await age(project.id, 8);
    const before = await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } });
    await handlers.checkEmailDomains({}, log);
    expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toEqual(before);
    expect(ses.identities.has(domain)).toBe(false);
  } finally {
    dns.fail(false);
  }
});

test("what the release before writes on a domain with a token is cleared: SES's selector, and that SES doesn't have it; never found, it's let go 7 days after its first miss", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  const token = await tokenOf(domain);
  // Given and verified: the release before's check wrote SES's selector, which its screen would show as a record.
  await verify(domain, team);
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { dkimTokens: ["tuti"] } });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.records.map((r) => r.name)).toEqual([`tuti._domainkey.${domain}`, `rp.${domain}`]);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain!.records).toEqual([
    { type: "CNAME", name: `tuti._domainkey.${domain}`, value: `${token}.dkim.${DOMAIN}` },
    { type: "CNAME", name: `rp.${domain}`, value: `${token}.rp.${DOMAIN}` },
  ]);
  expect((await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).dkimTokens).toEqual([]);

  // Not given yet: the release before found no identity, and wrote so.
  await call(removeEmailDomain, team, {});
  dns.cname(`tuti._domainkey.${domain}`, null);
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { error: "Amazon SES doesn't have this domain for you any more: remove it and add it again" } });
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: false, error: null });
  await rewind(project.id, 7);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(0);
});

test("a domain added before, without a token, keeps SES's own records and checks", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId: project.id, domain, address: `support@${domain}`, dkimTokens: ["a1", "b2", "c3"] } });
  ses.identities.set(domain, { tags: { "tuti-project": project.id }, tokens: ["a1", "b2", "c3"], configurationSet: "tuti-test", verified: true });

  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ token: null, dkimTokens: ["a1", "b2", "c3"], verifiedAt: expect.any(Date) });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.records.map((r) => r.value)).toEqual(["a1", "b2", "c3"].map((t) => `${t}.dkim.amazonses.com`));
  // Nothing of the server's records: no key given, no return path set.
  expect(ses.identities.get(domain)!.signing).toBeUndefined();
  expect(ses.calls.some((c) => c === `PUT /v2/email/identities/${domain}/mail-from`)).toBe(false);
});

/** The daily lookup on given domains (docs/plan.md, Email providers, EP3): a miss, its first day, and the let-go 7 days on. */

const row = (projectId: string) => prisma.emailDomain.findUniqueOrThrow({ where: { projectId } });

/** Its DNS provider answers for its DKIM name with what the CNAME leads to (`record`: that TXT). */
function flatten(domain: string, record = ses.dkimRecord) {
  dns.cname(`tuti._domainkey.${domain}`, null);
  dns.txt(`tuti._domainkey.${domain}`, [record]);
}

/** The emails about its flattened record that reached `to`. */
const flattenedEmails = (to: string, domain: string) =>
  mailbox.emails.filter((e) => e.to.includes(to) && e.subject.includes(domain)).map((e) => e.subject);

test("a daily check whose answer comes after the team's own check recovered the domain doesn't write back the old miss", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  await publish(domain, "0123456789abcdef0123");
  await handlers.checkEmailDomains({}, log);
  await rewind(project.id, 7);
  // The daily check of this domain is held at its lookup while the team fixes the record and checks it, then the record
  // moves again. (This domain's own check: the daily run walks every domain, and the hold is the next lookup's.)
  dns.during(async () => {
    await publish(domain);
    await call(checkEmailDomainOperation, team, {});
    await publish(domain, "0123456789abcdef0123");
  });
  await checkEmailDomain(project.id);
  await handlers.checkEmailDomains({}, log);
  // Kept: the team's check cleared the old miss, and a new one starts its own 7 days.
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);
});

test("a check that ran meanwhile blocks an older check's write, even when it kept the same miss day", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  await publish(domain, "0123456789abcdef0123");
  await handlers.checkEmailDomains({}, log);
  const missed = await row(project.id);
  // The daily check's lookup is held while the team's check misses again (the same miss day), then the record is fixed.
  dns.during(async () => {
    await call(checkEmailDomainOperation, team, {});
    await publish(domain);
  });
  await checkEmailDomain(project.id);
  // The daily check read the row before the team's check wrote it: its answer isn't written over that one.
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, missedAt: missed.missedAt });
});

test("an older check's answer doesn't restore sending that a no-answer check stopped meanwhile", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  // This domain's check is held at its lookup while a check with no DNS answer stops it, as that check writes it: only
  // \`verifiedAt\` and \`error\`, neither \`checkedAt\` nor the miss.
  dns.during(() =>
    prisma.emailDomain.update({ where: { projectId: project.id }, data: { verifiedAt: null, error: "Its DKIM record is no longer found: check it with your DNS provider" } }),
  );
  await checkEmailDomain(project.id);
  expect(await row(project.id)).toMatchObject({ verifiedAt: null });
});

test("when to fix a missed domain before is never later than the real moment, and moves on once that has passed and it was kept", () => {
  const missedAt = new Date("2026-12-01T05:23:00Z");
  // Within its 7 days: an hour before it's let go, on the hour.
  expect(fixBy({ missedAt, missedMailedAt: null, missedWarnedAt: null }, new Date("2026-12-03T05:23:00Z"))).toEqual(new Date("2026-12-08T04:00:00Z"));
  // In the hour before the run that removes it, and until an hour after: still its own moment, never a later one.
  expect(fixBy({ missedAt, missedMailedAt: null, missedWarnedAt: null }, new Date("2026-12-08T04:40:00Z"))).toEqual(new Date("2026-12-08T04:00:00Z"));
  expect(fixBy({ missedAt, missedMailedAt: null, missedWarnedAt: null }, new Date("2026-12-08T06:00:00Z"))).toEqual(new Date("2026-12-08T04:00:00Z"));
  // Past them, kept by its run (no clear answer): the next daily run; emailed, its second email not yet tried, the next run
  // sends that and the one after lets it go.
  const now = new Date("2026-12-08T07:00:00Z");
  expect(fixBy({ missedAt, missedMailedAt: null, missedWarnedAt: null }, now)).toEqual(new Date("2026-12-09T04:00:00Z"));
  expect(fixBy({ missedAt, missedMailedAt: missedAt, missedWarnedAt: null }, now)).toEqual(new Date("2026-12-10T04:00:00Z"));
  // A miss the team's own check wrote in the afternoon is let go by the next morning's run after its 7 days, not a day on
  // from whenever Settings is looked at: in the evening it still says that morning.
  const afternoon = new Date("2026-12-01T15:00:00Z");
  expect(fixBy({ missedAt: afternoon, missedMailedAt: null, missedWarnedAt: null }, new Date("2026-12-03T10:00:00Z"))).toEqual(new Date("2026-12-09T04:00:00Z"));
  expect(fixBy({ missedAt: afternoon, missedMailedAt: null, missedWarnedAt: null }, new Date("2026-12-08T20:00:00Z"))).toEqual(new Date("2026-12-09T04:00:00Z"));
});

test("one stopped because its record moved to another token isn't sent from again when the server's key is unset", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  await publish(domain, "0123456789abcdef0123");
  await handlers.checkEmailDomains({}, log);
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, missedAt: expect.any(Date) });

  // No lookup can be made now, and SES still verifies the shared key: the miss stands.
  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", "");
  await handlers.checkEmailDomains({}, log);
  await call(checkEmailDomainOperation, team, {});
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, missedAt: expect.any(Date) });
  // And nothing is let go without a lookup, so Settings gives no removal date.
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.fixBy).toBeNull();
});

test("a flattened domain still sending stops once SES stops verifying it, even with no lookup to make", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  flatten(domain);
  await handlers.checkEmailDomains({}, log);
  expect(await row(project.id)).toMatchObject({ verifiedAt: expect.any(Date), missedAt: expect.any(Date) });

  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", "");
  ses.identities.get(domain)!.verified = false;
  await handlers.checkEmailDomains({}, log);
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, error: expect.stringContaining("DKIM record is no longer found") });
});

test("a verified domain whose record moves to another token: no longer sent from, let go 7 days after its first miss, then added by another project", async () => {
  const { project, subdomain, team, reply } = await setup();
  const other = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  await publish(domain, "0123456789abcdef0123");

  await handlers.checkEmailDomains({}, log);
  // SES still verifies it (its key is everyone's): Tuti's own lookup stops it.
  expect(ses.identities.get(domain)!.verified).toBe(true);
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, missedAt: expect.any(Date), error: `It stopped sending: its record tuti._domainkey.${domain} points elsewhere: change it to the value shown` });
  expect((await reply("Moved")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);
  // Settings says when to fix it before: an hour before the daily run that lets it go, never later.
  const missedAt = (await row(project.id)).missedAt!.getTime();
  const shown = new Date((await call(getSupportSettings, team, {})).email!.ownDomain!.fixBy!).getTime();
  expect(shown).toBe(fixMoment(missedAt + 7 * DAY).getTime());
  expect(shown).toBeLessThanOrEqual(removingRun(missedAt + 7 * DAY) - HOUR);
  await rewind(project.id, 6);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);

  await rewind(project.id, 1);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(0);
  expect(ses.identities.has(domain)).toBe(false);
  await call(setEmailDomain, other.team, { address: `help@${domain}` });
});

test("a verified domain whose name has other records and no CNAME (a parked domain's): a miss, let go 7 days after", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  dns.cname(`tuti._domainkey.${domain}`, null);
  dns.txt(`tuti._domainkey.${domain}`, ["v=spf1 -all"]);

  await handlers.checkEmailDomains({}, log);
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, missedAt: expect.any(Date), error: expect.stringContaining("DKIM record is no longer found") });
  await rewind(project.id, 7);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(0);
});

test("one added while flattened is never given, and let go 7 days after its first miss", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  flatten(domain);
  await call(setEmailDomain, team, { address: `support@${domain}` });

  await handlers.checkEmailDomains({}, log);
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, missedAt: expect.any(Date), missedMailedAt: null });
  await rewind(project.id, 7);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(0);
  expect(ses.identities.has(domain)).toBe(false);
});

test("a sending domain that becomes flattened keeps sending, its admins emailed twice and only twice, let go a day after the second, then added by another project", async () => {
  const { owner, project, team, reply } = await setup();
  const other = await setup();
  const admin = await signUp("Ada Admin");
  const member = await signUp("Mo Member");
  await prisma.teamMember.createMany({ data: [{ projectId: project.id, userId: admin.id, role: "ADMIN" }, { projectId: project.id, userId: member.id, role: "MEMBER" }] });
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  const verifiedAt = (await row(project.id)).verifiedAt;
  flatten(domain);

  // Checks by hand and by the team, again and again: one email per stage.
  await handlers.checkEmailDomains({}, log);
  await handlers.checkEmailDomains({}, log);
  await call(checkEmailDomainOperation, team, {});
  const flattenedError = `Your DNS provider answers for tuti._domainkey.${domain} with what it points to, not the record: turn off CNAME flattening for it`;
  expect(await row(project.id)).toMatchObject({ verifiedAt, missedAt: expect.any(Date), error: flattenedError });
  expect((await reply("Still sending")).from).toContain(`<support@${domain}>`);
  // When to fix it before: an hour before it's let go at the latest, on the hour.
  const letGo = formatDeadline(fixMoment((await row(project.id)).missedAt!.getTime() + 7 * DAY));
  expect(flattenedEmails(owner.email, domain)).toEqual([`Turn off CNAME flattening for ${domain}`]);
  expect(flattenedEmails(admin.email, domain)).toHaveLength(1);
  // Its only domain, every kind going from it: "your emails", still sent for now, and stopping if it's let go.
  const told = mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject === `Turn off CNAME flattening for ${domain}`)!;
  expect(told.text).toContain(`Your emails still come from ${domain} for now.`);
  expect(told.text).toContain(`Otherwise ${domain} is removed from ${project.name}, and your emails stop coming from it.`);
  expect(flattenedEmails(member.email, domain)).toEqual([]);
  expect(mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject.includes(domain))!.text).toContain(letGo);

  await rewind(project.id, 5);
  await handlers.checkEmailDomains({}, log);
  expect(flattenedEmails(owner.email, domain)).toHaveLength(1);
  // A day or less from being let go: the second.
  await rewind(project.id, 1);
  await handlers.checkEmailDomains({}, log);
  await call(checkEmailDomainOperation, team, {});
  await handlers.checkEmailDomains({}, log);
  // Its date: 7 days after the first miss, now a day on from when it went.
  const tomorrow = day(removingRun(Math.max((await row(project.id)).missedAt!.getTime() + 7 * DAY, (await row(project.id)).missedWarnedAt!.getTime() + DAY)));
  expect(flattenedEmails(owner.email, domain)).toEqual([`Turn off CNAME flattening for ${domain}`, `${domain} stops sending on ${tomorrow}`]);
  expect(flattenedEmails(admin.email, domain)).toHaveLength(2);
  expect(await row(project.id)).toMatchObject({ verifiedAt });

  await rewind(project.id, 1);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(0);
  expect(flattenedEmails(owner.email, domain)).toHaveLength(2);
  await call(setEmailDomain, other.team, { address: `help@${domain}` });
});

test("the same on a project with no verified owner or admin: nobody to email, still let go after 7 days, then added by another project", async () => {
  const { owner, project, team } = await setup();
  const other = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: false } });
  flatten(domain);

  await handlers.checkEmailDomains({}, log);
  expect(await row(project.id)).toMatchObject({ verifiedAt: expect.any(Date), missedMailedAt: expect.any(Date) });
  await rewind(project.id, 6);
  await handlers.checkEmailDomains({}, log);
  await rewind(project.id, 1);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(0);
  expect(flattenedEmails(owner.email, domain)).toEqual([]);
  await call(setEmailDomain, other.team, { address: `help@${domain}` });
});

test("one whose second email first goes on day 7 (day 6 got no clear answer) is kept until a day after it, and let go then", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  flatten(domain);
  await handlers.checkEmailDomains({}, log);

  await rewind(project.id, 6);
  dns.fail(true);
  try {
    await handlers.checkEmailDomains({}, log);
  } finally {
    dns.fail(false);
  }
  expect(flattenedEmails(owner.email, domain)).toHaveLength(1);
  await rewind(project.id, 1);
  await handlers.checkEmailDomains({}, log);
  expect(flattenedEmails(owner.email, domain)).toHaveLength(2);
  // The date it says is the real one: a day on.
  const tomorrow = day(removingRun(Math.max((await row(project.id)).missedAt!.getTime() + 7 * DAY, (await row(project.id)).missedWarnedAt!.getTime() + DAY)));
  expect(flattenedEmails(owner.email, domain).at(-1)).toBe(`${domain} stops sending on ${tomorrow}`);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);

  await rewind(project.id, 1);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(0);
});

test("on a plan without its own address, the flattened domain's email doesn't say anything comes from it", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  // Plans sold from here on: the project's plan doesn't include its own address.
  vi.stubEnv("BILLING_CONFIG", billingFile());
  flatten(domain);
  await handlers.checkEmailDomains({}, log);
  const sent = mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject.includes(domain))!;
  expect(sent.text).not.toContain("come from");
});

test("such a domain whose flattened TXT holds a key the server doesn't sign with is no longer sent from, and sends again once it holds the server's", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
  flatten(domain, `v=DKIM1; k=rsa; p=${other}`);

  await handlers.checkEmailDomains({}, log);
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, missedMailedAt: expect.any(Date), error: expect.stringContaining("It stopped sending: your DNS provider answers") });
  // Its admins are told it doesn't send.
  const email = mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject.includes(domain))!;
  // The changelog goes only from a team's own domain: it isn't sent meanwhile, never from the support address.
  expect(email.text).toContain("Replies, feedback updates, and sign-in emails come from your support address until it's fixed. Changelog emails aren't sent until it's fixed.");
  expect(email.text).not.toContain("still come from");
  flatten(domain);
  await handlers.checkEmailDomains({}, log);
  expect(await row(project.id)).toMatchObject({ verifiedAt: expect.any(Date), error: expect.stringContaining("turn off CNAME flattening") });
});

test("a lookup that passes again gives a missed domain back and clears its day: one fixed within the 7 days is kept, and one missed again later starts over", async () => {
  const { project, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  await publish(domain, "0123456789abcdef0123");
  await handlers.checkEmailDomains({}, log);
  expect((await row(project.id)).verifiedAt).toBeNull();

  await rewind(project.id, 3);
  await publish(domain);
  await handlers.checkEmailDomains({}, log);
  expect(await row(project.id)).toMatchObject({ verifiedAt: expect.any(Date), missedAt: null, error: null });
  expect((await reply("Back")).from).toContain(`<support@${domain}>`);

  // Missed again, more than 7 days after the first miss: its own new day.
  await publish(domain, "0123456789abcdef0123");
  await handlers.checkEmailDomains({}, log);
  await rewind(project.id, 5);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);
});

test("a domain without its return path record still sends, shows the return path missing, and the server logs it", async () => {
  const { project, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  const info = vi.spyOn(serverLog, "info");
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  dns.cname(`rp.${domain}`, null);

  await handlers.checkEmailDomains({}, log);
  expect((await call(getSupportSettings, team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null, returnPathMissing: true });
  expect((await reply("No return path")).from).toContain(`<support@${domain}>`);
  expect(info).toHaveBeenCalledWith(expect.stringContaining("no return path record"), expect.objectContaining({ domain }));

  await publish(domain);
  await handlers.checkEmailDomains({}, log);
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.returnPathMissing).toBe(false);
  info.mockRestore();
});

test("a flattened sending domain whose record then goes is a miss like any other: its emails don't hold it, let go 7 days after its first miss", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  flatten(domain);
  await handlers.checkEmailDomains({}, log);
  expect(flattenedEmails(owner.email, domain)).toHaveLength(1);

  dns.txt(`tuti._domainkey.${domain}`, []);
  await rewind(project.id, 1);
  await handlers.checkEmailDomains({}, log);
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, missedMailedAt: null, error: expect.stringContaining("DKIM record is no longer found") });
  await rewind(project.id, 6);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(0);
  expect(flattenedEmails(owner.email, domain)).toHaveLength(1);
});

test("a missed domain on a server whose key was since unset isn't let go: no lookup confirms the miss", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  await publish(domain, "0123456789abcdef0123");
  await handlers.checkEmailDomains({}, log);
  await rewind(project.id, 8);

  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", "");
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);
});

/**
 * Giving a provider the key (docs/plan.md, Email providers, EP3): a step per domain and provider, written down before any
 * call, holding the domain's mail while it stands; the hour of key calls and reads; the short job; changes of key.
 */

/** A new server key: its setting, the record the operator publishes for it, and its private half as SES takes it. */
function newKey() {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    env: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    record: `v=DKIM1; k=rsa; p=${pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")}`,
    ses: pair.privateKey.export({ type: "pkcs1", format: "der" }).toString("base64"),
  };
}
type Key = ReturnType<typeof newKey>;

/** The server's record holds `key` as `domain`'s record leads to it (its token's name, as the `*.dkim` wildcard would, for this domain alone). */
const publishKey = async (key: Key, domain: string) => dns.txt(`${await tokenOf(domain)}.dkim.${DOMAIN}`, [key.record]);
/** The operator changes the server's key, and (`domain`) its record holds it. */
async function changeKey(key: Key, domain?: string) {
  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", key.env);
  if (domain) {
    await publishKey(key, domain);
  }
}
const signsWith = (domain: string) => ses.identities.get(domain)!.signing!.privateKey;
const keyCalls = (domain: string) => ses.calls.filter((c) => c === `PUT /v2/email/identities/${domain}/dkim/signing`).length;
const reads = (domain: string) => ses.calls.filter((c) => c === `GET /v2/email/identities/${domain}`).length;
/** A domain's row at SES: in `email_domain_key` for a project's first, `project_email_domain_key` for its others. */
const stepOf = async (domain: string) =>
  (await prisma.emailDomainKey.findUnique({ where: { domain_provider: { domain, provider: "ses" } } })) ??
  (await prisma.projectEmailDomainKey.findUniqueOrThrow({ where: { domain_provider: { domain, provider: "ses" } } }));
/** SES refuses every key call (as its answer to a key it won't take) while this holds. */
const refuseKeys = () => {
  ses.respond = (path) => (path.endsWith("/dkim/signing") ? 400 : undefined);
  return () => {
    ses.respond = undefined;
  };
};
const minutes = (n: number, from = Date.now()) => new Date(from + n * 60_000);
const SERVER_ERROR = "This server's own mail records aren't set up yet, so it can't be verified: nothing to change on your side, it's checked again daily";

test("a change of key: given only once the server's record holds it; while its step stands nothing goes from the domain, a refused key is given again the next minute, and it sends once verified", async () => {
  const { owner, project, subdomain, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  const verifiedAt = (await row(project.id)).verifiedAt;
  const next = newKey();
  const warn = vi.spyOn(serverLog, "warn");

  // The setting changed and the record not yet: SES keeps the key it has (which the record still holds), and it sends.
  await changeKey(next);
  await handlers.checkEmailDomains({}, log);
  expect(keyCalls(domain)).toBe(0);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("doesn't hold it yet"), expect.objectContaining({ domain }));
  expect((await reply("Old key")).from).toContain(`<support@${domain}>`);

  // The record holds it: the step is written down, and SES refuses the key.
  await publishKey(next, domain);
  const allow = refuseKeys();
  try {
    await handlers.checkEmailDomains({}, log);
  } finally {
    allow();
  }
  expect(await stepOf(domain)).toMatchObject({ openedAt: expect.any(Date) });
  expect(keyCalls(domain)).toBe(1);
  expect(signsWith(domain)).not.toBe(next.ses);
  // It keeps its verifiedAt, and nothing goes from it: sign-in links and replies from the support address, changelog emails wait.
  expect(await row(project.id)).toMatchObject({ verifiedAt, error: null });
  expect((await projectSender(project.id, "FEEDBACK")).from).not.toContain(`@${domain}`);
  expect((await reply("During")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);
  actAs(owner);
  expect(await sendEmailDomainTest(project.slug)).toEqual({ error: "Your address is being checked again with a new key: try again later" });
  actAs(null);
  const subscriber = `e2e-sub-${project.slug}@example.com`;
  await call(addChangelogSubscribers, team, { emails: [subscriber] });
  const entry = await call(createChangelogEntry, team, { title: "New key news", body: "Hi." });
  const { id } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: entry.number } });
  await prisma.changelogEntry.update({ where: { id }, data: { publishedAt: new Date(), subscribersEmailedAt: new Date(), subscribersEmailDueAt: new Date() } });
  expect(await handlers.changelogEmailed({ entryId: id }, log)).toEqual({ waiting: "its email domain is taking a new key" });
  expect(mailbox.emails.filter((e) => e.to.includes(subscriber))).toEqual([]);
  // A step the hourly limit holds back past a day still doesn't send it from the default address: only the team's own
  // domain sends a changelog where a provider is set (EP5), so it waits on.
  const { openedAt } = await stepOf(domain);
  await prisma.emailDomainKey.update({ where: { domain_provider: { domain, provider: "ses" } }, data: { openedAt: new Date(openedAt!.getTime() - DAY) } });
  const late = await call(createChangelogEntry, team, { title: "Late news", body: "Hi." });
  const lateEntry = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: late.number } });
  await prisma.changelogEntry.update({ where: { id: lateEntry.id }, data: { publishedAt: new Date(), subscribersEmailedAt: new Date(), subscribersEmailDueAt: new Date() } });
  expect(await handlers.changelogEmailed({ entryId: lateEntry.id }, log)).toEqual({ waiting: "its email domain is taking a new key" });
  expect(mailbox.emails.filter((e) => e.to.includes(subscriber))).toEqual([]);
  await prisma.emailDomainKey.update({ where: { domain_provider: { domain, provider: "ses" } }, data: { openedAt } });

  // The next minute gives it again, and SES takes it; verified, the step ends and the domain sends again.
  await handlers.workEmailKeySteps({}, log);
  expect(keyCalls(domain)).toBe(2);
  expect(signsWith(domain)).toBe(next.ses);
  ses.identities.get(domain)!.verified = true;
  await handlers.workEmailKeySteps({}, log);
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });
  expect(await row(project.id)).toMatchObject({ verifiedAt, error: null });
  expect((await reply("After")).from).toContain(`<support@${domain}>`);
  expect(await handlers.changelogEmailed({ entryId: id }, log)).toEqual({ emailed: 1 });
  expect(mailbox.emails.findLast((e) => e.to.includes(subscriber))!.from).toContain(`updates@${domain}`);
});

test("a domain SES took before steps were written down, its first check getting no DNS answer: its key is still recorded, so a later change of key is given", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  // As the release before left it: SES has the domain, and no record of the key it took.
  await prisma.emailDomainKey.deleteMany({ where: { domain } });
  dns.fail(true);
  try {
    await handlers.checkEmailDomains({}, log);
  } finally {
    dns.fail(false);
  }
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });

  // The operator changes the key and its record after that daily check: SES is given the new one.
  const next = newKey();
  await changeKey(next, domain);
  await handlers.checkEmailDomains({}, log);
  expect(keyCalls(domain)).toBe(1);
  expect(signsWith(domain)).toBe(next.ses);
});

test("a step standing on one key, the setting changed again with the record unchanged: SES verifying the key it took ends the step, and the domain keeps sending", async () => {
  const { project, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  const verifiedAt = (await row(project.id)).verifiedAt;
  const second = newKey();
  await changeKey(second, domain);
  await handlers.checkEmailDomains({}, log);
  expect(signsWith(domain)).toBe(second.ses);
  expect(await stepOf(domain)).toMatchObject({ openedAt: expect.any(Date) });

  // The operator sets a third key before its record: SES keeps the second, which the record holds, and verifies it.
  const calls = keyCalls(domain);
  await changeKey(newKey());
  ses.identities.get(domain)!.verified = true;
  await handlers.workEmailKeySteps({}, log);
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });
  expect(keyCalls(domain)).toBe(calls);
  expect(await row(project.id)).toMatchObject({ verifiedAt, error: null });
  expect((await reply("Still ours")).from).toContain(`<support@${domain}>`);
});

test("a step whose key SES took and then gave up on (its DKIM check failed, past the hour) is given the key again, and verifies", async () => {
  const { project, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  const next = newKey();
  await changeKey(next, domain);
  await handlers.checkEmailDomains({}, log);
  expect(signsWith(domain)).toBe(next.ses);
  const given = keyCalls(domain);

  // Past the hour, SES has stopped looking for the record (its check failed): the daily check gives the key again.
  await prisma.emailDomainKey.update({ where: { domain_provider: { domain, provider: "ses" } }, data: { hourEndsAt: minutes(-1) } });
  ses.identities.get(domain)!.dkimStatus = "FAILED";
  ses.findable.add(domain);
  await handlers.checkEmailDomains({}, log);
  ses.findable.delete(domain);
  expect(keyCalls(domain)).toBe(given + 1);
  await handlers.workEmailKeySteps({}, log);
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });
  expect((await reply("Again")).from).toContain(`<support@${domain}>`);
});

test("a domain with no step whose key SES gave up on (its record broken for days, then fixed) is given the key again, and sends", async () => {
  const { project, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });
  const given = keyCalls(domain);

  ses.identities.get(domain)!.dkimStatus = "FAILED";
  ses.identities.get(domain)!.verified = false;
  ses.findable.add(domain);
  await handlers.checkEmailDomains({}, log);
  ses.findable.delete(domain);
  expect(keyCalls(domain)).toBe(given + 1);
  await handlers.workEmailKeySteps({}, log);
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });
  expect((await reply("Back")).from).toContain(`<support@${domain}>`);
});

test("two checks at once of a domain whose key SES gave up on give it the key once", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  const given = keyCalls(domain);
  ses.identities.get(domain)!.dkimStatus = "FAILED";
  ses.identities.get(domain)!.verified = false;
  // This domain's check is held at its lookup while another check of it gives the key again.
  dns.during(() => checkEmailDomain(project.id));
  await checkEmailDomain(project.id);
  expect(keyCalls(domain)).toBe(given + 1);

  // Past that step's hour, SES gives up again: two daily checks at once (a team's own check gives no key while a step
  // stands) give the key once more, not twice.
  await prisma.emailDomainKey.update({ where: { domain_provider: { domain, provider: "ses" } }, data: { hourEndsAt: minutes(-1) } });
  ses.identities.get(domain)!.dkimStatus = "FAILED";
  dns.during(() => checkEmailDomain(project.id, new Date(), "daily"));
  await checkEmailDomain(project.id, new Date(), "daily");
  expect(keyCalls(domain)).toBe(given + 2);
});

test("SES checks a domain again when given a key: the key is given once, its state read each minute, and the team's own checks in the step's hour call nothing", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  const next = newKey();
  await changeKey(next, domain);

  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.get(domain)!.verified).toBe(false);
  const calls = ses.calls.length;
  for (let i = 0; i < 3; i++) {
    expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null });
  }
  expect(ses.calls).toHaveLength(calls);

  // First read unverified, the second verified.
  const before = reads(domain);
  await handlers.workEmailKeySteps({}, log);
  expect(reads(domain)).toBe(before + 1);
  expect(await stepOf(domain)).toMatchObject({ openedAt: expect.any(Date) });
  ses.identities.get(domain)!.verified = true;
  await handlers.workEmailKeySteps({}, log);
  await handlers.checkEmailDomains({}, log);
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });
  expect(keyCalls(domain)).toBe(1);
});

test("still unverified at the step's hour: off its own address with the server's error, never the team's; verified later, back after the daily check, its key given once", async () => {
  const { project, subdomain, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  await changeKey(newKey(), domain);
  await handlers.checkEmailDomains({}, log);
  const hour = (await stepOf(domain)).hourEndsAt!.getTime();

  await workEmailKeySteps({}, log, minutes(30));
  expect(await row(project.id)).toMatchObject({ verifiedAt: expect.any(Date) });
  await workEmailKeySteps({}, log, minutes(1, hour));
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, error: SERVER_ERROR });
  expect((await reply("Off")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);
  // After its run at the hour the short job leaves it to the daily check.
  const calls = ses.calls.length;
  await workEmailKeySteps({}, log, minutes(2, hour));
  expect(ses.calls).toHaveLength(calls);

  ses.identities.get(domain)!.verified = true;
  await checkEmailDomain(project.id, minutes(60 * 20, hour), "daily");
  expect(await row(project.id)).toMatchObject({ verifiedAt: expect.any(Date), error: null });
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });
  expect(keyCalls(domain)).toBe(1);
});

test("a new domain's record moved to another token during its step: the team's error at the hour, let go 7 days after its first miss, not at once and not never", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await publish(domain);
  await call(checkEmailDomainOperation, team, {});
  expect(ses.identities.has(domain)).toBe(true);
  const hour = (await stepOf(domain)).hourEndsAt!.getTime();

  await publish(domain, "0123456789abcdef0123");
  await handlers.workEmailKeySteps({}, log);
  await workEmailKeySteps({}, log, minutes(1, hour));
  const elsewhere = `Its record tuti._domainkey.${domain} points elsewhere: change it to the value shown`;
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, error: elsewhere, missedAt: expect.any(Date) });

  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(1);
  await rewind(project.id, 7);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.emailDomain.count({ where: { projectId: project.id } })).toBe(0);
  expect(ses.identities.has(domain)).toBe(false);
});

test("a second change of key after the first finished, and a third while that step stands: the current key given each time, the hour started again, and verified", async () => {
  const { project, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  const second = newKey();
  await changeKey(second, domain);
  await handlers.checkEmailDomains({}, log);
  ses.identities.get(domain)!.verified = true;
  await handlers.workEmailKeySteps({}, log);
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });

  const third = newKey();
  await changeKey(third, domain);
  await handlers.checkEmailDomains({}, log);
  expect(signsWith(domain)).toBe(third.ses);
  const { hourEndsAt } = await stepOf(domain);

  const fourth = newKey();
  await changeKey(fourth, domain);
  await workEmailKeySteps({}, log, minutes(30));
  expect(signsWith(domain)).toBe(fourth.ses);
  expect(keyCalls(domain)).toBe(3);
  expect((await stepOf(domain)).hourEndsAt!.getTime()).toBeGreaterThan(hourEndsAt!.getTime());
  ses.identities.get(domain)!.verified = true;
  await workEmailKeySteps({}, log, minutes(31));
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });
  expect((await reply("Fourth key")).from).toContain(`<support@${domain}>`);
});

test("a key SES refuses for the whole hour: off its own address at the hour with the server's error, and back once the next daily check gives it", async () => {
  const { project, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  const next = newKey();
  await changeKey(next, domain);
  const allow = refuseKeys();
  let hour: number;
  try {
    await handlers.checkEmailDomains({}, log);
    hour = (await stepOf(domain)).hourEndsAt!.getTime();
    await workEmailKeySteps({}, log, minutes(30));
    await workEmailKeySteps({}, log, minutes(1, hour));
  } finally {
    allow();
  }
  expect(await row(project.id)).toMatchObject({ verifiedAt: null, error: SERVER_ERROR });

  ses.findable.add(domain);
  await checkEmailDomain(project.id, minutes(60 * 20, hour), "daily");
  ses.findable.delete(domain);
  expect(signsWith(domain)).toBe(next.ses);
  expect(await row(project.id)).toMatchObject({ verifiedAt: expect.any(Date), error: null });
  expect((await reply("Taken")).from).toContain(`<support@${domain}>`);
});

test("past a step's hour the team's own check calls SES once an hour at most, from its share of the hourly limit, and another project's step still gets its calls", async () => {
  const [a, b, c] = [await setup(), await setup(), await setup()];
  const domain = (s: Awaited<ReturnType<typeof setup>>) => `${s.project.slug}.example.com`;
  for (const s of [a, b, c]) {
    await call(setEmailDomain, s.team, { address: `support@${domain(s)}` });
    await verify(domain(s), s.team);
  }
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { domainCallsPerHour: 10 } }));
  const next = newKey();
  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", next.env);
  for (const s of [a, b, c]) {
    await publishKey(next, domain(s));
  }
  // An hour of its own, far from the other tests' calls.
  const at = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 40 * DAY + 5 * 60_000);
  await checkEmailDomain(a.project.id, new Date(at.getTime() - 3 * HOUR), "daily");
  await checkEmailDomain(c.project.id, new Date(at.getTime() - 3 * HOUR), "daily");
  await checkEmailDomain(b.project.id, at, "daily");

  const readsOfA = reads(domain(a));
  for (let i = 0; i < 4; i++) {
    await checkEmailDomain(a.project.id, minutes(i, at.getTime()));
  }
  expect(reads(domain(a))).toBe(readsOfA + 1);
  // The teams' share this hour is spent: another team's check waits too.
  const readsOfC = reads(domain(c));
  await checkEmailDomain(c.project.id, minutes(5, at.getTime()));
  expect(reads(domain(c))).toBe(readsOfC);
  // The other project's step goes on, each minute.
  const readsOfB = reads(domain(b));
  for (let i = 1; i <= 3; i++) {
    await workEmailKeySteps({}, log, minutes(i, at.getTime()));
  }
  expect(reads(domain(b))).toBe(readsOfB + 3);
  // An hour on, the team's check calls again.
  await checkEmailDomain(a.project.id, minutes(61, at.getTime()));
  expect(reads(domain(a))).toBe(readsOfA + 2);
});

test("a change of key run by hand past the hourly limit: what's left is given by the short job once the limit resets, each key once", async () => {
  const teams = await Promise.all(
    Array.from({ length: 6 }, async () => {
      const s = await setup();
      const domain = `${s.project.slug}.example.com`;
      await call(setEmailDomain, s.team, { address: `support@${domain}` });
      await verify(domain, s.team);
      return { ...s, domain };
    }),
  );
  vi.stubEnv("TUTI_CONFIG", configFile({ email: { domainCallsPerHour: 10 } }));
  const next = newKey();
  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", next.env);
  for (const { domain } of teams) {
    await publishKey(next, domain);
  }
  const at = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 60 * DAY + 5 * 60_000);
  for (const { project } of teams) {
    await checkEmailDomain(project.id, at, "daily");
  }
  // Nine calls an hour for steps (a tenth kept for teams): a key and a read each, so the sixth waits.
  const left = teams.filter(({ domain }) => signsWith(domain) !== next.ses);
  expect(left.map(({ domain }) => domain)).toEqual([teams[5]!.domain]);
  expect(await stepOf(teams[5]!.domain)).toMatchObject({ heldSince: at });

  await workEmailKeySteps({}, log, minutes(1, at.getTime()));
  expect(signsWith(teams[5]!.domain)).not.toBe(next.ses);
  await workEmailKeySteps({}, log, minutes(60, at.getTime()));
  for (const { domain } of teams) {
    expect(signsWith(domain)).toBe(next.ses);
    expect(keyCalls(domain)).toBe(1);
  }
  // The fifth's key was taken and its read held: the minutes it was held don't count toward its hour (an hour from the key).
  expect((await stepOf(teams[4]!.domain)).hourEndsAt).toEqual(minutes(120, at.getTime()));
  // The sixth's hour starts from its key, taken an hour on.
  expect((await stepOf(teams[5]!.domain)).hourEndsAt).toEqual(minutes(120, at.getTime()));
});

test("two runs giving a domain the key at once: the one that finds it taken doesn't give it again", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  const next = newKey();
  await changeKey(next, domain);
  // This domain's check, held at its lookup while another run gives the key.
  dns.during(() => checkEmailDomain(project.id, new Date(), "daily"));
  await checkEmailDomain(project.id, new Date(), "daily");
  expect(signsWith(domain)).toBe(next.ses);
  expect(keyCalls(domain)).toBe(1);
});

test("a flattened sending domain when the key setting changes before its record: SES keeps its key and the domain keeps sending", async () => {
  const { project, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  flatten(domain);
  await handlers.checkEmailDomains({}, log);
  expect((await reply("Flattened")).from).toContain(`<support@${domain}>`);

  await changeKey(newKey());
  await handlers.checkEmailDomains({}, log);
  expect(keyCalls(domain)).toBe(0);
  expect(await row(project.id)).toMatchObject({ verifiedAt: expect.any(Date) });
  expect((await reply("New setting")).from).toContain(`<support@${domain}>`);
});

test("a flattened sending domain checked between its record's change and SES taking the new key keeps its verifiedAt, and sends once SES has it verified", async () => {
  const { project, subdomain, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  flatten(domain);
  await handlers.checkEmailDomains({}, log);
  const verifiedAt = (await row(project.id)).verifiedAt;

  const next = newKey();
  await changeKey(next, domain);
  flatten(domain, next.record);
  const allow = refuseKeys();
  try {
    await handlers.checkEmailDomains({}, log);
  } finally {
    allow();
  }
  expect(await row(project.id)).toMatchObject({ verifiedAt, error: expect.stringContaining("turn off CNAME flattening") });
  expect((await reply("Step")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);

  ses.findable.add(domain);
  await handlers.workEmailKeySteps({}, log);
  ses.findable.delete(domain);
  expect(await row(project.id)).toMatchObject({ verifiedAt });
  expect((await reply("Taken")).from).toContain(`<support@${domain}>`);
});

test("a flattened sending domain whose new key SES takes and leaves pending keeps its verifiedAt and flattened error through the step, and sends once SES verifies it", async () => {
  const { project, subdomain, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  flatten(domain);
  await handlers.checkEmailDomains({}, log);
  const verifiedAt = (await row(project.id)).verifiedAt;

  const next = newKey();
  await changeKey(next, domain);
  flatten(domain, next.record);
  await handlers.checkEmailDomains({}, log);
  expect(signsWith(domain)).toBe(next.ses);
  expect(await row(project.id)).toMatchObject({ verifiedAt, error: expect.stringContaining("turn off CNAME flattening") });
  expect((await reply("Step")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);

  // SES's check of the new key passes.
  ses.identities.get(domain)!.verified = true;
  await handlers.workEmailKeySteps({}, log);
  expect(await stepOf(domain)).toMatchObject({ openedAt: null });
  expect(await row(project.id)).toMatchObject({ verifiedAt });
  expect((await reply("Taken")).from).toContain(`<support@${domain}>`);
});

test("a step whose key SES hasn't taken, the setting changed again before its record: SES's verified, left from the old key, doesn't end it", async () => {
  const { project, subdomain, team, reply } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  // The second key's record replaces the first's, and SES refuses the second key: it holds the first, still verified.
  await changeKey(newKey(), domain);
  const allow = refuseKeys();
  try {
    await handlers.checkEmailDomains({}, log);
  } finally {
    allow();
  }
  expect(await stepOf(domain)).toMatchObject({ openedAt: expect.any(Date) });

  // A third key set before its record: nothing can be given, and the first key's record is gone, so the step stands.
  await changeKey(newKey());
  await handlers.workEmailKeySteps({}, log);
  expect(await stepOf(domain)).toMatchObject({ openedAt: expect.any(Date) });
  expect((await reply("Held")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);
});

test("DNS without a clear answer during a step changes nothing (SES checking the new key isn't a lost record), and past its hour the short job reads SES once", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  await changeKey(newKey(), domain);
  await handlers.checkEmailDomains({}, log);
  const { verifiedAt } = await row(project.id);
  const hour = (await stepOf(domain)).hourEndsAt!.getTime();

  dns.fail(true);
  try {
    await workEmailKeySteps({}, log, minutes(10));
    expect(await row(project.id)).toMatchObject({ verifiedAt, error: null });
    const before = reads(domain);
    for (let i = 1; i <= 3; i++) {
      await workEmailKeySteps({}, log, minutes(i, hour));
    }
    expect(reads(domain)).toBe(before + 1);
  } finally {
    dns.fail(false);
  }
});

/**
 * Several own domains per project (EP3): its first stays in `email_domain`, where the release before reads it, and those
 * added after it go beside it, in `project_email_domain`; replies come from the first.
 */

test("several domains: each added, checked and given to SES on its own; replies from the first; a domain is one project's across both tables", async () => {
  const { project, subdomain, team, reply } = await setup();
  const other = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  await call(setEmailDomain, team, { address: `support@${a}` });
  const settings = await call(setEmailDomain, team, { address: `hello@${b}` });
  expect(settings.email!.ownDomain).toMatchObject({ address: `support@${a}` });
  expect(settings.email!.ownDomain!.domains.map((own) => [own.domain, own.address, own.records[0]!.value])).toEqual([
    [a, `support@${a}`, `${await tokenOf(a)}.dkim.${DOMAIN}`],
    [b, `hello@${b}`, `${await tokenOf(b)}.dkim.${DOMAIN}`],
  ]);
  expect(await prisma.projectEmailDomain.findMany({ where: { projectId: project.id }, select: { domain: true } })).toEqual([{ domain: b }]);
  await expect(call(setEmailDomain, other.team, { address: `help@${b}` })).rejects.toMatchObject({ status: 409, code: "domain_taken" });

  // The second checked by name: given once its record is found, the first untouched.
  await verify(b, team);
  expect(ses.identities.get(b)).toMatchObject({ tags: { "tuti-project": project.id } });
  expect(ses.identities.has(a)).toBe(false);
  expect((await call(getSupportSettings, team, {})).email!.ownDomain).toMatchObject({ verified: false, domains: [{ domain: a, verified: false }, { domain: b, verified: true }] });
  expect((await reply("Before")).from).toContain(`<support@${subdomain}.${DOMAIN}>`);
  await verify(a, team);
  expect((await reply("After")).from).toContain(`<support@${a}>`);

  // Another address on it changes that one's alone.
  expect((await call(setEmailDomain, team, { address: `hi@${b}` })).email!.ownDomain).toMatchObject({ address: `support@${a}`, domains: [{ address: `support@${a}` }, { address: `hi@${b}` }] });
  // Only the project's own.
  await expect(call(checkEmailDomainOperation, team, { domain: "nope.example.com" })).rejects.toMatchObject({ status: 404 });
  await expect(call(checkEmailDomainOperation, other.team, { domain: b })).rejects.toMatchObject({ status: 404 });
  await call(removeEmailDomain, other.team, { domain: b });
  expect(ses.identities.has(b)).toBe(true);

  // Removed by name: SES forgets it, and the first keeps sending.
  expect((await call(removeEmailDomain, team, { domain: b })).email!.ownDomain!.domains.map((own) => own.domain)).toEqual([a]);
  expect(ses.identities.has(b)).toBe(false);
  expect((await reply("Still")).from).toContain(`<support@${a}>`);
});

test("a removal naming the first domain, after it's gone and the next moved in (Settings open in a stale tab), leaves the new first alone", async () => {
  const { project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  await call(setEmailDomain, team, { address: `support@${a}` });
  await call(setEmailDomain, team, { address: `hello@${b}` });
  await call(removeEmailDomain, team, { domain: a });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain).toMatchObject({ address: `hello@${b}` });
  // The stale tab's dialog names the domain it shows, as Settings' Remove sends it: nothing left to remove.
  expect((await call(removeEmailDomain, team, { domain: a })).email!.ownDomain).toMatchObject({ address: `hello@${b}` });
  expect(await prisma.emailDomain.findUnique({ where: { projectId: project.id } })).toMatchObject({ domain: b });
});

test("removing the first moves the oldest other one in as it is, its key rows and its own first-missed day with it, never the removed one's; the daily check covers both tables", async () => {
  const { project, team, reply } = await setup();
  const [a, b, c] = ["com", "org", "net"].map((tld) => `${project.slug}.example.${tld}`) as [string, string, string];
  for (const domain of [a, b, c]) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
  }
  await verify(a, team);
  await verify(b, team);
  // The first's record moves to another token, and the third's never comes: the daily check misses both.
  await publish(a, "0123456789abcdef0123");
  await handlers.checkEmailDomains({}, log);
  expect(await rowOf(a)).toMatchObject({ missedAt: expect.any(Date), verifiedAt: null });
  expect(await rowOf(b)).toMatchObject({ missedAt: null, verifiedAt: expect.any(Date) });
  const { missedAt } = await rowOf(c);
  expect(missedAt).toBeInstanceOf(Date);
  const taken = (await stepOf(b)).taken;
  expect(taken).toEqual(expect.any(String));

  await call(removeEmailDomain, team, {});
  expect(await row(project.id)).toMatchObject({ domain: b, missedAt: null, verifiedAt: expect.any(Date) });
  expect(await prisma.emailDomainKey.findUnique({ where: { domain_provider: { domain: b, provider: "ses" } } })).toMatchObject({ taken });
  expect(await prisma.emailDomainKey.count({ where: { domain: a } })).toBe(0);
  expect((await reply("Moved in")).from).toContain(`<support@${b}>`);

  await call(removeEmailDomain, team, { domain: b });
  expect(await row(project.id)).toMatchObject({ domain: c, missedAt });
  expect(await prisma.projectEmailDomain.count({ where: { projectId: project.id } })).toBe(0);
});

test("one added after the first, its record never in, is let go 7 days after its first miss, and then another project can add it", async () => {
  const { project, team } = await setup();
  const other = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  await call(setEmailDomain, team, { address: `support@${a}` });
  await verify(a, team);
  await call(setEmailDomain, team, { address: `support@${b}` });
  await handlers.checkEmailDomains({}, log);
  expect(await rowOf(b)).toMatchObject({ missedAt: expect.any(Date) });
  const back = (days: number) =>
    prisma.$executeRaw`UPDATE "project_email_domain" SET "missedAt" = "missedAt" - make_interval(days => ${days}) WHERE "domain" = ${b}`;

  await back(6);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.projectEmailDomain.count({ where: { domain: b } })).toBe(1);
  await back(1);
  await handlers.checkEmailDomains({}, log);
  expect(await prisma.projectEmailDomain.count({ where: { domain: b } })).toBe(0);
  expect(await row(project.id)).toMatchObject({ domain: a, verifiedAt: expect.any(Date) });
  await call(setEmailDomain, other.team, { address: `help@${b}` });
});

test("the release before removing the first, knowing nothing of the others: the next read of the project's domains moves one in, with its key rows; the removed one's go", async () => {
  const one = await setup();
  const two = await setup();
  for (const { project, team } of [one, two]) {
    for (const domain of [`${project.slug}.example.com`, `${project.slug}.example.org`]) {
      await call(setEmailDomain, team, { address: `support@${domain}` });
      await verify(domain, team);
    }
    // As the release before removes it, knowing nothing of the others.
    await prisma.emailDomain.delete({ where: { projectId: project.id } });
    expect(await prisma.emailDomainKey.count({ where: { domain: `${project.slug}.example.com` } })).toBe(0);
  }
  // Read by Settings...
  expect((await call(getSupportSettings, one.team, {})).email!.ownDomain).toMatchObject({ address: `support@${one.project.slug}.example.org`, verified: true });
  expect(await row(one.project.id)).toMatchObject({ domain: `${one.project.slug}.example.org` });
  expect(await stepOf(`${one.project.slug}.example.org`)).toMatchObject({ taken: expect.any(String) });
  // ...or by the daily check.
  await handlers.checkEmailDomains({}, log);
  expect(await row(two.project.id)).toMatchObject({ domain: `${two.project.slug}.example.org`, verifiedAt: expect.any(Date) });
  expect((await two.reply("Moved in")).from).toContain(`<support@${two.project.slug}.example.org>`);
});

test("a domain the release before gives another project meanwhile (it reads only email_domain) is refused at verifying, its record found or not", async () => {
  const one = await setup();
  const two = await setup();
  const domain = `${one.project.slug}.example.org`;
  await call(setEmailDomain, one.team, { address: `support@${one.project.slug}.example.com` });
  await call(setEmailDomain, one.team, { address: `support@${domain}` });
  // The release before adds it as the other project's first, and its team points the record at that one's token.
  const token = "abcdefabcdefabcdefab";
  await prisma.emailDomain.create({ data: { projectId: two.project.id, domain, address: `help@${domain}`, dkimTokens: [], token } });
  await publish(domain, token);
  ses.findable.add(domain);
  try {
    expect((await call(checkEmailDomainOperation, two.team, {})).email!.ownDomain).toMatchObject({ verified: false, error: "This domain is set up for sending elsewhere" });
    expect(ses.identities.has(domain)).toBe(false);
  } finally {
    ses.findable.delete(domain);
  }
});

test("one project's repeated checks on many domains past their steps' hour: one SES call an hour, whichever domain", async () => {
  const { project, team } = await setup();
  const names = ["com", "org", "net"].map((tld) => `${project.slug}.example.${tld}`);
  for (const domain of names) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
    await verify(domain, team);
  }
  const next = newKey();
  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", next.env);
  for (const domain of names) {
    await publishKey(next, domain);
  }
  // An hour of its own, far from the other tests' calls.
  const at = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 50 * DAY + 5 * 60_000);
  for (const domain of names) {
    await checkEmailDomain(project.id, new Date(at.getTime() - 3 * HOUR), "daily", domain);
  }
  const allReads = () => names.reduce((sum, domain) => sum + reads(domain), 0);
  const before = allReads();
  for (let i = 0; i < 3; i++) {
    for (const domain of names) {
      await checkEmailDomain(project.id, minutes(i, at.getTime()), "team", domain);
    }
  }
  expect(allReads()).toBe(before + 1);
  // The release before's short job reads the first domains' steps through their `email_domain` row: the others' aren't there.
  const oldShortJob = await prisma.emailDomainKey.findMany({ where: { provider: "ses", openedAt: { not: null } }, select: { emailDomain: { select: { projectId: true } } } });
  expect(oldShortJob.filter((step) => step.emailDomain.projectId === project.id)).toHaveLength(1);
  expect(await prisma.projectEmailDomainKey.count({ where: { openedAt: { not: null } } })).toBeGreaterThanOrEqual(2);
  for (const domain of names) {
    await checkEmailDomain(project.id, minutes(61, at.getTime()), "team", domain);
  }
  expect(allReads()).toBe(before + 2);
});

test("one domain's step ending doesn't free the project's team call: another domain checked within the hour calls SES no more", async () => {
  const { project, team } = await setup();
  const names = ["com", "org"].map((tld) => `${project.slug}.example.${tld}`) as [string, string];
  for (const domain of names) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
    await verify(domain, team);
  }
  const next = newKey();
  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", next.env);
  for (const domain of names) {
    await publishKey(next, domain);
  }
  // An hour of its own, far from the other tests' calls.
  const at = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 51 * DAY + 5 * 60_000);
  for (const domain of names) {
    await checkEmailDomain(project.id, new Date(at.getTime() - 3 * HOUR), "daily", domain);
  }
  const [a, b] = names;
  ses.identities.get(a)!.verified = true;
  const before = reads(a) + reads(b);
  // The team's check of the first calls SES, and its step ends.
  await checkEmailDomain(project.id, at, "team", a);
  expect(await stepOf(a)).toMatchObject({ openedAt: null });
  await checkEmailDomain(project.id, minutes(1, at.getTime()), "team", b);
  expect(reads(a) + reads(b)).toBe(before + 1);
  await checkEmailDomain(project.id, minutes(61, at.getTime()), "team", b);
  expect(reads(a) + reads(b)).toBe(before + 2);
});

test("emails forwarded from another of its domains' addresses show on that domain", async () => {
  const { project, subdomain, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  await call(setEmailDomain, team, { address: `support@${a}` });
  await call(setEmailDomain, team, { address: `hello@${b}` });
  await postEmail(rawEmail({ from: "e2e-kim@example.com", to: `hello@${b}` }), { recipient: supportAddress(subdomain, DOMAIN) });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain).toMatchObject({ receivedAt: null, domains: [{ receivedAt: null }, { receivedAt: expect.any(Date) }] });
});

test("the first let go by the daily check: the next one moves in at once, and replies come from it", async () => {
  const { project, team, reply } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
    await verify(domain, team);
  }
  await publish(a, "0123456789abcdef0123");
  await handlers.checkEmailDomains({}, log);
  await rewind(project.id, 7);
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.has(a)).toBe(false);
  expect(await row(project.id)).toMatchObject({ domain: b, verifiedAt: expect.any(Date) });
  expect((await reply("Moved in")).from).toContain(`<support@${b}>`);
});

test("a domain the project has in both tables (the release before added it again as the first) is removed from both: it doesn't come back as the first", async () => {
  const { project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
    await verify(domain, team);
  }
  // The release before removes the first, and adds the second again as its first.
  await prisma.emailDomain.delete({ where: { projectId: project.id } });
  await prisma.emailDomain.create({ data: { projectId: project.id, domain: b, address: `support@${b}`, dkimTokens: [], token: "abcdefabcdefabcdefab" } });

  expect((await call(removeEmailDomain, team, { domain: b })).email!.ownDomain).toMatchObject({ address: null, domains: [] });
  expect(await prisma.projectEmailDomain.count({ where: { projectId: project.id } })).toBe(0);
  expect(ses.identities.has(b)).toBe(false);
});

test("a project can have up to 10 domains", async () => {
  const { project, team } = await setup();
  for (let i = 0; i < 10; i++) {
    await call(setEmailDomain, team, { address: `support@d${i}.${project.slug}.example.com` });
  }
  await expect(call(setEmailDomain, team, { address: `support@d10.${project.slug}.example.com` })).rejects.toMatchObject({ status: 409, code: "domain_limit" });
  // Another address on one it has still changes.
  await call(setEmailDomain, team, { address: `help@d9.${project.slug}.example.com` });
  await call(removeEmailDomain, team, { domain: `d3.${project.slug}.example.com` });
  await call(setEmailDomain, team, { address: `support@d10.${project.slug}.example.com` });
});

test("Settings' form adds a first domain alone, and a new domain only: once another admin added one, its address on another domain is refused, as is one on a domain it has; the API's adds it beside the first", async () => {
  const { project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  await call(setEmailDomain, team, { address: `support@${a}`, first: true });
  await expect(call(setEmailDomain, team, { address: `support@${b}`, first: true })).rejects.toMatchObject({ status: 409, code: "domain_set", message: `Remove ${a} first` });
  expect(await prisma.projectEmailDomain.count({ where: { projectId: project.id } })).toBe(0);
  // Another address on the first still changes.
  expect((await call(setEmailDomain, team, { address: `e2e-help@${a}`, first: true })).email!.ownDomain).toMatchObject({ address: `e2e-help@${a}` });
  expect((await call(setEmailDomain, team, { address: `support@${b}` })).email!.ownDomain!.domains.map((own) => own.domain)).toEqual([a, b]);
  // Its "Add domain" adds one: an address on a domain the project has is refused, that domain's address unchanged.
  for (const first of [true, undefined]) {
    await expect(call(setEmailDomain, team, { address: `e2e-news@${a}`, adding: true, first })).rejects.toMatchObject({ status: 409, code: "domain_added", message: `${a} is already added` });
  }
  await expect(call(setEmailDomain, team, { address: `e2e-news@${b}`, adding: true })).rejects.toMatchObject({ status: 409, code: "domain_added" });
  expect((await call(getSupportSettings, team, {})).email!.ownDomain!.domains.map((own) => own.address)).toEqual([`e2e-help@${a}`, `support@${b}`]);
});

test("moving the next domain in waits for the release before giving that domain to another project as its first: never both projects'", async () => {
  const one = await setup();
  const two = await setup();
  const [a, x] = [`${one.project.slug}.example.com`, `${one.project.slug}.example.org`];
  await call(setEmailDomain, one.team, { address: `support@${a}` });
  await call(setEmailDomain, one.team, { address: `support@${x}` });
  // The release before removes the first, knowing nothing of the others.
  await prisma.emailDomain.delete({ where: { projectId: one.project.id } });
  // While the release before adds x as the other project's first, under x's lock (it checks only email_domain), the first
  // project's domains are read, which would move x in.
  await withEmailDomainLocks([two.project.id, x], async (tx) => {
    await call(getSupportSettings, one.team, {});
    await tx.emailDomain.create({ data: { projectId: two.project.id, domain: x, address: `help@${x}`, dkimTokens: [], token: "abcdefabcdefabcdefab" } });
  });
  expect(await prisma.emailDomain.findUnique({ where: { domain: x } })).toMatchObject({ projectId: two.project.id });
  // Read again, x is the other project's: it stays where it is.
  expect((await call(getSupportSettings, one.team, {})).email!.ownDomain).toMatchObject({ address: null, domains: [{ domain: x }] });
  expect(await prisma.emailDomain.findUnique({ where: { projectId: one.project.id } })).toBeNull();
});

test("removing the first while the next one is another project's first (the release before gave it meanwhile): it stays where it is, and removing and the daily check still work", async () => {
  const one = await setup();
  const two = await setup();
  const [a, x] = [`${one.project.slug}.example.com`, `${one.project.slug}.example.org`];
  await call(setEmailDomain, one.team, { address: `support@${a}` });
  await call(setEmailDomain, one.team, { address: `support@${x}` });
  await prisma.emailDomain.create({ data: { projectId: two.project.id, domain: x, address: `help@${x}`, dkimTokens: [], token: "abcdefabcdefabcdefab" } });

  expect((await call(removeEmailDomain, one.team, {})).email!.ownDomain).toMatchObject({ address: null, domains: [{ domain: x }] });
  expect(await prisma.emailDomain.findUnique({ where: { domain: x } })).toMatchObject({ projectId: two.project.id });
  expect(await handlers.checkEmailDomains({}, log)).toMatchObject({ failed: 0 });
});

test("one of its other domains answered flattened: its admins' email doesn't say replies come from it", async () => {
  const { owner, project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
    await verify(domain, team);
  }
  flatten(b);
  await handlers.checkEmailDomains({}, log);
  const sent = mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject.includes(b))!;
  expect(sent.subject).toBe(`Turn off CNAME flattening for ${b}`);
  expect(sent.text).not.toContain("Replies");
});

test("one of its other domains answered flattened while the changelog goes from it: its admins' email says so, and that it stops", async () => {
  const { owner, project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
    await verify(domain, team);
  }
  await call(setEmailSender, team, { kind: "changelog", address: `news@${b}` });
  flatten(b);
  await handlers.checkEmailDomains({}, log);
  const first = mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject.includes(b))!;
  expect(first.text).toContain(`Changelog emails still come from ${b} for now.`);
  expect(first.text).toContain(`Otherwise ${b} is removed from ${project.name}, and changelog emails stop coming from it.`);

  // A day or less before it's let go: the second email says it stops sending.
  await prisma.$executeRaw`UPDATE "project_email_domain" SET "missedAt" = "missedAt" - interval '6 days', "missedMailedAt" = "missedMailedAt" - interval '6 days' WHERE "domain" = ${b}`;
  await handlers.checkEmailDomains({}, log);
  const missed = await rowOf(b);
  const tomorrow = day(removingRun(Math.max(missed.missedAt!.getTime() + 7 * DAY, missed.missedWarnedAt!.getTime() + DAY)));
  expect(flattenedEmails(owner.email, b).at(-1)).toBe(`${b} stops sending on ${tomorrow}`);
});

test("another domain's flattened TXT holding a key the server doesn't sign with: the changelog it sent moves to the first domain, and its admins' email says it doesn't come from there until it's fixed", async () => {
  const { owner, project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
    await verify(domain, team);
  }
  await call(setEmailSender, team, { kind: "changelog", address: `news@${b}` });
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
  flatten(b, `v=DKIM1; k=rsa; p=${other}`);
  await handlers.checkEmailDomains({}, log);
  const sent = mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject.includes(b))!;
  expect(sent.text).toContain(`Changelog emails don't come from ${b} until it's fixed.`);
  expect(sent.text).not.toContain("support address");
});

test("the changelog's domain stopped while the only other one is taking a new key: its admins are told the changelog moves, not that it waits", async () => {
  const { owner, project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
    await verify(domain, team);
  }
  await call(setEmailSender, team, { kind: "changelog", address: `news@${b}` });
  // The first's key step standing: the changelog waits it out, then goes from there.
  await prisma.emailDomainKey.updateMany({ where: { domain: a }, data: { openedAt: new Date(), hourEndsAt: new Date(Date.now() + 3_600_000) } });
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
  flatten(b, `v=DKIM1; k=rsa; p=${other}`);
  // B's daily check alone (the first's would end its step first).
  await checkEmailDomain(project.id, new Date(), "daily", b);
  expect(await prisma.emailDomainKey.findFirst({ where: { domain: a } })).toMatchObject({ openedAt: expect.any(Date) });
  const sent = mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject.includes(b))!;
  expect(sent.text).toContain(`Changelog emails don't come from ${b} until it's fixed.`);
  expect(sent.text).not.toContain("Changelog emails aren't sent");
});

test("a further domain answered flattened while its own key step stands: its admins aren't told its mail still comes from it", async () => {
  const { owner, project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
    await verify(domain, team);
  }
  await call(setEmailSender, team, { kind: "conversations", address: `help@${b}` });
  // B taking a new key, which the provider hasn't checked yet: replies go from the first meanwhile.
  ses.identities.get(b)!.verified = false;
  await prisma.projectEmailDomainKey.updateMany({ where: { domain: b }, data: { openedAt: new Date(), hourEndsAt: new Date(Date.now() + 3_600_000) } });
  expect(await prisma.projectEmailDomainKey.count({ where: { domain: b, openedAt: { not: null } } })).toBe(1);
  flatten(b);
  await checkEmailDomain(project.id, new Date(), "daily", b);
  const sent = mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject.includes(b))!;
  expect(sent.text).not.toMatch(/still come from/);
});

test("its first domain answered flattened while replies go from another: its admins' email names only what goes from the first", async () => {
  const { owner, project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { address: `support@${domain}` });
    await verify(domain, team);
  }
  await call(setEmailSender, team, { kind: "conversations", address: `help@${b}` });
  flatten(a);
  await handlers.checkEmailDomains({}, log);
  const sent = mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject.includes(a))!;
  expect(sent.text).toContain(`Changelog emails, feedback updates, and sign-in emails still come from ${a} for now.`);
  expect(sent.text).not.toMatch(/replies/i);
});

test("support.get says who each kind falls back to, as it's sent: none set, the first's address for replies and updates@ it for the rest; a default sender while its domain sends", async () => {
  const { project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  for (const domain of [a, b]) {
    await call(setEmailDomain, team, { address: `e2e-support@${domain}` });
    await verify(domain, team);
  }
  const defaults = async () => (await call(getSupportSettings, team, {})).email!.ownDomain!.defaults;
  const first = (address: string) => ({ name: null, address });
  const firstDomain = { default: first(`updates@${a}`), conversations: first(`e2e-support@${a}`), changelog: first(`updates@${a}`), feedback: first(`updates@${a}`), signIn: first(`updates@${a}`) };
  expect(await defaults()).toEqual(firstDomain);

  // A default sender: every kind from it; the default sender's own fallback stays the first domain's.
  await call(setEmailSender, team, { kind: "default", address: `e2e-news@${b}`, name: "Acme News" });
  const news = { name: "Acme News", address: `e2e-news@${b}` };
  expect(await defaults()).toEqual({ default: first(`updates@${a}`), conversations: news, changelog: news, feedback: news, signIn: news });

  // Its domain taking a new key doesn't send meanwhile, though Settings still shows it verified: the fallback; but the
  // changelog waits for the key and then goes from it.
  await prisma.projectEmailDomainKey.updateMany({ where: { domain: b }, data: { openedAt: new Date(), hourEndsAt: new Date(Date.now() + 3_600_000) } });
  expect(await defaults()).toEqual({ ...firstDomain, changelog: news });
});

test("the short job works the key step of a domain added after the first", async () => {
  const { project, team } = await setup();
  const [a, b] = [`${project.slug}.example.com`, `${project.slug}.example.org`];
  await call(setEmailDomain, team, { address: `e2e-support@${a}` });
  await call(setEmailDomain, team, { address: `e2e-support@${b}` });
  await publish(b);
  await call(checkEmailDomainOperation, team, { domain: b });
  expect(await stepOf(b)).toMatchObject({ openedAt: expect.any(Date) });
  ses.identities.get(b)!.verified = true;
  await handlers.workEmailKeySteps({}, log);
  expect(await rowOf(b)).toMatchObject({ verifiedAt: expect.any(Date) });
  expect(await stepOf(b)).toMatchObject({ openedAt: null });
});

test("a verified domain taking a new key reads as verified but not sending, so Settings shows no sender on it in use", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `e2e-support@${domain}` });
  await verify(domain, team);
  const own = async () => (await call(getSupportSettings, team, {})).email!.ownDomain!.domains[0]!;
  expect(await own()).toMatchObject({ verified: true, sending: true });
  await prisma.emailDomainKey.upsert({
    where: { domain_provider: { domain, provider: "ses" } },
    create: { domain, provider: "ses", openedAt: new Date(), hourEndsAt: new Date(Date.now() + 3_600_000) },
    update: { openedAt: new Date(), hourEndsAt: new Date(Date.now() + 3_600_000) },
  });
  expect(await own()).toMatchObject({ verified: true, sending: false });

  // Its step done, but the project on a plan without its own domains: nothing goes from it either.
  await prisma.emailDomainKey.updateMany({ where: { domain }, data: { openedAt: null, hourEndsAt: null } });
  expect(await own()).toMatchObject({ verified: true, sending: true });
  vi.stubEnv("BILLING_CONFIG", billingFile());
  expect(await own()).toMatchObject({ verified: true, sending: false });
});
