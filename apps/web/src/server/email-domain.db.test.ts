import { createPrivateKey, generateKeyPairSync } from "node:crypto";

import { billingFile, startDnsFake } from "@tuti/testkit";
import { prisma } from "@tuti/db";
import { checkEmailDomain, fixBy, handlers } from "@tuti/jobs";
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
import { replyToConversation } from "./operations/conversations";
import { checkEmailDomainOperation, getSupportSettings, removeEmailDomain, setEmailDomain } from "./operations/support";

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
beforeEach(() => {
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

const tokenOf = async (domain: string) => (await prisma.emailDomain.findUniqueOrThrow({ where: { domain } })).token!;

/** The team adds its two records (`token`: as another domain's left behind, leading to that one's token). */
async function publish(domain: string, token?: string) {
  const at = token ?? (await tokenOf(domain));
  dns.cname(`tuti._domainkey.${domain}`, `${at}.dkim.${DOMAIN}`);
  dns.cname(`rp.${domain}`, `${at}.rp.${DOMAIN}`);
}

/** Its records added and found, SES given it and finding them too: it sends. */
async function verify(domain: string, team: { actor: { kind: "user"; userId: string }; projectId: string }) {
  await publish(domain);
  await call(checkEmailDomainOperation, team, {});
  ses.identities.get(domain)!.verified = true;
  await call(checkEmailDomainOperation, team, {});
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

  ses.identities.get(domain)!.verified = true;
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null });
  const email = await reply("Second");
  expect(email.from).toBe(`"Olive Owner at ${project.name}" <support@${domain}>`);
  // Replies still come back to the conversation's own address.
  expect(email.replyTo).toContain(`@${subdomain}.${DOMAIN}`);
  const tenant = `tuti-test_${project.id}`;
  expect(email.headers["x-ses-tenant"]).toBe(tenant);
  expect(ses.tenants.get(tenant)!.resources).toContain(`arn:aws:ses:us-east-1:000000000000:identity/${domain}`);
  // Its return path set once: SES has it since.
  expect(ses.calls.filter((c) => c === `PUT /v2/email/identities/${domain}/mail-from`)).toHaveLength(1);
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

test("a verified domain SES no longer has (another SES account) is given again with its record found, saying nothing's wrong", async () => {
  const { project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  ses.identities.delete(domain);
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.get(domain)!.tags).toEqual({ "tuti-project": project.id });
  expect(await prisma.emailDomain.findUniqueOrThrow({ where: { projectId: project.id } })).toMatchObject({ verifiedAt: null, error: null });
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
  // Over the provider's own SMTP login, as replies go.
  expect(email).toMatchObject({ from: `"${project.name}" <support@${domain}>`, subject: `A test from support@${domain}`, login: ses.env.SES_SMTP_USERNAME });
  expect(email.headers["x-ses-tenant"]).toBe(`tuti-test_${project.id}`);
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

test("one-click DNS adds the address's records, and brings the team back to Inbox › Email, where they're checked", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  actAs(owner);
  const link = async () => new URL((await (await callerNow()).settings.emailDomainConnect({ project: project.slug })).oneClick!.url);
  // The server's two records: their own template.
  await call(setEmailDomain, team, { address: `support@${domain}` });
  let url = await link();
  expect(url.pathname).toBe(`/app/${project.slug}/settings/email`);
  expect(JSON.parse(decodeURIComponent(url.hash.slice(1)))).toEqual({ domain, template: "email-records", variables: { token: await tokenOf(domain), mailhost: DOMAIN } });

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

test("on a plan without its own address, the flattened domain's email says replies already come from the support address", async () => {
  const { owner, project, team } = await setup();
  const domain = `${project.slug}.example.com`;
  await call(setEmailDomain, team, { address: `support@${domain}` });
  await verify(domain, team);
  // Plans sold from here on: the project's plan doesn't include its own address.
  vi.stubEnv("BILLING_CONFIG", billingFile());
  flatten(domain);
  await handlers.checkEmailDomains({}, log);
  const sent = mailbox.emails.findLast((e) => e.to.includes(owner.email) && e.subject.includes(domain))!;
  expect(sent.text).toContain("Replies come from your support address until it's fixed.");
  expect(sent.text).not.toContain("Replies still come from");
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
  expect(email.text).toContain("Replies come from your support address until it's fixed.");
  expect(email.text).not.toContain("Replies still come from");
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
