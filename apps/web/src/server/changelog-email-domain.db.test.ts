import { billingFile, FAKE_STRIPE_KEY, FAKE_STRIPE_WEBHOOK_SECRET } from "@tuti/testkit";
import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { changelogEmailNeeds, handlers, subscribersLeft } from "@tuti/jobs";
import { planNeeded } from "@tuti/shared";
import { startSesFake } from "@tuti/testkit/ses";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { call } from "@/test/call";
import AccountPage from "@/app/portal/[project]/(site)/account/page";
import { actAs, addMember, createProject, onPortal, onPortalHost, signUp, subscribeToChangelog } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";

import { createChangelogEntry, publishChangelogEntry } from "./operations/changelog";
import { getPortalChangelogByEmail } from "./operations/changelog-portal";
import { updateEmailPreferences } from "./operations/email-preferences";
import { getPortalAccount } from "./operations/portal-account";
import { getChangelogEditor } from "./operations/changelog-editor-page";
import { setEmailSender } from "./operations/support";

/**
 * Changelog emails need an own domain the project sends from, where a provider is set (docs/plan.md, Email providers,
 * EP5): a list the team can fill itself goes from the team's domain or not at all. Its subscribers are kept.
 */

// The portal Account page's forms' router.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/account",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

const ses = await startSesFake();
afterAll(() => ses.close());
beforeEach(() => {
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
  for (const [name, value] of Object.entries(ses.env)) {
    vi.stubEnv(name, value);
  }
});
afterEach(() => vi.unstubAllEnvs());

const log = { info: () => {}, warn: () => {} };

async function setup() {
  const owner = await signUp("Olive Owner");
  const project = await createProject(owner);
  const team = { actor: { kind: "user" as const, userId: owner.id }, projectId: project.id };
  const kim = `e2e-${randomUUID()}@example.com`;
  await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: kim, confirmedAt: new Date() } });
  const entryEmails = () => mailbox.emails.filter((email) => email.to.includes(kim) && email.subject.startsWith(`${project.name}: `));
  return { project, team, kim, entryEmails };
}

/** Its own domain, verified at the provider (as the daily lookup leaves it), or added and not verified yet. */
async function ownDomain(projectId: string, slug: string, verified = true) {
  const domain = `${slug}.example.com`;
  await prisma.emailDomain.create({ data: { projectId, domain, address: `support@${domain}`, dkimTokens: [], verifiedAt: verified ? new Date() : null } });
  ses.identities.set(domain, { tags: { "tuti-project": projectId }, tokens: [], configurationSet: "tuti-test", verified });
  return domain;
}

test("what's missing: an own domain (the Inbox on to add one), its verification, a plan with one; none once the sender sends from it", async () => {
  const { project } = await setup();
  expect(await changelogEmailNeeds(project.id)).toBe("domain");
  // Own domains are set up in the Inbox's settings: while it's off, that comes first.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  expect(await changelogEmailNeeds(project.id)).toBe("inbox");
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: [] } });
  await ownDomain(project.id, project.slug, false);
  expect(await changelogEmailNeeds(project.id)).toBe("verify");
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { verifiedAt: new Date() } });
  expect(await changelogEmailNeeds(project.id)).toBeNull();
  // On a plan without one, the sender sends from the default address: it doesn't count.
  vi.stubEnv("BILLING_CONFIG", billingFile());
  expect(await changelogEmailNeeds(project.id)).toBe("plan");
  await prisma.project.update({ where: { id: project.id }, data: { plan: "pro" } });
  expect(await changelogEmailNeeds(project.id)).toBeNull();
});

test("without one, publishing with Email subscribers publishes it, emails nobody, keeps the subscribers and says what's missing", async () => {
  const { project, team, entryEmails } = await setup();
  const { number } = await call(createChangelogEntry, team, { title: "Dark mode", body: "Switch themes." });
  const published = await call(publishChangelogEntry, team, { number, emailSubscribers: true });
  expect(published).toMatchObject({ status: "published", emailNotSent: "Not emailed to subscribers: needs your own email domain (Settings → Inbox › Email)" });
  expect(entryEmails()).toEqual([]);
  // Not marked emailed: publishing again once the project can email sends it.
  expect(await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } })).toMatchObject({ subscribersEmailedAt: null, subscribersEmailDueAt: null });
  expect(await prisma.changelogSubscriber.count({ where: { projectId: project.id, unsubscribedAt: null } })).toBe(1);
  // With the Inbox off, the step before.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  const second = await call(createChangelogEntry, team, { title: "Exports", body: "CSV and JSON." });
  expect(await call(publishChangelogEntry, team, { number: second.number, emailSubscribers: true })).toMatchObject({
    emailNotSent: "Not emailed to subscribers: needs the Inbox on, for your own email domain (Settings → General)",
  });
});

test("published while the project couldn't email it, publishing it again once it can emails it, once", async () => {
  const { project, team, entryEmails } = await setup();
  const { number } = await call(createChangelogEntry, team, { title: "Dark mode", body: "Switch themes." });
  expect(await call(publishChangelogEntry, team, { number, emailSubscribers: true })).toHaveProperty("emailNotSent");
  expect(entryEmails()).toEqual([]);
  await ownDomain(project.id, project.slug);
  expect(await call(publishChangelogEntry, team, { number, emailSubscribers: true })).not.toHaveProperty("emailNotSent");
  expect(entryEmails()).toHaveLength(1);
  await call(publishChangelogEntry, team, { number, emailSubscribers: true });
  expect(entryEmails()).toHaveLength(1);
});

test("one whose emails waited past the resubmits (its domain lapsed) sends the rest when published again, once it can", async () => {
  const { project, team, entryEmails } = await setup();
  await ownDomain(project.id, project.slug);
  const { number } = await call(createChangelogEntry, team, { title: "Stranded", body: "Held while the domain lapsed." });
  await call(publishChangelogEntry, team, { number });
  // Marked emailed (its audience: those subscribed by now) and due since three days ago: past the 48 hours the
  // resubmits look back, nothing went out.
  const longAgo = new Date(Date.now() - 3 * 24 * 3_600_000);
  await prisma.changelogEntry.updateMany({ where: { projectId: project.id, number }, data: { subscribersEmailedAt: new Date(), subscribersEmailDueAt: longAgo } });
  expect(await call(publishChangelogEntry, team, { number, emailSubscribers: true })).not.toHaveProperty("emailNotSent");
  expect(entryEmails()).toHaveLength(1);
});

test("one whose emails are still due, published again while the project still can't email it, says what's missing and isn't made due again", async () => {
  const { project, team, entryEmails } = await setup();
  const { number } = await call(createChangelogEntry, team, { title: "Still waiting", body: "No domain yet." });
  await call(publishChangelogEntry, team, { number });
  const longAgo = new Date(Date.now() - 3 * 24 * 3_600_000);
  await prisma.changelogEntry.updateMany({ where: { projectId: project.id, number }, data: { subscribersEmailedAt: new Date(), subscribersEmailDueAt: longAgo } });
  expect(await call(publishChangelogEntry, team, { number, emailSubscribers: true })).toMatchObject({ emailNotSent: expect.stringContaining("needs your own email domain") });
  expect(await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } })).toMatchObject({ subscribersEmailDueAt: longAgo });
  expect(entryEmails()).toEqual([]);
});

test("a verified domain taking a new key (a key step standing) can email the changelog: published, it waits for the step and goes once it's done", async () => {
  const { project, team, entryEmails } = await setup();
  const domain = await ownDomain(project.id, project.slug);
  await prisma.emailDomainKey.create({ data: { domain, provider: "ses", openedAt: new Date(), hourEndsAt: new Date(Date.now() + 3_600_000) } });
  expect(await changelogEmailNeeds(project.id)).toBeNull();
  const { number } = await call(createChangelogEntry, team, { title: "During a key step", body: "Hi." });
  expect(await call(publishChangelogEntry, team, { number, emailSubscribers: true })).not.toHaveProperty("emailNotSent");
  const { id, subscribersEmailDueAt } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } });
  expect(subscribersEmailDueAt).not.toBeNull();
  expect(entryEmails()).toEqual([]);
  expect(await handlers.changelogEmailed({ entryId: id }, log)).toMatchObject({ waiting: expect.any(String) });
  // The step done: it goes, from the team's domain.
  await prisma.emailDomainKey.update({ where: { domain_provider: { domain, provider: "ses" } }, data: { openedAt: null, hourEndsAt: null } });
  expect(await handlers.changelogEmailed({ entryId: id }, log)).toMatchObject({ emailed: 1 });
  expect(entryEmails()[0]!.from).toContain(`updates@${domain}`);
});

test("with the changelog's sender on another domain, a key step on the first doesn't hold its entries; one on the sender's own domain does", async () => {
  const { project, team, entryEmails } = await setup();
  const first = await ownDomain(project.id, project.slug);
  const news = `news-${project.slug}.example.com`;
  await prisma.projectEmailDomain.create({ data: { projectId: project.id, domain: news, address: `support@${news}`, token: "n".repeat(20), verifiedAt: new Date() } });
  ses.identities.set(news, { tags: { "tuti-project": project.id }, tokens: [], configurationSet: "tuti-test", verified: true });
  await call(setEmailSender, team, { kind: "changelog", address: `hello@${news}` });
  const step = { provider: "ses", openedAt: new Date(), hourEndsAt: new Date(Date.now() + 3_600_000) };
  await prisma.emailDomainKey.create({ data: { domain: first, ...step } });
  const one = await call(createChangelogEntry, team, { title: "Not held", body: "Hi." });
  await call(publishChangelogEntry, team, { number: one.number, emailSubscribers: true });
  expect(entryEmails().map((email) => email.from)).toEqual([`"${project.name}" <hello@${news}>`]);

  // The first's step done and one on the sender's domain: it waits for that, not going from the first meanwhile.
  await prisma.emailDomainKey.update({ where: { domain_provider: { domain: first, provider: "ses" } }, data: { openedAt: null, hourEndsAt: null } });
  await prisma.projectEmailDomainKey.create({ data: { domain: news, ...step } });
  const two = await call(createChangelogEntry, team, { title: "Held", body: "Hi." });
  await call(publishChangelogEntry, team, { number: two.number, emailSubscribers: true });
  const { id } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: two.number } });
  expect(await handlers.changelogEmailed({ entryId: id }, log)).toEqual({ waiting: "its email domain is taking a new key" });
  // Still waiting once its step has stood past a day (the provider's limit, or the operator, holding it): never from the first.
  await prisma.projectEmailDomainKey.update({ where: { domain_provider: { domain: news, provider: "ses" } }, data: { openedAt: new Date(Date.now() - 2 * 24 * 3_600_000) } });
  expect(await handlers.changelogEmailed({ entryId: id }, log)).toEqual({ waiting: "its email domain is taking a new key" });
  expect(entryEmails()).toHaveLength(1);
  await prisma.projectEmailDomainKey.update({ where: { domain_provider: { domain: news, provider: "ses" } }, data: { openedAt: null, hourEndsAt: null } });
  expect(await handlers.changelogEmailed({ entryId: id }, log)).toMatchObject({ emailed: 1 });
  expect(entryEmails().map((email) => email.from)).toEqual([`"${project.name}" <hello@${news}>`, `"${project.name}" <hello@${news}>`]);
});

test("a key step standing past the resubmits' 48 hours: the entry it holds stays due, and the safety net sends it once the step's done", async () => {
  const { project, team, entryEmails } = await setup();
  const domain = await ownDomain(project.id, project.slug);
  const longAgo = new Date(Date.now() - 3 * 24 * 3_600_000);
  await prisma.emailDomainKey.create({ data: { domain, provider: "ses", openedAt: longAgo, hourEndsAt: new Date(longAgo.getTime() + 3_600_000) } });
  const { number } = await call(createChangelogEntry, team, { title: "Held for days", body: "Hi." });
  await call(publishChangelogEntry, team, { number, emailSubscribers: true });
  const { id } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } });
  await prisma.changelogEntry.update({ where: { id }, data: { subscribersEmailDueAt: longAgo } });
  expect(await handlers.changelogEmailed({ entryId: id }, log)).toEqual({ waiting: "its email domain is taking a new key" });
  // Due from now while the step holds it, so the safety net (which looks back 48 hours) keeps it.
  expect((await prisma.changelogEntry.findUniqueOrThrow({ where: { id } })).subscribersEmailDueAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  await prisma.emailDomainKey.update({ where: { domain_provider: { domain, provider: "ses" } }, data: { openedAt: null, hourEndsAt: null } });
  await prisma.changelogEntry.update({ where: { id }, data: { subscribersEmailDueAt: new Date(Date.now() - 20 * 60_000) } });
  await handlers.resubmitChangelogEmails({}, log);
  expect(entryEmails()).toHaveLength(1);
});

test("a key step opened less than a day ago keeps the entry it holds due from now too, so the resubmits don't drop it meanwhile", async () => {
  const { project, team } = await setup();
  const domain = await ownDomain(project.id, project.slug);
  await prisma.emailDomainKey.create({ data: { domain, provider: "ses", openedAt: new Date(), hourEndsAt: new Date(Date.now() + 3_600_000) } });
  const { number } = await call(createChangelogEntry, team, { title: "Held a little", body: "Hi." });
  await call(publishChangelogEntry, team, { number, emailSubscribers: true });
  const { id } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } });
  // Due since nearly 48 hours: one more wait without a refresh, and the resubmits would let it go.
  await prisma.changelogEntry.update({ where: { id }, data: { subscribersEmailDueAt: new Date(Date.now() - 47 * 3_600_000) } });
  expect(await handlers.changelogEmailed({ entryId: id }, log)).toEqual({ waiting: "its email domain is taking a new key" });
  expect((await prisma.changelogEntry.findUniqueOrThrow({ where: { id } })).subscribersEmailDueAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
});

test("an entry already emailed (imported so, or by an earlier publish) isn't said not to have been", async () => {
  const { project, team } = await setup();
  const { number } = await call(createChangelogEntry, team, { title: "Imported", body: "Sent by the other tool." });
  await prisma.changelogEntry.updateMany({ where: { projectId: project.id, number }, data: { subscribersEmailedAt: new Date() } });
  expect(await call(publishChangelogEntry, team, { number, emailSubscribers: true })).not.toHaveProperty("emailNotSent");
});

test("with a verified own domain, it's emailed from it", async () => {
  const { project, team, entryEmails } = await setup();
  const domain = await ownDomain(project.id, project.slug);
  const { number } = await call(createChangelogEntry, team, { title: "Dark mode", body: "Switch themes." });
  const published = await call(publishChangelogEntry, team, { number, emailSubscribers: true });
  expect(published).not.toHaveProperty("emailNotSent");
  expect(entryEmails()).toHaveLength(1);
  expect(entryEmails()[0]!.from).toBe(`"${project.name}" <updates@${domain}>`);
});

test("an entry already due when its domain stops counting waits, still due, and goes once it counts again", async () => {
  const { project, team, entryEmails } = await setup();
  await ownDomain(project.id, project.slug);
  const { number } = await call(createChangelogEntry, team, { title: "Dark mode", body: "Switch themes." });
  // Published with email while it could, its job not run yet; the domain's records are lost meanwhile.
  const jobs = await import("@tuti/jobs");
  const enqueue = vi.spyOn(jobs, "enqueue").mockResolvedValue(undefined);
  await call(publishChangelogEntry, team, { number, emailSubscribers: true });
  enqueue.mockRestore();
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { verifiedAt: null } });
  const { id } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } });

  expect(await handlers.changelogEmailed({ entryId: id }, log)).toEqual({ waiting: "the project can't email its changelog yet (verify)" });
  expect(entryEmails()).toEqual([]);
  expect((await prisma.changelogEntry.findUniqueOrThrow({ where: { id } })).subscribersEmailDueAt).not.toBeNull();
  // The editor doesn't say it's on its way meanwhile (as while the project's email is paused).
  expect(await subscribersLeft(id)).toBe(0);

  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { verifiedAt: new Date() } });
  expect(await handlers.changelogEmailed({ entryId: id }, log)).toMatchObject({ emailed: 1 });
});

test("the editor's Email row says what's missing, linking owners and admins to the email settings", async () => {
  const { project, team } = await setup();
  const { number } = await call(createChangelogEntry, team, { title: "Dark mode", body: "Switch themes." });
  expect((await call(getChangelogEditor, team, { number })).emailMissing).toEqual({ line: "Needs your own email domain", href: `/app/${project.slug}/settings/email` });
  // Nobody else can open Settings.
  const member = await addMember(project.id, "MEMBER");
  expect((await call(getChangelogEditor, { ...team, actor: { kind: "user", userId: member.id } }, { number })).emailMissing).toEqual({ line: "Needs your own email domain", href: null });
  // The Inbox's settings, where it's set up, aren't found while it's off: turned on in General.
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: ["INBOX"] } });
  expect((await call(getChangelogEditor, team, { number })).emailMissing).toEqual({ line: "Needs the Inbox on, for your own email domain", href: `/app/${project.slug}/settings/general` });
  await prisma.project.update({ where: { id: project.id }, data: { productsOff: [] } });
  await ownDomain(project.id, project.slug, false);
  expect((await call(getChangelogEditor, team, { number })).emailMissing).toEqual({ line: "Needs your email domain verified", href: `/app/${project.slug}/settings/email` });
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { verifiedAt: new Date() } });
  expect((await call(getChangelogEditor, team, { number })).emailMissing).toBeNull();
  // A plan without one, as the upgrade prompt says it: where no plan is sold (no Stripe), only that it isn't on this
  // plan, and no link to a Billing page with nothing to buy; the API says the same.
  vi.stubEnv("BILLING_CONFIG", billingFile());
  expect((await call(getChangelogEditor, team, { number })).emailMissing).toEqual({ line: "Emailing from your own domain isn't on this plan.", href: null });
  const other = await call(createChangelogEntry, team, { title: "Plan news", body: "Hi." });
  expect(await call(publishChangelogEntry, team, { number: other.number, emailSubscribers: true })).toMatchObject({
    emailNotSent: "Not emailed to subscribers: Emailing from your own domain isn't on this plan.",
  });
  // Plans sold: the plan that has it, and Billing for owners and admins.
  vi.stubEnv("STRIPE_SECRET_KEY", FAKE_STRIPE_KEY);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", FAKE_STRIPE_WEBHOOK_SECRET);
  expect((await call(getChangelogEditor, team, { number })).emailMissing).toEqual({ line: planNeeded("emailDomain"), href: `/app/${project.slug}/settings/billing` });
  expect(planNeeded("emailDomain")).toMatch(/^Emailing from your own domain needs the .+ plan\.$/);
});

test("the portal's Get updates by email: none while the project can't email its changelog, and asking is refused, its subscribers kept; there once it can, during a key step too", async () => {
  const { project, kim } = await setup();
  const visitor = { actor: { kind: "visitor" as const, visitorHash: null }, projectId: project.id };
  const address = `e2e-${randomUUID()}@example.com`;
  expect(await call(getPortalChangelogByEmail, visitor, {})).toMatchObject({ configured: false });
  expect(await subscribeToChangelog(project.slug, address)).toEqual({ error: "Updates by email aren't available here." });
  expect(mailbox.emails.filter((email) => email.to.includes(address))).toEqual([]);
  expect(await prisma.changelogSubscriber.findMany({ where: { projectId: project.id }, select: { email: true, confirmedAt: true, unsubscribedAt: true } })).toEqual([
    { email: kim, confirmedAt: expect.any(Date), unsubscribedAt: null },
  ]);
  // Verified and taking a new key (a key step standing): it can.
  const domain = await ownDomain(project.id, project.slug);
  await prisma.emailDomainKey.create({ data: { domain, provider: "ses", openedAt: new Date(), hourEndsAt: new Date(Date.now() + 3_600_000) } });
  expect(await call(getPortalChangelogByEmail, visitor, {})).toMatchObject({ configured: true });
  expect(await subscribeToChangelog(project.slug, address)).toEqual({ sentTo: address });
  expect(await prisma.changelogSubscriber.count({ where: { projectId: project.id, email: address } })).toBe(1);
});

test("a reader's Account: while the project can't email its changelog, its switch says so and only turns it off", async () => {
  const { project } = await setup();
  const reader = await signUp("Reader");
  await onPortal(reader, project);
  actAs(reader);
  onPortalHost(project.slug);
  const page = async () => renderToStaticMarkup(await AccountPage({ params: Promise.resolve({ project: project.slug }) } as never)).replaceAll("&#x27;", "'");
  const waiting = `${project.name} isn't emailing these for now.`;
  // The changelog's switch as the page opens: on, usable, and whether its line says nothing's emailed for now.
  const changelogSwitch = async () => {
    const html = await page();
    const input = html.match(/<input [^>]*id="email-changelog"[^>]*>/)![0];
    return { on: input.includes('checked=""'), disabled: input.includes('disabled=""'), waiting: html.includes(waiting) };
  };
  const as = { actor: { kind: "user" as const, userId: reader.id }, projectId: project.id };
  expect((await call(getPortalAccount, as, {})).changelog).toMatchObject({ canEmail: false });
  expect(await changelogSwitch()).toEqual({ on: false, disabled: true, waiting: true });
  await expect(call(updateEmailPreferences, as, { changelog: true })).rejects.toMatchObject({ status: 403, code: "unavailable" });
  expect(await prisma.changelogSubscriber.count({ where: { projectId: project.id, email: reader.email.toLowerCase() } })).toBe(0);
  await ownDomain(project.id, project.slug);
  expect((await call(getPortalAccount, as, {})).changelog).toMatchObject({ canEmail: true });
  expect(await changelogSwitch()).toEqual({ on: false, disabled: false, waiting: false });
  expect(await call(updateEmailPreferences, as, { changelog: true })).toMatchObject({ changelog: true });
  // The domain gone: their switch, on, says nothing's emailed for now and still turns it off. On again changes nothing,
  // so isn't refused.
  await prisma.emailDomain.update({ where: { projectId: project.id }, data: { verifiedAt: null } });
  expect(await changelogEmailNeeds(project.id)).toBe("verify");
  expect(await changelogSwitch()).toEqual({ on: true, disabled: false, waiting: true });
  expect(await call(updateEmailPreferences, as, { changelog: true, followedPosts: false })).toMatchObject({ changelog: true, followedPosts: false });
  expect(await call(updateEmailPreferences, as, { changelog: false })).toMatchObject({ changelog: false });
  expect(await changelogSwitch()).toEqual({ on: false, disabled: true, waiting: true });
});

test("a server with no provider (plain SMTP) emails them as before", async () => {
  vi.stubEnv("PROJECT_EMAIL_PROVIDERS", "");
  for (const name of Object.keys(ses.env).filter((key) => key.startsWith("SES_"))) {
    vi.stubEnv(name, "");
  }
  const { project, team, entryEmails } = await setup();
  expect(await changelogEmailNeeds(project.id)).toBeNull();
  const { number } = await call(createChangelogEntry, team, { title: "Dark mode", body: "Switch themes." });
  expect(await call(publishChangelogEntry, team, { number, emailSubscribers: true })).not.toHaveProperty("emailNotSent");
  expect(entryEmails()).toHaveLength(1);
  expect((await call(getChangelogEditor, team, { number })).emailMissing).toBeNull();
});
