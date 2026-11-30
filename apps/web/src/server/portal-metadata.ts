import { prisma } from "@tuti/db";
import type { Metadata } from "next";
import { cache, createElement } from "react";

import { branding } from "@/server/operations/branding";
import { portalAddress } from "@/server/custom-domains";
import { portalHomePath } from "@/server/portal-home";
import { pageLanguages } from "@/server/language-addresses";
import { portalLanguage } from "@/lib/portal-request";

/**
 * A portal's branding and name (its search listing's title, Customize → SEO, else the project's), read once per request by
 * its layout, its pages' metadata and its share images.
 */
export const portalSite = cache(async (slug: string) => {
  const [brand, project] = await Promise.all([branding({ slug }), prisma.project.findUnique({ where: { slug }, select: { id: true, name: true, portalAccess: true } })]);
  return brand && project ? { brand, project, name: brand.seo.title || project.name } : null;
});

import { SHARE_IMAGE, pageMetadata } from "@/lib/portal-page-metadata";

export { SHARE_IMAGE };

/** A portal page's search listing and link card (lib/portal-page-metadata.ts), for the pages not on the router yet. */
export async function portalPageMetadata(slug: string, page: Parameters<typeof pageMetadata>[2]): Promise<Metadata> {
  const [address, site, home, languages, request] = await Promise.all([portalAddress(slug), portalSite(slug), portalHomePath(slug), pageLanguages(slug), portalLanguage()]);
  return pageMetadata({ address, name: site?.name ?? null, brand: site?.brand ?? null, home, languages }, request, page);
}

/** A page that's for the reader alone (signing in, their account, a link from an email): not for search engines. */
export const PRIVATE_PAGE = { robots: { index: false, follow: false } } satisfies Metadata;

/**
 * An article's or changelog entry's schema.org data for search and answer engines (rich results): a `<script
 * type="application/ld+json">` with its headline, description, canonical address (`path` on the portal's real
 * address, as portalPageMetadata), dates and the portal as publisher, and a `BreadcrumbList` of `breadcrumb` (portal
 * paths, the page last; with steps before it). None on a private portal: callers leave out pages that aren't for search engines or signed-out readers.
 */
export async function portalArticleJsonLd(
  slug: string,
  page: {
    type: "TechArticle" | "BlogPosting";
    title: string;
    description?: string | null;
    path: string;
    published?: Date | null;
    modified?: Date | null;
    breadcrumb?: { name: string; path: string }[];
  },
) {
  const [address, site] = await Promise.all([portalAddress(slug), portalSite(slug)]);
  if (!site || site.project.portalAccess !== "PUBLIC") {
    return null;
  }
  const url = `${address}${page.path}`;
  const data: object[] = [
    {
      "@context": "https://schema.org",
      "@type": page.type,
      headline: page.title,
      ...(page.description && { description: page.description }),
      url,
      mainEntityOfPage: url,
      ...(page.published && { datePublished: page.published.toISOString() }),
      ...((page.modified ?? page.published) && { dateModified: (page.modified ?? page.published)!.toISOString() }),
      publisher: { "@type": "Organization", name: site.name, url: address },
    },
  ];
  // A trail with steps before the page (one with the page alone says nothing).
  if (page.breadcrumb && page.breadcrumb.length > 1) {
    data.push(breadcrumbList(address, page.breadcrumb));
  }
  return jsonLd(data.length === 1 ? data[0]! : data);
}

/**
 * A page's breadcrumb alone, as schema.org data (a collection's page: docs/plan.md L9): `breadcrumb` portal paths, the page
 * last, at the portal's real address. None on a private portal, nor for a trail with the page alone.
 */
export async function portalBreadcrumbJsonLd(slug: string, breadcrumb: { name: string; path: string }[]) {
  const [address, site] = await Promise.all([portalAddress(slug), portalSite(slug)]);
  if (!site || site.project.portalAccess !== "PUBLIC" || breadcrumb.length < 2) {
    return null;
  }
  return jsonLd(breadcrumbList(address, breadcrumb));
}

const breadcrumbList = (address: string, breadcrumb: { name: string; path: string }[]) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: breadcrumb.map((crumb, i) => ({ "@type": "ListItem", position: i + 1, name: crumb.name, item: `${address}${crumb.path}` })),
});

/** schema.org data as a `<script type="application/ld+json">`; `<` as \u003c (still the same JSON), so no name can close the tag. */
const jsonLd = (data: object) =>
  createElement("script", { type: "application/ld+json", dangerouslySetInnerHTML: { __html: JSON.stringify(data).replace(/</g, "\\u003c") } });
