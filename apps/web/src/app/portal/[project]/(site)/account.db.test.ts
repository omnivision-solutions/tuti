import { prisma } from "@tuti/db";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { appUrl } from "@/lib/hosts";
import { actAs, createProject, onPortal, onPortalHost, signUp } from "@/test/helpers";

import AccountPage from "./account/page";

// Links that come back to the page with its query, and the forms' router.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/account",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

/** The Account's email switches only for people the project's emails about posts may reach (whyNotEmailedAboutPosts); the rest are told why. */
test("the Account's email switches for people its emails about posts may reach; the team, another project's sign-on, a private portal's non-reader, an SSO user without an address and a blocked address are told why not", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const other = await createProject(owner);
  onPortalHost(project.slug);
  const account = async () =>
    renderToStaticMarkup(await AccountPage({ params: Promise.resolve({ project: project.slug }) } as never)).replace(/&#x27;/g, "'");
  // Not verified: signed in on the portal (onPortal), as signing in on the app needs a verified address.
  const person = async (name: string, verified: boolean) => {
    const user = await signUp(name, undefined, { verified });
    if (!verified) {
      await onPortal(user, project);
    }
    return user;
  };
  const switches = 'role="switch"';

  // A confirmed reader: switches, no reason, nothing to do.
  const reader = await person("Reader", true);
  actAs(reader);
  const confirmed = await account();
  expect(confirmed).toContain(switches);
  expect(confirmed).toContain("Posts I voted on or follow");
  expect(confirmed).not.toContain("about posts.");
  expect(confirmed).not.toContain("Confirm your email address");
  // Not confirmed yet (signed in only on a server that sends no email, server/session.ts): the switches (confirming is all
  // it takes), and above them what to do, with Resend email.
  const smtp = process.env.SMTP_HOST;
  const unproven = await person("Unconfirmed", false);
  actAs(unproven);
  const unconfirmed = await account();
  expect(unconfirmed).toContain(switches);
  expect(unconfirmed).not.toContain("about posts.");
  expect(unconfirmed).toMatch(/Confirm your email address to get these\.<\/p><button[^>]*>Resend email<\/button>/);
  expect(unconfirmed.indexOf("Confirm your email address to get these.")).toBeLessThan(unconfirmed.indexOf(switches));
  // Stopping the project's emails needs a proven address (the opt-out counts against it): off for them, on for a confirmed reader.
  const stop = /<input [^>]*id="email-unsubscribed"[^>]*>/;
  expect(unconfirmed.match(stop)![0]).toContain('disabled=""');
  expect(confirmed.match(stop)![0]).not.toContain('disabled=""');
  vi.stubEnv("SMTP_HOST", smtp);
  // With email set up (signed in without a password, server/session.ts), an address on the project's block list that
  // isn't proven theirs tells them nothing: their changelog switch stays, as for any address.
  await prisma.account.deleteMany({ where: { userId: unproven.id, providerId: "credential" } });
  const before = await account();
  expect(before).toContain('id="email-changelog"');
  await prisma.emailBlock.create({ data: { projectId: project.id, email: unproven.email.toLowerCase(), reason: "COMPLAINT" } });
  const unprovenBlocked = await account();
  expect(unprovenBlocked).toContain('id="email-changelog"');
  expect(unprovenBlocked).not.toContain("no longer emails");

  // The team: audienceReach never emails it about posts (the changelog, which it gets like anyone, keeps its switch).
  actAs(owner);
  const team = await account();
  expect(team).not.toContain('id="email-followedPosts"');
  expect(team).toContain('id="email-changelog"');
  expect(team).toContain(`${project.name} doesn't email its team about posts.`);

  // Signed in through another project's single sign-on: they can't post, vote or follow here (canActIn), so saving is refused too.
  const elsewhere = await person("Elsewhere", false);
  await prisma.ssoIdentity.create({ data: { projectId: other.id, externalId: "user-1", userId: elsewhere.id, email: "e2e-elsewhere@example.com" } });
  actAs(elsewhere);
  const outsider = await account();
  expect(outsider).not.toContain(switches);
  expect(outsider).toContain(`This account is signed in through another site's single sign-on, so ${project.name} doesn't email it about posts.`);
  expect(outsider).toMatch(/<a [^>]*href="[^"]*\/sign-in[^"]*"[^>]*>Sign in<\/a> to choose your emails here./);
  // Their name and their (empty) lists stay.
  expect(outsider).toContain("Your posts");
  // Their placeholder address isn't confirmed either, but there's nothing to confirm here.
  expect(outsider).not.toContain("Confirm your email address");

  // This project's sign-on gave no address: nothing to email.
  const noAddress = await person("No address", false);
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "user-2", userId: noAddress.id } });
  actAs(noAddress);
  const unaddressed = await account();
  expect(unaddressed).not.toContain(switches);
  expect(unaddressed).toContain(`${project.name}'s sign-in didn't give this account an email address, so it can't be emailed about posts.`);
  // Having turned these off, or unsubscribed, before the address went: still the reason, not switches.
  for (const choice of [
    () => prisma.emailPreference.create({ data: { projectId: project.id, userId: noAddress.id, followedPosts: false } }),
    () => prisma.emailOptOut.create({ data: { projectId: project.id, userId: noAddress.id } }),
  ]) {
    await choice();
    const chose = await account();
    expect(chose).not.toContain(switches);
    expect(chose).toContain(`${project.name}'s sign-in didn't give this account an email address, so it can't be emailed about posts.`);
  }

  // On the project's block list (it complained, or bounced for good): nothing is emailed there, the changelog included.
  const blocked = await person("Blocked", true);
  await prisma.emailBlock.create({ data: { projectId: project.id, email: blocked.email.toLowerCase(), reason: "COMPLAINT" } });
  actAs(blocked);
  const refused = await account();
  expect(refused).not.toContain(switches);
  expect(refused).toContain(`${project.name} no longer emails your address about posts or its changelog.`);
  // The team's changelog switch goes too, said under why it isn't emailed about posts.
  await prisma.emailBlock.create({ data: { projectId: project.id, email: owner.email.toLowerCase(), reason: "BOUNCE" } });
  actAs(owner);
  const blockedTeam = await account();
  expect(blockedTeam).not.toContain('id="email-changelog"');
  expect(blockedTeam).toContain(`${project.name} doesn't email its team about posts.</p><p>${project.name} no longer emails your address about posts or its changelog.`);

  // A private portal they can't read (the proxy keeps them off its pages; the page says so all the same).
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  actAs(reader);
  const shut = await account();
  expect(shut).not.toContain(switches);
  expect(shut).toContain(`${project.name}'s portal is private, and it doesn't email this account about posts.`);
});

test("the Account shows the name, changed in the Tuti account on the app; an account the project's sign-on made has no link there", async () => {
  const project = await createProject(await signUp("Owner"));
  onPortalHost(project.slug);
  const account = async () => renderToStaticMarkup(await AccountPage({ params: Promise.resolve({ project: project.slug }) } as never));
  const link = `<a href="${appUrl().origin}/app/account"`;

  actAs(await signUp("Ada Reader"));
  const own = await account();
  expect(own).toContain("Ada Reader");
  expect(own).toContain(`${link} class="self-start text-primary underline underline-offset-4">Change your name in your Tuti account</a>`);
  expect(own).not.toContain('id="account-name"');

  const sso = await signUp("Sam From The App");
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "ext-sam", userId: sso.id } });
  actAs(sso);
  const theirs = await account();
  expect(theirs).toContain("Sam From The App");
  expect(theirs).not.toContain(link);
});

test("the Account says who's signed in (the address the project's emails go to, never an SSO placeholder) and has Sign out", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const account = async () => renderToStaticMarkup(await AccountPage({ params: Promise.resolve({ project: project.slug }) } as never));
  const signOut = /<button[^>]*>(<svg.*?<\/svg>)?Sign out<\/button>/;

  const reader = await signUp("Reader");
  actAs(reader);
  const own = await account();
  expect(own).toContain(`Signed in as ${reader.email}`);
  expect(own).toMatch(signOut);

  // Through this project's single sign-on: the address it gave, not the account's placeholder.
  const sso = await signUp("Sso");
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "user-1", userId: sso.id, email: "e2e-sso-account@example.com" } });
  actAs(sso);
  expect(await account()).toContain("Signed in as e2e-sso-account@example.com");
  // One that gave none: no address to show, Sign out all the same.
  const none = await signUp("None");
  await prisma.ssoIdentity.create({ data: { projectId: project.id, externalId: "user-2", userId: none.id } });
  await prisma.user.update({ where: { id: none.id }, data: { email: "sso-x@users.tuti.invalid" } });
  actAs(none);
  const unaddressed = await account();
  expect(unaddressed).not.toContain("Signed in as");
  expect(unaddressed).toMatch(signOut);
});

test('"Email me nothing" greys the switches above it, off and disabled, their names still there', async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  onPortalHost(project.slug);
  const reader = await signUp("Reader");
  await prisma.user.update({ where: { id: reader.id }, data: { emailVerified: true } });
  await prisma.emailOptOut.create({ data: { projectId: project.id, userId: reader.id } });
  actAs(reader);
  const html = renderToStaticMarkup(await AccountPage({ params: Promise.resolve({ project: project.slug }) } as never));
  expect(html).toMatch(/<input [^>]*id="email-unsubscribed"[^>]*checked=""/);
  expect(html).toMatch(/<label for="email-unsubscribed" class="text-\[0.9375rem\] font-medium">Email me nothing from /);
  for (const setting of ["ownPosts", "followedPosts"]) {
    const input = html.match(new RegExp(`<input [^>]*id="email-${setting}"[^>]*>`))![0];
    expect(input).toContain('disabled=""');
    expect(input).not.toContain('checked=""');
    expect(html).toMatch(new RegExp(`<label for="email-${setting}" class="[^"]*text-muted-foreground[^"]*">`));
  }
});

test("with no posts or votes, Account offers the boards; a portal without boards has no link to them", async () => {
  const project = await createProject(await signUp("Owner"));
  onPortalHost(project.slug);
  const account = async () => renderToStaticMarkup(await AccountPage({ params: Promise.resolve({ project: project.slug }) } as never));
  actAs(await signUp("Reader"));
  expect((await account()).match(/>Browse ideas</g)).toHaveLength(2);
  // A changelog-only portal: /feedback would be a page not found.
  await prisma.board.deleteMany({ where: { projectId: project.id } });
  expect(await account()).not.toContain("Browse ideas");
});
