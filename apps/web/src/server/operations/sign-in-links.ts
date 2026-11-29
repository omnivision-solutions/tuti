import { prisma } from "@tuti/db";
import { emailConfigured } from "@tuti/email";
import { isLanguage, log } from "@tuti/shared";
import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { z } from "zod";

import { languagePrefix } from "@/lib/language-addresses";
import { safeRedirectPath } from "@/lib/redirects";
import type { SignInLinkMetadata } from "@/lib/sign-in-link";

import { auth } from "../auth/auth";
import { countEmailedLink } from "../email-link-limits";
import { portalLanguages, rememberPageLanguage } from "../portal-language";
import { failedSignInLinkPath, pendingSignInLink } from "../sign-in-link-lookup";
import { defineOperation, OperationError } from "./define";

/**
 * A portal's sign-in links (see lib/sign-in-link.ts), `access: "public"`: anyone, signed out, on a private portal too.
 * The portal is the one the request came to (the run's `projectId`), never one the input names.
 */

const noPortal = () => new OperationError(404, "not_found", "Project not found.");

/**
 * Internal: "Email me a sign-in link" on a portal. Says the same whether or not the address has an account; opening the
 * link creates one if not, named `name` from the portal's sign-up (an existing account keeps its own: Better Auth only
 * names new ones). `next` is where to go afterwards (a path on this portal).
 */
export const sendSignInLink = defineOperation({
  name: "signInLinks.send",
  title: "Email a sign-in link",
  summary: "Email a sign-in link for the portal the request came to.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "public",
  errors: [404, 429, 502, 503],
  input: z.object({
    email: z.string().trim().toLowerCase().max(320).pipe(z.email("Enter a valid email address")),
    // A portal's sign-up: the new account's name.
    name: z.string().trim().min(1, "Enter your name").max(100, "Keep your name under 100 characters").optional(),
    next: z.string().max(2048),
  }),
  output: z.object({ sentTo: z.string() }),
  run: async ({ projectId, pageLanguage }, { email, name, next }) => {
    if (!emailConfigured()) {
      throw new OperationError(503, "email_off", "Sign-in links aren't available here.");
    }
    const project = projectId ? await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, slug: true, name: true } }) : null;
    if (!project) {
      throw noPortal();
    }
    const requestHeaders = await headers();
    const limited = await countEmailedLink(project.id, email, requestHeaders);
    if ("error" in limited) {
      throw new OperationError(429, "rate_limited", limited.error);
    }
    if (!limited.id) {
      // Over the per-visitor limit: nothing is sent, but the answer is the same, so it tells them nothing.
      return { sentTo: email };
    }
    const metadata: SignInLinkMetadata = {
      linkId: limited.id,
      slug: project.slug,
      projectName: project.name,
      next: safeRedirectPath(next, "/"),
      // The link opens at this page's language address (its dead-link fallback, through the page's links, too), and the
      // email is in its language: the page's, as its call says it under a language's address (checked for the portal by
      // the router); else the portal's default, its unprefixed pages' language.
      ...(pageLanguage && isLanguage(pageLanguage)
        ? { prefix: languagePrefix(pageLanguage), language: pageLanguage }
        : { prefix: "", language: (await portalLanguages(project.id)).default }),
    };
    try {
      // New accounts are named as typed on sign-up, else after the address (they can change it in their account).
      await auth.api.signInMagicLink({ body: { email, name: name ?? email.split("@")[0], metadata }, headers: requestHeaders });
    } catch (error) {
      log.error("Sending a sign-in link failed", { error });
      throw new OperationError(502, "email_failed", "We couldn't send the email. Try again.");
    }
    return { sentTo: email };
  },
});

/**
 * Internal: "Sign in" on the page a sign-in link opens (/sign-in/link): uses the token up and signs the person in on this
 * portal (making their account if it's new), and says where to go: `next`, or back to sign-in if the link was dead. A
 * button rather than the link itself, so mail scanners that open links can't use it up, and so people see whose account
 * they're signing in to. The browser goes there itself (SignInLinkConfirm).
 */
export const confirmSignInLink = defineOperation({
  name: "signInLinks.confirm",
  title: "Sign in with a sign-in link",
  summary: "Use up a sign-in link's token on the portal the request came to, signing its person in.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "public",
  input: z.object({ token: z.string().max(512), next: z.string().max(2048) }),
  output: z.object({ location: z.string() }),
  run: async ({ projectId, pageLanguage }, { token, next: asked }) => {
    const next = safeRedirectPath(asked, "/");
    // The portal is the one this request came to (the session cookie is set there), never an input.
    const project = projectId ? await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, slug: true } }) : null;
    const pending = project ? await pendingSignInLink(project.slug, token) : null;
    let signedIn = false;
    if (project && pending) {
      try {
        // Better Auth uses the token up (once, if still fresh), makes the account if needed and sets the cookie.
        await auth.api.magicLinkVerify({ query: { token }, headers: await headers() });
        signedIn = true;
        // The link opens at the language address it was asked at: their emails' language, where they have none.
        const account = await prisma.user.findFirst({ where: { email: { equals: pending.email, mode: "insensitive" } }, select: { id: true } });
        if (account) {
          await rememberPageLanguage({ kind: "user", userId: account.id }, account.id, project.id, pageLanguage ?? "");
        }
      } catch (error) {
        // Used up or expired since the check (Better Auth's redirect error): the same as any other dead link.
        if (!(error instanceof APIError)) {
          log.error("Signing in with a sign-in link failed", { error });
        }
      }
    }
    return { location: signedIn ? next : failedSignInLinkPath(next) };
  },
});
