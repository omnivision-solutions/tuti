import { billingFile, configFile, startWebhookReceiver } from "@tuti/testkit";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { prisma } from "@tuti/db";
import { CHANGELOG_RUN, changelogReach, type ChangelogReach, handlers, optedOutOf, projectUnsubscribeToken, reached, resumeToken, subscriberCount, subscribersLeft } from "@tuti/jobs";
import { startSesFake } from "@tuti/testkit/ses";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

import AccountPage from "@/app/portal/[project]/(site)/account/page";
import SubscriptionPage from "@/app/portal/[project]/(site)/changelog/subscription/page";
import UnsubscribePage from "@/app/portal/[project]/(site)/unsubscribe/page";
import { POST as confirmRoute } from "@/app/portal/[project]/(site)/changelog/subscription/confirm/route";
import { POST as unsubscribeRoute } from "@/app/portal/[project]/(site)/changelog/subscription/unsubscribe/route";
import { POST as emailsOnRoute } from "@/app/portal/[project]/(site)/changelog/subscription/emails-on/route";
import { POST as optOutRoute } from "@/app/portal/[project]/(site)/unsubscribe/confirm/route";
import { hashSecret } from "@/server/auth/portal-handoff";
import { SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR, SIGN_IN_LINKS_PER_PORTAL_PER_HOUR } from "@/lib/sign-in-link";
import { entryTold } from "@/server/changelog-queries";
import { createChangelogEntry, publishChangelogEntry, unpublishChangelogEntry } from "@/server/operations/changelog";
import { createPost } from "@/server/operations/create";
import { addChangelogSubscribers, listChangelogSubscribers, removeChangelogSubscribers } from "@/server/operations/changelog-subscribers";
import { emailPreferences, updateEmailPreferences } from "@/server/operations/email-preferences";
import { syncUsersOperation } from "@/server/operations/users";
import { call } from "@/test/call";
import { actAs, createProject, inGroupNamed, onPortal, onPortalHost, signUp, subscribeToChangelog, type TestUser } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";
import { request } from "@/test/next-headers";

import { setEmailPreference } from "@/test/portal-settings";
import { addSampleContent } from "./sample-content";
import { CONFIRM_LINK_HOURS } from "./changelog-subscription";
import { resumeEmailSending } from "./email-pause";

/** The portal changelog's "Get updates by email": confirmed by email, then each published entry emailed once. */

// Something to happen as an email goes out (a run's next step meanwhile), to play out runs that overlap.
const sending = vi.hoisted(() => ({ hook: null as ((to: string) => Promise<void>) | null }));
vi.mock("@tuti/email", async (importOriginal) => {
  const real = await importOriginal<typeof import("@tuti/email")>();
  return {
    ...real,
    sendEmail: async (...args: Parameters<typeof real.sendEmail>) => {
      await sending.hook?.(args[0].to);
      return real.sendEmail(...args);
    },
  };
});
afterEach(() => {
  sending.hook = null;
});
// These tests play one run out step by step (what happens as an email goes out, before the next): one email at a time.
// Several at once, and a run's handover to the next: changelog-email-chain.db.test.ts.
// The sending limits' clock (send-limits.ts) is the test's own, not Date (which some tests fake and stop): it jumps an
// hour ahead each test, so a window holds none of the test before's emails, and its waits move it on at once.
const defaults = { ...CHANGELOG_RUN };
let clock = Date.now();
beforeEach(() => {
  clock += 60 * 60_000;
  Object.assign(CHANGELOG_RUN, { senders: 1, clock: () => clock, wait: async (ms: number) => void (clock += ms) });
});
afterEach(() => {
  Object.assign(CHANGELOG_RUN, defaults);
});
// A removal of the team's to fail once, when it names this address (a lost connection, say).
const removing = vi.hoisted(() => ({ failFor: null as string | null }));
vi.mock("./changelog-subscription", async (importOriginal) => {
  const real = await importOriginal<typeof import("./changelog-subscription")>();
  return {
    ...real,
    removeSubscribers: async (...args: Parameters<typeof real.removeSubscribers>) => {
      if (removing.failFor && args[1].some((person) => person.email === removing.failFor)) {
        removing.failFor = null;
        throw new Error("The database went away");
      }
      return real.removeSubscribers(...args);
    },
  };
});
// The Account page's forms' router.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/account",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

let owner: TestUser;
let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  owner = await signUp("Owner");
  project = await createProject(owner);
  actAs(null);
  request.headers = {};
});
afterEach(() => vi.unstubAllEnvs());
// The project's own sender (SUPPORT_EMAIL_DOMAIN, below) asks SES for its tenant.
const ses = await startSesFake();
afterAll(() => ses.close());

const log = { info: () => {}, warn: () => {} };
const team = () => ({ actor: { kind: "user" as const, userId: owner.id }, projectId: project.id });
const newAddress = () => `e2e-${randomUUID()}@example.com`;
const emailsTo = (address: string) => mailbox.emails.filter((email) => email.to.includes(address));
const entryEmailsTo = (address: string) => emailsTo(address).filter((email) => email.subject.startsWith(`${project.name}: `));

const subscribe = (email: string, slug = project.slug) => subscribeToChangelog(slug, email);

/** The confirmation token (`confirm`) in the latest confirmation email to `email`. */
async function confirmationTo(email: string) {
  const message = await mailbox.latestTo(email);
  // To an address that's turned the project's emails off, it offers to turn them back on instead.
  expect([`Confirm ${project.name}'s updates by email`, `Turn ${project.name}'s emails back on?`]).toContain(message.subject);
  const link = new URL(message.text.split(/\s+/).find((word) => word.includes("/changelog/subscription?"))!);
  return link.searchParams.get("confirm")!;
}

const routeUrl = (action: string, query: string) =>
  `http://${project.slug}.localhost:3100/portal/${project.slug}/changelog/subscription/${action}?${query}`;
const params = () => Promise.resolve({ project: project.slug });
/** "Get updates by email" on a confirmation link's page. */
/** The confirmation page's button: "Confirm subscription", or (`emailsOn`) the opted-out page's "Turn Acme's emails back on". */
const confirm = (token: string, emailsOn = false) =>
  confirmRoute(
    new Request(routeUrl("confirm", `confirm=${encodeURIComponent(token)}`), {
      method: "POST",
      ...(emailsOn && { body: new URLSearchParams({ "emails-on": "1" }) }),
    }),
    { params: params() },
  );
const unsubscribe = (token: string, oneClick = false) =>
  unsubscribeRoute(
    new Request(routeUrl("unsubscribe", `token=${encodeURIComponent(token)}`), {
      method: "POST",
      ...(oneClick && { body: new URLSearchParams({ "List-Unsubscribe": "One-Click" }) }),
    }),
    { params: params() },
  );
/** "Turn Acme's emails back on" on a subscription's page. */
const emailsOn = (token: string) =>
  emailsOnRoute(new Request(routeUrl("emails-on", `token=${encodeURIComponent(token)}`), { method: "POST" }), { params: params() });
/** Their subscription's token (in every changelog email's unsubscribe link). */
const tokenOf = async (email: string) => (await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email } })).token;

/** Subscribes `email` and confirms it from the email: their subscription's token. */
async function confirmed(email = newAddress()) {
  expect(await subscribe(email)).toEqual({ sentTo: email });
  expect((await confirm(await confirmationTo(email))).status).toBe(303);
  return tokenOf(email);
}

/** The subscription page's text, from an unsubscribe link (`token`) or a confirmation link (`confirm`). */
async function page(query: { token: string; sent?: string } | { confirm: string }) {
  const rendered = await SubscriptionPage({
    params: params(),
    searchParams: Promise.resolve(query),
  } as PageProps<"/portal/[project]/changelog/subscription">);
  return renderToStaticMarkup(rendered).replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();
}

/**
 * Until a claim (in another connection) waits on its lock of the project's row, by asking Postgres: in this file's own
 * database only (other test files share the server), and only the claim's statement (it reads "portalAccess" FOR SHARE),
 * or another `statement` (an ILIKE pattern).
 */
async function waitingOnALock(statement = '%FROM "project"%FOR SHARE%') {
  for (let tries = 0; tries < 300; tries++) {
    const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()
        AND query ILIKE ${statement}`;
    if (waiting > 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("No claim came to wait on a lock");
}

/** `user` turns the project's emails off (the unsubscribe link in a shipped email). */
async function optOut(userId: string) {
  const unsubscribeToken = projectUnsubscribeToken(project.id, await prisma.user.findUniqueOrThrow({ where: { id: userId } }));
  const url = `http://${project.slug}.localhost:3100/portal/${project.slug}/unsubscribe/confirm?token=${unsubscribeToken}`;
  expect((await optOutRoute(new Request(url, { method: "POST" }), { params: params() })).status).toBe(303);
}

/** Someone the project's SSO signs in: their account's address a stand-in, the project's emails going to `address`. */
async function ssoUser(address: string) {
  const user = await signUp("Sam SSO");
  await prisma.user.update({ where: { id: user.id }, data: { email: `sso-${user.id}@sso.invalid` } });
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: user.id, userId: user.id, email: address } });
  return user;
}

async function publishEntry(title: string, input: { emailSubscribers?: boolean } = { emailSubscribers: true }) {
  const entry = await call(createChangelogEntry, team(), { title, body: `${title}, for everyone.` });
  await call(publishChangelogEntry, team(), { number: entry.number, ...input });
  return entry.number;
}

describe("subscribing", () => {
  test("nothing is sent until the address confirms; confirmed, a published entry arrives with its link and an unsubscribe link", async () => {
    const [kim, lee] = [newAddress(), newAddress()];
    // Both emails in the project's accent colour.
    await prisma.project.update({ where: { id: project.id }, data: { brandColor: "#7c3aed" } });
    expect(await subscribe(kim.toUpperCase())).toEqual({ sentTo: kim });
    expect(await subscribe(lee)).toEqual({ sentTo: lee });
    const link = await confirmationTo(kim);
    // It promises only the entries the team emails (publishing asks each time).
    expect((await mailbox.latestTo(kim)).text).toContain(`Confirm to get the changelog entries ${project.name} emails to subscribers`);
    expect((await mailbox.latestTo(kim)).html).toContain("border-radius:9px;background-color:#7c3aed");
    expect(await page({ confirm: link })).toContain(
      `Get ${project.name}'s updates by email? Once you confirm, the changelog entries ${project.name} emails to subscribers will go to ${kim}.`,
    );
    // The project's emails paused (with plans: pausing is the cloud's): they'd go once they're resumed.
    vi.stubEnv("BILLING_CONFIG", billingFile());
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
    expect(await page({ confirm: link })).toContain(
      `Once you confirm, the changelog entries ${project.name} emails to subscribers will go to ${kim} when ${project.name}'s emails, paused for now, are resumed.`,
    );
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: null } });
    vi.unstubAllEnvs();

    // Lee never confirms.
    const token = await tokenOf(kim);
    expect((await confirm(link)).headers.get("location")).toBe(`/changelog/subscription?token=${token}`);
    expect(await page({ token })).toContain(`You get ${project.name}'s updates by email`);
    await publishEntry("Dark mode");

    expect(entryEmailsTo(lee)).toEqual([]);
    const [email] = entryEmailsTo(kim);
    expect(email!.subject).toBe(`${project.name}: Dark mode`);
    expect(email!.html).toContain("border-radius:9px;background-color:#7c3aed");
    expect(email!.text).toContain("Dark mode, for everyone.");
    expect(email!.text).toContain(`http://${project.slug}.localhost:3100/changelog/dark-mode`);
    expect(email!.text).toContain(`http://${project.slug}.localhost:3100/changelog/subscription?token=${token}`);
    expect(email!.headers["list-unsubscribe"]).toBe(`<http://${project.slug}.localhost:3100/changelog/subscription/unsubscribe?token=${token}>`);
    expect(email!.headers["list-unsubscribe-post"]).toBe("List-Unsubscribe=One-Click");
    // How many it told: the subscriber emailed (a subscriber, not someone who asked).
    const entry = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    expect(await entryTold(entry.id)).toEqual({ asked: 0, subscribers: 1 });
  });

  test("unsubscribing (the email's link, or one click from a mail app) stops them; subscribing again asks to confirm again", async () => {
    const [kim, lee] = [newAddress(), newAddress()];
    const [kimToken, leeToken] = [await confirmed(kim), await confirmed(lee)];
    expect((await unsubscribe("not-a-token")).status).toBe(404);
    const fromPage = await unsubscribe(kimToken);
    expect(fromPage.status).toBe(303);
    expect(fromPage.headers.get("location")).toBe(`/changelog/subscription?token=${kimToken}`);
    expect(await page({ token: kimToken })).toContain(`You're unsubscribed ${project.name}'s changelog won't be emailed to ${kim} anymore.`);
    const oneClick = await unsubscribe(leeToken, true);
    expect(oneClick.status).toBe(200);
    // A portal under a path of the team's site goes back to the page there.
    request.headers = { "x-tuti-base": "/updates" };
    expect((await unsubscribe(kimToken)).headers.get("location")).toBe(`/updates/changelog/subscription?token=${kimToken}`);
    request.headers = {};
    // The page says to subscribe again.
    expect(await page({ token: kimToken })).toContain("To get it again, subscribe on the changelog");
    await publishEntry("Dark mode");
    expect([...entryEmailsTo(kim), ...entryEmailsTo(lee)]).toEqual([]);

    // Back on the portal: confirmed again before anything is sent.
    expect(await subscribe(kim)).toEqual({ sentTo: kim });
    const again = await confirmationTo(kim);
    expect(await page({ confirm: again })).toContain(`Get ${project.name}'s updates by email?`);
    await publishEntry("Exports");
    expect(entryEmailsTo(kim)).toEqual([]);
    // Back where the portal is under a path of the team's site.
    request.headers = { "x-tuti-base": "/updates" };
    expect((await confirm(again)).headers.get("location")).toBe(`/updates/changelog/subscription?token=${kimToken}`);
    request.headers = {};
    await publishEntry("Search");
    expect(entryEmailsTo(kim).map((email) => email.subject)).toEqual([`${project.name}: Search`]);
  });

  test("on a private portal, the box is its readers': it emails a link to one of them, nothing to an address that isn't one (the same answer), and refuses anyone who may not read it", async () => {
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    const ada = await signUp("Ada");
    await prisma.user.update({ where: { id: ada.id }, data: { emailVerified: true } });
    await prisma.portalReader.create({ data: { projectId: project.id, email: ada.email } });
    const stranger = newAddress();
    actAs(null);
    expect(await subscribe(ada.email)).toEqual({ error: "This portal is private: sign in as one of its readers" });
    actAs(ada);
    expect(await subscribe(ada.email)).toEqual({ sentTo: ada.email });
    expect(emailsTo(ada.email)).toHaveLength(1);
    expect(await subscribe(stranger)).toEqual({ sentTo: stranger });
    expect(emailsTo(stranger)).toEqual([]);
    actAs(null);
  });

  test("on a portal gone private, to someone who isn't one of its readers the page says the changelog isn't emailed: nothing to confirm (refused too), Unsubscribe still works", async () => {
    const [kim, lee] = [newAddress(), newAddress()];
    const kimToken = await confirmed(kim);
    expect(await subscribe(lee)).toEqual({ sentTo: lee });
    const leeLink = await confirmationTo(lee);
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });

    expect(await page({ token: kimToken })).toContain(
      `Updates by email aren't available here ${project.name}'s portal is private, and its changelog is emailed only to its readers: ${kim} isn't one of them. Unsubscribe`,
    );
    expect(await page({ confirm: leeLink })).toBe(`Updates by email aren't available here ${project.name}'s portal is private, and its changelog is emailed only to its readers.`);
    expect((await confirm(leeLink)).status).toBe(403);
    expect((await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email: lee } })).confirmedAt).toBeNull();
    expect((await unsubscribe(kimToken)).status).toBe(303);
    // Kim isn't one of the private portal's readers: no way back is offered (the box is its readers').
    expect(await page({ token: kimToken })).toBe(`You're unsubscribed ${project.name}'s changelog won't be emailed to ${kim} anymore.`);
    // A reader who unsubscribes is pointed back to the box.
    const ada = newAddress();
    await prisma.portalReader.create({ data: { projectId: project.id, email: ada } });
    const { token: adaToken } = await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: ada, confirmedAt: new Date() } });
    expect((await unsubscribe(adaToken)).status).toBe(303);
    expect(await page({ token: adaToken })).toContain("To get it again, subscribe on the changelog");
  });

  test("a confirmation link confirms only its own request: not once a newer one replaced it, nor after unsubscribing, used or expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const kim = newAddress();
    const dead = (link: string) => page({ confirm: link }).then((text) => expect(text).toContain("This link doesn't work any more"));
    // Subscribe, unsubscribe, subscribe again: the first email's link (forwarded, say) no longer confirms.
    await subscribe(kim);
    const first = await confirmationTo(kim);
    expect((await confirm(first)).status).toBe(303);
    await unsubscribe(await tokenOf(kim));
    await subscribe(kim);
    const second = await confirmationTo(kim);
    expect((await confirm(first)).status).toBe(404);
    await dead(first);
    // Unsubscribing before confirming takes the pending link with it.
    await unsubscribe(await tokenOf(kim));
    expect((await confirm(second)).status).toBe(404);
    // Asked twice, only the latest link works, and only once.
    await subscribe(kim);
    const third = await confirmationTo(kim);
    await subscribe(kim);
    const fourth = await confirmationTo(kim);
    expect((await confirm(third)).status).toBe(404);
    expect((await confirm(fourth)).status).toBe(303);
    expect((await confirm(fourth)).status).toBe(404);
    // Opened again, a link they've confirmed with says where they stand, and offers nothing (anyone may hold an old link).
    const alreadyConfirmed = `Already confirmed The changelog entries ${project.name} emails to subscribers go to ${kim}. The emails ${project.name} sends you have their own links to unsubscribe.`;
    expect(await page({ confirm: fourth })).toBe(alreadyConfirmed);
    expect((await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email: kim } })).confirmedAt).not.toBeNull();

    // Past its hours a link confirms nothing; a used one still says where they stand (not "ask again", which would do nothing).
    vi.setSystemTime(Date.now() + (CONFIRM_LINK_HOURS + 1) * 60 * 60_000);
    expect(await page({ confirm: fourth })).toBe(alreadyConfirmed);
    expect((await confirm(fourth)).status).toBe(404);
    const lee = newAddress();
    await subscribe(lee);
    const late = await confirmationTo(lee);
    vi.setSystemTime(Date.now() + (CONFIRM_LINK_HOURS + 1) * 60 * 60_000);
    await dead(late);
    expect(await page({ confirm: late })).toContain("To get updates by email, ask again on the changelog");
    expect((await confirm(late)).status).toBe(404);
    expect((await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email: lee } })).confirmedAt).toBeNull();
    // On a private portal too: its box is its readers' (the link has them sign in first).
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    await dead(late);
    expect(await page({ confirm: late })).toContain("To get updates by email, ask again on the changelog");
  });

  test("\"Email me a link\" only where it can help: not to someone getting it already, nor from a portal gone private", async () => {
    const kim = newAddress();
    const kimToken = await confirmed(kim);
    const before = emailsTo(kim).length;
    // Getting it: nothing to turn back on, so nothing is sent (anyone holding the token could have links sent at will).
    const asked = await emailsOn(kimToken);
    expect(asked.headers.get("location")).toBe(`/changelog/subscription?token=${kimToken}`);
    expect(emailsTo(kim)).toHaveLength(before);
    // Opted out, but the portal's private: nothing could come of it.
    const ada = await signUp("Ada");
    const adaToken = await confirmed(ada.email);
    await optOut(ada.id);
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    const sent = emailsTo(ada.email).length;
    expect((await emailsOn(adaToken)).status).toBe(403);
    expect(emailsTo(ada.email)).toHaveLength(sent);
    // Opted out and on the project's block list (it marked an email as spam): the block wins (changelogReach), so back to
    // the page, which says so; nothing sent, and none of its few links a day spent, as the changelog never goes to it.
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PUBLIC" } });
    await prisma.emailBlock.create({ data: { projectId: project.id, email: ada.email.toLowerCase(), reason: "COMPLAINT" } });
    expect((await emailsOn(adaToken)).headers.get("location")).toBe(`/changelog/subscription?token=${adaToken}`);
    expect(await page({ token: adaToken })).not.toContain("Email me a link");
    expect(emailsTo(ada.email)).toHaveLength(sent);
    expect(await prisma.signInLink.count({ where: { projectId: project.id, sent: true, blocked: true } })).toBe(0);
  });

  test("a bad address, or another project's token, are refused", async () => {
    expect(await subscribe("not an address")).toEqual({ error: "Enter a valid email address" });
    // A live confirmation link and an unsubscribe token of this project, each used on another project's portal.
    const [kim, lee] = [newAddress(), newAddress()];
    const token = await confirmed(kim);
    await subscribe(lee);
    const link = await confirmationTo(lee);
    const other = await createProject(owner);
    const elsewhere = (route: (request: Request, context: { params: Promise<{ project: string }> }) => Promise<Response>, action: string, query: string) =>
      route(new Request(routeUrl(action, query).replaceAll(project.slug, other.slug), { method: "POST" }), { params: Promise.resolve({ project: other.slug }) });
    expect((await elsewhere(confirmRoute, "confirm", `confirm=${encodeURIComponent(link)}`)).status).toBe(404);
    expect((await elsewhere(unsubscribeRoute, "unsubscribe", `token=${encodeURIComponent(token)}`)).status).toBe(404);
    expect((await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email: lee } })).confirmedAt).toBeNull();
    expect((await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email: kim } })).confirmedAt).not.toBeNull();

  });

  test("asking is limited like the other emailed links: per address, shared with sign-in links", async () => {
    const kim = newAddress();
    for (let i = 0; i < SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR; i++) {
      expect(await subscribe(kim)).toEqual({ sentTo: kim });
    }
    expect(await subscribe(kim)).toEqual({ error: "We've sent a lot of emails to this address in the last hour. Try again later." });
    expect(emailsTo(kim)).toHaveLength(SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR);
  });

  test("asking for an address that already gets them sends nothing, and doesn't count toward the portal's hourly limit", async () => {
    const kim = newAddress();
    await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: kim, confirmedAt: new Date() } });
    await prisma.signInLink.createMany({
      data: Array.from({ length: SIGN_IN_LINKS_PER_PORTAL_PER_HOUR - 1 }, (_, i) => ({ projectId: project.id, emailHash: `h${i}` })),
    });
    expect(await subscribe(kim)).toEqual({ sentTo: kim });
    expect(emailsTo(kim)).toEqual([]);
    const ada = newAddress();
    expect(await subscribe(ada)).toEqual({ sentTo: ada });
    expect(emailsTo(ada)).toHaveLength(1);
  });
});

describe("one rule (changelogReach): the sender and every page agree", () => {
  // Each state, made for one subscriber in a project of its own: what the rule says, what their page says, and
  // whether the sender's audience (the editor's count) has them.
  const states: { reach: ChangelogReach; page: string; emailed: boolean; make: (subscriber: { token: string; email: string; userId: string }) => Promise<unknown> }[] = [
    { reach: "gets", page: "You get {name}'s updates by email The changelog entries {name} emails to subscribers go to {email}.", emailed: true, make: async () => {} },
    {
      reach: "paused",
      page: "The changelog entries {name} emails to subscribers go to {email} once {name}'s emails, paused for now, are resumed.",
      // Not while it's paused: the resume lets what it held go.
      emailed: false,
      make: () => prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } }),
    },
    { reach: "unconfirmed", page: "You're unsubscribed", emailed: false, make: ({ token }) => unsubscribe(token) },
    // A private portal's, at an address that isn't one of its readers.
    {
      reach: "private",
      page: "{name}'s portal is private, and its changelog is emailed only to its readers: {email} isn't one of them.",
      emailed: false,
      make: () => prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE", plan: "business" } }),
    },
    { reach: "opted-out", page: "You've turned off all of {name}'s emails, so its changelog isn't emailed to {email} either.", emailed: false, make: ({ userId }) => optOut(userId) },
    // On the project's block list (it complained, or bounced for good).
    {
      reach: "blocked",
      page: "{name}'s changelog isn't emailed to you {name}'s changelog is no longer emailed to {email}.",
      emailed: false,
      make: ({ email }) => prisma.emailBlock.create({ data: { projectId: project.id, email: email.toLowerCase(), reason: "BOUNCE" } }),
    },
  ];
  test.each(states)("$reach", async ({ reach, page: says, emailed, make }) => {
    vi.stubEnv("BILLING_CONFIG", billingFile());
    const ada = await signUp("Ada");
    const token = await confirmed(ada.email);
    await make({ token, email: ada.email, userId: ada.id });
    const { confirmedAt } = await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email: ada.email } });
    expect(await changelogReach(project.id, { email: ada.email, confirmed: confirmedAt !== null })).toBe(reach);
    expect(await page({ token })).toContain(says.replaceAll("{email}", ada.email).replaceAll("{name}", project.name));
    // The editor's count is the sender's audience.
    expect(await subscriberCount(project.id)).toBe(emailed ? 1 : 0);
  });

  test("a confirmation link opened once its address is on the block list says so, with nothing to confirm or turn back on", async () => {
    const email = newAddress();
    expect(await subscribe(email)).toEqual({ sentTo: email });
    const link = await confirmationTo(email);
    await prisma.emailBlock.create({ data: { projectId: project.id, email, reason: "BOUNCE" } });
    const says = await page({ confirm: link });
    expect(says).toContain(`${project.name}'s changelog is no longer emailed to ${email}.`);
    expect(says).not.toContain("Confirm subscription");
    // Opted out too: the block wins, so no button turns emails back on to send nothing.
    const ada = await signUp("Ada");
    await optOut(ada.id);
    const adaEmail = ada.email.toLowerCase();
    expect(await subscribe(adaEmail)).toEqual({ sentTo: adaEmail });
    const adaLink = await confirmationTo(adaEmail);
    await prisma.emailBlock.create({ data: { projectId: project.id, email: adaEmail, reason: "COMPLAINT" } });
    const adaSays = await page({ confirm: adaLink });
    expect(adaSays).toContain(`${project.name}'s changelog is no longer emailed to ${adaEmail}.`);
    expect(adaSays).not.toContain(`Turn ${project.name}'s emails back on`);
  });

  test("the editor's counts are the sender's audience, counted in the database: paused (none), private, unconfirmed, opted out, blocked, already sent", async () => {
    vi.stubEnv("BILLING_CONFIG", billingFile());
    // Every query the counts make returns a row at most: no subscriber's row leaves the database to be counted.
    const queries = vi.spyOn(prisma, "$queryRaw");
    const count = async <T,>(counting: Promise<T>) => {
      queries.mockClear();
      const result = await counting;
      for (const { value } of queries.mock.results) {
        expect(((await value) as unknown[]).length).toBeLessThanOrEqual(1);
      }
      return result;
    };
    const ada = await signUp("Ada");
    await confirmed(ada.email);
    await optOut(ada.id);
    await unsubscribe(await confirmed());
    const [kim, lee] = [newAddress(), newAddress()];
    await confirmed(kim);
    await confirmed(lee);
    // On the project's block list (it complained, or bounced for good): never emailed.
    const blocked = newAddress();
    await confirmed(blocked);
    await prisma.emailBlock.create({ data: { projectId: project.id, email: blocked, reason: "BOUNCE" } });
    expect(await count(subscriberCount(project.id))).toBe(2);

    // Paused: nobody's emailed (the resume lets what it held go), so the editor promises nobody.
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
    expect(await count(subscriberCount(project.id))).toBe(0);
    await publishEntry("Dark mode");
    const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    expect(await count(subscribersLeft(entryId))).toBe(0);
    // Back on with the entry still due (as if it never paused): both are left.
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: null } });
    expect(await count(subscribersLeft(entryId))).toBe(2);
    // Already sent to Kim: Lee is left.
    const kimId = (await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email: kim } })).id;
    await prisma.changelogEmail.create({ data: { entryId, subscriberId: kimId, sentAt: new Date() } });
    expect(await count(subscribersLeft(entryId))).toBe(1);
    // Private: only its readers, none yet; then Lee, one of them, is left.
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE", plan: "business" } });
    expect(await count(subscriberCount(project.id))).toBe(0);
    expect(await count(subscribersLeft(entryId))).toBe(0);
    await prisma.portalReader.create({ data: { projectId: project.id, email: lee } });
    expect(await count(subscriberCount(project.id))).toBe(1);
    expect(await count(subscribersLeft(entryId))).toBe(1);

    // Public and resumed, the sender emails exactly who was left.
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PUBLIC", emailPausedAt: null } });
    expect(await handlers.changelogEmailed({ entryId }, log)).toMatchObject({ emailed: 1 });
    expect([entryEmailsTo(kim).length, entryEmailsTo(lee).length]).toEqual([0, 1]);
    expect(await count(subscribersLeft(entryId))).toBe(0);
  });
});

describe("no link in an email restarts mail (anyone it was forwarded to has it)", () => {
  test("not the project's unsubscribe token, the subscription's token, nor a confirmation link sent before the opt-out", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const ada = await signUp("Ada");
    const token = await confirmed(ada.email);
    // A confirmation link out (asked for, say, by someone who knows the address), then Ada turns everything off.
    await prisma.changelogSubscriber.updateMany({ where: { projectId: project.id, email: ada.email }, data: { confirmedAt: null } });
    await subscribe(ada.email);
    const before = await confirmationTo(ada.email);
    vi.setSystemTime(Date.now() + 60_000);
    await optOut(ada.id);
    // The project's unsubscribe link only turns things off, again.
    await optOut(ada.id);
    expect(await prisma.emailOptOut.count({ where: { userId: ada.id } })).toBe(1);
    // The subscription's token only unsubscribes, or has a fresh link emailed.
    await emailsOn(token);
    expect(await prisma.emailOptOut.count({ where: { userId: ada.id } })).toBe(1);
    // The link from before the opt-out is void.
    expect(await page({ confirm: before })).toContain("This link doesn't work any more");
    expect((await confirm(before, true)).status).toBe(404);
    expect(await prisma.emailOptOut.count({ where: { userId: ada.id } })).toBe(1);
    await publishEntry("Dark mode");
    expect(entryEmailsTo(ada.email)).toEqual([]);
  });
});

describe("publishing with Email subscribers", () => {
  test("only when asked: not by default, nor quietly published without it", async () => {
    const kim = newAddress();
    await confirmed(kim);
    await publishEntry("Dark mode", {});
    await publishEntry("Exports", { emailSubscribers: false });
    expect(entryEmailsTo(kim)).toEqual([]);
    const entry = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: 1 } });
    expect(await entryTold(entry.id)).toBeNull();
  });

  test("once per entry and subscriber: not again from a second run, nor when it's unpublished and published again (not even to people who confirmed since)", async () => {
    const kim = newAddress();
    await confirmed(kim);
    const number = await publishEntry("Dark mode");
    const entry = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } });
    expect(entry.subscribersEmailDueAt).toBeNull();
    await prisma.changelogEntry.update({ where: { id: entry.id }, data: { subscribersEmailDueAt: new Date() } });
    await handlers.changelogEmailed({ entryId: entry.id }, log);

    const lee = newAddress();
    await confirmed(lee);
    await call(unpublishChangelogEntry, team(), { number });
    await call(publishChangelogEntry, team(), { number, emailSubscribers: true });
    expect(entryEmailsTo(kim)).toHaveLength(1);
    expect(entryEmailsTo(lee)).toEqual([]);
  });

  test("taken off the portal before its emails went, publishing it again sends them (once)", async () => {
    const kim = newAddress();
    await confirmed(kim);
    const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x" });
    // Its job hasn't run (queued on the worker) when the team unpublishes it; then it runs.
    const queued = await import("@tuti/jobs");
    const enqueue = vi.spyOn(queued, "enqueue").mockResolvedValue(undefined);
    await call(publishChangelogEntry, team(), { number: entry.number, emailSubscribers: true });
    enqueue.mockRestore();
    await call(unpublishChangelogEntry, team(), { number: entry.number });
    const { id } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    await handlers.changelogEmailed({ entryId: id }, log);
    expect(entryEmailsTo(kim)).toEqual([]);

    // Published again (without asking to email: it was asked for before), they go.
    await call(publishChangelogEntry, team(), { number: entry.number });
    expect(entryEmailsTo(kim)).toHaveLength(1);
  });

  test("published again days later with emails still to send, it's due from then: if its job isn't queued, the cron sends them", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const kim = newAddress();
    await confirmed(kim);
    const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x" });
    // Its job is never queued, the first time or the next (the queue is down: it's only logged).
    const jobs = await import("@tuti/jobs");
    const enqueue = vi.spyOn(jobs, "enqueue").mockRejectedValue(new Error("queue down"));
    onTestFinished(() => enqueue.mockRestore());
    await call(publishChangelogEntry, team(), { number: entry.number, emailSubscribers: true });
    await call(unpublishChangelogEntry, team(), { number: entry.number });
    // Two days on, published again.
    vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60_000);
    await call(publishChangelogEntry, team(), { number: entry.number });
    enqueue.mockRestore();
    expect(entryEmailsTo(kim)).toEqual([]);

    // A quarter of an hour on, the cron finds it (due from the second publish, not the first) and sends it.
    vi.setSystemTime(Date.now() + 15 * 60_000);
    expect(await handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 1, queued: 1 });
    expect(entryEmailsTo(kim)).toHaveLength(1);
  });

  describe("a send that takes more than a minute (its claim renewed meanwhile)", () => {
    /** Kim confirmed and the entry published, its job not run yet: its id, Kim's subscriber id and address. */
    async function waiting() {
      const kim = newAddress();
      await confirmed(kim);
      const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x" });
      const jobs = await import("@tuti/jobs");
      const enqueue = vi.spyOn(jobs, "enqueue").mockResolvedValue(undefined);
      await call(publishChangelogEntry, team(), { number: entry.number, emailSubscribers: true });
      enqueue.mockRestore();
      const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
      const { id: subscriberId } = await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email: kim } });
      // While Kim's email is sent, `meanwhile` happens, then a minute passes: the heartbeat renews the claim.
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const aMinuteOn = (meanwhile: () => Promise<unknown>) => {
        sending.hook = async (to) => {
          if (to === kim) {
            sending.hook = null;
            await meanwhile();
            vi.advanceTimersByTime(60_000);
            // The renewal's queries, done.
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
        };
      };
      return { kim, entryId, subscriberId, aMinuteOn };
    }

    test("a renewal that fails is logged, not left to reject (which would stop the worker): the email is sent and marked sent", async () => {
      const { kim, entryId, aMinuteOn } = await waiting();
      const updateMany = prisma.changelogEmail.updateMany.bind(prisma.changelogEmail);
      const renewals = vi
        .spyOn(prisma.changelogEmail, "updateMany")
        // Renewals (they set claimedAt) fail; marking it sent works.
        .mockImplementation(((args: { data: { claimedAt?: Date } }) =>
          args.data.claimedAt ? Promise.reject(new Error("database away")) : updateMany(args as Parameters<typeof updateMany>[0])) as unknown as typeof updateMany);
      onTestFinished(() => renewals.mockRestore());
      aMinuteOn(async () => {});
      const warned: string[] = [];
      await handlers.changelogEmailed({ entryId }, { info: () => {}, warn: (message) => warned.push(message) });
      expect(renewals).toHaveBeenCalledWith(expect.objectContaining({ data: { claimedAt: expect.any(Date) } }));
      expect(warned).toEqual([expect.stringContaining("couldn't renew the claim")]);
      expect(entryEmailsTo(kim)).toHaveLength(1);
      expect(await prisma.changelogEmail.findFirstOrThrow({ where: { entryId } })).toMatchObject({ sentAt: expect.any(Date) });
    });

    test("a claim another run took over meanwhile is left to it: not marked sent or released by this run, and the entry stays due", async () => {
      const { kim, entryId, subscriberId, aMinuteOn } = await waiting();
      const theirs = new Date(Date.now() + 30_000);
      aMinuteOn(() => prisma.changelogEmail.update({ where: { entryId_subscriberId: { entryId, subscriberId } }, data: { claimedAt: theirs } }));
      const warned: string[] = [];
      expect(await handlers.changelogEmailed({ entryId }, { info: () => {}, warn: (message) => warned.push(message) })).toMatchObject({ emailed: 1, left: 1 });
      expect(warned).toEqual([expect.stringContaining("another run took over")]);
      expect(entryEmailsTo(kim)).toHaveLength(1);
      expect(await prisma.changelogEmail.findFirstOrThrow({ where: { entryId } })).toMatchObject({ claimedAt: theirs, sentAt: null });
      expect((await prisma.changelogEntry.findUniqueOrThrow({ where: { id: entryId } })).subscribersEmailDueAt).not.toBeNull();
    });
  });

  test("a run clears only the due time it read: one set meanwhile (published again) stays for the cron", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const kim = newAddress();
    await confirmed(kim);
    const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x" });
    // The run has read the entry; as Kim's email goes out, the team unpublishes it and publishes it again a minute on
    // (its new job not run yet), which makes it due from then.
    const jobs = await import("@tuti/jobs");
    sending.hook = async (to) => {
      if (to === kim) {
        sending.hook = null;
        const enqueue = vi.spyOn(jobs, "enqueue").mockResolvedValue(undefined);
        await call(unpublishChangelogEntry, team(), { number: entry.number });
        vi.setSystemTime(Date.now() + 60_000);
        await call(publishChangelogEntry, team(), { number: entry.number });
        enqueue.mockRestore();
      }
    };
    await call(publishChangelogEntry, team(), { number: entry.number, emailSubscribers: true });
    expect(entryEmailsTo(kim)).toHaveLength(1);
    // The first run, done, didn't clear the second publish's due time.
    expect((await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } })).subscribersEmailDueAt).toEqual(new Date());
  });

  test("someone who unsubscribes or turns the project's emails off while it's being sent isn't emailed (consent is read as each one's claimed)", async () => {
    const [kim, lee] = [newAddress(), newAddress()];
    const ada = await signUp("Ada");
    await confirmed(kim);
    const leeToken = await confirmed(lee);
    await confirmed(ada.email);
    // The run read all three; as Kim's email goes out, Lee unsubscribes and Ada turns the project's emails off.
    const unsubscribeToken = projectUnsubscribeToken(project.id, await prisma.user.findUniqueOrThrow({ where: { id: ada.id } }));
    sending.hook = async (to) => {
      if (to === kim) {
        sending.hook = null;
        await unsubscribe(leeToken);
        const url = `http://${project.slug}.localhost:3100/portal/${project.slug}/unsubscribe/confirm?token=${unsubscribeToken}`;
        await optOutRoute(new Request(url, { method: "POST" }), { params: params() });
      }
    };
    await publishEntry("Dark mode");
    expect(entryEmailsTo(kim)).toHaveLength(1);
    expect([...entryEmailsTo(lee), ...entryEmailsTo(ada.email)]).toEqual([]);
    // Nobody left to email: done.
    expect((await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } })).subscribersEmailDueAt).toBeNull();
  });

  test.each(["everyone, on a public portal", "everyone, on a private one", "a reader group"])("an opt-out counts at the account's address and at the one the project's SSO gives, whatever their capitals, never another project's: an entry for %s", async (audience) => {
    vi.stubEnv("BILLING_CONFIG", billingFile());
    const elsewhere = await createProject(owner);
    /** An account at `email`, which `sso`'s project gives the address `address`. */
    const person = async (email: string, sso?: { projectId: string; address: string }) => {
      const user = await prisma.user.create({ data: { id: randomUUID(), name: "Someone", email } });
      if (sso) {
        await prisma.ssoIdentity.create({ data: { projectId: sso.projectId, externalId: user.id, userId: user.id, email: sso.address, properties: { groups: ["beta"] } } });
      }
      return user.id;
    };
    const here = (address: string) => ({ projectId: project.id, address });
    const there = (address: string) => ({ projectId: elsewhere.id, address });
    const out = { account: newAddress(), sso: newAddress(), accountBesideSso: newAddress(), accountCapitals: newAddress(), ssoCapitals: newAddress(), twoPeople: newAddress() };
    const kept = { nobody: newAddress(), optedOutElsewhere: newAddress(), ssoElsewhere: newAddress() };
    for (const id of [
      await person(out.account),
      await person(newAddress(), here(out.sso)),
      await person(out.accountBesideSso, here(newAddress())),
      await person(out.accountCapitals.toUpperCase()),
      await person(newAddress(), here(out.ssoCapitals.toUpperCase())),
      await person(out.twoPeople),
      await person(newAddress(), here(out.twoPeople)),
      // Opted out here, but it's the other project that gives them this address.
      await person(newAddress(), there(kept.ssoElsewhere)),
    ]) {
      await optOut(id);
    }
    await prisma.emailOptOut.create({ data: { projectId: elsewhere.id, userId: await person(kept.optedOutElsewhere) } });
    // At each address, someone who didn't opt out too, who may read the private portal and is in the group: only the opt-outs decide.
    for (const address of [...Object.values(out), ...Object.values(kept)]) {
      await person(newAddress(), here(address));
      await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: address, confirmedAt: new Date() } });
    }
    await prisma.project.update({ where: { id: project.id }, data: { plan: "business", ...(audience.includes("private") && { portalAccess: "PRIVATE" }) } });
    await prisma.readerGroup.create({ data: { projectId: project.id, key: "beta", name: "Beta", conditions: inGroupNamed("beta") } });

    // Every place that asks: a page about one address, the team's adding and list, the editor's count, and the sender.
    const reach = async (addresses: Record<string, string>) =>
      Object.fromEntries(await Promise.all(Object.entries(addresses).map(async ([name, email]) => [name, await changelogReach(project.id, { email, confirmed: true })])));
    expect(await reach(out)).toEqual(Object.fromEntries(Object.keys(out).map((name) => [name, "opted-out"])));
    expect(await reach(kept)).toEqual(Object.fromEntries(Object.keys(kept).map((name) => [name, "gets"])));
    const added = await call(addChangelogSubscribers, team(), { emails: [...Object.values(out), ...Object.values(kept)] });
    expect(added.skipped.map((s) => [s.email, s.reason]).sort()).toEqual(Object.values(out).map((email) => [email, "opted_out"]).sort());
    const listed = await call(listChangelogSubscribers, team(), { status: "opted_out", limit: 50, cursor: 0 });
    expect(listed.subscribers.map((s) => s.email).sort()).toEqual(Object.values(out).sort());
    const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x", groups: audience === "a reader group" ? ["beta"] : [] });
    const { id } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    expect(await subscriberCount(project.id, id)).toBe(3);
    await call(publishChangelogEntry, team(), { number: entry.number, emailSubscribers: true });
    const emailed = (addresses: Record<string, string>) => Object.fromEntries(Object.entries(addresses).map(([name, email]) => [name, entryEmailsTo(email).length]));
    expect(emailed({ ...out, ...kept })).toEqual({ ...Object.fromEntries(Object.keys(out).map((name) => [name, 0])), nobody: 1, optedOutElsewhere: 1, ssoElsewhere: 1 });
  });

  test("a batch of subscribers is read without comparing each with everyone opted out, nor with everyone emailed so far", async () => {
    await confirmed();
    const { Prisma } = await import("@tuti/db");
    // The job's own query, as it sends it.
    const queryRaw = vi.spyOn(prisma, "$queryRaw");
    await publishEntry("Dark mode");
    const [strings, ...values] = queryRaw.mock.calls.find(([query]) => "raw" in query && query.join("").includes('s."token"') && query.join("").includes("ORDER BY"))! as [TemplateStringsArray, ...unknown[]];
    queryRaw.mockRestore();
    const [, rows] = await prisma.$transaction([
      // On a handful of rows Postgres would compare them all whatever the query: told not to, unless it has no other way.
      prisma.$executeRaw`SET LOCAL enable_nestloop = off`,
      prisma.$queryRaw<{ "QUERY PLAN": string }[]>`EXPLAIN ${Prisma.sql(strings, ...values)}`,
    ]);
    const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
    expect(plan).toContain("email_opt_out");
    expect(plan).not.toContain("Nested Loop Anti Join");
    // Those emailed are looked up, never joined: how many there are is only known to Postgres long after they're sent.
    expect(plan).toMatch(/SubPlan .* IS FALSE/);
  });

  test("a big list (past what one query's parameters could hold as addresses): counted, opt-outs and all, in the database", async () => {
    const ada = await signUp("Ada");
    await confirmed(ada.email);
    await optOut(ada.id);
    // 16,500 more: as two lists of addresses (account and SSO), 33,000 parameters, past Postgres's 32,767. Confirmed as
    // of this process's clock (not the database's now()), which the counts below compare against.
    const confirmedAt = new Date();
    await prisma.$executeRaw`
      INSERT INTO "changelog_subscriber" ("id", "projectId", "email", "confirmedAt")
      SELECT 'bulk-' || ${project.id} || '-' || g, ${project.id}, 'e2e-bulk-' || g || '-' || ${project.slug} || '@example.com', ${confirmedAt}
      FROM generate_series(1, 16500) g`;
    expect(await subscriberCount(project.id)).toBe(16_500);
    // What an entry still has to go to, as the editor and the job read it.
    const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x" });
    const { id } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: entry.number } });
    // Due, but not published: the cron (which other tests here run) leaves it, rather than emailing 16,500 people.
    await prisma.changelogEntry.update({ where: { id }, data: { subscribersEmailedAt: new Date(Date.now() + 1000), subscribersEmailDueAt: new Date() } });
    expect(await subscribersLeft(id)).toBe(16_500);
    await prisma.changelogEntry.update({ where: { id }, data: { subscribersEmailDueAt: null } });
  });

  test("a claim takes the project's lock before the entry's, as publishing does, so the two can't deadlock", async () => {
    const kim = newAddress();
    await confirmed(kim);
    const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x" });
    const jobs = await import("@tuti/jobs");
    const enqueue = vi.spyOn(jobs, "enqueue").mockResolvedValue(undefined);
    await call(publishChangelogEntry, team(), { number: entry.number, emailSubscribers: true });
    enqueue.mockRestore();
    const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    // As publishing does (lockProject, then the entry), while the job's claim comes in between.
    let run!: Promise<unknown>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM project WHERE id = ${project.id} FOR UPDATE`;
      run = handlers.changelogEmailed({ entryId }, log);
      // Once the claim waits on a lock (the project's row, now: holding nothing the entry's update needs).
      await waitingOnALock();
      await tx.changelogEntry.update({ where: { id: entryId }, data: { title: "Dark mode is here" } });
    });
    // Both went through: the update, and the email (as the run read the entry when it began).
    await run;
    expect(entryEmailsTo(kim)).toHaveLength(1);
  });

  test("unpublished, or its portal made private, while it's being sent: the rest aren't emailed, and published again they are", async () => {
    const [kim, lee, ada] = [newAddress(), newAddress(), newAddress()];
    for (const address of [kim, lee, ada]) {
      await confirmed(address);
    }
    // As Kim's email goes out, the team unpublishes it.
    sending.hook = async (to) => {
      if (to === kim) {
        sending.hook = null;
        await call(unpublishChangelogEntry, team(), { number: 1 });
      }
    };
    await publishEntry("Dark mode");
    expect([entryEmailsTo(kim).length, entryEmailsTo(lee).length, entryEmailsTo(ada).length]).toEqual([1, 0, 0]);
    const entry = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    expect(entry.subscribersEmailDueAt).not.toBeNull();

    // Published again: Lee's goes, then the portal's made private as it does.
    sending.hook = async (to) => {
      if (to === lee) {
        sending.hook = null;
        await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
      }
    };
    await call(publishChangelogEntry, team(), { number: 1 });
    expect([entryEmailsTo(kim).length, entryEmailsTo(lee).length, entryEmailsTo(ada).length]).toEqual([1, 1, 0]);
  });

  test("told counts each address once: someone the project's SSO emails, told both that their post shipped and by the changelog", async () => {
    const sso = newAddress();
    const sam = await ssoUser(sso);
    await confirmed(sso);
    const post = await call(createPost, { actor: { kind: "user", userId: sam.id }, projectId: project.id }, { board: "feature-requests", title: "Dark mode" });
    const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x", posts: [post.number] });
    await call(publishChangelogEntry, team(), { number: entry.number, emailSubscribers: true });
    expect(emailsTo(sso).map((email) => email.subject)).toEqual(expect.arrayContaining([`Done: Dark mode`, `${project.name}: Dark mode`]));
    const { id } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    expect(await entryTold(id)).toEqual({ asked: 1, subscribers: 0 });
  });

  test("on a private portal, a reader who turned the project's emails off gets a link to turn them back on; someone who isn't one is refused", async () => {
    const [ada, kim] = [await signUp("Ada"), await signUp("Kim")];
    const [adaToken, kimToken] = [await confirmed(ada.email), await confirmed(kim.email)];
    await optOut(ada.id);
    await optOut(kim.id);
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    await prisma.portalReader.create({ data: { projectId: project.id, email: ada.email } });
    expect((await emailsOn(adaToken)).headers.get("location")).toBe(`/changelog/subscription?token=${adaToken}&sent=1`);
    expect((await mailbox.latestTo(ada.email)).text).toContain("turn them back on");
    expect((await emailsOn(kimToken)).status).toBe(403);
  });

  test("turned all of the project's emails off after confirming: no changelog either; the long-lived link (forwarded, say) can't turn them back on, only a fresh one emailed to the address", async () => {
    const ada = await signUp("Ada");
    const token = await confirmed(ada.email);
    await optOut(ada.id);
    await publishEntry("Dark mode");
    expect(entryEmailsTo(ada.email)).toEqual([]);
    expect(await page({ token })).toBe(
      `${project.name}'s changelog isn't emailed to you You've turned off all of ${project.name}'s emails, so its changelog isn't emailed to ${ada.email} either. ` +
        `To turn them back on, we'll email ${ada.email} a link. Email me a link Unsubscribe`,
    );
    // Someone holding the subscription's link (a forwarded changelog email's Unsubscribe) can only have a link emailed.
    const asked = await emailsOn(token);
    expect(asked.headers.get("location")).toBe(`/changelog/subscription?token=${token}&sent=1`);
    expect(await prisma.emailOptOut.count({ where: { userId: ada.id } })).toBe(1);
    expect(await page({ token, sent: "1" })).toContain(`We sent ${ada.email} a link to turn them back on. Unsubscribe`);
    // The address's owner uses it: their emails are back on, the changelog with them; once.
    const link = await confirmationTo(ada.email);
    expect((await mailbox.latestTo(ada.email)).text).toContain(`you've turned off all of ${project.name}'s emails, so nothing is sent to you until you turn them back on`);
    expect(await page({ confirm: link })).toContain(`Turn ${project.name}'s emails back on`);
    expect((await confirm(link, true)).status).toBe(303);
    expect((await confirm(link, true)).status).toBe(404);
    expect(await prisma.emailOptOut.count({ where: { userId: ada.id } })).toBe(0);
    expect(await page({ token })).toContain(`You get ${project.name}'s updates by email`);
    await publishEntry("Exports");
    expect(entryEmailsTo(ada.email).map((email) => email.subject)).toEqual([`${project.name}: Exports`]);
  });

  test("turned all of the project's emails off, then subscribed: the email and the confirmation page say up front nothing comes until they turn them back on", async () => {
    const ada = await signUp("Ada");
    await optOut(ada.id);
    const unsubscribePage = async () => {
      const unsubscribeToken = projectUnsubscribeToken(project.id, await prisma.user.findUniqueOrThrow({ where: { id: ada.id } }));
      const rendered = await UnsubscribePage({
        params: params(),
        searchParams: Promise.resolve({ token: unsubscribeToken }),
      } as PageProps<"/portal/[project]/unsubscribe">);
      return renderToStaticMarkup(rendered).replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();
    };
    expect(await unsubscribePage()).toBe(`You're unsubscribed ${project.name} won't email you anymore.`);

    // The email promises nothing, and the page says so before anything's pressed, with its one button.
    expect(await subscribe(ada.email)).toEqual({ sentTo: ada.email });
    const message = await mailbox.latestTo(ada.email);
    expect(message.subject).toBe(`Turn ${project.name}'s emails back on?`);
    expect(message.text).not.toContain("Confirm to get");
    const link = await confirmationTo(ada.email);
    expect(await page({ confirm: link })).toBe(
      `You've turned off all of ${project.name}'s emails Nothing is emailed to ${ada.email}, the changelog included, until you turn them back on. ` +
        `Then the changelog entries ${project.name} emails to subscribers come to you, and you'll hear when posts you asked for are done. Turn ${project.name}'s emails back on`,
    );
    await publishEntry("Dark mode");
    expect(entryEmailsTo(ada.email)).toEqual([]);

    // Turned back on: the Unsubscribe page offers to stop them all again, the changelog included.
    expect((await confirm(link, true)).status).toBe(303);
    expect(await unsubscribePage()).toContain(`Stop emails from ${project.name}?`);
    await publishEntry("Exports");
    expect(entryEmailsTo(ada.email)).toHaveLength(1);
  });

  test("turning emails back on at an address leaves the opt-out of someone whose address only looks alike to SQL's LIKE (\"_\")", async () => {
    const id = randomUUID();
    const [ada, other] = [await signUp("Ada", `e2e-a_b-${id}@example.com`), await signUp("Other", `e2e-axb-${id}@example.com`)];
    for (const user of [ada, other]) {
      await optOut(user.id);
    }
    await subscribe(ada.email);
    expect((await confirm(await confirmationTo(ada.email), true)).status).toBe(303);
    expect((await prisma.emailOptOut.findMany({ where: { projectId: project.id } })).map((row) => row.userId)).toEqual([other.id]);
  });

  test("never a sample entry (Home's sample content): not when published with Email subscribers, nor if it were ever due", async () => {
    const kim = newAddress();
    await confirmed(kim);
    await addSampleContent(project.id, owner.id);
    const sample = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, sample: true } });
    await call(unpublishChangelogEntry, team(), { number: sample.number });
    await call(publishChangelogEntry, team(), { number: sample.number, emailSubscribers: true });
    expect(entryEmailsTo(kim)).toEqual([]);
    expect((await prisma.changelogEntry.findUniqueOrThrow({ where: { id: sample.id } })).subscribersEmailedAt).toBeNull();
    // The job refuses one too, however it came to be due.
    await prisma.changelogEntry.update({ where: { id: sample.id }, data: { subscribersEmailedAt: new Date(), subscribersEmailDueAt: new Date() } });
    expect(await handlers.changelogEmailed({ entryId: sample.id }, log)).toEqual({ skipped: true });
    expect(entryEmailsTo(kim)).toEqual([]);
  });

  test("due on a portal made private before it's sent: it goes to those who may read it (its readers, by address or domain, people its app named, its team), not to the rest, and isn't let go", async () => {
    vi.stubEnv("BILLING_CONFIG", billingFile());
    const domain = `e2e-${randomUUID().slice(0, 8)}.example.com`;
    const [kim, lee, viaDomain, sso] = [newAddress(), newAddress(), `e2e-${randomUUID()}@${domain}`, newAddress()];
    const member = await signUp("Mo Member");
    await prisma.user.update({ where: { id: member.id }, data: { emailVerified: true } });
    await prisma.teamMember.create({ data: { projectId: project.id, userId: member.id, role: "MEMBER" } });
    await ssoUser(sso);
    for (const address of [kim, lee, viaDomain, sso, member.email]) {
      await confirmed(address);
    }
    await prisma.project.update({ where: { id: project.id }, data: { plan: "business" } });
    const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x" });
    const jobs = await import("@tuti/jobs");
    const enqueue = vi.spyOn(jobs, "enqueue").mockResolvedValue(undefined);
    await call(publishChangelogEntry, team(), { number: entry.number, emailSubscribers: true });
    enqueue.mockRestore();
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    await prisma.portalReader.createMany({ data: [{ projectId: project.id, email: lee }, { projectId: project.id, email: `@${domain}` }] });
    const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    // The editor's counts are those it goes to.
    expect([await subscriberCount(project.id), await subscribersLeft(entryId)]).toEqual([4, 4]);
    expect(await handlers.changelogEmailed({ entryId }, log)).toEqual({ emailed: 4 });
    expect([kim, lee, viaDomain, sso, member.email].map((to) => entryEmailsTo(to).length)).toEqual([0, 1, 1, 1, 1]);
    // Done: nobody left (the others aren't its audience).
    expect(await subscribersLeft(entryId)).toBe(0);
  });

  test("due on a private portal whose plan has no private portals: only its team (verified) gets it, not its readers or people its app named", async () => {
    vi.stubEnv("BILLING_CONFIG", billingFile());
    const domain = `e2e-${randomUUID().slice(0, 8)}.example.com`;
    const [lee, viaDomain, sso] = [newAddress(), `e2e-${randomUUID()}@${domain}`, newAddress()];
    const [member, unverified] = [await signUp("Mo Member"), await signUp("Una Unverified")];
    await prisma.user.update({ where: { id: member.id }, data: { emailVerified: true } });
    for (const user of [member, unverified]) {
      await prisma.teamMember.create({ data: { projectId: project.id, userId: user.id, role: "MEMBER" } });
    }
    await prisma.user.update({ where: { id: unverified.id }, data: { emailVerified: false } });
    await ssoUser(sso);
    for (const address of [lee, viaDomain, sso, member.email, unverified.email]) {
      await confirmed(address);
    }
    const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x" });
    const jobs = await import("@tuti/jobs");
    const enqueue = vi.spyOn(jobs, "enqueue").mockResolvedValue(undefined);
    await call(publishChangelogEntry, team(), { number: entry.number, emailSubscribers: true });
    enqueue.mockRestore();
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE", plan: "pro" } });
    await prisma.portalReader.createMany({ data: [{ projectId: project.id, email: lee }, { projectId: project.id, email: `@${domain}` }] });
    const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    expect([await subscriberCount(project.id), await subscribersLeft(entryId)]).toEqual([1, 1]);
    expect(await handlers.changelogEmailed({ entryId }, log)).toEqual({ emailed: 1 });
    expect([lee, viaDomain, sso, member.email, unverified.email].map((to) => entryEmailsTo(to).length)).toEqual([0, 0, 0, 1, 0]);
  });

});

describe("the project's email limits", () => {
  beforeEach(() => {
    vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "tuti.email");
    vi.stubEnv("BILLING_CONFIG", billingFile());
  });

  describe("past the plan's monthly limit", () => {
    // Mid-month (one month throughout), past its first week, on a plan of 1 email a month.
    const midMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 15, 12));
    const thisMonth = new Date(Date.UTC(midMonth.getUTCFullYear(), midMonth.getUTCMonth(), 1));
    const nextMonth = new Date(Date.UTC(midMonth.getUTCFullYear(), midMonth.getUTCMonth() + 1, 1));
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: midMonth });
      vi.stubEnv("BILLING_CONFIG", billingFile((_, { free }) => { free.limits.emailsPerMonth = 1; }));
      await prisma.project.update({ where: { id: project.id }, data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) } });
    });
    afterEach(async () => {
      vi.useRealTimers();
      // What these leave due isn't the file's other tests' (they share a database).
      await prisma.changelogEntry.updateMany({ where: { projectId: project.id }, data: { subscribersEmailDueAt: null } });
    });
    const due = async () => (await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } })).subscribersEmailDueAt;
    // The file's entries aside: only this project's is found.
    const others = () => prisma.changelogEntry.updateMany({ where: { projectId: { not: project.id } }, data: { subscribersEmailDueAt: null } });

    test("a new project past its daily cap: an entry due now whose job never ran is moved to a minute past tomorrow's start", async () => {
      await confirmed(newAddress());
      await publishEntry("Dark mode");
      await prisma.project.update({ where: { id: project.id }, data: { createdAt: new Date() } });
      await prisma.projectEmailDay.upsert({
        where: { projectId_day: { projectId: project.id, day: new Date(new Date().toISOString().slice(0, 10)) } },
        create: { projectId: project.id, day: new Date(new Date().toISOString().slice(0, 10)), claimed: 200 },
        update: { claimed: 200 },
      });
      // Its month has room: only the daily cap holds it.
      await prisma.projectEmailMonth.deleteMany({ where: { projectId: project.id } });
      await prisma.changelogEntry.updateMany({ where: { projectId: project.id }, data: { subscribersEmailDueAt: new Date(Date.now() - 15 * 60_000) } });
      await handlers.resubmitChangelogEmails({}, log);
      expect(await due()).toEqual(new Date(Date.UTC(midMonth.getUTCFullYear(), midMonth.getUTCMonth(), 16, 0, 1)));
    });

    test("held for a month that has reset, an entry whose send fails is due from now, not retried every run for months", async () => {
      const [kim, lee] = [newAddress(), newAddress()];
      await confirmed(kim);
      await confirmed(lee);
      await publishEntry("Dark mode");
      await prisma.changelogEntry.updateMany({ where: { projectId: project.id }, data: { subscribersEmailDueAt: thisMonth } });
      await prisma.projectEmailMonth.deleteMany({ where: { projectId: project.id } });
      const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
      const unsent = entryEmailsTo(kim).length === 0 ? kim : lee;
      mailbox.refuseNext(unsent);
      await expect(handlers.changelogEmailed({ entryId }, log)).rejects.toThrow(/failed/);
      expect((await due())!.getTime()).toBe(Date.now());
    });

    test("an entry's rest wait for next month; the safety net leaves it while the month's full, and an upgrade lets it go", async () => {
      const [kim, lee] = [newAddress(), newAddress()];
      await confirmed(kim);
      await confirmed(lee);
      await publishEntry("Dark mode");
      expect(entryEmailsTo(kim).length + entryEmailsTo(lee).length).toBe(1);
      expect(await due()).toEqual(nextMonth);
      await others();
      expect(await handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 0, queued: 0 });
      await prisma.project.update({ where: { id: project.id }, data: { plan: "pro" } });
      expect(await handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 1, queued: 1 });
      expect([entryEmailsTo(kim).length, entryEmailsTo(lee).length]).toEqual([1, 1]);
      expect(await due()).toBeNull();
    });

    test("held for a month that has reset, the safety net sends it past its look-back", async () => {
      const [kim, lee] = [newAddress(), newAddress()];
      await confirmed(kim);
      await confirmed(lee);
      await publishEntry("Dark mode");
      // Held last month for this one, two weeks ago: past the two days the safety net looks back.
      await prisma.changelogEntry.updateMany({ where: { projectId: project.id }, data: { subscribersEmailDueAt: thisMonth } });
      await prisma.projectEmailMonth.deleteMany({ where: { projectId: project.id } });
      await others();
      expect(await handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 1, queued: 1 });
      expect([entryEmailsTo(kim).length, entryEmailsTo(lee).length]).toEqual([1, 1]);
    });

    test("a full project's entry due now (its job never ran) is moved to next month, never left behind", async () => {
      await confirmed(newAddress());
      await publishEntry("Dark mode");
      await prisma.projectEmailMonth.updateMany({ where: { projectId: project.id }, data: { emails: 1 } });
      await prisma.changelogEntry.updateMany({ where: { projectId: project.id }, data: { subscribersEmailDueAt: new Date(Date.now() - 15 * 60_000) } });
      await handlers.resubmitChangelogEmails({}, log);
      expect(await due()).toEqual(nextMonth);
    });

    test("an entry unpublished since isn't moved to next month, nor told about: it wouldn't be sent anyway", async () => {
      await confirmed(newAddress());
      await publishEntry("Dark mode");
      await prisma.projectEmailMonth.updateMany({ where: { projectId: project.id }, data: { emails: 1 } });
      const dueAt = new Date(Date.now() - 15 * 60_000);
      await prisma.changelogEntry.updateMany({ where: { projectId: project.id }, data: { subscribersEmailDueAt: dueAt, publishedAt: null } });
      await handlers.resubmitChangelogEmails({}, log);
      expect(await due()).toEqual(dueAt);
    });
  });

  test("past a new project's daily cap the rest wait, still due, and the cron sends them once they may", async () => {
    // One day throughout (the cap is per UTC day).
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const [kim, lee] = [newAddress(), newAddress()];
    await confirmed(kim);
    await confirmed(lee);
    // One left today.
    await prisma.projectEmailDay.upsert({
      where: { projectId_day: { projectId: project.id, day: new Date(new Date().toISOString().slice(0, 10)) } },
      create: { projectId: project.id, day: new Date(new Date().toISOString().slice(0, 10)), claimed: 199 },
      update: { claimed: 199 },
    });
    await publishEntry("Dark mode");
    expect(entryEmailsTo(kim).length + entryEmailsTo(lee).length).toBe(1);
    const entry = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    expect(entry.subscribersEmailDueAt).not.toBeNull();

    // The cron leaves it while the cap's used up; a week old (no cap), it sends the rest.
    const lateBy = (minutes: number) =>
      prisma.changelogEntry.update({ where: { id: entry.id }, data: { subscribersEmailDueAt: new Date(Date.now() - minutes * 60_000) } });
    await lateBy(15);
    expect(await handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 0, queued: 0 });
    await prisma.project.update({ where: { id: project.id }, data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) } });
    // Not before it's late (its own run may still be going), nor once it's two days old.
    await lateBy(5);
    expect(await handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 0, queued: 0 });
    await lateBy(49 * 60);
    expect(await handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 0, queued: 0 });
    await lateBy(15);
    expect(await handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 1, queued: 1 });
    expect([entryEmailsTo(kim).length, entryEmailsTo(lee).length]).toEqual([1, 1]);
    expect((await prisma.changelogEntry.findUniqueOrThrow({ where: { id: entry.id } })).subscribersEmailDueAt).toBeNull();
  });

  test("a subscriber another run held, then let go at the cap, keeps the entry due: the cron sends theirs", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const [kim, lee] = [newAddress(), newAddress()];
    await confirmed(kim);
    await confirmed(lee);
    const kimId = (await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email: kim } })).id;
    const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "x" });
    const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    // Another run has Kim (its claim fresh), so this run skips her and emails Lee; meanwhile that run hits the
    // project's daily cap and lets Kim go.
    await prisma.changelogEmail.create({ data: { entryId, subscriberId: kimId } });
    await prisma.projectEmailDay.create({ data: { projectId: project.id, day: new Date(new Date().toISOString().slice(0, 10)), claimed: 198 } });
    sending.hook = async (to) => {
      if (to === lee) {
        sending.hook = null;
        await prisma.changelogEmail.deleteMany({ where: { entryId, subscriberId: kimId, sentAt: null } });
        await prisma.projectEmailDay.updateMany({ where: { projectId: project.id }, data: { claimed: 200 } });
      }
    };
    await call(publishChangelogEntry, team(), { number: entry.number, emailSubscribers: true });
    expect([entryEmailsTo(kim).length, entryEmailsTo(lee).length]).toEqual([0, 1]);
    // Kim has nothing sent: still due (the editor says one is still to go).
    expect((await prisma.changelogEntry.findUniqueOrThrow({ where: { id: entryId } })).subscribersEmailDueAt).not.toBeNull();
    expect(await subscribersLeft(entryId)).toBe(1);
    // On a portal gone private, nobody's left to email (the job sends nothing there), so the editor promises none.
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    expect(await subscribersLeft(entryId)).toBe(0);
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PUBLIC" } });

    // Tomorrow's cap (a week on, none): the cron sends hers.
    await prisma.project.update({ where: { id: project.id }, data: { createdAt: new Date(Date.now() - 8 * 24 * 60 * 60_000) } });
    await prisma.changelogEntry.update({ where: { id: entryId }, data: { subscribersEmailDueAt: new Date(Date.now() - 15 * 60_000) } });
    expect(await handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 1, queued: 1 });
    expect([entryEmailsTo(kim).length, entryEmailsTo(lee).length]).toEqual([1, 1]);
    expect((await prisma.changelogEntry.findUniqueOrThrow({ where: { id: entryId } })).subscribersEmailDueAt).toBeNull();
    expect(await subscribersLeft(entryId)).toBe(0);
  });

  test("held at the cap just after midnight, the cron still sends the rest a day on, once the cap's day is over", async () => {
    // Just after midnight (UTC).
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${new Date().toISOString().slice(0, 10)}T00:05:00Z`) });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await prisma.project.update({ where: { id: project.id }, data: { createdAt: new Date() } });
    const [kim, lee] = [newAddress(), newAddress()];
    await confirmed(kim);
    await confirmed(lee);
    await prisma.projectEmailDay.upsert({
      where: { projectId_day: { projectId: project.id, day: new Date(new Date().toISOString().slice(0, 10)) } },
      create: { projectId: project.id, day: new Date(new Date().toISOString().slice(0, 10)), claimed: 199 },
      update: { claimed: 199 },
    });
    await publishEntry("Dark mode");
    expect(entryEmailsTo(kim).length + entryEmailsTo(lee).length).toBe(1);
    // The cap's day goes on till midnight: the cron leaves it. It's due a minute past (dueAgain), and late ten minutes on.
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
    vi.setSystemTime(Date.now() + 7 * 60_000);
    await handlers.resubmitChangelogEmails({}, log);
    expect([entryEmailsTo(kim).length, entryEmailsTo(lee).length]).toEqual([1, 1]);
  });

  test("while the project's email is paused, no confirmation goes either: not from the box, nor \"Email me a link\"", async () => {
    const ada = await signUp("Ada");
    const token = await confirmed(ada.email);
    await optOut(ada.id);
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
    const kim = newAddress();
    // The same answer, nothing sent.
    expect(await subscribe(kim)).toEqual({ sentTo: kim });
    expect(emailsTo(kim)).toEqual([]);
    const before = emailsTo(ada.email).length;
    expect((await emailsOn(token)).status).toBe(503);
    expect(emailsTo(ada.email)).toHaveLength(before);
  });

  test("opted out while the project's email is paused: the page offers no link it couldn't send, and says when it can", async () => {
    const ada = await signUp("Ada");
    const token = await confirmed(ada.email);
    await optOut(ada.id);
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
    const text = await page({ token });
    expect(text).toContain(`${project.name}'s emails are paused for now: come back here once they're resumed, and we'll email ${ada.email} a link to turn them back on.`);
    expect(text).not.toContain("Email me a link");
    expect(text).toContain("Unsubscribe");
  });

  test("while the project's email is paused nothing goes; it's still due", async () => {
    const kim = newAddress();
    await confirmed(kim);
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
    await publishEntry("Dark mode");
    expect(entryEmailsTo(kim)).toEqual([]);
    const entry = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id } });
    expect(entry.subscribersEmailDueAt).not.toBeNull();
    // Nor does the cron pick it up meanwhile.
    await prisma.changelogEntry.update({ where: { id: entry.id }, data: { subscribersEmailDueAt: new Date(Date.now() - 15 * 60_000) } });
    expect(await handlers.resubmitChangelogEmails({}, log)).toEqual({ found: 0, queued: 0 });
  });

  test("resumed, the entries the pause held aren't sent: a pause holds its email for good", async () => {
    vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { owner: "e2e-operator@example.com" } }));
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const kim = newAddress();
    await confirmed(kim);
    const pausedAt = new Date();
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: pausedAt } });
    // The editor doesn't promise it: nobody's to be emailed while it's paused.
    expect(await subscriberCount(project.id)).toBe(0);
    const number = await publishEntry("Dark mode");
    const held = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } });
    expect(await subscribersLeft(held.id)).toBe(0);
    // One taken off the portal keeps its emails for when it's published again.
    const kept = await publishEntry("Light mode");
    await call(unpublishChangelogEntry, team(), { number: kept });
    // An hour on, the operator resumes it.
    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect(await resumeEmailSending(resumeToken(project.id, pausedAt))).toEqual({});
    vi.setSystemTime(Date.now() + 15 * 60_000);
    await handlers.resubmitChangelogEmails({}, log);
    expect(entryEmailsTo(kim)).toEqual([]);
    expect((await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: kept } })).subscribersEmailDueAt).not.toBeNull();
  });
});

test("a resume that drops a pause's emails while an entry's go out: nobody else is emailed", async () => {
  const kim = newAddress();
  await confirmed(kim);
  vi.stubEnv("BILLING_CONFIG", billingFile());
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
  const number = await publishEntry("Dark mode");
  const entry = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number } });
  expect(entry.subscribersEmailDueAt).not.toBeNull();
  // A run starts as the pause is lifted; the resume clears the due time right before its claim.
  await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: null } });
  const transaction = prisma.$transaction.bind(prisma);
  vi.spyOn(prisma, "$transaction").mockImplementationOnce((async (...args: Parameters<typeof transaction>) => {
    await prisma.changelogEntry.update({ where: { id: entry.id }, data: { subscribersEmailDueAt: null } });
    return transaction(...args);
  }) as typeof prisma.$transaction);
  await handlers.changelogEmailed({ entryId: entry.id }, log);
  expect(entryEmailsTo(kim)).toEqual([]);
});

describe("the Account's opt-out", () => {
  test("someone who hasn't proven an address can't stop its changelog emails: signed up as a subscriber's address and never confirmed, Stop emails is refused and the entry still arrives", async () => {
    const victim = newAddress();
    await confirmed(victim);
    // Signed up with the subscriber's address, never confirmed: on a server that sends email, not signed in at all, on
    // the app or the portal (server/session.ts).
    const impostor = await signUp("Impostor", victim, { verified: false });
    actAs(impostor);
    await prisma.session.updateMany({ where: { userId: impostor.id }, data: { boundTo: project.id } });
    request.host = `${project.slug}.localhost:3100`;
    onTestFinished(() => {
      request.host = "";
    });
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ error: "Sign in to do this" });
    // Signed in where no email is sent (onPortal): still refused, the address isn't proven.
    const smtp = process.env.SMTP_HOST;
    await onPortal(impostor, project);
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ error: "Confirm your email address to stop these emails" });
    // Their own switches only touch their own account: allowed.
    expect(await setEmailPreference(project.slug, "followedPosts", false)).toEqual({});
    vi.stubEnv("SMTP_HOST", smtp);
    expect(await prisma.emailOptOut.count({ where: { userId: impostor.id } })).toBe(0);
    expect(await changelogReach(project.id, { email: victim, confirmed: true })).toBe("gets");
    await publishEntry("Dark mode");
    expect(entryEmailsTo(victim)).toHaveLength(1);

    // Confirmed, the address is theirs: they may stop the project's emails to it, the changelog's included.
    await prisma.user.update({ where: { id: impostor.id }, data: { emailVerified: true } });
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ changelog: false });
    expect(await changelogReach(project.id, { email: victim, confirmed: true })).toBe("opted-out");
  });
});

describe("the Account's changelog switch", () => {
  // The Account reads on the portal's address (account.portal).
  beforeEach(() => onPortalHost(project.slug));
  const verified = async (name: string) => {
    const user = await signUp(name);
    await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
    return user;
  };
  /** The signed-in person's changelog switch on their Account: whether it's there, on, and may be clicked. */
  const changelogSwitch = async () => {
    const html = renderToStaticMarkup(await AccountPage({ params: params() } as never));
    const input = html.match(/<input [^>]*id="email-changelog"[^>]*>/)?.[0];
    return input === undefined ? undefined : { on: input.includes('checked=""'), disabled: input.includes('disabled=""') };
  };

  test("a confirmed reader turns it on (confirmed at once, no email asks) and an entry arrives; off is the unsubscribe link's way, and the next doesn't", async () => {
    const ada = await verified("Ada");
    actAs(ada);
    expect(await changelogSwitch()).toEqual({ on: false, disabled: false });
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    expect(await changelogSwitch()).toEqual({ on: true, disabled: false });
    expect(await emailPreferences(project.id, ada.id)).toMatchObject({ changelog: true });
    expect(emailsTo(ada.email).filter((email) => !email.subject.startsWith("Verify your email"))).toEqual([]);
    await publishEntry("Dark mode");
    expect(entryEmailsTo(ada.email)).toHaveLength(1);

    expect(await setEmailPreference(project.slug, "changelog", false)).toEqual({});
    expect(await changelogSwitch()).toEqual({ on: false, disabled: false });
    // Unsubscribed as by the email's link: its page says so.
    expect(await page({ token: await tokenOf(ada.email) })).toContain("You're unsubscribed");
    await publishEntry("Exports");
    expect(entryEmailsTo(ada.email)).toHaveLength(1);
  });

  test("an address not yet confirmed: the switch is disabled, and turning it on or off is refused (someone signed up as a subscriber's address can't stop theirs)", async () => {
    const victim = newAddress();
    await confirmed(victim);
    const impostor = await signUp("Impostor", victim, { verified: false });
    actAs(impostor);
    await prisma.session.updateMany({ where: { userId: impostor.id }, data: { boundTo: project.id } });
    request.host = `${project.slug}.localhost:3100`;
    onTestFinished(() => {
      request.host = "";
    });
    // On a server that sends email, not signed in at all (server/session.ts).
    expect(await setEmailPreference(project.slug, "changelog", false)).toEqual({ error: "Sign in to do this" });
    // Signed in where no email is sent (onPortal): refused, either way, and their address's subscription isn't shown them
    // (it would tell anyone who signs up as an address whether it's subscribed).
    const smtp = process.env.SMTP_HOST;
    await onPortal(impostor, project);
    expect((await changelogSwitch())?.on ?? false).toBe(false);
    for (const on of [false, true]) {
      expect(await setEmailPreference(project.slug, "changelog", on)).toEqual({ error: "Confirm your email address first" });
    }
    const cy = await signUp("Cy", undefined, { verified: false });
    actAs(cy);
    await onPortal(cy, project);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({ error: "Confirm your email address first" });
    vi.stubEnv("SMTP_HOST", smtp);
    await publishEntry("Dark mode");
    expect(entryEmailsTo(victim)).toHaveLength(1);
    expect(await prisma.changelogSubscriber.count({ where: { projectId: project.id } })).toBe(1);
  });

  test("Email me nothing wins: the switch is off and disabled, and nothing's sent, until they turn them back on", async () => {
    const ada = await verified("Ada");
    actAs(ada);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    // The save says the switch is off now, so the page shows it so at once.
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ changelog: false });
    expect(await changelogSwitch()).toEqual({ on: false, disabled: true });
    expect(await emailPreferences(project.id, ada.id)).toMatchObject({ changelog: false });
    // Turning it on would send nothing: refused (the page has it disabled).
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({ error: "Emails to your address are turned off, so the changelog can't be sent to it." });
    await publishEntry("Dark mode");
    expect(entryEmailsTo(ada.email)).toEqual([]);

    expect(await setEmailPreference(project.slug, "unsubscribed", false)).toEqual({ changelog: true });
    expect(await changelogSwitch()).toEqual({ on: true, disabled: false });
    await publishEntry("Exports");
    expect(entryEmailsTo(ada.email)).toHaveLength(1);
  });

  test("where no email is sent (no email settings), there's no switch, and turning it on is refused", async () => {
    vi.stubEnv("SMTP_HOST", "");
    actAs(await verified("Ada"));
    expect(await changelogSwitch()).toBeUndefined();
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({ error: "Updates by email aren't available here." });
  });

  test("an API key can turn the changelog off for someone from its app, the unsubscribe link's way, never on", async () => {
    const email = newAddress();
    const user = await ssoUser(email);
    actAs(user);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    const key = { actor: { kind: "apiKey" as const, keyId: "k", projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id };
    const { externalId } = await prisma.ssoIdentity.findFirstOrThrow({ where: { userId: user.id } });
    await expect(call(updateEmailPreferences, key, { changelog: true, author: { id: externalId } })).rejects.toThrow("Only the person themselves can turn their emails back on");
    expect(await call(updateEmailPreferences, key, { changelog: false, author: { id: externalId } })).toMatchObject({ changelog: false });
    expect((await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email } })).confirmedAt).toBeNull();
    expect(await page({ token: await tokenOf(email) })).toContain("You're unsubscribed");
  });

  test("an opt-out by another account at the same address wins too: the switch shows off, and turning it on is refused", async () => {
    vi.stubEnv("BILLING_CONFIG", billingFile());
    const email = newAddress();
    // Someone the project's SSO emails at an address, and an account of their own there, which turned the emails off.
    const sso = await ssoUser(email);
    const own = await signUp("Sam", email);
    await prisma.user.update({ where: { id: own.id }, data: { emailVerified: true } });
    actAs(sso);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    expect(await changelogSwitch()).toEqual({ on: true, disabled: false });
    actAs(own);
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ changelog: false });

    actAs(sso);
    expect(await changelogReach(project.id, { email, confirmed: true })).toBe("opted-out");
    expect(await emailPreferences(project.id, sso.id)).toEqual({ ownPosts: true, followedPosts: true, unsubscribed: false, changelog: false });
    expect((await changelogSwitch())?.on).toBe(false);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({ error: "Emails to your address are turned off, so the changelog can't be sent to it." });
    await publishEntry("Dark mode");
    expect(entryEmailsTo(email)).toEqual([]);
  });

  test("the team gets the changelog like anyone: its switch and Email me nothing (which, for them, only stops it), without the post ones, under why it isn't emailed about posts", async () => {
    await prisma.user.update({ where: { id: owner.id }, data: { emailVerified: true } });
    actAs(owner);
    const html = renderToStaticMarkup(await AccountPage({ params: params() } as never)).replaceAll("&#x27;", "'");
    expect(html).toContain(`${project.name} doesn't email its team about posts.`);
    expect(html).not.toContain('id="email-followedPosts"');
    expect(html).toContain(`Email me nothing from ${project.name}`);
    expect(html).toContain("No changelog emails, whatever's subscribed at your address. Your team's emails and sign-in emails still arrive.");
    expect(html).not.toContain("None of the emails above, whatever you follow.");
    expect(await changelogSwitch()).toEqual({ on: false, disabled: false });
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    expect(await changelogSwitch()).toEqual({ on: true, disabled: false });
    await publishEntry("Dark mode");
    expect(entryEmailsTo(owner.email)).toHaveLength(1);
  });

  test("a team member who'd stopped the project's emails (as a reader, say) turns them back on from the Account, then gets the changelog", async () => {
    const ada = await verified("Ada");
    actAs(ada);
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ changelog: false });
    await prisma.teamMember.create({ data: { projectId: project.id, userId: ada.id, role: "MEMBER" } });
    const stopped = renderToStaticMarkup(await AccountPage({ params: params() } as never));
    expect(stopped).not.toContain('id="email-followedPosts"');
    expect(stopped.match(/<input [^>]*id="email-unsubscribed"[^>]*>/)![0]).not.toContain('disabled=""');
    expect(await changelogSwitch()).toEqual({ on: false, disabled: true });

    expect(await setEmailPreference(project.slug, "unsubscribed", false)).toEqual({ changelog: false });
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    expect(await changelogSwitch()).toEqual({ on: true, disabled: false });
    await publishEntry("Dark mode");
    expect(entryEmailsTo(ada.email)).toHaveLength(1);
  });

  test("turning their own opt-out off and the changelog on in one update works; another account's opt-out at the address refuses it, and the refused update changes nothing", async () => {
    const ada = await verified("Ada");
    const as = { actor: { kind: "user" as const, userId: ada.id }, projectId: project.id };
    actAs(ada);
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ changelog: false });
    expect(await call(updateEmailPreferences, as, { unsubscribed: false, changelog: true })).toMatchObject({ unsubscribed: false, changelog: true });
    await publishEntry("Dark mode");
    expect(entryEmailsTo(ada.email)).toHaveLength(1);

    // Another account at her address (the project's sign-on gives it) turns the emails off: her own going back on isn't enough.
    const sso = await ssoUser(ada.email);
    actAs(sso);
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ changelog: false });
    actAs(ada);
    expect(await setEmailPreference(project.slug, "changelog", false)).toEqual({});
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ changelog: false });
    await expect(call(updateEmailPreferences, as, { unsubscribed: false, ownPosts: false, changelog: true })).rejects.toThrow(
      "Emails to your address are turned off, so the changelog can't be sent to it.",
    );
    // Refused, it changed nothing: her opt-out and her post switches are as they were.
    expect(await emailPreferences(project.id, ada.id)).toEqual({ ownPosts: true, followedPosts: true, unsubscribed: true, changelog: false });
  });

  test("an address on the block list can't turn the changelog on, opted out or not, and the refused update writes no subscriber", async () => {
    const ada = await verified("Ada");
    const as = { actor: { kind: "user" as const, userId: ada.id }, projectId: project.id };
    actAs(ada);
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ changelog: false });
    await prisma.emailBlock.create({ data: { projectId: project.id, email: ada.email.toLowerCase(), reason: "COMPLAINT" } });
    for (const update of [{ changelog: true }, { unsubscribed: false, changelog: true }]) {
      await expect(call(updateEmailPreferences, as, update)).rejects.toThrow("This project's emails aren't sent to your address, so the changelog can't be sent to it.");
    }
    expect(await prisma.changelogSubscriber.count({ where: { projectId: project.id, email: ada.email } })).toBe(0);
  });

  test("a private portal's reader has the switch, and turning it on subscribes them", async () => {
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
    const ada = await verified("Ada");
    await prisma.portalReader.create({ data: { projectId: project.id, email: ada.email } });
    actAs(ada);
    const html = renderToStaticMarkup(await AccountPage({ params: params() } as never));
    expect(html).toContain('id="email-followedPosts"');
    expect(await changelogSwitch()).toMatchObject({ on: false });
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    expect(await changelogSwitch()).toMatchObject({ on: true });
  });

  test("the switch says what the sender does (changelogReach), at the address the project's emails go to (its SSO's)", async () => {
    vi.stubEnv("BILLING_CONFIG", billingFile());
    const email = newAddress();
    const sso = await ssoUser(email);
    actAs(sso);
    const check = async (expected: ChangelogReach) => {
      const subscriber = await prisma.changelogSubscriber.findFirst({ where: { projectId: project.id, email } });
      const reach = await changelogReach(project.id, { email, confirmed: subscriber?.confirmedAt != null });
      expect(reach).toBe(expected);
      expect((await changelogSwitch())?.on).toBe(reached(reach));
      // The editor's count: none while paused (the resume lets what it held go).
      expect(await subscriberCount(project.id)).toBe(reach === "gets" ? 1 : 0);
    };
    await check("unconfirmed");
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    await check("gets");
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
    await check("paused");
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: null } });
    await optOut(sso.id);
    await check("opted-out");
    expect(await setEmailPreference(project.slug, "unsubscribed", false)).toEqual({ changelog: true });
    expect(await setEmailPreference(project.slug, "changelog", false)).toEqual({});
    await check("unconfirmed");
  });
});

describe("the changelog.unsubscribed webhook: once whenever the changelog stops being emailed to an address", () => {
  let receiver: Awaited<ReturnType<typeof startWebhookReceiver>>;
  beforeAll(async () => {
    receiver = await startWebhookReceiver();
  });
  afterAll(() => receiver.close());
  beforeEach(async () => {
    receiver.received.length = 0; // each test counts its own
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true"); // the receiver is local
    await prisma.webhook.create({
      data: { projectId: project.id, url: receiver.url, secret: "whsec_x", events: ["changelog.unsubscribed"], createdById: owner.id },
    });
  });
  /** What the project's webhooks were told, in order. */
  const told = async () =>
    (await prisma.webhookDelivery.findMany({ where: { webhook: { projectId: project.id } }, orderBy: { createdAt: "asc" }, select: { event: true, payload: true } })).map(
      ({ event, payload }) => {
        const { email, userId, source, allEmails, unsubscribedAt } = (payload as { data: Record<string, unknown> }).data;
        expect(unsubscribedAt).toEqual(expect.any(String));
        return { event, email, userId, source, allEmails };
      },
    );
  /** Someone the project's SSO emails at `address`, known by an id of the app's own (not Tuti's): `appId`. */
  const appUser = async (address: string) => {
    const user = await ssoUser(address);
    const appId = `app-${randomUUID()}`;
    await prisma.ssoIdentity.update({ where: { userId: user.id }, data: { externalId: appId } });
    return Object.assign(user, { appId });
  };
  const unsubscribedAt = async (email: string) =>
    (await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email } })).unsubscribedAt;

  test("the email's link and one click from a mail app: once each, never again for one ended, nor for one never confirmed; confirming again clears it", async () => {
    const [kim, lee, asked] = [newAddress(), newAddress(), newAddress()];
    const [kimToken, leeToken] = [await confirmed(kim), await confirmed(lee)];
    await subscribe(asked);
    expect((await unsubscribe(kimToken)).status).toBe(303);
    expect((await unsubscribe(leeToken, true)).status).toBe(200);
    await unsubscribe(kimToken);
    await unsubscribe(await tokenOf(asked));
    const event = { event: "changelog.unsubscribed", userId: null, source: "email", allEmails: false };
    expect(await told()).toEqual([
      { ...event, email: kim },
      { ...event, email: lee },
    ]);
    expect(receiver.received.filter((r) => r.headers["tuti-event-type"] === "changelog.unsubscribed")).toHaveLength(2);
    expect(await unsubscribedAt(kim)).toEqual(expect.any(Date));
    // Theirs too, though never confirmed: only the address's owner has its token.
    expect(await unsubscribedAt(asked)).toEqual(expect.any(Date));

    await confirmed(kim);
    expect(await unsubscribedAt(kim)).toBeNull();
  });

  test("the Account's switch (account), or the team's app turning it off for someone (api, with their id in the app)", async () => {
    const ada = await signUp("Ada");
    await prisma.user.update({ where: { id: ada.id }, data: { emailVerified: true } });
    actAs(ada);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    expect(await setEmailPreference(project.slug, "changelog", false)).toEqual({});
    expect(await unsubscribedAt(ada.email.toLowerCase())).toEqual(expect.any(Date));
    // Turned back on, it's theirs again.
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    expect(await unsubscribedAt(ada.email.toLowerCase())).toBeNull();
    expect(await setEmailPreference(project.slug, "changelog", false)).toEqual({});

    const email = newAddress();
    const sam = await appUser(email);
    actAs(sam);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    const key = { actor: { kind: "apiKey" as const, keyId: "k", projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id };
    await call(updateEmailPreferences, key, { changelog: false, author: { id: sam.appId } });

    expect(await told()).toEqual([
      { event: "changelog.unsubscribed", email: ada.email.toLowerCase(), userId: null, source: "account", allEmails: false },
      { event: "changelog.unsubscribed", email: ada.email.toLowerCase(), userId: null, source: "account", allEmails: false },
      { event: "changelog.unsubscribed", email, userId: sam.appId, source: "api", allEmails: false },
    ]);
    expect(await unsubscribedAt(email)).toEqual(expect.any(Date));
  });

  test("turning all of the project's emails off stops the changelog too (allEmails): not again, nor once its own unsubscribe follows, nor for someone not subscribed", async () => {
    const email = newAddress();
    const sam = await appUser(email);
    actAs(sam);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    await optOut(sam.id);
    await optOut(sam.id);
    await unsubscribe(await tokenOf(email));
    const other = await appUser(newAddress());
    await optOut(other.id);

    expect(await told()).toEqual([{ event: "changelog.unsubscribed", email, userId: sam.appId, source: "email", allEmails: true }]);
    // The opt-out leaves the subscription as it was (turning emails back on restarts it); its own unsubscribe ended it.
    expect(await unsubscribedAt(email)).toEqual(expect.any(Date));
  });

  test("the person who acted is named, not another of the app's users at the same address; an unsubscribe link names nobody when several share it", async () => {
    const email = newAddress();
    const [first, second] = [await appUser(email), await appUser(email)];
    actAs(second);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    const key = { actor: { kind: "apiKey" as const, keyId: "k", projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id };
    await call(updateEmailPreferences, key, { changelog: false, author: { id: second.appId } });
    await confirmed(email);
    await unsubscribe(await tokenOf(email));
    await optOut(first.id);
    expect(await told()).toEqual([
      { event: "changelog.unsubscribed", email, userId: second.appId, source: "api", allEmails: false },
      { event: "changelog.unsubscribed", email, userId: null, source: "email", allEmails: false },
    ]);
  });

  test("an API key turning off its creator's own emails (no author) is the team's app too: api", async () => {
    const ada = await signUp("Ada");
    await prisma.user.update({ where: { id: ada.id }, data: { emailVerified: true } });
    actAs(ada);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    // Her key works while she's on the team (it stops when its creator leaves).
    await prisma.teamMember.create({ data: { projectId: project.id, userId: ada.id, role: "MEMBER" } });
    const key = { actor: { kind: "apiKey" as const, keyId: "k", projectId: project.id, scope: "write" as const, createdById: ada.id }, projectId: project.id };
    await call(updateEmailPreferences, key, { changelog: false });
    expect(await told()).toEqual([{ event: "changelog.unsubscribed", email: ada.email.toLowerCase(), userId: null, source: "api", allEmails: false }]);
  });

  test("a private portal's reader getting the changelog who unsubscribes is told to webhooks (it was being emailed to them)", async () => {
    vi.stubEnv("BILLING_CONFIG", billingFile());
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE", plan: "business" } });
    const ada = newAddress();
    await prisma.portalReader.create({ data: { projectId: project.id, email: ada } });
    await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: ada, confirmedAt: new Date() } });
    await unsubscribe(await tokenOf(ada));
    expect(await told()).toEqual([{ event: "changelog.unsubscribed", email: ada, userId: null, source: "email", allEmails: false }]);
  });

  test("nothing where it wasn't being emailed: a portal gone private (to someone who isn't one of its readers), or an address whose emails another account there turned off", async () => {
    vi.stubEnv("BILLING_CONFIG", billingFile());
    const [kim, shared] = [newAddress(), newAddress()];
    const kimUser = await appUser(kim);
    actAs(kimUser);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    const [first, second] = [await appUser(shared), await appUser(shared)];
    actAs(first);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    await optOut(first.id);
    await optOut(second.id);
    await unsubscribe(await tokenOf(shared));
    expect(await told()).toEqual([{ event: "changelog.unsubscribed", email: shared, userId: first.appId, source: "email", allEmails: true }]);

    // Private on a plan without readers: Kim, whom the app named, isn't one.
    await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE", plan: "pro" } });
    await optOut(kimUser.id);
    await unsubscribe(await tokenOf(kim));
    expect(await told()).toHaveLength(1);
  });

  test("two ways out at one address at once: one event", async () => {
    const email = newAddress();
    const [first, second] = [await appUser(email), await appUser(email)];
    actAs(first);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    const token = await tokenOf(email);
    // The subscriber's row held, so all of them start before any finishes: each read what it decides on while the others ran.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "changelog_subscriber" WHERE "projectId" = ${project.id} AND "email" = ${email} FOR UPDATE`;
      locked();
      await held;
    });
    await isLocked;
    const ways = Promise.all([optOut(first.id), optOut(second.id), unsubscribe(token), unsubscribe(token, true)]);
    for (let tries = 0; ; tries++) {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%changelog_subscriber%FOR UPDATE%'`;
      if (waiting === 4) {
        break;
      }
      expect(tries).toBeLessThan(300);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    release();
    await holder;
    await ways;
    expect(await told()).toHaveLength(1);
  });

  test("a burst of one-click unsubscribes, more than the database pool's connections (10): each holds one only, so all go through", async () => {
    const tokens = await Promise.all(
      Array.from({ length: 15 }, async () => {
        const { token } = await prisma.changelogSubscriber.create({ data: { projectId: project.id, email: newAddress(), confirmedAt: new Date() } });
        return token;
      }),
    );
    const answers = await Promise.all(tokens.map((token) => unsubscribe(token, true)));
    expect(answers.map((answer) => answer.status)).toEqual(tokens.map(() => 200));
    expect(await told()).toHaveLength(15);
  });

  test("from the Account's Stop emails (account), once", async () => {
    const ada = await signUp("Ada");
    await prisma.user.update({ where: { id: ada.id }, data: { emailVerified: true } });
    actAs(ada);
    expect(await setEmailPreference(project.slug, "changelog", true)).toEqual({});
    expect(await setEmailPreference(project.slug, "unsubscribed", true)).toEqual({ changelog: false });
    expect(await told()).toEqual([{ event: "changelog.unsubscribed", email: ada.email.toLowerCase(), userId: null, source: "account", allEmails: true }]);
  });
});

test("the migration marks the rows that unsubscribed before it: unconfirmed with no link out, or emailed an entry once; not a request waiting, nor a confirmed one", async () => {
  const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "For everyone." });
  const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: entry.number } });
  const row = (data: { confirmTokenHash?: string; confirmedAt?: Date }) =>
    prisma.changelogSubscriber.create({ data: { projectId: project.id, email: newAddress(), ...data }, select: { id: true } });
  const noLink = await row({});
  const emailedOnce = await row({ confirmTokenHash: randomUUID() });
  await prisma.changelogEmail.create({ data: { entryId, subscriberId: emailedOnce.id, sentAt: new Date() } });
  const waiting = await row({ confirmTokenHash: randomUUID() });
  const confirmedOne = await row({ confirmedAt: new Date() });
  const sql = readFileSync(
    new URL("../../../../packages/db/prisma/migrations/20261125120000_changelog_subscriber_unsubscribed_at/migration.sql", import.meta.url),
    "utf8",
  );
  // Back to before it (this file's database is its own).
  await prisma.$executeRawUnsafe(`ALTER TABLE "changelog_subscriber" DROP COLUMN "unsubscribedAt"`);
  await prisma.$executeRawUnsafe(sql);

  const marked = await prisma.changelogSubscriber.findMany({ where: { projectId: project.id }, select: { id: true, unsubscribedAt: true } });
  expect(Object.fromEntries(marked.map(({ id, unsubscribedAt }) => [id, unsubscribedAt !== null]))).toEqual({
    [noLink.id]: true,
    [emailedOnce.id]: true,
    [waiting.id]: false,
    [confirmedOne.id]: false,
  });
});

describe("the team's own subscribers: changelogSubscribers.add and .remove, users.sync's subscribedToChangelog", () => {
  let receiver: Awaited<ReturnType<typeof startWebhookReceiver>>;
  beforeAll(async () => {
    receiver = await startWebhookReceiver();
  });
  afterAll(() => receiver.close());
  beforeEach(async () => {
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE_URLS", "true"); // the receiver is local
    await prisma.webhook.create({
      data: { projectId: project.id, url: receiver.url, secret: "whsec_x", events: ["changelog.unsubscribed"], createdById: owner.id },
    });
  });
  const key = () => ({ actor: { kind: "apiKey" as const, keyId: "k", projectId: project.id, scope: "write" as const, createdById: owner.id }, projectId: project.id });
  const told = async () =>
    (await prisma.webhookDelivery.findMany({ where: { webhook: { projectId: project.id } }, orderBy: { createdAt: "asc" }, select: { payload: true } })).map(
      ({ payload }) => {
        const { email, userId, source, allEmails } = (payload as { data: Record<string, unknown> }).data;
        return { email, userId, source, allEmails };
      },
    );
  const row = (email: string) => prisma.changelogSubscriber.findFirst({ where: { projectId: project.id, email } });

  test("added by address or by user: confirmed at once, no email asks, and only entries published from then on arrive", async () => {
    await publishEntry("Before");
    const [kim, lee] = [newAddress(), newAddress()];
    await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "app-lee", userId: (await signUp("Lee")).id, email: lee } });
    await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "app-none", userId: (await signUp("None")).id } });
    expect(await call(addChangelogSubscribers, key(), { emails: [kim.toUpperCase()], users: ["app-lee", "app-none", "app-unknown"] })).toEqual({
      subscribed: [kim, lee],
      skipped: [
        { email: null, user: "app-none", reason: "no_email" },
        { email: null, user: "app-unknown", reason: "no_email" },
      ],
    });
    expect(emailsTo(kim)).toEqual([]);
    await publishEntry("After");
    expect(entryEmailsTo(kim).map((email) => email.subject)).toEqual([`${project.name}: After`]);
    expect(entryEmailsTo(lee).map((email) => email.subject)).toEqual([`${project.name}: After`]);
    // Again: still subscribed, as it was.
    const { confirmedAt } = (await row(kim))!;
    expect((await call(addChangelogSubscribers, key(), { emails: [kim] })).subscribed).toEqual([kim]);
    expect((await row(kim))!.confirmedAt).toEqual(confirmedAt);
  });

  test("never one that unsubscribed or turned the project's emails off: named, and not added", async () => {
    const left = newAddress();
    await unsubscribe(await confirmed(left));
    const quiet = newAddress();
    await optOut((await ssoUser(quiet)).id);
    // A request still waiting to be confirmed is the team's to confirm.
    const asked = newAddress();
    await subscribe(asked);
    // Two of the app's users at one address: each is named.
    for (const id of ["app-left-1", "app-left-2"]) {
      await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: id, userId: (await signUp("Left")).id, email: left } });
    }
    expect(await call(addChangelogSubscribers, key(), { emails: [left, quiet, asked], users: ["app-left-1", "app-left-2"] })).toEqual({
      subscribed: [asked],
      skipped: [
        { email: left, user: null, reason: "unsubscribed" },
        { email: left, user: "app-left-1", reason: "unsubscribed" },
        { email: left, user: "app-left-2", reason: "unsubscribed" },
        { email: quiet, user: null, reason: "opted_out" },
      ],
    });
    expect((await row(left))!.confirmedAt).toBeNull();
    expect(await row(quiet)).toBeNull();
    // The link emailed to the address still signs it up again.
    await confirmed(left);
    expect((await row(left))!.unsubscribedAt).toBeNull();
  });

  test("asking on a paused project's form leaves no row, so it isn't read as an unsubscribe: the team can add them", async () => {
    vi.stubEnv("BILLING_CONFIG", billingFile());
    await prisma.project.update({ where: { id: project.id }, data: { emailPausedAt: new Date() } });
    const asked = newAddress();
    expect(await subscribe(asked)).toEqual({ sentTo: asked });
    expect(await row(asked)).toBeNull();
    expect((await call(addChangelogSubscribers, key(), { emails: [asked] })).subscribed).toEqual([asked]);
  });

  test("removed by the team: webhooks hear it (api, with their id in the app where named), and the team can add them back", async () => {
    const [kim, lee, never] = [newAddress(), newAddress(), newAddress()];
    const sam = await ssoUser(lee);
    await prisma.ssoIdentity.update({ where: { userId: sam.id }, data: { externalId: "app-sam" } });
    await call(addChangelogSubscribers, key(), { emails: [kim, lee] });
    const asked = newAddress();
    await subscribe(asked);
    expect(await call(removeChangelogSubscribers, key(), { emails: [kim, never, asked], users: ["app-sam"] })).toEqual({ removed: [kim, lee] });
    // Told in one transaction: in no order.
    expect(await told()).toEqual(
      expect.arrayContaining([
        { email: kim, userId: null, source: "api", allEmails: false },
        { email: lee, userId: "app-sam", source: "api", allEmails: false },
      ]),
    );
    // The waiting request's link is gone too.
    expect((await row(asked))!.confirmTokenHash).toBeNull();
    await publishEntry("Gone");
    expect(entryEmailsTo(kim)).toEqual([]);
    expect((await row(kim))!.unsubscribedAt).toBeNull();
    expect((await call(addChangelogSubscribers, key(), { emails: [kim] })).subscribed).toEqual([kim]);
    // Removed by the team, then their own unsubscribe from an email they kept (its entry deleted since, say): theirs,
    // the team can't undo it.
    await call(removeChangelogSubscribers, key(), { emails: [kim] });
    await unsubscribe(await tokenOf(kim));
    expect((await call(addChangelogSubscribers, key(), { emails: [kim] })).skipped).toEqual([{ email: kim, user: null, reason: "unsubscribed" }]);
    // Removing again: nobody was subscribed, nothing told.
    await call(removeChangelogSubscribers, key(), { emails: [lee] });
    expect(await told()).toHaveLength(3);
  });

  test("a removal names the user that named the address, nobody where several did", async () => {
    // "_" is anything to SQL's LIKE: app-d, whose address looks like app-c's, isn't at it.
    const [shared, alone] = [newAddress(), `e2e-a_b-${randomUUID()}@example.com`];
    for (const [id, email] of [["app-a", shared], ["app-b", shared], ["app-c", alone], ["app-d", alone.replace("a_b", "axb")]]) {
      await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: id!, userId: (await signUp("Shared")).id, email } });
    }
    await call(addChangelogSubscribers, key(), { emails: [shared, alone] });
    await call(removeChangelogSubscribers, key(), { users: ["app-a", "app-b"] });
    await call(addChangelogSubscribers, key(), { emails: [shared] });
    await call(removeChangelogSubscribers, key(), { emails: [shared], users: ["app-a"] });
    await call(removeChangelogSubscribers, key(), { emails: [alone] });
    expect(await told()).toEqual([
      { email: shared, userId: null, source: "api", allEmails: false },
      { email: shared, userId: "app-a", source: "api", allEmails: false },
      { email: alone, userId: "app-c", source: "api", allEmails: false },
    ]);
  });

  test("an opt-out made while an add waits for the address's row is seen: not added", async () => {
    const email = newAddress();
    const sam = await ssoUser(email);
    await subscribe(email); // a row to hold
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const held = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "changelog_subscriber" WHERE "projectId" = ${project.id} AND "email" = ${email} FOR UPDATE`;
        locked();
        await gate;
        await tx.emailOptOut.create({ data: { userId: sam.id, projectId: project.id } });
      },
      { timeout: 30_000 },
    );
    await holding;
    const adding = call(addChangelogSubscribers, key(), { emails: [email] });
    await waitingOnALock('%changelog_subscriber%FOR UPDATE%');
    release();
    await held;
    expect(await adding).toEqual({ subscribed: [], skipped: [{ email, user: null, reason: "opted_out" }] });
  });

  test("users.sync's false with a new address, failing after the users are saved: sending it again stops the old address", async () => {
    const [old, next] = [newAddress(), newAddress()];
    await call(syncUsersOperation, key(), { users: [{ id: "app-moving", email: old, subscribedToChangelog: true }] });
    const moving = { users: [{ id: "app-moving", email: next, subscribedToChangelog: false }] };
    removing.failFor = next;
    await expect(call(syncUsersOperation, key(), moving)).rejects.toThrow("The database went away");
    await call(syncUsersOperation, key(), moving);
    expect((await row(old))!.confirmedAt).toBeNull();
    expect(await told()).toEqual([{ email: old, userId: "app-moving", source: "api", allEmails: false }]);
  });

  test("users.sync's subscribedToChangelog: true adds their address (the one just synced), false removes it", async () => {
    const [kim, lee] = [newAddress(), newAddress()];
    await unsubscribe(await confirmed(lee));
    expect(
      await call(syncUsersOperation, key(), {
        users: [
          { id: "app-kim", email: kim, subscribedToChangelog: true },
          { id: "app-lee", email: lee, subscribedToChangelog: true },
          { id: "app-none", subscribedToChangelog: true },
        ],
      }),
    ).toEqual({
      created: 3,
      updated: 0,
      changelogSkipped: [
        { user: "app-lee", reason: "unsubscribed" },
        { user: "app-none", reason: "no_email" },
      ],
    });
    expect((await row(kim))!.confirmedAt).toEqual(expect.any(Date));
    expect((await call(syncUsersOperation, key(), { users: [{ id: "app-kim", subscribedToChangelog: false }] })).changelogSkipped).toEqual([]);
    expect((await row(kim))!.confirmedAt).toBeNull();
    // A sync refused (past 50 properties) changes nothing, the subscription neither.
    await call(syncUsersOperation, key(), { users: [{ id: "app-kim", subscribedToChangelog: true }] });
    const fifty = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`p${i}`, i]));
    await call(syncUsersOperation, key(), { users: [{ id: "app-full", properties: fifty }] });
    await expect(
      call(syncUsersOperation, key(), { users: [{ id: "app-kim", subscribedToChangelog: false }, { id: "app-full", properties: { extra: 1 } }] }),
    ).rejects.toMatchObject({ status: 400 });
    expect((await row(kim))!.confirmedAt).toEqual(expect.any(Date));
    // Their address cleared and false in one sync: the old address stops too.
    await call(syncUsersOperation, key(), { users: [{ id: "app-kim", subscribedToChangelog: true }] });
    await call(syncUsersOperation, key(), { users: [{ id: "app-kim", email: null, subscribedToChangelog: false }] });
    expect((await row(kim))!.confirmedAt).toBeNull();
    expect(await told()).toEqual([
      { email: lee, userId: null, source: "email", allEmails: false },
      { email: kim, userId: "app-kim", source: "api", allEmails: false },
      { email: kim, userId: "app-kim", source: "api", allEmails: false },
    ]);
  });
});

test("S2's migration marks again the rows the release before S1 unsubscribed meanwhile, and clears the mark on rows confirmed again", async () => {
  const row = (data: { confirmTokenHash?: string; confirmedAt?: Date; unsubscribedAt?: Date }) =>
    prisma.changelogSubscriber.create({ data: { projectId: project.id, email: newAddress(), ...data }, select: { id: true } });
  const noLink = await row({});
  const waiting = await row({ confirmTokenHash: randomUUID() });
  // Emailed an entry, unsubscribed by the release before S1, then asked again on the portal.
  const askedAgain = await row({ confirmTokenHash: randomUUID() });
  const entry = await call(createChangelogEntry, team(), { title: "Dark mode", body: "For everyone." });
  const { id: entryId } = await prisma.changelogEntry.findFirstOrThrow({ where: { projectId: project.id, number: entry.number } });
  await prisma.changelogEmail.create({ data: { entryId, subscriberId: askedAgain.id, sentAt: new Date() } });
  const confirmedAgain = await row({ confirmedAt: new Date(), unsubscribedAt: new Date() });
  const confirmedOne = await row({ confirmedAt: new Date() });
  await prisma.$executeRawUnsafe(
    readFileSync(new URL("../../../../packages/db/prisma/migrations/20261125180000_changelog_subscriber_unsubscribed_again/migration.sql", import.meta.url), "utf8"),
  );

  const marked = await prisma.changelogSubscriber.findMany({ where: { projectId: project.id }, select: { id: true, unsubscribedAt: true } });
  expect(Object.fromEntries(marked.map(({ id, unsubscribedAt }) => [id, unsubscribedAt !== null]))).toEqual({
    [noLink.id]: true,
    [waiting.id]: false,
    [askedAgain.id]: true,
    [confirmedAgain.id]: false,
    [confirmedOne.id]: false,
  });
});

describe("the list (changelogSubscribers.list, Users → Subscribers)", () => {
  // The list works "opted out" out its own way (fast over a big list), sending another: they can't come to disagree.
  test("says opted out of exactly those the sender leaves out for it", async () => {
    const tag = randomUUID();
    const at = (name: string) => `e2e-${tag}-${name}@example.com`;
    const elsewhere = await createProject(await signUp("Elsewhere"));
    // Someone's account and their address from the project's app, either possibly in capitals or missing; opted out here, in another project, or not.
    const people = [
      { name: "account", out: project.id },
      { name: "account-capitals", capitals: true, out: project.id },
      { name: "app", app: at("app-given"), out: project.id },
      { name: "app-capitals", app: at("app-capitals-given").toUpperCase(), out: project.id },
      { name: "app-none", app: null, out: project.id },
      { name: "other-project", app: at("other-given"), appOf: elsewhere.id, out: project.id },
      { name: "out-elsewhere", app: at("elsewhere-given"), out: elsewhere.id },
      { name: "in", app: at("in-given"), out: null },
    ] as const;
    for (const person of people) {
      const { id } = await signUp(person.name, at(person.name));
      if ("capitals" in person) await prisma.user.update({ where: { id }, data: { email: at(person.name).toUpperCase() } });
      if ("app" in person) await prisma.ssoIdentity.create({ data: { projectId: "appOf" in person ? person.appOf : project.id, externalId: person.name, userId: id, email: person.app } });
      if (person.out) await prisma.emailOptOut.create({ data: { projectId: person.out, userId: id } });
    }
    const emails = [...people.map((person) => at(person.name)), ...["app", "app-capitals", "other", "elsewhere", "in"].map((name) => at(`${name}-given`)), at("nobody")];
    await prisma.changelogSubscriber.createMany({ data: emails.map((email) => ({ projectId: project.id, email, confirmedAt: new Date() })) });

    const { subscribers } = await call(listChangelogSubscribers, team(), { q: tag, status: "opted_out", limit: 50, cursor: 0 });
    const left = await optedOutOf(prisma, project.id, emails);
    expect(subscribers.map((subscriber) => subscriber.email).sort()).toEqual([...left].sort());
    expect([...left].sort()).toEqual(["account", "account-capitals", "app", "app-given", "app-capitals", "app-capitals-given", "app-none", "other-project"].map(at).sort());
  });

  test("every address, users or not, newest first: where each stands, the user at it, found by search and by status", async () => {
    const tag = randomUUID();
    const at = (name: string) => `e2e-${tag}-${name}@example.com`;
    await call(addChangelogSubscribers, team(), { emails: [at("added")] });
    expect(await subscribe(at("pending"))).toEqual({ sentTo: at("pending") });
    const left = await confirmed(at("left"));
    expect((await unsubscribe(left)).status).toBe(303);
    const sam = await ssoUser(at("sam"));
    await call(addChangelogSubscribers, team(), { emails: [at("sam")] });
    await optOut(sam.id);
    await call(addChangelogSubscribers, team(), { emails: [at("removed")] });
    await call(removeChangelogSubscribers, team(), { emails: [at("removed")] });
    // Newest first: created a minute apart, in this order.
    for (const [i, name] of ["added", "pending", "left", "sam", "removed"].entries()) {
      await prisma.changelogSubscriber.update({ where: { projectId_email: { projectId: project.id, email: at(name) } }, data: { createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)) } });
    }
    const list = (input: { q?: string; status?: "subscribed" | "pending" | "unsubscribed" | "opted_out" | "removed"; limit?: number; cursor?: number }) =>
      call(listChangelogSubscribers, team(), { q: tag, limit: 50, cursor: 0, ...input });
    expect(await list({})).toEqual({
      subscribers: [
        { email: at("removed"), user: null, status: "removed", subscribedAt: null, createdAt: expect.any(String), removable: false },
        { email: at("sam"), user: sam.id, status: "opted_out", subscribedAt: expect.any(String), createdAt: expect.any(String), removable: true },
        { email: at("left"), user: null, status: "unsubscribed", subscribedAt: null, createdAt: expect.any(String), removable: false },
        { email: at("pending"), user: null, status: "pending", subscribedAt: null, createdAt: expect.any(String), removable: true },
        { email: at("added"), user: null, status: "subscribed", subscribedAt: expect.any(String), createdAt: expect.any(String), removable: true },
      ],
      nextCursor: null,
      total: 5,
    });
    expect((await list({ status: "subscribed" })).subscribers.map((s) => s.email)).toEqual([at("added")]);
    // All emails off, then asking on the portal: the link they're sent can be called off.
    const pat = await ssoUser(at("pat"));
    await optOut(pat.id);
    expect(await subscribe(at("pat"))).toEqual({ sentTo: at("pat") });
    expect((await list({ q: `${tag}-pat` })).subscribers).toEqual([expect.objectContaining({ status: "opted_out", subscribedAt: null, removable: true })]);
    await prisma.changelogSubscriber.delete({ where: { projectId_email: { projectId: project.id, email: at("pat") } } });
    // Their account's own address counts too, in any capitals.
    const ada = await signUp("Ada");
    await call(addChangelogSubscribers, team(), { emails: [ada.email] });
    await prisma.user.update({ where: { id: ada.id }, data: { email: ada.email.toUpperCase() } });
    await optOut(ada.id);
    expect((await list({ q: ada.email, status: "opted_out" })).subscribers.map((s) => s.email)).toEqual([ada.email.toLowerCase()]);
    // Unsubscribed, then asking again on the portal: waiting on their new link.
    expect(await subscribe(at("left"))).toEqual({ sentTo: at("left") });
    expect((await list({ q: `${tag}-left` })).subscribers).toEqual([expect.objectContaining({ status: "pending", removable: true })]);
    expect((await list({ q: `${tag}-PEND` })).subscribers.map((s) => s.email)).toEqual([at("pending")]);
    // "_" is a character, not a wildcard.
    expect((await list({ q: `${tag}_pend` })).total).toBe(0);
    const pages = [await list({ limit: 2 }), await list({ limit: 2, cursor: 4 }), await list({ limit: 2, cursor: 6 })];
    expect(pages.map((p) => [p.subscribers.length, p.nextCursor, p.total])).toEqual([
      [2, "2", 5],
      [1, null, 5],
      [0, null, 5],
    ]);
  });
});

test("subscribed on a German page: the confirmation email is German, its link opens the subscription page at /de, in German; the unsubscribe page reads in its address's language too", async () => {
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true, automatic: false } });
  const email = newAddress();
  const german = { "x-tuti-language": "de", "x-tuti-language-prefix": "/de" };
  request.headers = german;
  // Asked from the German page: its call says its language (PAGE_LANGUAGE_HEADER).
  expect(await subscribeToChangelog(project.slug, email, "de")).toEqual({ sentTo: email });
  const message = await mailbox.latestTo(email);
  expect(message.subject).toBe(`Updates von ${project.name} per E-Mail bestätigen`);
  expect(message.text).toContain(`Bestätige, um die Neuigkeiten zu bekommen, die ${project.name} an Abonnenten mailt`);
  const link = new URL(message.text.split(/\s+/).find((word) => word.includes("/changelog/subscription?"))!);
  expect(link.pathname).toBe("/de/changelog/subscription");
  // Its page, at that address.
  expect(await page({ confirm: link.searchParams.get("confirm")! })).toContain(`Updates von ${project.name} per E-Mail bekommen?`);
  // A broken link's page, and the project's unsubscribe page, in German at a German address; English at the default one.
  expect(await page({ token: "nope" })).toContain("Dieser Link funktioniert nicht");
  const ada = await signUp("Ada");
  const unsubscribePage = async () =>
    renderToStaticMarkup(
      await UnsubscribePage({
        params: params(),
        searchParams: Promise.resolve({ token: projectUnsubscribeToken(project.id, await prisma.user.findUniqueOrThrow({ where: { id: ada.id } })) }),
      } as PageProps<"/portal/[project]/unsubscribe">),
    );
  expect(await unsubscribePage()).toContain(`Keine E-Mails mehr von ${project.name}?`);
  request.headers = {};
  expect(await unsubscribePage()).toContain(`Stop emails from ${project.name}?`);
});

test("a subscription in a language taken offline since: its confirmation email and link fall back to the default language's", async () => {
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true, automatic: false } });
  const email = newAddress();
  // Asked from the German page: its call says its language (PAGE_LANGUAGE_HEADER).
  expect(await subscribeToChangelog(project.slug, email, "de")).toEqual({ sentTo: email });
  expect((await prisma.changelogSubscriber.findFirstOrThrow({ where: { projectId: project.id, email } })).language).toBe("de");
  await prisma.projectLanguage.updateMany({ where: { projectId: project.id, code: "de" }, data: { live: false } });
  // Asked again (not confirmed yet) on the default language's page would set it there; here the same German page sends again.
  // Its own address's links only (stored by the address's hash, as countEmailedLink keeps them), past the hourly limit.
  await prisma.signInLink.deleteMany({ where: { projectId: project.id, emailHash: hashSecret(email) } });
  expect(await subscribeToChangelog(project.slug, email, "de")).toEqual({ sentTo: email });
  const message = await mailbox.latestTo(email);
  expect(message.subject).toBe(`Confirm ${project.name}'s updates by email`);
  expect(new URL(message.text.split(/\s+/).find((word) => word.includes("/changelog/subscription?"))!).pathname).toBe("/changelog/subscription");
});
