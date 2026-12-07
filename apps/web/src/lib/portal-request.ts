import { DEFAULT_LANGUAGE, isLanguage } from "@tuti/shared";
import { MESSAGES, type Messages } from "@tuti/shared/messages";
import { createTranslator } from "next-intl";
import { headers } from "next/headers";

import { languageFrom, withLanguage } from "@/lib/language-addresses";
import { BASE_HEADER, BASE_PATTERN, withBase } from "@/lib/portal-base";

/** The path the portal is under on the team's site for this request ("" on its own addresses). */
export async function portalBase(): Promise<string> {
  const base = (await headers()).get(BASE_HEADER) ?? "";
  return BASE_PATTERN.test(base) ? base : "";
}

/**
 * This request's address's language (lib/language-addresses.ts): `language`, the default one on the portal's own addresses
 * (null off the portal), and `prefix`, "/de" under another's ("" for the default's).
 */
export async function portalLanguage() {
  return languageFrom(await headers());
}

/** What the portal's links go under for this request: the site's path, then the language's prefix (/portal/de). */
export async function portalLinkBase(): Promise<string> {
  const [base, { prefix }] = await Promise.all([portalBase(), portalLanguage()]);
  return `${base}${prefix}`;
}

/** A root-relative portal path for this request: /help becomes /portal/help under acme.com/portal, /de/help on a German page. */
export async function portalHref(path: string): Promise<string> {
  return (await portalLinks())(path);
}

/** For a page making several links: `at("/help")` is that path for this request. */
export async function portalLinks(): Promise<(path: string) => string> {
  const [base, { prefix }] = await Promise.all([portalBase(), portalLanguage()]);
  return (path) => withBase(base, withLanguage(prefix, path));
}

/**
 * The language the team's and people's words are in: the project's default (docs/plan.md, Languages: "its content carries the
 * default language's `lang`"), for their `lang` on a portal page, whatever the address's language; undefined off the
 * portal. The one mechanism with the portal's client components' useTeamLanguage (L5's, from PortalIntl): this reads the same
 * default from proxy.ts's header, for server components. What the team or people wrote (an article, a post and its comments,
 * a changelog entry, and the lists and search results made of them, the docs' tree and collections included) carries it;
 * the portal's own text doesn't (L5 translates it). The names the team gives tabs, collections and boards carry the page's
 * language where they're translated (L9, L14: docsContents, boardNames), else this. Translated articles (L8) and entries
 * (L17) take their own.
 */
export async function teamLanguage(): Promise<string | undefined> {
  return (await portalLanguage()).defaultLanguage ?? undefined;
}

/**
 * The portal's messages under `namespace` in this request's address's language (portalLanguage: the project's default on
 * its own addresses), for server components that don't have the project to hand (the docs' tree, tabs and pages);
 * English off the portal.
 */
export async function pageTranslator<N extends keyof Messages>(namespace: N) {
  const { language: address } = await portalLanguage();
  const language = address && isLanguage(address) ? address : DEFAULT_LANGUAGE;
  return { language, t: createTranslator({ locale: language, messages: MESSAGES[language], namespace }) };
}
