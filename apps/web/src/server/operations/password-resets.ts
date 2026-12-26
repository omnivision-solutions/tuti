import { prisma } from "@tuti/db";
import { emailConfigured, passwordChangedEmail, sendEmail } from "@tuti/email";
import { emailBlocks, emailBrand, projectSender } from "@tuti/jobs";
import { log } from "@tuti/shared";
import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { z } from "zod";

import { auth, signedWayBack } from "../auth/auth";
import { PASSWORDS_BUSY } from "../auth/passwords";
import { countEmailedLink } from "../email-link-limits";
import { portalLanguages } from "../portal-language";
import { portalOfRequest } from "../request-portal";
import { FAILED_PASSWORD_RESET_PATH, pendingPasswordReset } from "../sign-in-link-lookup";
import { defineOperation, OperationError } from "./define";

/*
 * "Forgot your password?" with Better Auth's reset flow (server/auth/auth.ts), `access: "public"`. It can be asked for a
 * portal, on the portal or on the app on the way back to one (the sign_in_link row has its project, for the email's
 * sender and the way back), but every link opens on the app's host and the password is set there only: the account is
 * the same everywhere, and a portal's team may run its portal's host. The app never sends anyone to that host by itself.
 */

const UNAVAILABLE = "Password resets aren't available here.";

/**
 * Emails a link to set a new password, asked on `portal` (its host: the email comes from it, in `language`) or on the app
 * (`portal` null; `wayBack`: the portal it's on the way back to, for the sender and the way back after). Answers the same
 * whether or not the address has an account, so it can't be used to find accounts.
 */
export async function emailPasswordReset(email: string, where: { portal: { id: string } | null; wayBack: string | null; language: string | null }) {
  if (!emailConfigured()) {
    throw new OperationError(503, "email_off", UNAVAILABLE);
  }
  const project = where.portal ?? (where.wayBack ? await prisma.project.findUnique({ where: { slug: where.wayBack }, select: { id: true } }) : null);
  // An address with no account gets nothing, so it's counted as sending nothing (the answer's the same).
  const account = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  const limited = await countEmailedLink(project?.id ?? null, email, await headers(), account ? "address" : "nobody", where.portal ? where.language : null);
  if ("error" in limited) {
    throw new OperationError(429, "rate_limited", limited.error);
  }
  if (limited.id) {
    try {
      // Sends nothing for an unknown address. The row's id tells sendPasswordReset (server/auth/auth.ts) the host.
      await auth.api.requestPasswordReset({ body: { email, redirectTo: limited.id } });
    } catch (error) {
      // Only an address with an account gets this far, so the answer stays the same.
      log.error("Sending a password reset link failed", { error });
    }
  }
  return { sentTo: email };
}

/**
 * The same, for this request's host as Better Auth's own endpoints see it (a sign-up with an address that has an account,
 * on the portal or the app): a portal's in its default language (the request says no page's).
 */
export async function emailPasswordResetHere(email: string) {
  // The portal the request came to, as the router finds it for passwordResets.request (Tuti's own under its path too).
  const { slug, onApp } = await portalOfRequest(await headers());
  const portal = slug ? await prisma.project.findUnique({ where: { slug }, select: { id: true } }) : null;
  if (!portal && !onApp) {
    return;
  }
  try {
    await emailPasswordReset(email, { portal, wayBack: null, language: portal ? (await portalLanguages(portal.id)).default : null });
  } catch (error) {
    // No email on this server, or over a limit: nothing to send, as for anyone asking (the sign-up's answer is the same).
    if (!(error instanceof OperationError)) {
      throw error;
    }
  }
}

/** Internal: "Forgot your password?": a reset link for the address, on this portal or the app. */
export const requestPasswordReset = defineOperation({
  name: "passwordResets.request",
  title: "Email a password reset link",
  summary: "Email a link to set a new password, for the portal the request came to, or the app.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "public",
  errors: [404, 429, 503],
  input: z.object({
    email: z.string().trim().toLowerCase().max(320).pipe(z.email("Enter a valid email address")),
    // On the app, on the way back to a portal (its sign-in's "Forgot your password?"): asked for that portal, so the email
    // comes from it and the way back after leads there. Only its sender and the way back, never who may act; on a
    // portal's own host, that portal.
    // Anything that can't be a portal's slug (too long, not a string) is no portal: as an unknown one, the app's.
    portal: z.string().max(100).optional().catch(undefined),
  }),
  output: z.object({ sentTo: z.string() }),
  run: async ({ projectId, pageLanguage, onApp }, { email, portal }) => {
    // A portal's, or the app's: never a host Tuti doesn't serve, or a portal's address with no project.
    if (!projectId && !onApp) {
      throw new OperationError(404, "not_found", UNAVAILABLE);
    }
    return emailPasswordReset(email, {
      portal: projectId ? { id: projectId } : null,
      wayBack: projectId ? null : (portal ?? null),
      // On a portal, its email is in the page's language, else (its unprefixed pages) the portal's default; on the app, English.
      language: projectId ? (pageLanguage ?? (await portalLanguages(projectId)).default) : null,
    });
  },
});

/**
 * Internal: "Set new password" on the page a reset link opens (the app's /reset-password): uses the token up, signs the
 * account out everywhere and marks its email verified (server/auth/auth.ts), then goes to the app's sign-in with the new
 * password; for a portal's, on to the "Continue to <project>" card (its address, and a click). A dead link, or a request
 * to a portal's host, goes back to the app's "Forgot your password?".
 */
export const completePasswordReset = defineOperation({
  name: "passwordResets.complete",
  title: "Set a new password",
  summary: "Set a new password with a reset link's token, on the app.",
  method: "POST",
  internal: true,
  scope: "write",
  access: "public",
  errors: [503],
  input: z.object({
    token: z.string().max(512),
    password: z.string().max(1024, "That password is too long."),
    confirm: z.string().max(1024, "That password is too long."),
  }),
  output: z.object({ location: z.string() }),
  run: async ({ onApp }, { token, password, confirm }) => {
    if (password !== confirm) {
      throw new OperationError(400, "invalid_input", "The passwords don't match.", "confirm");
    }
    // On the app's own host only.
    const reset = onApp ? await pendingPasswordReset(token) : null;
    if (!reset) {
      return { location: FAILED_PASSWORD_RESET_PATH };
    }
    try {
      await auth.api.resetPassword({ body: { token, newPassword: password } });
    } catch (error) {
      if (!(error instanceof APIError)) {
        throw error;
      }
      // Too short or long: checked before the token is used, so they can try again.
      if (error.body?.code?.startsWith("PASSWORD_TOO_")) {
        throw new OperationError(400, "invalid_input", error.message, "password");
      }
      // Too many passwords at once: also before the token is used.
      if (error.body?.code === PASSWORDS_BUSY) {
        throw new OperationError(503, "busy", error.message);
      }
      // Otherwise used up since the check: the same as any other dead link.
      return { location: FAILED_PASSWORD_RESET_PATH };
    }
    try {
      // From the portal it was asked on, as the reset link was; the app's from Tuti.
      const [brand, sender, languages, blocked] = reset.projectId
        ? await Promise.all([emailBrand(reset.projectId), projectSender(reset.projectId, "SIGN_IN"), portalLanguages(reset.projectId), emailBlocks(reset.projectId, [reset.email])])
        : [null, {}, null, new Map()];
      // In the reset's language while the portal still offers it (it may have gone offline since), else the portal's default;
      // English as its email was, where it had none (asked on the app).
      const language = reset.language && languages && ([languages.default, ...languages.live].includes(reset.language as never) ? reset.language : languages.default);
      // Not to an address on the portal's project's block list: it's no link they asked for.
      if (blocked.size === 0) {
        await sendEmail({ to: reset.email, ...passwordChangedEmail(brand, language), ...sender });
      }
    } catch (error) {
      // The password is already changed; a missing notice mustn't make it look like it wasn't.
      log.error("Sending the password changed email failed", { error });
    }
    // Signing in with it on the app, saying it's changed. Asked for a portal: then the "Continue to <project>" card, with
    // the portal's address, for this account to click on; never off the app by itself (a team may run that address).
    const next = reset.askedOn ? await signedWayBack(reset.askedOn, "/", reset.userId) : null;
    return { location: `/app/auth/sign-in?${new URLSearchParams({ reset: "done", ...(next && { next }) })}` };
  },
});
