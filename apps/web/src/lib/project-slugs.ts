import { config } from "@tuti/shared";

/**
 * Project slugs become portal subdomains, so they must be valid DNS labels.
 * Single dashes only: "--" is reserved (dev portals use <slug>--dev).
 */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const RESERVED_SLUGS = new Set([
  // /app/<slug> must not shadow /app/account, /app/new, …
  "account", "design", "invite", "license", "licenses", "new",
  "admin", "api", "app", "assets", "auth", "billing", "blog", "cdn", "dashboard", "dev", "docs",
  "email", "feedback", "help", "img", "login", "mail", "portal", "sso", "staging", "static",
  "status", "support", "test", "tuti", "www",
  // Our own subdomains: CI screenshots, uploaded media, and where custom domains point.
  "ci", "media", "media-dev", "customers",
  // The portal's own pages: under a site's /portal they'd read like /portal/<project>/… (proxy.ts).
  "changelog", "continue", "forgot-password", "reset-password", "roadmap", "sign-in", "sign-up",
  "unsubscribe", "widget",
]);

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug);
}

/**
 * A slug in use: not reserved, or the one Tuti's own portal has (ownPortal.project in the config file, e.g. "support";
 * see lib/app-portal.ts), which stays reserved for creating projects (only ownPortal.owner may).
 */
export function isUsableSlug(slug: string): boolean {
  return !isReservedSlug(slug) || slug === appPortalSlug();
}

/** ownPortal.project as a slug (trimmed, lowercase), or null. */
export function appPortalSlug(): string | null {
  return config().ownPortal.project.trim().toLowerCase() || null;
}
