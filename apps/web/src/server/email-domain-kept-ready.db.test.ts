import { generateKeyPairSync } from "node:crypto";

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
import { deleteProject } from "./operations/more";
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
  // Its team is told who sends now.
  expect((await call(checkEmailDomainOperation, old.team, {})).email!.ownDomain).toMatchObject({
    verified: false,
    error: "PostShiba doesn't have this domain for you any more: remove it and add it again",
  });
  expect((await old.reply("After")).from).toContain(`<${old.name}@${DOMAIN}>`);
  expect(atPostShiba(old.domain)).toBeUndefined();
});

test("SES kept ready: it gets the domain, its host logged while it isn't verified there, its failed MAIL FROM set again, the key given again where its check gave up, and a changed key once the server's record holds it", async () => {
  vi.stubEnv("PROJECT_EMAIL_SENDER", "postshiba");
  const { project, team, domain } = await setup();
  postShiba.findable.add(domain);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null });
  ses.findable.add(domain);
  const jobLog = { info: () => {}, warn: vi.fn() };
  await handlers.checkEmailDomains({}, jobLog);
  expect(ses.identities.get(domain)).toMatchObject({ tags: { "tuti-project": project.id }, verified: true, signing: { selector: "tuti" }, mailFrom: { domain: `rp.${domain}` } });
  expect(jobLog.warn).toHaveBeenCalledWith(expect.stringContaining(`Amazon SES, kept ready, hasn't verified ${DOMAIN}`));

  // SES gave up on its MAIL FROM (the return path's records lead to PostShiba): set again daily, so it passes once they're changed.
  ses.identities.get(domain)!.mailFrom!.status = "FAILED";
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.get(domain)!.mailFrom!.status).toBeUndefined();

  // SES gave up on its DKIM check with the key it took (it looks again only when given a key): given the key again.
  Object.assign(ses.identities.get(domain)!, { dkimStatus: "FAILED", verified: false });
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.get(domain)).toMatchObject({ dkimStatus: undefined, verified: true });

  // A new server key: SES keeps the one it has till the server's record holds the new one, then gets it.
  const signing = ses.identities.get(domain)!.signing;
  const next = generateKeyPairSync("rsa", { modulusLength: 2048 });
  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", next.privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.get(domain)!.signing).toEqual(signing);
  dns.txt(`*.dkim.${DOMAIN}`, [`v=DKIM1; k=rsa; p=${next.publicKey.export({ type: "spki", format: "der" }).toString("base64")}`]);
  await handlers.checkEmailDomains({}, log);
  expect(ses.identities.get(domain)!.signing).toEqual({ selector: "tuti", privateKey: next.privateKey.export({ type: "pkcs1", format: "der" }).toString("base64") });
});

test("PostShiba kept ready: its calls come from its hourly limit, and a deleted project's domain is forgotten at the sender while the one kept ready fails, then by the hourly sweep", async () => {
  // The server's host and its shared tenant set up first (whatever ran before), so the spent hour below is the team's alone.
  await handlers.checkEmailDomains({}, log);
  const { project, team, domain } = await setup();
  await verifyAtSes(domain, team);
  // This hour's and the next's spent: nothing given to PostShiba.
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  await prisma.emailProviderHour.deleteMany();
  await prisma.emailProviderHour.createMany({ data: [0, 1].map((n) => ({ provider: "postshiba", hour: new Date(hour + n * 3_600_000), calls: 45 })) });
  const before = postShiba.calls.length;
  await handlers.checkEmailDomains({}, log);
  expect(atPostShiba(domain)).toBeUndefined();
  // Not even its tenant made: only reads.
  expect(postShiba.calls.slice(before).filter((c) => !c.startsWith("GET "))).toEqual([]);
  await prisma.emailProviderHour.deleteMany();
  await handlers.checkEmailDomains({}, log);
  expect(atPostShiba(domain)).toBeDefined();

  // Its check isn't asked once the hour is spent, though PostShiba hasn't verified it.
  atPostShiba(domain)!.verified = false;
  await prisma.emailProviderHour.deleteMany();
  await prisma.emailProviderHour.createMany({ data: [0, 1].map((n) => ({ provider: "postshiba", hour: new Date(hour + n * 3_600_000), calls: 45 })) });
  const spent = postShiba.calls.length;
  await handlers.checkEmailDomains({}, log);
  expect(postShiba.calls.slice(spent).filter((c) => c.endsWith("/verify"))).toEqual([]);
  expect(atPostShiba(domain)!.verified).toBe(false);
  await prisma.emailProviderHour.deleteMany();

  // A removal PostShiba fails stops before SES forgets it: the domain keeps sending.
  postShiba.respond = (method, path) => (method === "GET" && path.endsWith("/sending_domains") ? { status: 500 } : undefined);
  await expect(call(removeEmailDomain, team, {})).rejects.toThrow();
  postShiba.respond = undefined;
  expect(ses.identities.has(domain)).toBe(true);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true });

  // Deleted while PostShiba fails: SES forgets it all the same, and PostShiba's copy is tried again by the hourly sweep,
  // which keeps the project's tombstone past its day till it's gone.
  const failing = (method: string, path: string) => (method === "GET" && path.endsWith("/sending_domains") ? { status: 500 } : undefined);
  postShiba.respond = failing;
  await call(deleteProject, team, { name: project.name });
  expect(ses.identities.has(domain)).toBe(false);
  await prisma.deletedProject.update({ where: { id: project.id }, data: { deletedAt: new Date(Date.now() - 2 * 86_400_000) } });
  await handlers.sweepDeletedProjects({}, log);
  postShiba.respond = undefined;
  expect(atPostShiba(domain)).toBeDefined();
  expect(await prisma.deletedProject.findUnique({ where: { id: project.id } })).toMatchObject({ emailDomains: [domain] });
  await handlers.sweepDeletedProjects({}, log);
  expect(atPostShiba(domain)).toBeUndefined();
  expect(await prisma.deletedProject.findUnique({ where: { id: project.id } })).toBeNull();
});

test("a copy another project on this server left at the provider kept ready, once it no longer has the domain, or deleted from it, is forgotten and the domain given; one for a project this server doesn't have is left as it is", async () => {
  const { project, team, domain } = await setup();
  await verifyAtSes(domain, team);
  // A project this server doesn't have: another server's on the same account, maybe sending from it.
  postShiba.tenants.set("ElseTn", { id: "ElseTn", slug: "project-elsewhere1", name: "Project elsewhere1", suppressHardBounces: true, suspended: false });
  postShiba.domains.set("ElseDm", { id: "ElseDm", name: domain, tenantId: "ElseTn", verified: true });
  await handlers.checkEmailDomains({}, log);
  expect(atPostShiba(domain)).toMatchObject({ tenantId: "ElseTn" });

  // One of this server's projects, without the domain, and one deleted from it (a deletion's forget that failed).
  const other = await createProject(await signUp("Gus Gone"));
  await prisma.deletedProject.create({ data: { id: "deleted1", keys: [] } });
  for (const owner of [other.id, "deleted1"]) {
    postShiba.domains.clear();
    postShiba.tenants.set("GoneTn", { id: "GoneTn", slug: `project-${owner}`, name: "Gone", suppressHardBounces: true, suspended: false });
    postShiba.domains.set("GoneDm", { id: "GoneDm", name: domain, tenantId: "GoneTn", verified: true });
    await prisma.emailProviderHour.deleteMany();
    await handlers.checkEmailDomains({}, log);
    expect(atPostShiba(domain)).toMatchObject({ tenantId: tenantOf(project.id)!.id, key: { selector: "tuti" } });
  }
});

test("PostShiba kept ready: the server's host is checked again daily, logged while PostShiba no longer verifies it", async () => {
  await handlers.checkEmailDomains({}, log);
  const host = atPostShiba(DOMAIN)!;
  expect(host.verified).toBe(true);
  // A DNS blip at PostShiba's own check: it stops verifying the host and doesn't check again on its own.
  host.verified = false;
  postShiba.findable.delete(DOMAIN);
  const jobLog = { info: () => {}, warn: vi.fn() };
  await handlers.checkEmailDomains({}, jobLog);
  expect(jobLog.warn).toHaveBeenCalledWith(expect.stringContaining("Keeping postshiba ready with the server's own mail host failed"));
  // A day on: past the few minutes its checks are paced by, it's asked again and passes.
  postShiba.findable.add(DOMAIN);
  await prisma.emailTenant.updateMany({ where: { name: { endsWith: "#check" } }, data: { createdAt: new Date(Date.now() - 86_400_000) } });
  await handlers.checkEmailDomains({}, log);
  expect(atPostShiba(DOMAIN)!.verified).toBe(true);
});

test("a copy held for a project that still has the domain is left as it is, and a domain another project held first (the release before's twin) isn't given", async () => {
  // B has the domain as its first, added before A's further one (the release before reads only email_domain).
  const b = await setup();
  const a = await setup();
  const twin = `twin-${a.project.slug}.example.com`;
  await prisma.emailDomain.update({ where: { projectId: b.project.id }, data: { domain: twin } });
  const token = "a".repeat(20);
  await prisma.projectEmailDomain.create({ data: { projectId: a.project.id, domain: twin, address: `support@${twin}`, token } });
  dns.cname(`tuti._domainkey.${twin}`, `${token}.dkim.${DOMAIN}`);
  dns.cname(`rp.${twin}`, `${token}.rp.${DOMAIN}`);

  // B's copy at PostShiba stays B's.
  const bTenant = { id: "BTnt01", slug: `project-${b.project.id}`, name: "B", suppressHardBounces: true, suspended: false };
  postShiba.tenants.set(bTenant.id, bTenant);
  postShiba.domains.set("BDom01", { id: "BDom01", name: twin, tenantId: bTenant.id, verified: true });
  const warn = vi.spyOn(serverLog, "warn");
  await handlers.checkEmailDomains({}, log);
  expect(atPostShiba(twin)).toMatchObject({ tenantId: bTenant.id });
  expect(warn).toHaveBeenCalledWith("An email provider kept ready has a team's domain for another project: left as it is", expect.objectContaining({ projectId: a.project.id, domain: twin }));

  // Gone from PostShiba: still not given to A while B holds it first.
  postShiba.domains.delete("BDom01");
  await handlers.checkEmailDomains({}, log);
  expect(atPostShiba(twin)).toBeUndefined();
  expect(ses.identities.has(twin)).toBe(false);
});
