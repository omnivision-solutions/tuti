import type { Product } from "@tuti/db";

/**
 * The product a portal address belongs to (its own path, without a language's prefix), null for one that's no product's
 * (docs/plan.md ST37). While the project has it off, proxy.ts answers its pages and files as missing, and the portal
 * links to none of them. Not the changelog's subscription pages: an email sent before it went off can still be
 * unsubscribed from. `/help` is the help center's address from ST6 on.
 */
export function portalPathProduct(path: string): Product | null {
  if (/^\/(feedback|roadmap)(\/|$)/.test(path)) {
    return "FEEDBACK";
  }
  if (/^\/changelog(\/|$)/.test(path) && !/^\/changelog\/subscription(\/|$)/.test(path)) {
    return "CHANGELOG";
  }
  if (/^\/(docs|help)(\/|$)/.test(path) || path === "/llms-full.txt") {
    return "HELP_CENTER";
  }
  return null;
}

/** Whether `path` is a page the portal shows while `off` is switched off: its links go when it isn't. */
export const portalPathOn = (path: string, off: readonly Product[]) => {
  const product = portalPathProduct(path);
  return !product || !off.includes(product);
};
