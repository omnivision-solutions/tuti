import { createHmac, timingSafeEqual } from "node:crypto";

import { prisma } from "@tuti/db";
import { emailBrand, handOverOnVerified, projectSender, readerEmailLanguage } from "@tuti/jobs";
import { emailConfigured, passwordResetEmail, sendEmail, signInLinkEmail, verifyEmail } from "@tuti/email";
import { log } from "@tuti/shared";
import { DISPOSABLE_REFUSED, refusedAtSignUp } from "@tuti/shared/disposable-emails";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { magicLink } from "better-auth/plugins/magic-link";

import { portalAddress, requestTarget, sessionBinding, sessionWorksOn, siteMount } from "@/server/custom-domains";

import { APP_ORIGIN, appSignIn, noAccountFromApp, startedByApp } from "./app-sign-in";
import { appPortalMount } from "@/lib/app-portal";
import { CLIENT_IP_HEADER, withClientIp } from "@/lib/client-ip";
import { allowedHostPatterns, appUrl, portalTemplate } from "@/lib/hosts";
import { PAGE_LANGUAGE_HEADER } from "@/lib/language-addresses";
import { BASE_HEADER } from "@/lib/portal-base";
import { READER_COOKIE } from "@/lib/reader-cookie";
import { hashSecret, portalHandoff } from "./portal-handoff";
import { supportSignIn } from "./support-sign-in";
import { readerGuestKey } from "./visitor-session";
import { PASSWORD_RESET_MINUTES, SIGN_IN_LINK_MINUTES, type SignInLinkMetadata } from "@/lib/sign-in-link";
import { signValue, verifyValue } from "@/lib/signed";
import { socialSignInConfig } from "@/lib/social-sign-in";
import { jwtSso } from "./sso";

/** Remembers which portal a sign-in link's token is for, and emails the portal's own link (see lib/sign-in-link.ts). */
async function sendSignInLink({ email, token, metadata }: { email: string; token: string; metadata?: Record<string, unknown> }) {
  const { linkId, slug, projectName, next, prefix = "", language } = metadata as SignInLinkMetadata;
  await prisma.signInLink.update({ where: { id: linkId }, data: { tokenHash: hashSecret(token) } });
  // After the address: it can have a path (a portal under its site's /portal), then the language's prefix it was asked at.
  const url = new URL(`${await portalAddress(slug)}${prefix}/sign-in/link`);
  url.searchParams.set("token", token);
  if (next !== "/") {
    url.searchParams.set("next", next);
  }
  // From the project (see projectSender); it never waits for approval: people need to sign in.
  const project = await prisma.project.findUnique({ where: { slug }, select: { id: true } });
  await sendEmail({
    to: email,
    ...signInLinkEmail({ projectName, ...(project && (await emailBrand(project.id))), url: url.toString(), minutes: SIGN_IN_LINK_MINUTES, language }),
    ...(project && (await projectSender(project.id, "SIGN_IN"))),
  });
}

/**
 * Remembers a password reset link's token on the sign_in_link row of where it was asked and emails a link to the
 * app's /app/auth/reset-password, wherever that was: a portal's address can be its team's own domain or site, and the
 * password is the account's everywhere. Better Auth's request endpoint isn't served: only emailPasswordReset
 * (server/password-reset.ts) asks, passing its row's id as `redirectTo`, which comes back here as the URL's callbackURL.
 */
async function sendPasswordReset({ user, url, token }: { user: { email: string }; url: string; token: string }) {
  const linkId = new URL(url).searchParams.get("callbackURL")!;
  const { project, language } = await prisma.signInLink.update({
    where: { id: linkId },
    data: { tokenHash: hashSecret(token) },
    select: { project: { select: { id: true } }, language: true },
  });
  const link = new URL("/app/auth/reset-password", appUrl());
  link.searchParams.set("token", token);
  await sendEmail({
    to: user.email,
    ...passwordResetEmail({ project: project && (await emailBrand(project.id)), url: link.toString(), minutes: PASSWORD_RESET_MINUTES, language }),
    // A portal's reset comes from its project; the app's from Tuti.
    ...(project && (await projectSender(project.id, "SIGN_IN"))),
  });
}

/**
 * The verification email's language, as a reader's other emails (docs/plan.md L5): asked on a portal (its Resend email, for
 * someone signed in), the one they chose on a portal (`chosen`), else the page's it says (PAGE_LANGUAGE_HEADER), while that
 * portal serves it; else the portal's default. Asked on the app, English: its sign-up and sign-in pages are (a portal's
 * password sign-up is the app's page).
 */
export async function verificationLanguage(request: Request | undefined, chosen: string | null): Promise<string | undefined> {
  const boundTo = request ? await sessionBinding(request.headers.get("host")) : null;
  // On the app's host, Tuti's own portal under its path (lib/app-portal.ts) is a portal too.
  const own = appPortalMount();
  const ownPortal = boundTo === "app" && own && request?.headers.get(BASE_HEADER) === own.path;
  const projectId = ownPortal ? (await prisma.project.findUnique({ where: { slug: own.slug }, select: { id: true } }))?.id : boundTo !== "app" ? boundTo : null;
  if (!request || !projectId) {
    return undefined;
  }
  const served = await readerEmailLanguage(projectId);
  // (A language it doesn't serve comes back as its default.)
  return chosen && served(chosen).language === chosen ? chosen : served(request.headers.get(PAGE_LANGUAGE_HEADER)).language;
}

/** The language someone chose on a portal (User.language), or null. */
const chosenLanguage = async (userId: string) => (await prisma.user.findUnique({ where: { id: userId }, select: { language: true } }))?.language ?? null;

/** How long an emailed verification link works (emailVerification.expiresIn), and so the way back it carries. */
export const VERIFICATION_SECONDS = 24 * 60 * 60;

/**
 * What marks a way back to a portal as one the app made for one account (withoutHandoffState): an HMAC, with the auth
 * secret, of the portal, the path, the account and when it was made.
 */
async function wayBackMac(portal: string, redirect: string, userId: string, issued: string): Promise<string> {
  return createHmac("sha256", (await auth.$context).secret)
    .update(`continue\n${portal}\n${redirect}\n${userId}\n${issued}`)
    .digest("base64url");
}

/**
 * Whether the app's /continue may start a new handoff for `portal` and `redirect` on its own: only for a way back it made
 * itself (`mac`), for the account signed in (`userId`: verifying signs it in just before), and no older than its link. Never
 * for a link someone crafts or lifts from their own email, since a portal's address can be its team's own domain or site.
 */
export async function isOwnWayBack(
  { portal, redirect, issued, mac }: { portal: string; redirect: string; issued: unknown; mac: unknown },
  userId: string | undefined,
): Promise<boolean> {
  const age = Math.floor(Date.now() / 1000) - Number(issued);
  if (!userId || typeof issued !== "string" || typeof mac !== "string" || !(age >= 0 && age <= VERIFICATION_SECONDS)) {
    return false;
  }
  const given = Buffer.from(mac);
  const wanted = Buffer.from(await wayBackMac(portal, redirect, userId, issued));
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/**
 * A way back to `portal`'s `redirect` for the account `userId`, made by the app: the app's /continue with when it was made
 * and its MAC, which shows that account the "Continue to <project>" card, with the portal's address, to click on.
 */
export async function signedWayBack(portal: string, redirect: string, userId: string): Promise<string> {
  const issued = String(Math.floor(Date.now() / 1000));
  return `/app/auth/continue?${new URLSearchParams({ portal, redirect, issued, mac: await wayBackMac(portal, redirect, userId, issued) })}`;
}

/**
 * A verification link is opened later, maybe much later: its way back (callbackURL) mustn't carry a "Continue as"
 * handoff's state, used once and kept 10 minutes (server/auth/portal-handoff.ts). A sign-up from a portal has one (its `next` is
 * the app's /continue); in its place go when it was made and the app's MAC for this account (isOwnWayBack), with which
 * /continue starts a new handoff. Only for the email a sign-up, or a sign-in before verifying, sends its own account
 * (`signingUp`): sending it again takes any address and callbackURL from anyone, so there it would sign a way back for
 * someone else's account. Elsewhere it goes to the app, as does a link with none (Better Auth's "/", on Tuti's cloud its
 * marketing site), and one that isn't a page's address, as the mobile app's link scheme is (trusted on the app's host for
 * its own sign-in, server/auth/app-sign-in.ts): anyone can have this email sent to any address, and it signs in whoever opens it,
 * so it never hands a session to an app.
 */
async function withoutHandoffState(link: string, userId: string, signingUp: boolean): Promise<string> {
  const url = new URL(link);
  const back = url.searchParams.get("callbackURL");
  // Only a page: Better Auth reads a scheme more loosely than a prefix would (TUTI://…, tuti:…).
  const page = !!back && (back.startsWith("/") || /^https?:\/\//i.test(back));
  if (!page || back === "/" || (back.startsWith("/app/auth/continue?") && !signingUp)) {
    url.searchParams.set("callbackURL", "/app");
  } else if (back?.startsWith("/app/auth/continue?")) {
    const callback = new URL(back, url);
    const portal = callback.searchParams.get("portal");
    url.searchParams.set("callbackURL", portal ? await signedWayBack(portal, callback.searchParams.get("redirect") ?? "", userId) : "/app");
  }
  return url.toString();
}

/**
 * Sign-ins whose verification email just failed to send (sendVerificationEmail), by address, for hooks.after to say so:
 * one each, so sign-ins at once for an address each answer for their own. Better Auth awaits the send before the hook.
 */
const unsentOnSignIn = new Map<string, number>();

/** A cookie's value on a request, by name. */
const cookieOf = (headers: Headers | null | undefined, name: string) =>
  headers?.get("cookie")?.split(/;\s*/).find((pair) => pair.startsWith(`${name}=`))?.slice(name.length + 1);

/** The guest key of the browser's reader cookie on a request (server/guests.ts), if it has one. */
const readerKeyOf = (headers: Headers | null | undefined) => readerGuestKey(cookieOf(headers, READER_COOKIE));

/**
 * Set on the app's host by a password sign-up, signed and naming the new account, for as long as its verification
 * link works: the link's sign-in is this browser's own (startedHere) only where it comes back with it. Someone else's
 * link, opened in another browser, finds none.
 */
const SIGNED_UP_COOKIE = "tuti_signed_up";
const SIGNED_UP = "signed-up";

/** Whether a verification link's sign-in for `userId` opens in the browser that signed up (SIGNED_UP_COOKIE). */
const signedUpHere = (headers: Headers | null | undefined, userId: string) => {
  const value = cookieOf(headers, SIGNED_UP_COOKIE);
  try {
    return !!value && verifyValue(SIGNED_UP, decodeURIComponent(value))?.[0] === userId;
  } catch {
    return false;
  }
};

/**
 * Whether the browser itself started a new session's sign-in, so its reader cookie is the guest who's signing in
 * (Session.startedHere): a password sign-in or sign-up (a POST from the page's own site), OAuth's callbacks (tied to the
 * browser by their state cookie; never one the mobile app started, whose browser keeps no session), and a verification link opened in the browser that signed up (signedUpHere). Never a
 * link that signs in whoever made it (someone else's verification link, a sign-in link, single sign-on's /sso/jwt,
 * support's sign-in as a customer): opened in a guest's browser, it would hand the guest to someone else. The portal's
 * hand-off (/continue/callback) is as the app session it came from was (portal-handoff.ts), since its state cookie
 * proves only that this browser clicked through, not that it started that session.
 */
async function startedHere(ctx: { path?: string; headers?: Headers } | null | undefined, session: { userId: string; startedHere?: unknown }): Promise<boolean> {
  const path = ctx?.path ?? "";
  if (path === "/continue/callback") {
    return session.startedHere === true;
  }
  if (path === "/verify-email") {
    return signedUpHere(ctx?.headers, session.userId);
  }
  if (path.startsWith("/callback/") || path.startsWith("/oauth2/callback/")) {
    // Not one the mobile app started (app-sign-in.ts): any browser can carry its state, and keeps no session of it.
    return !(await startedByApp());
  }
  return ["/sign-in/email", "/sign-up/email"].includes(path);
}

/** A new session's hand-over of the browser's guests (server/guests.ts), where the browser started it itself. */
async function handOverGuestsOnSignIn(session: { userId: string; startedHere?: boolean | null }, ctx: { headers?: Headers } | null | undefined) {
  if (session.startedHere) {
    // Imported here: guests.ts reaches this file (its limits' client hash). A failure is logged there, never failing the sign-in.
    await (await import("@/server/guests")).handOverGuests(readerKeyOf(ctx?.headers), session.userId);
  }
}

/** A password sign-up's SIGNED_UP_COOKIE, on the app's host. */
function markSignUp(ctx: { path?: string; setCookie?: (name: string, value: string, options: object) => unknown } | null | undefined, userId: string) {
  if (ctx?.path === "/sign-up/email") {
    ctx.setCookie?.(SIGNED_UP_COOKIE, signValue(SIGNED_UP, [userId], VERIFICATION_SECONDS), {
      httpOnly: true,
      sameSite: "lax",
      secure: appUrl().protocol === "https:",
      maxAge: VERIFICATION_SECONDS,
      path: "/",
    });
  }
}

/** handOverOnVerified, never failing what verified the address (it's verified either way); a failure is logged. */
const handOverPlaceholdersLogged = (userId: string) =>
  handOverOnVerified(userId).catch((error: unknown) => log.error("Handing an import's placeholders over failed", { error, userId }));

/**
 * What a portal's session may do on its portal with Better Auth's own endpoints: be read, sign out, and its account page's
 * verification email. Nothing of the account: its name is changed on the app (the portal's account page links there).
 */
const PORTAL_SESSION_PATHS = new Set(["/get-session", "/sign-out", "/send-verification-email"]);

/** Where the account's password is typed or set: the app's own host only (see passwordOnAppOnly). */
const PASSWORD_PATHS = new Set(["/sign-in/email", "/sign-up/email", "/change-password"]);

/**
 * A request to sign in, sign up or change the password from any host but the app's is refused: a portal's team may run
 * its host (its own domain, or its site's path) and see what's typed there. Portals send people to the app for it.
 * Calls from the server itself (auth.api, no host) aren't requests from a browser.
 */
async function passwordOnAppOnly(ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]) {
  const host = ctx.headers?.get("host");
  if (PASSWORD_PATHS.has(ctx.path) && host && (await requestTarget(host)).kind !== "app") {
    throw new APIError("FORBIDDEN", { message: "Sign in with a password on Tuti itself." });
  }
}

/**
 * Every auth request, auth.api.getSession's included: a session cookie is left out, as if there were none, unless its
 * session works here (sessionWorksOn: the app's, or this portal's own) and, for a portal's, the endpoint is one it may
 * use (PORTAL_SESSION_PATHS). Sessions from before they were bound (boundTo null) work nowhere.
 */
async function withoutSessionBoundElsewhere(ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]) {
  const name = ctx.context.authCookies.sessionToken.name;
  const token = await ctx.getSignedCookie(name, ctx.context.secret);
  if (!token) {
    return;
  }
  const session = await prisma.session.findUnique({ where: { token }, select: { boundTo: true } });
  if (!session || ((session.boundTo === "app" || PORTAL_SESSION_PATHS.has(ctx.path)) && (await sessionWorksOn(session.boundTo, ctx.headers!.get("host"))))) {
    return;
  }
  // Every copy, its name read as Better Auth reads it (better-call's parseCookies: trimmed, up to the first "=").
  const headers = new Headers(ctx.headers);
  const kept = headers.get("cookie")!.split(";").filter((part) => !part.includes("=") || part.slice(0, part.indexOf("=")).trim() !== name);
  headers.set("cookie", kept.join(";"));
  return { context: { headers } };
}

export const auth = betterAuth({
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  // One deployment serves the app host and every portal host. Each host gets its
  // own (host-only) session cookies: a portal sign-in only applies to that portal.
  // Never enable advanced.crossSubDomainCookies — it would share sessions with
  // every project's subdomain.
  baseURL: {
    allowedHosts: allowedHostPatterns(),
    fallback: appUrl().origin,
    protocol: "auto",
  },
  // A portal on its own domain (help.acme.com) while it's verified: its forms post from there. On the app's host, the
  // mobile app's link scheme (server/auth/app-sign-in.ts): that scheme exactly, never a pattern, and on no portal.
  trustedOrigins: async (request) => {
    const host = request?.headers.get("host") ?? null;
    const target = await requestTarget(host);
    if (target.kind !== "portal") {
      return target.kind === "app" ? [APP_ORIGIN] : [];
    }
    // A portal under a path of its team's site posts from that site, once it's verified.
    const mount = await siteMount(target.slug);
    return [...(target.customDomain ? [`${new URL(portalTemplate()).protocol}//${host}`] : []), ...(mount ? [mount.origin] : [])];
  },
  advanced: {
    // tuti.session_token and the like: a portal under a path of a team's site (acme.com/portal) has its
    // cookies on that site, beside the site's own, which may be Better Auth's too.
    cookiePrefix: "tuti",
    // Behind a proxy (Cloudflare tunnel / load balancer) the original host and
    // protocol arrive in x-forwarded-* headers.
    trustedProxyHeaders: true,
    // Who a request is from, for Better Auth's own limits (password sign-in, sign-up, verification emails): the address
    // in TRUSTED_IP_HEADER, read as the app's own limits read it (trustedClientIp), which the auth route and hooks.before
    // put in CLIENT_IP_HEADER. Better Auth's default, X-Forwarded-For, is whatever the visitor sends, or, when a proxy
    // appends to it, one bucket everyone shares. Without TRUSTED_IP_HEADER (docs/self-hosting.md) that default stays.
    ...(process.env.TRUSTED_IP_HEADER?.trim() ? { ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } } : {}),
  },
  emailAndPassword: {
    enabled: true,
    // A password account works once its address is verified (sign-up signs no one in; the emailed link does), so no one
    // signs up with an address that isn't theirs. Not on a server without email, where no link could arrive.
    requireEmailVerification: emailConfigured(),
    sendResetPassword: sendPasswordReset,
    resetPasswordTokenExpiresIn: PASSWORD_RESET_MINUTES * 60,
    revokeSessionsOnPasswordReset: true,
    // Signing up with an address that has an account answers as for a new one (requireEmailVerification), so its owner
    // gets something to use: a password reset (under its limits), verified or not. Never the verification link: the
    // account's password may be someone else's, who signed up with this address first, and verifying would let them in.
    onExistingUserSignUp: async ({ user }) => {
      try {
        // Imported here: operations/password-resets.ts imports this file.
        await (await import("@/server/operations/password-resets")).emailPasswordResetHere(user.email);
      } catch (error) {
        log.error("Emailing an existing account's owner about a sign-up failed", { error });
      }
    },
    onPasswordReset: async ({ user }) => {
      await prisma.$transaction([
        // Opening the emailed link proved they own the inbox.
        prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } }),
        // Any other reset links they were sent stop working (only reset tokens store a bare user id).
        prisma.verification.deleteMany({ where: { value: user.id } }),
      ]);
      // Verified now: an import's placeholders for this address hand over (they're on the team).
      // The notice is setNewPassword's (server/password-reset.ts), which knows the portal it was asked on.
      await handOverPlaceholdersLogged(user.id);
    },
  },
  // A session is bound to where it was started: a portal's (signing in there, "Continue as", SSO) to its project, as a
  // team runs its portal's custom domain or site, so can see its cookies there. It works there only (hooks.before).
  // `startedHere`: whether the browser itself started its sign-in (startedHere), for handing a guest over.
  session: { additionalFields: { boundTo: { type: "string", required: false, input: false }, startedHere: { type: "boolean", required: false, input: false } } },
  // Read with the user, so a session of someone their project's app deleted (users.delete) is refused (server/session.ts).
  user: { additionalFields: { deletedAt: { type: "date", required: false, input: false } } },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      await passwordOnAppOnly(ctx);
      if (ctx.path === "/sign-up/email" && typeof ctx.body?.email === "string" && (await refusedAtSignUp(ctx.body.email))) {
        throw new APIError("BAD_REQUEST", { code: "disposable_address", message: DISPOSABLE_REFUSED });
      }
      const headers = (await withoutSessionBoundElsewhere(ctx))?.context.headers ?? ctx.headers;
      // auth.api calls too (a session's IP address): the visitor's IP address as the auth route gives it.
      return headers && { context: { headers: withClientIp(headers) } };
    }),
    // A password sign-in's callbackURL is where the link it sends before verifying goes. Signed in, the form goes there
    // itself: Better Auth's client would reload the page for it, and a tab's state is kept across signing in.
    after: createAuthMiddleware(async (ctx) => {
      const returned = ctx.context.returned;
      const email = typeof ctx.body?.email === "string" ? ctx.body.email.toLowerCase() : "";
      const unsent = ctx.path === "/sign-in/email" ? (unsentOnSignIn.get(email) ?? 0) : 0;
      if (unsent > 0) {
        if (unsent === 1) {
          unsentOnSignIn.delete(email);
        } else {
          unsentOnSignIn.set(email, unsent - 1);
        }
        throw new APIError("SERVICE_UNAVAILABLE", { message: "We couldn't send the email. Try again in a minute." });
      }
      if (ctx.path === "/sign-in/email" && returned && typeof returned === "object" && "redirect" in returned && returned.redirect) {
        return ctx.json({ ...returned, redirect: false });
      }
    }),
  },
  // Continue with Google / GitHub only signs people in: their tokens are never used, and GitHub's (through tuti.so's
  // GitHub App) could read code where the App is installed. So none is kept, and none can be handed out again.
  databaseHooks: {
    // Where it's started: see `session` above.
    session: {
      create: {
        // `startedHere` by the sign-in's path; the portal's hand-off says its own (the app session's it came from).
        before: async (session, ctx) => ({
          data: {
            ...session,
            boundTo: await sessionBinding(ctx?.headers?.get("host") ?? null),
            startedHere: await startedHere(ctx, session),
          },
        }),
        // Signed in from the browser a guest was in (its reader cookie): what the guest did becomes theirs (server/guests.ts).
        after: async (session, ctx) => void (await handOverGuestsOnSignIn(session as typeof session & { startedHere?: boolean | null }, ctx)),
      },
    },
    // However an address comes to be verified (its link, a sign-in link, an account from Google or GitHub), an import's
    // placeholders for it hand over, in the projects they're on (a password reset is a direct update: it calls it too).
    // No account comes of a sign-in the mobile app started: it has no sign-up (server/auth/app-sign-in.ts).
    // A password sign-up marks its browser, for its verification link's sign-in there (SIGNED_UP_COOKIE).
    user: { create: { before: noAccountFromApp, after: async (user, ctx) => markSignUp(ctx, user.id) }, update: { after: async (user) => void (user.emailVerified && (await handOverPlaceholdersLogged(user.id))) } },
    account: {
      create: { before: async (account) => ({ data: { ...account, accessToken: null, refreshToken: null, idToken: null } }) },
      update: { before: async (account) => ({ data: { ...account, accessToken: null, refreshToken: null, idToken: null } }) },
    },
  },
  // Reset tokens are stored hashed: a copy of the database mustn't be able to reset passwords.
  verification: { storeIdentifier: { default: "plain", overrides: { "reset-password:": "hashed" } } },
  // Verify ownership of the email address; signing in with a password needs it (requireEmailVerification above), and
  // trying to before sends the link again. The link signs people in.
  emailVerification: {
    sendOnSignUp: true,
    sendOnSignIn: true,
    autoSignInAfterVerification: true,
    expiresIn: VERIFICATION_SECONDS,
    sendVerificationEmail: async ({ user, url }, request) => {
      try {
        // Signing up, or signing in before verifying (its password checked): the account's own email.
        const signingUp = !!request && /\/(sign-up|sign-in)\/email$/.test(new URL(request.url).pathname);
        await sendEmail({
          to: user.email,
          ...verifyEmail({ name: user.name, url: await withoutHandoffState(url, user.id, signingUp), language: await verificationLanguage(request, await chosenLanguage(user.id)) }),
        });
      } catch (error) {
        log.error("Sending the verification email failed", { error });
        // A failed email mustn't fail a sign-up (it can be sent again), but asking to send it again should say it failed,
        // as should signing in before verifying (which sends it, and fails anyway): not "Check your email". Better Auth
        // swallows a sign-in's error, so hooks.after answers for it.
        const path = request ? new URL(request.url).pathname : "";
        if (path.endsWith("/send-verification-email")) {
          throw error;
        }
        if (path.endsWith("/sign-in/email")) {
          const address = user.email.toLowerCase();
          unsentOnSignIn.set(address, (unsentOnSignIn.get(address) ?? 0) + 1);
        }
      }
    },
  },
  // Portal sign-in links (lib/sign-in-link.ts) are only asked for through the emailSignInLink
  // action (which applies the limits) and opened at the portal's /sign-in/link (bound to that portal).
  // Password resets (server/password-reset.ts) likewise: asked for through emailPasswordReset (limits)
  // and set through setNewPassword (on the app's host only).
  // Listing and revoking sessions: unused, and they'd show a portal's session (bound there, above) the account's others.
  disabledPaths: [
    "/sign-in/magic-link",
    "/magic-link/verify",
    "/request-password-reset",
    "/reset-password",
    "/list-sessions",
    "/revoke-session",
    "/revoke-sessions",
    "/revoke-other-sessions",
  ],
  // nextCookies must stay last: lets server actions set auth cookies.
  plugins: [
    jwtSso(),
    portalHandoff(),
    supportSignIn(),
    magicLink({ expiresIn: SIGN_IN_LINK_MINUTES * 60, storeToken: "hashed", sendMagicLink: sendSignInLink }),
    // Continue with Google / GitHub on the app's sign-in and sign-up (lib/social-sign-in.ts).
    genericOAuth({ config: socialSignInConfig(appUrl().origin) }),
    // The mobile app (server/auth/app-sign-in.ts): a Google or GitHub sign-in it starts ends in the device's browser with a
    // redirect to tuti://…, which carries a code the app exchanges for the session; its password sign-in is the web's.
    appSignIn(),
    nextCookies(),
  ],
});

export type Session = typeof auth.$Infer.Session;
