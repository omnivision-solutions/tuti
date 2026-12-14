import { prisma } from "@tuti/db";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { actAs, createProject, onPortal, signUp } from "@/test/helpers";

import BoardPage from "./feedback/[board]/page";

// Links that come back to the page with its query, and the idea box's router.
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/",
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

// Get updates is a popover, its content not in the page until it opens: here it's in place, between two markers.
vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  PopoverTrigger: () => null,
  PopoverContent: ({ children }: { children: ReactNode }) => createElement("div", null, createElement("i", { "data-get-updates": "" }), children, createElement("i", { "data-get-updates-end": "" })),
}));

/** Get updates' popover in the board's page as HTML (the first of its two copies: in the header's row, and under the list for phones; not the phones' search). */
const popoverHtml = (html: string) => {
  const start = html.indexOf('id="get-updates"');
  return html.slice(start, html.indexOf("data-get-updates-end", start));
};

/** A board's Get updates says only what holds for the reader: what the shipped email does for them (audienceReach), or how to vote. */
test("a board's Get updates: the email promised only to whom it reaches, confirm when that's missing, unsubscribed said, sign in for who can't vote", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const other = await createProject(owner);
  // Get updates as HTML, then with its tags taken out.
  const getUpdatesHtml = async () => {
    const html = renderToStaticMarkup(
      await BoardPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests" }), searchParams: Promise.resolve({}) } as never),
    );
    return popoverHtml(html);
  };
  const getUpdates = async () => (await getUpdatesHtml()).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  const accountLink = /<a [^>]*href="[^"]*\/account"[^>]*>You&#x27;ve unsubscribed from these emails.<\/a>/;
  // Not verified: signed in on the portal (onPortal), as signing in on the app needs a verified address.
  const person = async (name: string, verified: boolean) => {
    const user = await signUp(name, undefined, { verified });
    if (!verified) {
      await onPortal(user, project);
    }
    return user;
  };
  const promise = "Vote for an idea to get an email as it moves forward and when it ships.";

  actAs(null);
  expect(await getUpdates()).toContain("Vote for an idea to hear as it moves forward and when it ships.");

  const confirmed = await person("Confirmed", true);
  actAs(confirmed);
  expect(await getUpdates()).toContain(promise);

  const unconfirmed = await person("Unconfirmed", false);
  actAs(unconfirmed);
  const asking = await getUpdates();
  expect(asking).toContain("Confirm your email to hear as ideas you vote on move forward and when they ship.");
  expect(asking).toContain("Resend email");
  expect(asking).not.toContain(promise);

  // Unsubscribed from the project's emails: said, not promised (nor asked to confirm).
  await prisma.emailOptOut.create({ data: { projectId: project.id, userId: confirmed.id } });
  actAs(confirmed);
  const unsubscribed = await getUpdates();
  expect(unsubscribed).toContain("You've unsubscribed from these emails.");
  expect(unsubscribed).not.toContain(promise);
  expect(unsubscribed).not.toContain("Resend email");
  // It opens their Account, where the emails turn back on.
  expect(await getUpdatesHtml()).toMatch(accountLink);

  // Emails about ideas they vote on turned off in their Account: said the same way, never promised.
  await prisma.emailOptOut.deleteMany({ where: { userId: confirmed.id } });
  await prisma.emailPreference.create({ data: { projectId: project.id, userId: confirmed.id, followedPosts: false } });
  const turnedOff = await getUpdates();
  expect(turnedOff).toContain("You've unsubscribed from these emails.");
  expect(turnedOff).not.toContain(promise);
  expect(await getUpdatesHtml()).toMatch(accountLink);
  // Only their own ideas' emails off: ideas they vote on still email them.
  await prisma.emailPreference.update({ where: { userId_projectId: { userId: confirmed.id, projectId: project.id } }, data: { ownPosts: false, followedPosts: true } });
  expect(await getUpdates()).toContain(promise);

  // Signed in through another project's single sign-on: they can't vote here, as the vote buttons say.
  const elsewhere = await person("Elsewhere", false);
  await prisma.ssoIdentity.create({ data: { projectId: other.id, externalId: "user-1", userId: elsewhere.id, email: "e2e-elsewhere@example.com" } });
  actAs(elsewhere);
  const outsider = await getUpdates();
  expect(outsider).toContain("Sign in to vote");
  expect(outsider).not.toContain("Vote for an idea");
  expect(outsider).not.toContain("Confirm your email");
  expect(outsider).not.toContain("Resend email");

  // The team is never emailed: no promise, nor anything to do.
  actAs(owner);
  const team = await getUpdates();
  expect(team).not.toContain("Vote for an idea");
  expect(team).not.toContain("Confirm your email");
  expect(team).toContain("Read the changelog");
});

/** Beside the shipped emails, Get updates offers the changelog by email, as the changelog does (changelogByEmail). */
test("a board's Get updates offers the changelog by email: the form; nothing to a reader who gets it; to one it can't reach, why", async () => {
  const owner = await signUp("Owner");
  const project = await createProject(owner);
  const getUpdates = async () => {
    const html = renderToStaticMarkup(
      await BoardPage({ params: Promise.resolve({ project: project.slug, board: "feature-requests" }), searchParams: Promise.resolve({}) } as never),
    );
    return popoverHtml(html);
  };

  actAs(null);
  const signedOut = await getUpdates();
  expect(signedOut).toMatch(/<input[^>]*name="email"/);
  expect(signedOut).toContain("Subscribe");
  // Said beside the shipped emails' line, the form says what it subscribes to.
  expect(signedOut).toContain("Or get every update by email:");

  // A reader who gets it: nothing about it (no form, no line), the changelog's link still there.
  const reader = await signUp("Reader");
  await prisma.user.update({ where: { id: reader.id }, data: { emailVerified: true } });
  const email = reader.email.toLowerCase();
  await prisma.changelogSubscriber.create({ data: { projectId: project.id, email, confirmedAt: new Date() } });
  actAs(reader);
  const subscribed = await getUpdates();
  expect(subscribed).not.toContain(email);
  expect(subscribed).not.toMatch(/<input[^>]*name="email"/);
  expect(subscribed).toContain("Read the changelog");
  expect(subscribed).not.toContain("The changelog by email:");

  // On the project's block list: where they stand, not a form that would send nothing.
  await prisma.emailBlock.create({ data: { projectId: project.id, email, reason: "COMPLAINT" } });
  const blocked = (await getUpdates()).replaceAll("&#x27;", "'");
  expect(blocked).toContain(`${project.name}'s changelog is no longer emailed to ${email}.`);
  expect(blocked).toMatch(/href="[^"]*\/account"[^>]*>Manage<\/a>/);
  expect(blocked).not.toMatch(/<input[^>]*name="email"/);

  // A private portal emails its changelog to its readers: whoever may read its pages (here its owner) gets the form.
  await prisma.project.update({ where: { id: project.id }, data: { portalAccess: "PRIVATE" } });
  actAs(owner);
  expect(await getUpdates()).toMatch(/<input[^>]*name="email"/);
});
