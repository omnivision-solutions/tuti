import type { Language } from "@tuti/shared";
import type { Metadata } from "next";

import { languagePrefix } from "@/lib/language-addresses";

/**
 * What a portal page's search listing and link card are made from: the portal's real address, its name, its SEO
 * description and image (Customize → SEO), the page it opens on (`home`, null for someone who may not read it) and its
 * languages (the default, and the live others).
 */
export type PageSite = {
  address: string;
  name: string | null;
  brand: { seo: { description: string }; seoImage: { url: string; width: number; height: number } | null } | null;
  home: string | null;
  languages: { default: Language; live: Language[] } | null;
};

/** The share image a portal page's link card shows (1200×630): made for it at /og<its path> (the og route). */
export const SHARE_IMAGE = { width: 1200, height: 630 } as const;

/**
 * A public portal page's search listing and link card: its title (the layout adds the portal's name), description,
 * canonical address, Open Graph (an `article` with its dates for articles, posts and changelog entries) and share image,
 * all on the portal's real address (its custom domain, or the path of the team's site it's under). Twitter's card
 * comes from the layout and takes these. `noindex`: kept from search engines (still shareable).
 */
/**
 * Whether the share card's fonts can draw `text` (Latin, Cyrillic, Greek and math; see share-card.tsx): not Han, kana or Hangul.
 * ponytail: just the launch languages' scripts the fonts lack; bundling CJK fonts for the card is the upgrade.
 */
const drawable = (text: string) => !/[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/u.test(text);

export function pageMetadata(
  site: PageSite,
  { language, prefix }: { language: Language | null; prefix: string },
  page: {
    title: string;
    description?: string | null;
    /** The portal's own path, e.g. /docs/billing. */
    path: string;
    /** For articles, posts and changelog entries. */
    article?: { publishedTime?: Date | null; modifiedTime?: Date | null };
    noindex?: boolean;
    /** An article's, changelog entry's or post's page: its Markdown copy, at <path>.md, listed for AI tools. */
    markdown?: boolean;
    /** The page's own link card (a changelog entry's featured image), in place of the one made for it. */
    image?: { url: string; width: number; height: number } | null;
    /**
     * Where it reads in each language it's in, by language (an article's: the default language's address, and each it's
     * translated into, at its own slug there; see articleAddresses): its canonical and `hreflang` follow them.
     */
    addresses?: Record<string, string>;
  },
): Metadata {
  const { address, home, languages } = site;
  const at = (prefix: string, path = page.path) => `${address}${prefix}${path === "/" ? "" : path}`;
  // The languages the page is in (docs/plan.md, Languages): the portal's own pages in each live one; an article's, post's or
  // changelog entry's (the team's or people's words) only in the default language until it has translations (articles from
  // L8, entries from L17; posts never), so its other addresses point search engines to the default's. Under a language that
  // isn't live (the team's preview) none: kept from search engines.
  const preview = !!prefix && !!language && !languages?.live.includes(language);
  // An article with `addresses`: the live languages it's translated into, each at its own path there.
  const pathIn = (code: string) => page.addresses?.[code] ?? page.path;
  const inLanguages = !languages ? [] : page.addresses ? languages.live.filter((code) => code in page.addresses!) : page.markdown || page.article ? [] : languages.live;
  const defaultPath = languages ? pathIn(languages.default) : page.path;
  const current = inLanguages.find((code) => languagePrefix(code) === prefix);
  const url = current ? at(prefix, pathIn(current)) : at("", defaultPath);
  const hreflang =
    inLanguages.length > 0 && languages && !preview
      ? {
          languages: {
            [languages.default]: at("", defaultPath),
            ...Object.fromEntries(inLanguages.map((code) => [code, at(languagePrefix(code), pathIn(code))])),
            "x-default": at("", defaultPath),
          },
        }
      : {};
  // The page the portal opens on is the portal in search results: its own description (Customize → SEO) there, if the team wrote one.
  const description = (page.path === home && site.brand?.seo.description) || page.description || undefined;
  const { publishedTime, modifiedTime } = page.article ?? {};
  return {
    title: page.title,
    ...(description && { description }),
    alternates: { canonical: url, ...hreflang, ...(page.markdown && { types: { "text/markdown": `${url}.md` } }) },
    openGraph: {
      title: page.title,
      ...(description && { description }),
      url,
      ...(site.name && { siteName: site.name }),
      // The page's own image; the team's share image (Customize → SEO) on the page the portal opens on, as at the
      // portal's address; a card made for every other page. (Twitter's card reads these too: the layout's twitter has no image.)
      images: [
        page.image
          ? { url: page.image.url, width: page.image.width, height: page.image.height, alt: page.title }
          : site.brand?.seoImage && page.path === home
            ? { url: site.brand.seoImage.url, width: site.brand.seoImage.width, height: site.brand.seoImage.height }
            : // A translated page's card is made at its address there, in its language (its title translated).
              // Not when its title is in a script the card's fonts can't draw (Japanese, Korean, Chinese: share-card.tsx), which
              // would show as boxes: the default language's card then.
              { url: current && page.addresses && drawable(page.title) ? `${address}${prefix}/og${pathIn(current)}` : `${address}/og${page.path === "/" ? "" : page.path}`, ...SHARE_IMAGE, alt: page.title },
      ],
      ...(page.article
        ? { type: "article", ...(publishedTime && { publishedTime: publishedTime.toISOString() }), ...(modifiedTime && { modifiedTime: modifiedTime.toISOString() }) }
        : { type: "website" }),
    },
    ...(page.noindex && { robots: { index: false } }),
    ...(preview && { robots: { index: false, follow: false } }),
  };
}
