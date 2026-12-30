import { createHash, randomUUID } from "node:crypto";

import { prisma } from "@tuti/db";
import { renderToStaticMarkup } from "react-dom/server";
import { configFile } from "@tuti/testkit";
import { beforeEach, expect, test, vi } from "vitest";

import SignInLinkPage from "@/app/portal/[project]/(site)/sign-in/link/page";
import { auth } from "@/server/auth/auth";
import {
  BLOCKED_ADDRESS_LINKS_PER_DAY,
  SIGN_IN_LINK_MINUTES,
  SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR,
  SIGN_IN_LINKS_PER_CLIENT_PER_HOUR,
  SIGN_IN_LINKS_PER_PORTAL_PER_HOUR,
} from "@/lib/sign-in-link";
import { appUrl } from "@/lib/hosts";
import { PAGE_LANGUAGE_HEADER } from "@/lib/language-addresses";
import { BASE_HEADER } from "@/lib/portal-base";
import { actAs, createProject, redirectTarget, signUp, subscribeToChangelog } from "@/test/helpers";
import { mailbox } from "@/test/mailbox";
import { request } from "@/test/next-headers";
import { recordEmailEvent } from "@/server/email-events";

import { confirmSignInLink, emailSignInLink } from "@/test/sign-in-links";

let project: Awaited<ReturnType<typeof createProject>>;

beforeEach(async () => {
  project = await createProject(await signUp("Owner"));
  actAs(null);
  request.host = "";
  request.headers = {};
  delete process.env.TRUSTED_IP_HEADER;
});

/** Ask as a visitor from `ip`, given in Cloudflare's header (trusted when TRUSTED_IP_HEADER names it). */
function askFrom(ip: string, email = newAddress(), extraHeaders: Record<string, string> = {}) {
  request.headers = { "cf-connecting-ip": ip, ...extraHeaders };
  return ask(email);
}
const sentTo = (email: string) => mailbox.emails.filter((e) => e.to.includes(email)).length;

const newAddress = () => `e2e-${randomUUID()}@example.com`;
const portalHost = (slug = project.slug) => `${slug}.localhost:3100`;
const FAILED = "/sign-in?link=failed";

function ask(email: string, next = "/", slug = project.slug) {
  const form = new FormData();
  form.set("email", email);
  return emailSignInLink(slug, next, form);
}

/** The link in the latest sign-in email to `email`. */
async function linkTo(email: string, subject = `Sign in to ${project.name}`) {
  const message = await mailbox.latestTo(email);
  expect(message.subject).toBe(subject);
  return new URL(message.text.split(/\s+/).find((word) => word.includes("/sign-in/link?"))!);
}

/** Opens `link` on `host`: the confirm page's text, or where it sent the browser instead. */
async function view(link: URL, host = link.host) {
  const page = SignInLinkPage({
    params: Promise.resolve({ project: host.split(".")[0]! }),
    searchParams: Promise.resolve(Object.fromEntries(link.searchParams)),
  } as PageProps<"/portal/[project]/sign-in/link">);
  const rendered = await page.catch((error: unknown) => error);
  if ((rendered as { digest?: string }).digest?.startsWith("NEXT_REDIRECT;")) {
    return { location: await redirectTarget(Promise.reject(rendered)) };
  }
  const html = renderToStaticMarkup(rendered as React.ReactElement).replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
  return { text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() };
}

/** Clicks "Sign in" on the confirm page of `link`, on `host`: where it goes, and who it signed in. */
async function confirm(link: URL, host = link.host) {
  request.host = host;
  const form = new FormData();
  form.set("token", link.searchParams.get("token") ?? "");
  form.set("next", link.searchParams.get("next") ?? "/");
  const before = new Date(Date.now() - 1);
  const { location } = await confirmSignInLink(form);
  const session = await prisma.session.findFirst({ where: { createdAt: { gt: before } }, include: { user: true } });
  return { location, user: session?.user ?? null };
}

test("the email has a link to a page that asks to confirm, then signs a new address up, named after it", async () => {
  const email = newAddress();
  // In the portal's accent colour.
  await prisma.project.update({ where: { id: project.id }, data: { brandColor: "#7c3aed" } });
  expect(await ask(email)).toEqual({ sentTo: email });

  const message = await mailbox.latestTo(email);
  expect(message.html).toContain("border-radius:9px;background-color:#7c3aed");
  expect(message.text).toContain(project.name);
  expect(message.text).toContain(`expires in ${SIGN_IN_LINK_MINUTES} minutes`);
  expect(message.text).toContain("If you didn't ask for this, ignore it.");
  const link = await linkTo(email);
  expect(link.origin + link.pathname).toBe(`http://${portalHost()}/sign-in/link`);

  expect(await view(link)).toEqual({ text: `Sign in to ${project.name} as ${email} Sign in` });
  const { location, user } = await confirm(link);
  expect(location).toBe("/");
  expect(user).toMatchObject({ email, name: email.split("@")[0], emailVerified: true });
  // The session works on this portal only (server/auth/auth.ts).
  expect(await prisma.session.findFirst({ where: { userId: user!.id }, select: { boundTo: true } })).toEqual({ boundTo: project.id });

  // Used once: confirming again fails, and the page now sends them to ask for a new one.
  expect(await confirm(link)).toEqual({ location: FAILED, user: null });
  expect(await view(link)).toEqual({ location: FAILED });
});

test("asked at a language's address, the email is in that language and its link opens at that address (/de/sign-in/link), so its page is too", async () => {
  const email = newAddress();
  // German live, and asked from its page: what the portal's tRPC client says there.
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true, automatic: false } });
  request.headers = { [PAGE_LANGUAGE_HEADER]: "de" };
  expect(await ask(email)).toEqual({ sentTo: email });
  const link = await linkTo(email, `Bei ${project.name} anmelden`);
  expect((await mailbox.latestTo(email)).text).toContain(`Hier ist dein Link, um dich bei ${project.name} anzumelden.`);
  expect(link.origin + link.pathname).toBe(`http://${portalHost()}/de/sign-in/link`);
  // Confirmed there (the page at /de): a new account takes German for its emails.
  const { user } = await confirm(link);
  expect((await prisma.user.findUniqueOrThrow({ where: { id: user!.id } })).language).toBe("de");
});

test("asked at the portal's own address, the email is in the portal's default language", async () => {
  const email = newAddress();
  // A portal in German, asked at /sign-in (no language's address: the page says none).
  await prisma.project.update({ where: { id: project.id }, data: { language: "de" } });
  expect(await ask(email)).toEqual({ sentTo: email });
  const link = await linkTo(email, `Bei ${project.name} anmelden`);
  expect(link.origin + link.pathname).toBe(`http://${portalHost()}/sign-in/link`);
});

test("signing in with a link at a language's address keeps the language an account chose", async () => {
  const email = newAddress();
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true, automatic: false } });
  request.headers = { [PAGE_LANGUAGE_HEADER]: "de" };
  await ask(email);
  const { user } = await confirm(await linkTo(email, `Bei ${project.name} anmelden`));
  await prisma.user.update({ where: { id: user!.id }, data: { language: "fr" } });
  await ask(email);
  await confirm(await linkTo(email, `Bei ${project.name} anmelden`));
  expect((await prisma.user.findUniqueOrThrow({ where: { id: user!.id } })).language).toBe("fr");
});

test("signing in with a link at a language's address leaves the language of an account whose address only looks alike to SQL's LIKE (\"_\")", async () => {
  const id = randomUUID();
  const [lookalike, email] = [await signUp("Lookalike", `e2e-axb-${id}@example.com`), `e2e-a_b-${id}@example.com`];
  await prisma.projectLanguage.create({ data: { projectId: project.id, code: "de", live: true, automatic: false } });
  request.headers = { [PAGE_LANGUAGE_HEADER]: "de" };
  await ask(email);
  const { user } = await confirm(await linkTo(email, `Bei ${project.name} anmelden`));
  const languageOf = async (userId: string) => (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).language;
  expect([await languageOf(user!.id), await languageOf(lookalike.id)]).toEqual(["de", null]);
});

test("from a portal's sign-up, a new account gets the name typed, trimmed; an existing account keeps its own", async () => {
  const askNamed = (email: string, name: string) => {
    const form = new FormData();
    form.set("email", email);
    form.set("name", name);
    return emailSignInLink(project.slug, "/", form);
  };
  const email = newAddress();
  expect(await askNamed(email, "  Ada Lovelace ")).toEqual({ sentTo: email });
  expect((await confirm(await linkTo(email))).user).toMatchObject({ email, name: "Ada Lovelace" });

  const existing = await signUp("Grace");
  expect(await askNamed(existing.email, "Someone else")).toEqual({ sentTo: existing.email });
  expect((await confirm(await linkTo(existing.email))).user).toMatchObject({ id: existing.id, name: "Grace" });

  // A blank or overlong name sends nothing.
  const other = newAddress();
  expect(await askNamed(other, "   ")).toEqual({ error: "Enter your name" });
  expect(await askNamed(other, "x".repeat(101))).toEqual({ error: "Keep your name under 100 characters" });
  expect(sentTo(other)).toBe(0);
});

test("someone who signed up with the address first loses their password and sessions once its owner signs in with a link", async () => {
  // Signed up with someone else's address and a password, never verified: the owner never opened that email.
  const squatter = await signUp("Squatter", newAddress(), { verified: false });
  const password = "correct horse battery staple";
  const before = await prisma.session.findMany({ where: { userId: squatter.id }, select: { id: true } });
  expect(before).toHaveLength(1);

  // The address's owner signs in to a portal with an emailed link: the account is theirs now, verified.
  await ask(squatter.email);
  const { user } = await confirm(await linkTo(squatter.email));
  expect(user).toMatchObject({ id: squatter.id, emailVerified: true });

  // The password and session from before are gone, only the link's session is left (Better Auth's magic link drops
  // every account and session the address hadn't proven).
  expect(await prisma.account.count({ where: { userId: squatter.id } })).toBe(0);
  const after = await prisma.session.findMany({ where: { userId: squatter.id }, select: { id: true } });
  expect(after).toHaveLength(1);
  expect(after[0]!.id).not.toBe(before[0]!.id);
  await expect(
    auth.api.signInEmail({ body: { email: squatter.email, password }, headers: new Headers({ host: new URL(process.env.APP_URL!).host }) }),
  ).rejects.toMatchObject({ body: { code: "INVALID_EMAIL_OR_PASSWORD" } });
});

test("opening the link uses nothing up (mail scanners open links too); only confirming does", async () => {
  const email = newAddress();
  await ask(email);
  const link = await linkTo(email);
  await view(link);
  await view(link);
  expect(await prisma.user.count({ where: { email } })).toBe(0);
  expect(await prisma.session.count({ where: { user: { email } } })).toBe(0);
  expect((await confirm(link)).user).toMatchObject({ email });
});

test("an existing account gets the same answer and email; the page names that address and signs in that account", async () => {
  const existing = await signUp("Ada");
  const unknown = newAddress();
  const [forExisting, forUnknown] = [await ask(existing.email), await ask(unknown)];
  expect(forExisting).toEqual({ sentTo: existing.email });
  expect(forUnknown).toEqual({ sentTo: unknown });
  const [a, b] = [await mailbox.latestTo(existing.email), await mailbox.latestTo(unknown)];
  expect(a.subject).toBe(b.subject);
  expect(a.text.replace(/token=\S+/, "")).toBe(b.text.replace(/token=\S+/, ""));

  // The address comes from the stored link, whatever the URL says.
  const link = await linkTo(existing.email);
  link.searchParams.set("email", unknown);
  expect(await view(link)).toEqual({ text: `Sign in to ${project.name} as ${existing.email} Sign in` });
  expect((await confirm(link)).user).toMatchObject({ id: existing.id, name: "Ada" });
});

test(`a link expires after ${SIGN_IN_LINK_MINUTES} minutes`, async () => {
  const email = newAddress();
  await ask(email);
  const link = await linkTo(email);
  const verification = await prisma.verification.findFirstOrThrow({
    where: { identifier: { startsWith: "magic-link:" } },
    orderBy: { createdAt: "desc" },
  });
  expect(verification.expiresAt.getTime() - Date.now()).toBeGreaterThan((SIGN_IN_LINK_MINUTES - 1) * 60_000);
  expect(verification.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(SIGN_IN_LINK_MINUTES * 60_000);

  await prisma.verification.update({ where: { id: verification.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  expect(await view(link)).toEqual({ location: FAILED });
  expect(await confirm(link)).toEqual({ location: FAILED, user: null });
  expect(await prisma.user.count({ where: { email } })).toBe(0);
});

test("a link only works on the portal that sent it", async () => {
  const email = newAddress();
  await ask(email);
  const link = await linkTo(email);
  const other = await createProject(await signUp("Other owner"));

  expect(await view(link, portalHost(other.slug))).toEqual({ location: FAILED });
  expect(await confirm(link, portalHost(other.slug))).toEqual({ location: FAILED, user: null });
  // Nor on the app host, where there's no portal.
  expect(await confirm(link, "tuti.localhost:3100")).toEqual({ location: FAILED, user: null });
  // A made-up or missing token goes the same way.
  expect(await view(new URL(`http://${portalHost()}/sign-in/link?token=nope`))).toEqual({ location: FAILED });
  expect(await view(new URL(`http://${portalHost()}/sign-in/link`))).toEqual({ location: FAILED });
  expect(await confirm(new URL(`http://${portalHost()}/sign-in/link?token=nope`))).toEqual({ location: FAILED, user: null });
  // Still good where it belongs.
  expect((await confirm(link)).user).toMatchObject({ email });
});

test("it goes back to the page they came from, on this portal only", async () => {
  const email = newAddress();
  await ask(email, "/feedback/feature-requests?title=Dark+mode");
  const link = await linkTo(email);
  expect(link.searchParams.get("next")).toBe("/feedback/feature-requests?title=Dark+mode");
  expect((await confirm(link)).location).toBe("/feedback/feature-requests?title=Dark+mode");
  // A dead link keeps it too, for the new link they ask for.
  expect(await view(link)).toEqual({ location: `${FAILED}&next=%2Ffeedback%2Ffeature-requests%3Ftitle%3DDark%2Bmode` });

  for (const next of ["//evil.example/", "https://evil.example/", "/\t/evil.example"]) {
    const address = newAddress();
    await ask(address, next);
    const asked = await linkTo(address);
    expect(asked.searchParams.has("next")).toBe(false);
    // Nor when someone edits the link.
    const edited = new URL(asked);
    edited.searchParams.set("next", next);
    expect(await view(edited)).toMatchObject({ text: expect.stringContaining(address) });
    expect(await confirm(edited)).toMatchObject({ location: "/", user: { email: address } });
  }
});

test("only hashes of the token and the address are stored", async () => {
  const email = newAddress();
  await ask(email);
  const token = (await linkTo(email)).searchParams.get("token")!;
  const stored = JSON.stringify([await prisma.verification.findMany(), await prisma.signInLink.findMany()]);
  expect(stored).not.toContain(token);
  expect(await prisma.signInLink.count({ where: { emailHash: { contains: "@" } } })).toBe(0);
});

test("an address gets a limited number of links an hour, on any portal", async () => {
  const email = newAddress();
  for (let i = 0; i < SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR; i++) {
    expect(await ask(email)).toEqual({ sentTo: email });
  }
  const refused = { error: "We've sent a lot of emails to this address in the last hour. Try again later." };
  expect(await ask(email)).toEqual(refused);
  // The same on another portal, and in another case.
  const other = await createProject(await signUp("Other owner"));
  expect(await ask(email, "/", other.slug)).toEqual(refused);
  expect(await ask(email.toUpperCase())).toEqual(refused);
  expect(mailbox.emails.filter((e) => e.to.includes(email))).toHaveLength(SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR);

  // Older requests don't count.
  await prisma.signInLink.updateMany({ data: { createdAt: new Date(Date.now() - 61 * 60 * 1000) } });
  expect(await ask(email)).toEqual({ sentTo: email });
});

test("a portal sends a limited number of links an hour, quietly", async () => {
  await prisma.signInLink.createMany({
    data: Array.from({ length: SIGN_IN_LINKS_PER_PORTAL_PER_HOUR }, (_, i) => ({ projectId: project.id, emailHash: `h${i}` })),
  });
  const email = newAddress();
  expect(await ask(email)).toEqual({ sentTo: email });
  expect(mailbox.emails.filter((e) => e.to.includes(email))).toEqual([]);
});

test("a visitor gets a limited number of links an hour, quietly, before they can use up the portal's", async () => {
  process.env.TRUSTED_IP_HEADER = "cf-connecting-ip";
  // The portal has just enough room left for one visitor's limit and one more link.
  await prisma.signInLink.createMany({
    data: Array.from({ length: SIGN_IN_LINKS_PER_PORTAL_PER_HOUR - SIGN_IN_LINKS_PER_CLIENT_PER_HOUR - 1 }, (_, i) => ({
      projectId: project.id,
      emailHash: `h${i}`,
    })),
  });
  for (let i = 0; i < SIGN_IN_LINKS_PER_CLIENT_PER_HOUR; i++) {
    const email = newAddress();
    expect(await askFrom("203.0.113.7", email)).toEqual({ sentTo: email });
    expect(sentTo(email)).toBe(1);
  }
  // Over it: the same answer, but nothing is sent or counted against the portal.
  for (let i = 0; i < 5; i++) {
    const email = newAddress();
    expect(await askFrom("203.0.113.7", email)).toEqual({ sentTo: email });
    expect(sentTo(email)).toBe(0);
  }
  // Other visitors still get theirs.
  const email = newAddress();
  expect(await askFrom("198.51.100.20", email)).toEqual({ sentTo: email });
  expect(sentTo(email)).toBe(1);
});

test("an IPv6 visitor is their whole /64: rotating addresses in it doesn't get more links", async () => {
  process.env.TRUSTED_IP_HEADER = "cf-connecting-ip";
  for (let i = 0; i < SIGN_IN_LINKS_PER_CLIENT_PER_HOUR; i++) {
    const email = newAddress();
    await askFrom(`2001:db8:0:42::${(i + 1).toString(16)}`, email);
    expect(sentTo(email)).toBe(1);
  }
  const rotated = newAddress();
  await askFrom("2001:0DB8:0:42:dead:beef:0:1", rotated);
  expect(sentTo(rotated)).toBe(0);
  // The next /64 is someone else.
  const neighbour = newAddress();
  await askFrom("2001:db8:0:43::1", neighbour);
  expect(sentTo(neighbour)).toBe(1);
  // A value that isn't an IP address gets no per-visitor limit (rather than one shared key).
  for (let i = 0; i <= SIGN_IN_LINKS_PER_CLIENT_PER_HOUR; i++) {
    const email = newAddress();
    await askFrom("unknown", email);
    expect(sentTo(email)).toBe(1);
  }
});

test("visitors are told apart only by the trusted header, and only a keyed hash of their address is stored", async () => {
  // Not configured: headers anyone can send are ignored, so there's no per-visitor limit.
  for (let i = 0; i <= SIGN_IN_LINKS_PER_CLIENT_PER_HOUR; i++) {
    const email = newAddress();
    expect(await askFrom("203.0.113.7", email, { "x-forwarded-for": "203.0.113.7" })).toEqual({ sentTo: email });
    expect(sentTo(email)).toBe(1);
  }
  expect(await prisma.signInLink.count({ where: { projectId: project.id, clientHash: { not: null } } })).toBe(0);

  // Configured: a made-up X-Forwarded-For doesn't make a new visitor.
  process.env.TRUSTED_IP_HEADER = "cf-connecting-ip";
  for (let i = 0; i < SIGN_IN_LINKS_PER_CLIENT_PER_HOUR; i++) {
    await askFrom("192.0.2.55", newAddress(), { "x-forwarded-for": `10.0.0.${i}` });
  }
  const email = newAddress();
  await askFrom("192.0.2.55", email, { "x-forwarded-for": "10.0.0.99" });
  expect(sentTo(email)).toBe(0);

  const rows = await prisma.signInLink.findMany({ where: { projectId: project.id, clientHash: { not: null } } });
  expect(rows).toHaveLength(SIGN_IN_LINKS_PER_CLIENT_PER_HOUR);
  expect(new Set(rows.map((row) => row.clientHash)).size).toBe(1);
  expect(rows[0]!.clientHash).toMatch(/^[0-9a-f]{64}$/);
  // Keyed: not a plain hash anyone could match against a list of addresses.
  expect(rows[0]!.clientHash).not.toBe(createHash("sha256").update("192.0.2.55").digest("hex"));
  expect(JSON.stringify(await prisma.signInLink.findMany())).not.toContain("192.0.2.55");
});

/** The project's email to `to` drew a complaint, or bounced for good, as its provider's events say. */
const blockedBy = (to: string, type: "complained" | "bounced") =>
  recordEmailEvent({ id: randomUUID(), type, permanent: type === "bounced", messageIds: [], sentAt: new Date(), projectId: project.id, reply: false, recipients: [to], diagnostic: null });

test("an address that complained still gets a few links a day, however many people ask for it, and a visitor a few to such addresses", async () => {
  process.env.TRUSTED_IP_HEADER = "cf-connecting-ip";
  const email = newAddress();
  await blockedBy(email, "complained");
  // Someone else keeps asking for it, from a new visitor each time: the same answer, but only a few are sent.
  for (let i = 0; i < SIGN_IN_LINKS_PER_ADDRESS_PER_HOUR; i++) {
    expect(await askFrom(`198.51.100.${i + 1}`, email)).toEqual({ sentTo: email });
  }
  expect(sentTo(email)).toBe(BLOCKED_ADDRESS_LINKS_PER_DAY);
  // Past the hour's limit, the answer any address gets: it doesn't tell that this one is blocked.
  expect(await askFrom("198.51.100.40", email)).toEqual({ error: "We've sent a lot of emails to this address in the last hour. Try again later." });
  // A day's, not an hour's: a blocked address's links are kept a day, anyone else's an hour.
  const other = newAddress();
  await askFrom("198.51.100.60", other);
  await prisma.signInLink.updateMany({ data: { createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } });
  expect(await askFrom("198.51.100.50", email)).toEqual({ sentTo: email });
  expect(sentTo(email)).toBe(BLOCKED_ADDRESS_LINKS_PER_DAY);
  expect(await prisma.signInLink.count({ where: { blocked: false } })).toBe(0);

  // A visitor's own links don't use up what they may ask for addresses that complained (an office behind one IP), but
  // a day's few of those do: then another such address gets none from them, though theirs still go.
  const visitor = "203.0.113.9";
  for (let i = 0; i < BLOCKED_ADDRESS_LINKS_PER_DAY; i++) {
    await askFrom(visitor);
  }
  const complained = Array.from({ length: BLOCKED_ADDRESS_LINKS_PER_DAY + 1 }, () => newAddress());
  for (const address of complained) {
    await blockedBy(address, "complained");
    expect(await askFrom(visitor, address)).toEqual({ sentTo: address });
  }
  expect(complained.map(sentTo)).toEqual([...Array<number>(BLOCKED_ADDRESS_LINKS_PER_DAY).fill(1), 0]);
  const fresh = newAddress();
  expect(await askFrom(visitor, fresh)).toEqual({ sentTo: fresh });
  expect(sentTo(fresh)).toBe(1);
});

test("an address that complained and then bounced for good gets no link, the same answer; on another portal it does", async () => {
  const email = newAddress();
  await blockedBy(email, "complained");
  expect(await ask(email)).toEqual({ sentTo: email });
  expect(sentTo(email)).toBe(1);
  await blockedBy(email, "bounced");
  // A complaint after it doesn't turn it back.
  await blockedBy(email, "complained");
  expect(await ask(email)).toEqual({ sentTo: email });
  expect(sentTo(email)).toBe(1);
  const other = await createProject(await signUp("Other owner"));
  expect(await ask(email, "/", other.slug)).toEqual({ sentTo: email });
  expect(sentTo(email)).toBe(2);
});

test("an address that complained, subscribing to the changelog, gets the usual answer and no confirm link: its few links a day stay for signing in", async () => {
  const email = newAddress();
  await blockedBy(email, "complained");
  expect(await subscribeToChangelog(project.slug, email)).toEqual({ sentTo: email });
  expect(sentTo(email)).toBe(0);
  expect(await ask(email)).toEqual({ sentTo: email });
  expect(sentTo(email)).toBe(1);
});

test("bad input and unknown portals send nothing", async () => {
  const email = newAddress();
  const before = await prisma.signInLink.count();
  expect(await ask("not-an-email")).toEqual({ error: "Enter a valid email address" });
  expect(await ask(email, "/", "no-such-project")).toEqual({ error: "Project not found." });
  expect(await prisma.signInLink.count()).toBe(before);
  expect(sentTo(email)).toBe(0);
});

test("without email set up there are no sign-in links", async () => {
  const smtpHost = process.env.SMTP_HOST;
  delete process.env.SMTP_HOST;
  try {
    const email = newAddress();
    expect(await ask(email)).toEqual({ error: "Sign-in links aren't available here." });
    expect(await prisma.signInLink.count({ where: { projectId: project.id } })).toBe(0);
  } finally {
    process.env.SMTP_HOST = smtpHost;
  }
});

test("Better Auth's own magic-link endpoints aren't served (they'd skip the limits and the portal check)", async () => {
  const host = portalHost();
  const post = await auth.handler(
    new Request(`http://${host}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { host, "content-type": "application/json", origin: `http://${host}` },
      body: JSON.stringify({ email: newAddress() }),
    }),
  );
  expect(post.status).toBe(404);
  const verify = await auth.handler(new Request(`http://${host}/api/auth/magic-link/verify?token=x`, { headers: { host } }));
  expect(verify.status).toBe(404);
});

test("Tuti's own portal, under its path on the app's host: its links are sent and used there", async () => {
  vi.stubEnv("TUTI_CONFIG", configFile({ ownPortal: { project: project.slug } }));
  const email = newAddress();
  // What the proxy says on the app's host under the portal's path.
  request.host = appUrl().host;
  request.headers = { [BASE_HEADER]: `/${project.slug}` };
  expect(await ask(email)).toEqual({ sentTo: email });
  const { location, user } = await confirm(await linkTo(email), appUrl().host);
  expect([location, user?.email]).toEqual(["/", email]);
});
