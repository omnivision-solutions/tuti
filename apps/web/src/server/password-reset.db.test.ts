import { configFile } from "@tuti/testkit";
import { randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import ForgotPasswordPage from "@/app/app/(account-pages)/auth/forgot-password/page";
import ContinuePage from "@/app/app/(account-pages)/auth/continue/page";
import ResetPasswordPage from "@/app/app/(account-pages)/auth/reset-password/page";
import SignInPage from "@/app/app/(account-pages)/auth/sign-in/page";
import PortalSignInPage from "@/app/portal/[project]/(site)/sign-in/page";
import { AuthForm } from "@/components/auth-form";
import { ForgotPasswordForm, NewPasswordForm } from "@/components/password-reset-forms";
import { auth } from "@/server/auth/auth";
import {
  PASSWORD_RESET_MINUTES,
  SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR,
  SIGN_IN_LINKS_PER_CLIENT_PER_HOUR,
  SIGN_IN_LINKS_PER_PORTAL_PER_HOUR,
} from "@/lib/sign-in-link";
import { actAs, createProject, redirectTarget, signUp, type TestUser } from "@/test/helpers";
import { issueLicense } from "@/test/license";
import { mailbox } from "@/test/mailbox";
import { request } from "@/test/next-headers";

import { forgetCustomDomain } from "./custom-domains";
import { installationId } from "./license";
import { PAGE_LANGUAGE_HEADER } from "@/lib/language-addresses";
import { BASE_HEADER } from "@/lib/portal-base";
import { emailPasswordReset, setNewPassword } from "@/test/password-resets";
import { emailSignInLink } from "@/test/sign-in-links";
import { widgetStartConversation } from "@/test/widget-messages";

vi.mock("@tuti/shared/license-key", async () => (await import("@/test/license")).testLicenseKey);

const OLD_PASSWORD = "correct horse battery staple"; // what signUp() sets
const NEW_PASSWORD = "a brand new password";
const APP_HOST = "tuti.localhost:3100";
const FAILED = "/app/auth/forgot-password?link=failed";

let project: Awaited<ReturnType<typeof createProject>>;
let user: TestUser;

beforeEach(async () => {
  project = await createProject(await signUp("Owner"));
  user = await signUp("Ada");
  actAs(null);
  request.host = "";
  request.headers = {};
  delete process.env.TRUSTED_IP_HEADER;
  // The limits count every request in this file's database; each test starts with none.
  await prisma.signInLink.deleteMany();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const portalHost = (slug = project.slug) => `${slug}.localhost:3100`;
const newAddress = () => `e2e-${randomUUID()}@example.com`;
/** How many reset emails `email` got (sign-ups send a verification email too). */
const sentTo = (email: string, subjects = ["Reset your password"]) =>
  mailbox.emails.filter((e) => e.to.includes(email) && subjects.includes(e.subject)).length;

/** "Forgot your password?" for `email`, on `host`. */
function ask(email: string, host = APP_HOST, portal?: string) {
  request.host = host;
  const form = new FormData();
  form.set("email", email);
  if (portal) {
    form.set("portal", portal);
  }
  return emailPasswordReset(form);
}

/**
 * Where setting a new password went for a reset asked for `portal`: the app's sign-in, saying it's changed, on to that
 * portal's "Continue to" card for `account`. Never a portal's address (a team may run it): checks that, then opens the
 * card signed in as the account and gives where its button goes, and that it doesn't redirect anywhere by itself.
 */
async function backThroughCard(location: string, portal: string, account: TestUser, password: string) {
  expect(location).toMatch(/^\/app\/auth\/sign-in\?/);
  const signIn = new URL(location, `http://${APP_HOST}`);
  expect(signIn.searchParams.get("reset")).toBe("done");
  const next = new URL(signIn.searchParams.get("next")!, `http://${APP_HOST}`);
  expect([next.pathname, next.searchParams.get("portal")]).toEqual(["/app/auth/continue", portal]);
  // Signed in with the new password, on the app.
  const { headers } = await auth.api.signInEmail({ body: { email: account.email, password }, headers: new Headers({ host: APP_HOST }), returnHeaders: true });
  actAs({ ...account, cookie: headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
  request.host = APP_HOST;
  const card = await ContinuePage({ params: Promise.resolve({}), searchParams: Promise.resolve(Object.fromEntries(next.searchParams)) } as PageProps<"/app/auth/continue">).catch(
    (error: { digest?: string }) => ({ redirected: error.digest }),
  );
  expect(card).not.toHaveProperty("redirected");
  const links = elements(card).filter((element) => element.type === "a");
  actAs(null);
  return links.map((link) => link.props.href);
}

/** Every element in a rendered tree (server components' output: client components aren't rendered further). */
function elements(node: unknown): React.ReactElement<{ children?: unknown; href?: string }>[] {
  if (Array.isArray(node)) {
    return node.flatMap(elements);
  }
  if (!node || typeof node !== "object" || !("props" in node)) {
    return [];
  }
  const element = node as React.ReactElement<{ children?: unknown; href?: string }>;
  return [element, ...elements(element.props.children)];
}

/** The link in the latest reset email to `email`. */
async function linkTo(email: string, subject = "Reset your password") {
  const message = await mailbox.latestTo(email);
  expect(message.subject).toBe(subject);
  return new URL(message.text.split(/\s+/).find((word) => word.includes("/reset-password?"))!);
}

/**
 * Portals whose hosts their teams run: one on its own domain (help.….example.com, its host), one under a path of its
 * team's site (which forwards the path to the portal's Tuti host).
 */
async function teamRunPortals() {
  vi.stubEnv("TUTI_CONFIG", configFile({ customDomains: { target: "customers.example.net" } }));
  const onDomain = await createProject(await signUp("Domain owner"));
  const domain = `help.${randomUUID().slice(0, 8)}.example.com`;
  await prisma.customDomain.create({ data: { projectId: onDomain.id, hostname: domain, verificationToken: "t", verifiedAt: new Date() } });
  const onSite = await createProject(await signUp("Site owner"));
  await prisma.siteMount.create({
    data: { projectId: onSite.id, origin: "https://site.example", path: "/support", verificationToken: "t", verifiedAt: new Date() },
  });
  forgetCustomDomain("");
  return { onDomain, domainHost: `${domain}:3100`, onSite };
}

/** Opens `link` on the app's page: the account its form is for, or where it sent the browser instead. */
async function view(link: URL) {
  const searchParams = Promise.resolve(Object.fromEntries(link.searchParams));
  const page = ResetPasswordPage({ params: Promise.resolve({}), searchParams } as PageProps<"/app/auth/reset-password">);
  const rendered = await page.catch((error: unknown) => error);
  if ((rendered as { digest?: string }).digest?.startsWith("NEXT_REDIRECT;")) {
    return { location: await redirectTarget(Promise.reject(rendered)) };
  }
  // The form (a client component, so not rendered here) and what it's given.
  const form = rendered as React.ReactElement<React.ComponentProps<typeof NewPasswordForm>>;
  expect(form.type).toBe(NewPasswordForm);
  expect(form.props.token).toBe(link.searchParams.get("token"));
  return { email: form.props.email };
}

/** Sets `password` with `link`, on `host`: an error to show, or where it went. */
async function setPassword(link: URL, password = NEW_PASSWORD, { host = link.host, confirm = password } = {}) {
  request.host = host;
  const form = new FormData();
  form.set("token", link.searchParams.get("token") ?? "");
  form.set("password", password);
  form.set("confirm", confirm);
  return setNewPassword(form);
}

const signsInWith = (email: string, password: string) =>
  auth.api.signInEmail({ body: { email, password } }).then(
    () => true,
    () => false,
  );

test("an app user gets an email with a link to the app; it sets a new password once and goes to sign in", async () => {
  expect(await ask(user.email)).toEqual({ sentTo: user.email });
  const message = await mailbox.latestTo(user.email);
  expect(message.text).toContain("your account on Tuti");
  expect(message.text).toContain(`expires in ${PASSWORD_RESET_MINUTES} minutes`);
  const link = await linkTo(user.email);
  expect(link.origin + link.pathname).toBe(`http://${APP_HOST}/app/auth/reset-password`);

  // Opening it changes nothing (mail scanners open links too) and names the account.
  expect(await view(link)).toEqual({ email: user.email });
  expect(await view(link)).toEqual({ email: user.email });

  expect(await setPassword(link)).toEqual({ location: "/app/auth/sign-in?reset=done" });
  expect(await signsInWith(user.email, NEW_PASSWORD)).toBe(true);
  expect(await signsInWith(user.email, OLD_PASSWORD)).toBe(false);

  // Used once.
  expect(await view(link)).toEqual({ location: FAILED });
  expect(await setPassword(link, "yet another password")).toEqual({ location: FAILED });
  expect(await signsInWith(user.email, NEW_PASSWORD)).toBe(true);
});

test("asked on a portal, its own domain or its team's site: from the portal, a link to the app, then back to the portal", async () => {
  const { onDomain, domainHost, onSite } = await teamRunPortals();
  // In the portal's accent colour.
  await prisma.project.updateMany({ where: { id: { in: [project.id, onDomain.id, onSite.id] } }, data: { brandColor: "#7c3aed" } });
  for (const [host, portal, back] of [
    [portalHost(), project, `http://${portalHost()}/continue?redirect=%2F`],
    [domainHost, onDomain, `http://${domainHost}/continue?redirect=%2F`],
    // The site forwards the request to the portal's Tuti host.
    [portalHost(onSite.slug), onSite, "https://site.example/support/continue?redirect=%2F"],
  ] as const) {
    expect(await ask(user.email, host)).toEqual({ sentTo: user.email });
    expect((await mailbox.latestTo(user.email)).text).toContain(`your account on ${portal.name}`);
    expect((await mailbox.latestTo(user.email)).html).toContain("border-radius:9px;background-color:#7c3aed");
    const link = await linkTo(user.email);
    // Never the portal's address: its team may run it, and the password is the account's everywhere.
    expect(link.origin + link.pathname).toBe(`http://${APP_HOST}/app/auth/reset-password`);
    expect(await view(link)).toEqual({ email: user.email });
    // Signing in on the app, then the card with the portal's address and its button: never there by itself.
    const set = await setPassword(link, `${NEW_PASSWORD} ${host}`);
    expect(await backThroughCard((set as { location: string }).location, portal.slug, user, `${NEW_PASSWORD} ${host}`)).toEqual([back]);
  }
});

test("a link is used on the app only, wherever it was asked", async () => {
  const { domainHost, onSite } = await teamRunPortals();
  await ask(user.email, portalHost());
  const portalLink = await linkTo(user.email);
  await ask(user.email);
  const appLink = await linkTo(user.email);
  for (const host of [portalHost(), domainHost, portalHost(onSite.slug), "elsewhere.example"]) {
    for (const link of [portalLink, appLink]) {
      expect(await setPassword(link, NEW_PASSWORD, { host })).toEqual({ location: FAILED });
    }
  }
  expect(await signsInWith(user.email, OLD_PASSWORD)).toBe(true);

  expect(await view(portalLink)).toEqual({ email: user.email });
  expect(await setPassword(appLink)).toEqual({ location: "/app/auth/sign-in?reset=done" });
  expect(await signsInWith(user.email, NEW_PASSWORD)).toBe(true);
  // Dead now, wherever it was asked: the app's "Forgot your password?", never a portal's address.
  expect(await view(portalLink)).toEqual({ location: FAILED });
  expect(await view(appLink)).toEqual({ location: FAILED });

  // Made-up or missing tokens go the same way.
  expect(await view(new URL(`http://${APP_HOST}/app/auth/reset-password?token=nope`))).toEqual({ location: FAILED });
  expect(await view(new URL(`http://${APP_HOST}/app/auth/reset-password`))).toEqual({ location: FAILED });
  expect(await setPassword(new URL(`http://${APP_HOST}/app/auth/reset-password?token=nope`))).toEqual({ location: FAILED });
});

test("setting a new password uses up the account's other reset links too", async () => {
  await ask(user.email);
  const first = await linkTo(user.email);
  await ask(user.email, portalHost());
  const second = await linkTo(user.email);
  const someoneElse = await signUp("Bea");
  await ask(someoneElse.email);
  const theirs = await linkTo(someoneElse.email);

  expect((await setPassword(second)) as { location: string }).toMatchObject({ location: expect.stringMatching(/^\/app\/auth\/sign-in\?reset=done&next=%2Fapp%2Fauth%2Fcontinue/) });
  expect(await view(first)).toEqual({ location: FAILED });
  expect(await setPassword(first, "yet another password")).toEqual({ location: FAILED });
  expect(await signsInWith(user.email, NEW_PASSWORD)).toBe(true);
  // Other people's links aren't touched.
  expect(await view(theirs)).toEqual({ email: someoneElse.email });
});

test(`a link expires after ${PASSWORD_RESET_MINUTES} minutes`, async () => {
  await ask(user.email);
  const link = await linkTo(user.email);
  const verification = await prisma.verification.findFirstOrThrow({ where: { value: user.id } });
  expect(verification.expiresAt.getTime() - Date.now()).toBeGreaterThan((PASSWORD_RESET_MINUTES - 1) * 60_000);
  expect(verification.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(PASSWORD_RESET_MINUTES * 60_000);

  await prisma.verification.update({ where: { id: verification.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  expect(await view(link)).toEqual({ location: FAILED });
  expect(await setPassword(link)).toEqual({ location: FAILED });
  expect(await signsInWith(user.email, OLD_PASSWORD)).toBe(true);
});

test("an unknown address gets the same answer, and nothing is sent", async () => {
  const unknown = newAddress();
  expect(await ask(unknown)).toEqual({ sentTo: unknown });
  expect(await ask(user.email)).toEqual({ sentTo: user.email });
  expect(sentTo(unknown)).toBe(0);
  expect(sentTo(user.email)).toBe(1);
  expect(await prisma.user.count({ where: { email: unknown } })).toBe(0);
  // Unknown addresses count against the limits too, so being refused tells nothing either.
  for (let i = 1; i < SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR; i++) {
    await ask(unknown);
  }
  expect(await ask(unknown)).toEqual({ error: "We've sent a lot of emails to this address in the last hour. Try again later." });
});

test("setting it signs the account out everywhere, marks the email verified and sends a notice", async () => {
  // Signed in twice (say on the app and on a portal: each host gets its own session); the address isn't verified (as on a
  // server without email, where signing in doesn't need it).
  await signsInWith(user.email, OLD_PASSWORD);
  expect(await prisma.session.count({ where: { userId: user.id } })).toBe(2);
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: false } });

  await ask(user.email);
  expect(await setPassword(await linkTo(user.email))).toEqual({ location: "/app/auth/sign-in?reset=done" });
  expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
  expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ emailVerified: true });
  const notice = await mailbox.latestTo(user.email);
  expect(notice.subject).toBe("Your password was changed");
  expect(notice.text).toContain("you were signed out everywhere else");
});

test("the notice for a reset asked on a portal is the portal's: its name, and Powered by tuti only where the portal shows it", async () => {
  const changed = async () => {
    await ask(user.email, portalHost());
    await setPassword(await linkTo(user.email));
    const notice = await mailbox.latestTo(user.email);
    expect(notice.subject).toBe("Your password was changed");
    return notice;
  };
  const shown = await changed();
  expect(shown.html).toContain(`>${project.name}</p>`);
  expect(shown.html).not.toContain("email-tuti");
  expect(shown.text).toContain("Powered by");

  // Licensed, and hidden on the portal: hidden here too.
  const licenseKey = issueLicense({ installation: await installationId(), project: project.id });
  await prisma.project.update({ where: { id: project.id }, data: { licenseKey, poweredBy: false } });
  await prisma.signInLink.deleteMany();
  expect((await changed()).text).not.toContain("Powered by");
});

test("an address that complained about the portal's email gets the reset link it asks for, but no notice after", async () => {
  await prisma.emailBlock.create({ data: { projectId: project.id, email: user.email.toLowerCase(), reason: "COMPLAINT" } });
  await ask(user.email, portalHost());
  await setPassword(await linkTo(user.email));
  expect(mailbox.emails.filter((email) => email.to.includes(user.email)).map((email) => email.subject)).not.toContain("Your password was changed");
});

test("asked at a portal's language address, the reset and its notice are in that language; the app's stay English", async () => {
  // German, live (written by the team: nothing to translate).
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true, automatic: false } });
  // Asked from its German page: what the portal's tRPC client says there.
  request.headers = { [PAGE_LANGUAGE_HEADER]: "de" };
  await ask(user.email, portalHost());
  const link = await linkTo(user.email, "Passwort zurücksetzen");
  expect((await mailbox.latestTo(user.email)).text).toContain(`Jemand hat angefordert, das Passwort für dein Konto bei ${project.name} zurückzusetzen.`);
  // The new password is set on the app (English), and the notice follows the reset's language.
  request.headers = {};
  await setPassword(link);
  const notice = await mailbox.latestTo(user.email);
  expect(notice.subject).toBe("Dein Passwort wurde geändert");
  expect(notice.text).toContain("„Passwort vergessen?“");
  // Taken offline between asking and setting the password: the notice falls back to the portal's default.
  await prisma.signInLink.deleteMany();
  request.headers = { [PAGE_LANGUAGE_HEADER]: "de" };
  await ask(user.email, portalHost());
  const second = await linkTo(user.email, "Passwort zurücksetzen");
  request.headers = {};
  await prisma.projectLanguage.updateMany({ where: { projectId: project.id, code: "de" }, data: { live: false } });
  await setPassword(second, `${NEW_PASSWORD}-again`);
  expect((await mailbox.latestTo(user.email)).subject).toBe("Your password was changed");
  // Asked on the app: English.
  await prisma.signInLink.deleteMany();
  await ask(user.email);
  await linkTo(user.email);
});

test("on a portal whose default is German, a reset the request names no language for is German, as its notice; one asked on the app is English, as its notice", async () => {
  await prisma.project.update({ where: { id: project.id }, data: { language: "de" } });
  // Through the auth API (a sign-up with this address): no page language on the request.
  await ask(user.email, portalHost());
  await setPassword(await linkTo(user.email, "Passwort zurücksetzen"));
  expect((await mailbox.latestTo(user.email)).subject).toBe("Dein Passwort wurde geändert");
  // On the app, on the way back to the portal: English, the reset and its notice alike.
  await prisma.signInLink.deleteMany();
  await ask(user.email, APP_HOST, project.slug);
  await setPassword(await linkTo(user.email), `${NEW_PASSWORD}-again`);
  expect((await mailbox.latestTo(user.email)).subject).toBe("Your password was changed");
});

test("an account whose password was removed (opening a sign-in link before verifying) gets one back", async () => {
  await prisma.account.deleteMany({ where: { userId: user.id, providerId: "credential" } });
  expect(await signsInWith(user.email, OLD_PASSWORD)).toBe(false);
  await ask(user.email, portalHost());
  expect((await setPassword(await linkTo(user.email))) as { location: string }).toMatchObject({ location: expect.stringMatching(/^\/app\/auth\/sign-in\?reset=done&next=%2Fapp%2Fauth%2Fcontinue/) });
  expect(await signsInWith(user.email, NEW_PASSWORD)).toBe(true);
});

test("passwords that don't match or are too short are refused, and the link still works", async () => {
  await ask(user.email);
  const link = await linkTo(user.email);
  expect(await setPassword(link, NEW_PASSWORD, { confirm: "something else" })).toEqual({ error: "The passwords don't match." });
  expect(await setPassword(link, "short")).toEqual({ error: "Password too short" });
  // Past what the form takes (more than 1,024 characters): said in words, before anything's checked.
  expect(await setPassword(link, "x".repeat(1025))).toEqual({ error: "That password is too long." });
  expect(await setPassword(link)).toEqual({ location: "/app/auth/sign-in?reset=done" });
});

test("only hashes of the token and the address are stored, and the token is never logged", async () => {
  const output: string[] = [];
  const capture = (...args: unknown[]) => void output.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation(capture);
  }
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (capture(String(chunk)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (capture(String(chunk)), true));

  await ask(user.email);
  const link = await linkTo(user.email);
  const token = link.searchParams.get("token")!;
  const stored = JSON.stringify([await prisma.verification.findMany(), await prisma.signInLink.findMany()]);
  expect(stored).not.toContain(token);
  expect(await prisma.signInLink.count({ where: { emailHash: { contains: "@" } } })).toBe(0);
  await setPassword(link, "short");
  await setPassword(link);
  await setPassword(link);
  vi.restoreAllMocks();
  expect(output.join("\n")).not.toContain(token);
});

test("reset links and sign-in links share the hourly limit per address", async () => {
  for (let i = 0; i < SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR - 1; i++) {
    const form = new FormData();
    form.set("email", user.email);
    expect(await emailSignInLink(project.slug, "/", form)).toEqual({ sentTo: user.email });
  }
  expect(await ask(user.email, portalHost())).toEqual({ sentTo: user.email });
  const refused = { error: "We've sent a lot of emails to this address in the last hour. Try again later." };
  expect(await ask(user.email)).toEqual(refused);
  expect(await ask(user.email.toUpperCase(), portalHost())).toEqual(refused);
  expect(sentTo(user.email, ["Reset your password", `Sign in to ${project.name}`])).toBe(SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR);
});

test("the app host and each portal send a limited number an hour, quietly", async () => {
  await prisma.signInLink.createMany({
    data: Array.from({ length: SIGN_IN_LINKS_PER_PORTAL_PER_HOUR }, (_, i) => ({ projectId: null, emailHash: `h${i}` })),
  });
  expect(await ask(user.email)).toEqual({ sentTo: user.email });
  expect(sentTo(user.email)).toBe(0);
  // Portals have their own.
  expect(await ask(user.email, portalHost())).toEqual({ sentTo: user.email });
  expect(sentTo(user.email)).toBe(1);
});

test("at the site's limit, an address with an account and one without get the same answers", async () => {
  // One short of it: only resets that send count toward it, so a refusal mustn't tell which ones would have.
  await prisma.signInLink.createMany({
    data: Array.from({ length: SIGN_IN_LINKS_PER_PORTAL_PER_HOUR - 1 }, (_, i) => ({ projectId: null, emailHash: `h${i}` })),
  });
  const unknown = newAddress();
  const probe = newAddress();
  expect(await ask(unknown)).toEqual({ sentTo: unknown });
  expect(await ask(probe)).toEqual({ sentTo: probe });
  expect(await ask(user.email)).toEqual({ sentTo: user.email });
  expect(await ask(probe)).toEqual({ sentTo: probe });
  expect(sentTo(user.email)).toBe(1);
});

test("resets that send nothing (no account) don't use up the site's hourly limit", async () => {
  const unknown = newAddress();
  expect(await ask(unknown)).toEqual({ sentTo: unknown });
  // The hour's others: what that one left behind, for as many other addresses.
  const left = await prisma.signInLink.findFirstOrThrow({ orderBy: { createdAt: "desc" }, select: { projectId: true, clientHash: true, sent: true } });
  await prisma.signInLink.createMany({ data: Array.from({ length: SIGN_IN_LINKS_PER_PORTAL_PER_HOUR }, (_, i) => ({ ...left, emailHash: `h${i}` })) });
  expect(await ask(user.email)).toEqual({ sentTo: user.email });
  expect(sentTo(user.email)).toBe(1);
});

test("conversations started in another project's widget don't use up an address's resets and sign-in links", async () => {
  const other = await createProject(await signUp("Other owner"));
  await prisma.project.update({ where: { id: other.id }, data: { supportInbox: true } });
  for (let i = 0; i < SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR; i++) {
    expect(await widgetStartConversation(other.slug, {}, "Hello?", user.email)).toMatchObject({ number: i + 1 });
  }
  // Still limited there, per address.
  expect(await widgetStartConversation(other.slug, {}, "Hello?", user.email)).toEqual({
    error: "We've sent a lot of emails to this address in the last hour. Try again later.",
  });
  expect(await ask(user.email)).toEqual({ sentTo: user.email });
  const form = new FormData();
  form.set("email", user.email);
  expect(await emailSignInLink(project.slug, "/", form)).toEqual({ sentTo: user.email });
  expect(sentTo(user.email, ["Reset your password", `Sign in to ${project.name}`])).toBe(2);
});

test("a visitor gets a limited number an hour, quietly", async () => {
  process.env.TRUSTED_IP_HEADER = "cf-connecting-ip";
  request.headers = { "cf-connecting-ip": "203.0.113.7" };
  const users = await Promise.all(Array.from({ length: SIGN_IN_LINKS_PER_CLIENT_PER_HOUR + 2 }, () => signUp("Someone")));
  for (const [i, someone] of users.entries()) {
    expect(await ask(someone.email)).toEqual({ sentTo: someone.email });
    expect(sentTo(someone.email)).toBe(i < SIGN_IN_LINKS_PER_CLIENT_PER_HOUR ? 1 : 0);
  }
  // Someone else still gets theirs.
  request.headers = { "cf-connecting-ip": "198.51.100.20" };
  expect(await ask(user.email)).toEqual({ sentTo: user.email });
  expect(sentTo(user.email)).toBe(1);
});

test("bad input, unknown portals and other hosts send nothing", async () => {
  expect(await ask("not-an-email")).toEqual({ error: "Enter a valid email address" });
  expect(await ask(user.email, portalHost("no-such-project"))).toEqual({ error: "Password resets aren't available here." });
  expect(await ask(user.email, "elsewhere.example")).toEqual({ error: "Password resets aren't available here." });
  expect(await prisma.signInLink.count()).toBe(0);
  expect(sentTo(user.email)).toBe(0);
});

test("without email set up there are no password resets", async () => {
  const smtpHost = process.env.SMTP_HOST;
  delete process.env.SMTP_HOST;
  try {
    expect(await ask(user.email)).toEqual({ error: "Password resets aren't available here." });
    expect(await prisma.signInLink.count()).toBe(0);
    const page = ForgotPasswordPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) } as PageProps<"/app/auth/forgot-password">);
    expect(await page.catch((error: { digest?: string }) => error.digest)).toMatch(/^NEXT_HTTP_ERROR_FALLBACK;404/);
  } finally {
    process.env.SMTP_HOST = smtpHost;
  }
});

test("Better Auth's own reset endpoints aren't served (they'd skip the limits and the host check)", async () => {
  for (const host of [APP_HOST, portalHost()]) {
    for (const [path, body] of [
      ["request-password-reset", { email: user.email }],
      ["reset-password", { token: "x", newPassword: NEW_PASSWORD }],
    ] as const) {
      const response = await auth.handler(
        new Request(`http://${host}/api/auth/${path}`, {
          method: "POST",
          headers: { host, "content-type": "application/json", origin: `http://${host}` },
          body: JSON.stringify(body),
        }),
      );
      expect(response.status).toBe(404);
    }
  }
  expect(sentTo(user.email)).toBe(0);
});

test("signing in or up with a password is refused on every host but the app's, its own domain and its team's site included", async () => {
  const { domainHost, onSite } = await teamRunPortals();
  const post = (host: string, path: string, body: object, origin = `http://${host}`) =>
    auth.handler(
      new Request(`http://${host}/api/auth/${path}`, {
        method: "POST",
        headers: { host, origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const newcomer = newAddress();
  const sessions = await prisma.session.count({ where: { userId: user.id } });
  for (const [host, origin] of [
    [portalHost(), undefined],
    [domainHost, undefined],
    // Posted from the site's page, which forwards it to the portal's Tuti host.
    [portalHost(onSite.slug), "https://site.example"],
  ] as const) {
    expect((await post(host, "sign-in/email", { email: user.email, password: OLD_PASSWORD }, origin)).status).toBe(403);
    expect((await post(host, "sign-up/email", { email: newcomer, password: OLD_PASSWORD, name: "New" }, origin)).status).toBe(403);
  }
  expect(await prisma.session.count({ where: { userId: user.id } })).toBe(sessions);
  expect(await prisma.user.count({ where: { email: newcomer } })).toBe(0);

  expect((await post(APP_HOST, "sign-in/email", { email: user.email, password: OLD_PASSWORD })).status).toBe(200);
  expect((await post(APP_HOST, "sign-up/email", { email: newcomer, password: OLD_PASSWORD, name: "New" })).status).toBe(200);
});

test("a portal's sign-in page has no password form, without email set up too: its Tuti account link goes to the app", async () => {
  /** Every element in a rendered tree (server components' output: client components aren't rendered further). */
  const elements = (node: unknown): React.ReactElement<{ children?: unknown; href?: string }>[] => {
    if (Array.isArray(node)) {
      return node.flatMap(elements);
    }
    if (!node || typeof node !== "object" || !("props" in node)) {
      return [];
    }
    const element = node as React.ReactElement<{ children?: unknown; href?: string }>;
    return [element, ...elements(element.props.children)];
  };
  const render = async () =>
    elements(
      await PortalSignInPage({
        params: Promise.resolve({ project: project.slug }),
        searchParams: Promise.resolve({}),
      } as PageProps<"/portal/[project]/sign-in">),
    );

  request.host = portalHost();
  // With email: the emailed link's form, whose "Use a password instead" goes to the app.
  const form = (await render()).find((element) => element.type === AuthForm);
  expect(form?.props).toMatchObject({ mode: "sign-in", linkProject: project.slug });

  const smtpHost = process.env.SMTP_HOST;
  delete process.env.SMTP_HOST;
  try {
    const page = await render();
    expect(page.filter((element) => element.type === AuthForm)).toEqual([]);
    expect(page.filter((element) => element.type === "input")).toEqual([]);
    expect(page.some((element) => element.props.href === "/continue")).toBe(true);
  } finally {
    process.env.SMTP_HOST = smtpHost;
  }
});

test("the app host never sends anyone to a portal's address by itself: dead links, a crafted way back, after a reset", async () => {
  const { onSite } = await teamRunPortals();
  // A portal sign-in link's token (its sign_in_link row has the project) on the app's reset page: the app's failed page.
  const form = new FormData();
  form.set("email", user.email);
  request.host = portalHost(onSite.slug);
  expect(await emailSignInLink(onSite.slug, "/", form)).toEqual({ sentTo: user.email });
  const signInLink = new URL((await mailbox.latestTo(user.email)).text.split(/\s+/).find((word) => word.includes("/sign-in/link?"))!);
  const token = signInLink.searchParams.get("token")!;
  expect(await view(new URL(`http://${APP_HOST}/app/auth/reset-password?token=${token}`))).toEqual({ location: FAILED });
  expect(await setPassword(new URL(`http://${APP_HOST}/app/auth/reset-password?token=${token}`))).toEqual({ location: FAILED });

  // Anyone can send people to the app's sign-in "on the way back" to any portal: nothing on it leaves the app's host.
  actAs(null);
  request.host = APP_HOST;
  const page = await SignInPage({ params: Promise.resolve({}), searchParams: Promise.resolve({ next: `/app/auth/continue?portal=${onSite.slug}` }) } as PageProps<"/app/auth/sign-in">);
  const form2 = elements(page).find((element) => element.type === AuthForm) as React.ReactElement<React.ComponentProps<typeof AuthForm>>;
  const crafted = `/app/auth/continue?portal=${onSite.slug}`;
  expect(form2.props.forgotPasswordHref).toBe(`/app/auth/forgot-password?${new URLSearchParams({ portal: onSite.slug, next: crafted })}`);
  expect(JSON.stringify(page)).not.toContain("site.example");
  // There, "Back to sign in" keeps that way back: only a path on the app, never another site.
  const forgot = async (next: string) => {
    const rendered = await ForgotPasswordPage({ params: Promise.resolve({}), searchParams: Promise.resolve({ portal: onSite.slug, next }) } as PageProps<"/app/auth/forgot-password">);
    return (rendered as React.ReactElement<React.ComponentProps<typeof ForgotPasswordForm>>).props;
  };
  expect(await forgot(crafted)).toMatchObject({ portal: onSite.slug, next: crafted });
  expect((await forgot("https://site.example/support")).next).toBeUndefined();
  expect((await forgot("//site.example/support")).next).toBeUndefined();

  // Its "Forgot your password?" asks on the app, for that portal: from the portal, the link the app's, and after it the
  // app's sign-in, then the card with the portal's address to click on.
  expect(await ask(user.email, APP_HOST, onSite.slug)).toEqual({ sentTo: user.email });
  expect((await mailbox.latestTo(user.email)).text).toContain(`your account on ${onSite.name}`);
  const link = await linkTo(user.email);
  expect(link.origin).toBe(`http://${APP_HOST}`);
  const set = (await setPassword(link)) as { location: string };
  expect(set.location).not.toContain("site.example");
  expect(await backThroughCard(set.location, onSite.slug, user, NEW_PASSWORD)).toEqual(["https://site.example/support/continue?redirect=%2F"]);
  // A portal that doesn't exist is the app's own reset.
  expect(await ask(user.email, APP_HOST, "no-such-project")).toEqual({ sentTo: user.email });
  expect((await mailbox.latestTo(user.email)).text).toContain("your account on Tuti");
});

test("the way back to a portal is only a portal that exists, asked on the app: anything else is the app's, with the same answer", async () => {
  // On the app, an unknown or garbage way back: the same answer, the link is the app's, and after it the app's sign-in.
  for (const portal of ["no-such-portal", "../../evil", "https://evil.example/help", "x".repeat(500)]) {
    expect(await ask(user.email, APP_HOST, portal)).toEqual({ sentTo: user.email });
    expect(await setPassword(await linkTo(user.email))).toEqual({ location: "/app/auth/sign-in?reset=done" });
  }
  // On a portal's own host, that portal's, whatever the field names.
  const other = await createProject(await signUp("Other owner"));
  expect(await ask(user.email, portalHost(), other.slug)).toEqual({ sentTo: user.email });
  const { location } = (await setPassword(await linkTo(user.email))) as { location: string };
  expect(new URLSearchParams(new URL(location, `http://${APP_HOST}`).searchParams.get("next")!.split("?")[1]).get("portal")).toBe(project.slug);
});

test("asked on Tuti's own portal (under its path on the app's host), the reset is that portal's, as its sign-up's is", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: project.slug } }));
  // What the proxy says on the app's host under the portal's path.
  request.headers = { [BASE_HEADER]: `/${project.slug}` };
  expect(await ask(user.email, APP_HOST)).toEqual({ sentTo: user.email });
  request.headers = {};
  const { location } = (await setPassword(await linkTo(user.email))) as { location: string };
  // After it, the way back to that portal (its own address), as for any portal's.
  expect(new URLSearchParams(new URL(location, `http://${APP_HOST}`).searchParams.get("next")!.split("?")[1]).get("portal")).toBe(project.slug);
});

test("signing up on Tuti's own portal with an address that has an account: its owner gets that portal's reset", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: project.slug } }));
  // The app's host, under the portal's path: what the proxy forwards (BASE_HEADER), as the request Better Auth's hook reads.
  request.host = APP_HOST;
  request.headers = { [BASE_HEADER]: `/${project.slug}` };
  const signUp = await auth.handler(
    new Request(`http://${APP_HOST}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { host: APP_HOST, origin: `http://${APP_HOST}`, "content-type": "application/json", [BASE_HEADER]: `/${project.slug}` },
      body: JSON.stringify({ email: user.email, password: `${OLD_PASSWORD} again`, name: "Someone" }),
    }),
  );
  expect(signUp.status).toBe(200);
  request.headers = {};
  const { location } = (await setPassword(await linkTo(user.email))) as { location: string };
  // The portal's reset: after it, the way back to that portal.
  expect(new URLSearchParams(new URL(location, `http://${APP_HOST}`).searchParams.get("next")!.split("?")[1]).get("portal")).toBe(project.slug);
});
