import { prisma } from "@tuti/db";
import type { Metadata } from "next";
import { cache } from "react";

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

import { articleJsonLd, breadcrumbJsonLd, PRIVATE_PAGE, SHARE_IMAGE, pageMetadata } from "@/lib/portal-page-metadata";

export { SHARE_IMAGE };

/** A portal page's search listing and link card (lib/portal-page-metadata.ts), for the pages not on the router yet. */
export async function portalPageMetadata(slug: string, page: Parameters<typeof pageMetadata>[2]): Promise<Metadata> {
  const [address, site, home, languages, request] = await Promise.all([portalAddress(slug), portalSite(slug), portalHomePath(slug), pageLanguages(slug), portalLanguage()]);
  return pageMetadata({ address, name: site?.name ?? null, brand: site?.brand ?? null, home, languages }, request, page);
}

export { PRIVATE_PAGE };

/** An article's or changelog entry's schema.org data (articleJsonLd), for the pages not on the router yet. */
export async function portalArticleJsonLd(slug: string, page: Parameters<typeof articleJsonLd>[1]) {
  const site = await jsonLdSite(slug);
  return site && articleJsonLd(site, page);
}

/** A page's breadcrumb alone, as schema.org data (breadcrumbJsonLd), for the pages not on the router yet. */
export async function portalBreadcrumbJsonLd(slug: string, breadcrumb: { name: string; path: string }[]) {
  const site = await jsonLdSite(slug);
  return site && breadcrumbJsonLd(site, breadcrumb);
}

const jsonLdSite = async (slug: string) => {
  const [address, site] = await Promise.all([portalAddress(slug), portalSite(slug)]);
  return site && { address, name: site.name, public: site.project.portalAccess === "PUBLIC" };
};
