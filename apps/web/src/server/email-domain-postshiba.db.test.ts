import { generateKeyPairSync } from "node:crypto";

import { prisma } from "@tuti/db";
import { checkEmailDomain, workEmailKeySteps } from "@tuti/jobs";
import { startDnsFake } from "@tuti/testkit";
import { startPostShibaFake } from "@tuti/testkit/postshiba";
import { afterAll, afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";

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

  // Its records found now, but PostShiba checks again only when asked: the short job asks, a few minutes after the
  // check that followed the key, and the domain sends.
  fake.findable.add(domain);
  const checks = () => fake.calls.filter((c) => c === `POST /sending_domains/${atFake(domain)!.id}/verify`).length;
  const asked = checks();
  await workEmailKeySteps({}, log, new Date(Date.now() + 5 * 60_000));
  expect(checks()).toBe(asked + 1);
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

test("PostShiba: a step whose check doesn't pass asks for it every few minutes, so its hour leaves room for another project's tenant and login", async () => {
  const start = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { project, team, domain } = await setup();
  // Given at minute 0 and checked then; PostShiba doesn't find the records all hour.
  await call(checkEmailDomainOperation, team, {});
  for (let minute = 1; minute < 60; minute++) {
    vi.setSystemTime(start + minute * 60_000);
    await checkEmailDomain(project.id, new Date(), "minute");
  }
  const id = atFake(domain)!.id;
  // Its check at minute 0, then every 5 minutes: 12 of the hour's 45 calls, not one a minute.
  expect(fake.calls.filter((c) => c === `POST /sending_domains/${id}/verify`)).toHaveLength(12);
  expect(atFake(domain)).toMatchObject({ verified: false });

  // Another project's domain, in the same hour, gets its tenant and its login.
  const other = await setup();
  await call(checkEmailDomainOperation, other.team, {});
  const tenant = [...fake.tenants.values()].find((t) => t.slug === `project-${other.project.id}`)!;
  expect(fake.logins).toContain(tenant.id);
  expect(atFake(other.domain)).toMatchObject({ tenantId: tenant.id });
});

test("PostShiba: a check the hourly limit holds back isn't counted as asked: the next run with calls left asks at once", async () => {
  const start = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { project, team, domain } = await setup();
  await call(checkEmailDomainOperation, team, {});
  const id = atFake(domain)!.id;
  const checks = () => fake.calls.filter((c) => c === `POST /sending_domains/${id}/verify`).length;
  const asked = checks();
  // Minute 5, its check due, but the hour's calls spent: held, and nothing asked.
  vi.setSystemTime(start + 5 * 60_000);
  await prisma.emailProviderHour.upsert({ where: { provider_hour: { provider: "postshiba", hour: new Date(start) } }, create: { provider: "postshiba", hour: new Date(start), calls: 45 }, update: { calls: 45 } });
  await checkEmailDomain(project.id, new Date(), "minute");
  expect(checks()).toBe(asked);
  // Minute 6, calls left again: it asks then, not 5 minutes after the check that never went out.
  vi.setSystemTime(start + 6 * 60_000);
  await prisma.emailProviderHour.deleteMany();
  await checkEmailDomain(project.id, new Date(), "minute");
  expect(checks()).toBe(asked + 1);
});

test("PostShiba: after a change of key, the run that gives it asks for PostShiba's check, so a domain whose record holds the key sends again in that run", async () => {
  const { team, domain } = await setup();
  fake.findable.add(domain);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true });

  // The operator changes the server's key, and its record holds the new one.
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  vi.stubEnv("PROJECT_EMAIL_DKIM_KEY", pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  dns.txt(`*.dkim.${DOMAIN}`, [`v=DKIM1; k=rsa; p=${pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")}`]);
  const id = atFake(domain)!.id;
  const before = fake.calls.length;
  // One run gives it (PostShiba stops it sending) and asks for the check, which passes: the step ends there.
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null });
  expect(fake.calls.slice(before)).toEqual(expect.arrayContaining([`PATCH /sending_domains/${id}`, `POST /sending_domains/${id}/verify`]));
  expect(await prisma.emailDomainKey.findFirst({ where: { domain } })).toMatchObject({ openedAt: null });
  expect(atFake(domain)).toMatchObject({ verified: true });
});

test("PostShiba: a verified domain it stops verifying with no step standing is asked for its check while Tuti finds its record, and only then", async () => {
  const { project, team, domain } = await setup();
  fake.findable.add(domain);
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true });
  expect(await prisma.emailDomainKey.findFirst({ where: { domain } })).toMatchObject({ openedAt: null });
  const id = atFake(domain)!.id;
  const checks = () => fake.calls.filter((c) => c === `POST /sending_domains/${id}/verify`).length;

  // A DNS blip at PostShiba's own check: unverified, and its record back; it checks again only when asked.
  atFake(domain)!.verified = false;
  const asked = checks();
  expect(await checkEmailDomain(project.id, new Date(Date.now() + 5 * 60_000), "daily")).toMatchObject({ verifiedAt: expect.any(Date), error: null });
  expect(checks()).toBe(asked + 1);

  // Its own record gone (the CNAME removed): no check asked, whatever runs.
  atFake(domain)!.verified = false;
  dns.cname(`tuti._domainkey.${domain}`, null);
  await checkEmailDomain(project.id, new Date(Date.now() + 10 * 60_000), "daily");
  await checkEmailDomain(project.id, new Date(Date.now() + 15 * 60_000), "team");
  expect(checks()).toBe(asked + 1);
});

test("PostShiba: a lapsed domain's check: a team's asks from the teams' share once an hour per project (past it, the short job asks when the hour allows), one held back by the hourly limit is asked by the short job; not asked, it waits, never told its record is lost", async () => {
  const { project, team, domain } = await setup();
  fake.findable.add(domain);
  await call(checkEmailDomainOperation, team, {});
  const id = atFake(domain)!.id;
  const checks = () => fake.calls.filter((c) => c === `POST /sending_domains/${id}/verify`).length;
  const state = () => prisma.emailDomain.findUniqueOrThrow({ where: { domain } });
  const step = () => prisma.emailDomainKey.findFirstOrThrow({ where: { domain } });
  const hourMs = 3_600_000;
  const asked = checks();

  // PostShiba stops verifying it, past the few minutes after the check that followed its key: the team's check asks,
  // and it's verified again...
  // Ten minutes into the next hour, not ten from now: the provider's calls are counted by the clock's hour, and the
  // checks below a minute or two apart are meant to fall in one. Started at any minute, the last ones crossed into the
  // next hour when the test began 22 to 24 minutes past one.
  vi.useFakeTimers({ toFake: ["Date"], now: Math.ceil(Date.now() / hourMs) * hourMs + 10 * 60_000 });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  atFake(domain)!.verified = false;
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: true, error: null });
  expect(checks()).toBe(asked + 1);
  // ...once an hour per project: lapsed again minutes later, the next asks nothing and shows it waiting, its ask left to
  // the short job, which makes it once the project's hour is over (from the teams' share), with no daily check between.
  const teamAsked = Date.now();
  vi.setSystemTime(teamAsked + 6 * 60_000);
  atFake(domain)!.verified = false;
  expect((await call(checkEmailDomainOperation, team, {})).email!.ownDomain).toMatchObject({ verified: false, error: "Its record is right: the email provider is checking it again" });
  expect(checks()).toBe(asked + 1);
  expect(await step()).toMatchObject({ heldSince: expect.any(Date), heldForTeam: true });
  await workEmailKeySteps({}, log, new Date(teamAsked + 30 * 60_000));
  expect(checks()).toBe(asked + 1);
  await workEmailKeySteps({}, log, new Date(teamAsked + 61 * 60_000));
  expect(checks()).toBe(asked + 2);
  expect(await state()).toMatchObject({ verifiedAt: expect.any(Date), error: null });
  expect(await step()).toMatchObject({ heldSince: null, heldForTeam: false });

  // Its daily check lands in an hour whose calls are spent: nothing asked, still waiting...
  atFake(domain)!.verified = false;
  const at = new Date(teamAsked + 76 * 60_000);
  const hour = new Date(Math.floor(at.getTime() / hourMs) * hourMs);
  await prisma.emailProviderHour.upsert({ where: { provider_hour: { provider: "postshiba", hour } }, create: { provider: "postshiba", hour, calls: 45 }, update: { calls: 45 } });
  expect(await checkEmailDomain(project.id, at, "daily")).toMatchObject({ verifiedAt: null, error: "Its record is right: the email provider is checking it again" });
  expect(checks()).toBe(asked + 2);
  // ...and the short job asks once calls are back, the next hour, and it's verified again.
  await workEmailKeySteps({}, log, new Date(at.getTime() + hourMs));
  expect(checks()).toBe(asked + 3);
  expect(await state()).toMatchObject({ verifiedAt: expect.any(Date), error: null });
  expect(await step()).toMatchObject({ heldSince: null });

  // Lapsed, and PostShiba's check fails too: asked once; a run a minute on doesn't queue it for the short job again.
  atFake(domain)!.verified = false;
  fake.findable.delete(domain);
  const next = at.getTime() + 2 * hourMs;
  const lost = "Its DKIM record is no longer found: check it with your DNS provider";
  // Asked and still not verified, it's told the check didn't pass, and a run that doesn't ask says the same.
  const failed = "Its record is right, but the email provider's check didn't pass: it's checked again daily";
  expect(await checkEmailDomain(project.id, new Date(next), "daily")).toMatchObject({ error: failed });
  expect(checks()).toBe(asked + 4);
  expect(await checkEmailDomain(project.id, new Date(next + 60_000), "daily")).toMatchObject({ error: failed });
  expect(checks()).toBe(asked + 4);
  expect(await step()).toMatchObject({ heldSince: null });

  // Verified again, then waiting for a check the hourly limit holds back; its record really goes then: told it's lost.
  fake.findable.add(domain);
  expect(await checkEmailDomain(project.id, new Date(next + hourMs), "daily")).toMatchObject({ verifiedAt: expect.any(Date), error: null });
  atFake(domain)!.verified = false;
  const spentAt = next + hourMs + 10 * 60_000;
  const spentHour = new Date(Math.floor(spentAt / hourMs) * hourMs);
  await prisma.emailProviderHour.upsert({ where: { provider_hour: { provider: "postshiba", hour: spentHour } }, create: { provider: "postshiba", hour: spentHour, calls: 45 }, update: { calls: 45 } });
  expect(await checkEmailDomain(project.id, new Date(spentAt), "daily")).toMatchObject({ verifiedAt: null, error: "Its record is right: the email provider is checking it again" });
  dns.cname(`tuti._domainkey.${domain}`, null);
  expect(await checkEmailDomain(project.id, new Date(spentAt + 60_000), "daily")).toMatchObject({ verifiedAt: null, error: lost });
  // Its record back, its check still held back: no longer told it's lost.
  const { token } = await prisma.emailDomain.findUniqueOrThrow({ where: { domain } });
  dns.cname(`tuti._domainkey.${domain}`, `${token}.dkim.${DOMAIN}`);
  expect(await checkEmailDomain(project.id, new Date(spentAt + 2 * 60_000), "daily")).toMatchObject({ verifiedAt: null, error: "Its record is right: the email provider is checking it again" });
});
