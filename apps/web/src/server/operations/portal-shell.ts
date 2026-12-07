import { prisma } from "@tuti/db";
import { LANGUAGE_CODES } from "@tuti/shared";
import { z } from "zod";

import { PORTAL_FONTS, type PortalFont } from "@/lib/portal-fonts";
import { COLOR_SCHEMES } from "@/lib/portal-look";

import { portalAddress } from "../custom-domains";
import { pageLanguages } from "../language-addresses";
import { mayRead } from "../portal-access";
import { portalHomePath } from "../portal-home";
import { docsHomeIn } from "../portal-labels";
import { branding } from "./branding";
import { defineOperation } from "./define";
import type { BrandImage } from "./branding";

/** An image of the portal's look as its pages show it: a lasting link and its size, not its upload's id. */
export const shownImage = z.object({ url: z.string(), width: z.number().int(), height: z.number().int() }).nullable();
export const shown = (image: BrandImage | null) => image && { url: image.url, width: image.width, height: image.height };
const font = z.enum(PORTAL_FONTS.map(({ id }) => id) as [PortalFont, ...PortalFont[]]).nullable();
/** The portal's fonts for headings and for text (Customize); null for the page's own. */
export const fontsOutput = z.object({ heading: font, body: font });
export const colorSchemeOutput = z.enum(COLOR_SCHEMES);
/** The portal's default language and its live ones. */
export const languagesOutput = z.object({ default: z.enum(LANGUAGE_CODES), live: z.array(z.enum(LANGUAGE_CODES)) });

/**
 * What a portal shows anyone on its host before they may read it (`access: "portal"`): what a private portal's sign-in
 * page shows a signed-out visitor, and what its pages' search listings and link cards are made from. Its name, the
 * branding those pages use (Customize), its address and its live languages. Only to someone who may read it (null for
 * anyone else): `home`, the page it opens on (it names a board), the project's own name, and Docs' home's subtitle. What
 * tells a portal's contents (its boards, collections, what's new) is a `reader` read.
 */
export const getPortalShell = defineOperation({
  name: "portal.shell",
  title: "Read the portal's shell",
  summary: "The portal's name, branding, address and live languages, as anyone on its address sees them before signing in.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "portal",
  input: z.object({}),
  output: z.object({
    name: z.string(),
    projectName: z.string().nullable(),
    // Only what pages read of it through the shell: the widget's look, a page's search listing and link card, and Docs'
    // home's subtitle (a reader's). The frame (portal.frame) has the rest.
    brand: z
      .object({
        color: z.string().nullable(),
        fonts: fontsOutput,
        colorScheme: colorSchemeOutput,
        poweredBy: z.boolean(),
        seo: z.object({ description: z.string() }),
        seoImage: shownImage,
        // The widget's Home header: the logo (and its dark one) and the text beside it.
        logo: shownImage,
        logoDark: shownImage,
        logoText: z.string(),
        docsHome: z.object({ subtitle: z.string() }).nullable(),
      })
      .nullable(),
    address: z.string(),
    languages: languagesOutput,
    home: z.string().nullable(),
  }),
  run: async ({ projectId, pageLanguage }) => {
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, name: true, portalAccess: true, docsHomeTranslations: true } });
    const [brand, address, languages, readable] = await Promise.all([
      branding({ id: projectId }),
      portalAddress(project.slug),
      pageLanguages(project.slug),
      project.portalAccess === "PUBLIC" || mayRead(projectId),
    ]);
    return {
      // As the portal shows it: its SEO title (Customize → SEO) where it has one, else the project's name.
      name: brand?.seo.title || project.name,
      // The project's own name, for sentences that name it ("What's new … in Acme."): a reader's, as the sign-in page
      // shows the SEO title.
      projectName: readable ? project.name : null,
      // What the pages that read the shell show of the look. Docs' home is a reader's (none on a private portal's sign-in
      // page), its subtitle in the page's language where it's translated (docs/plan.md L15).
      brand: brand && {
        color: brand.color,
        fonts: brand.fonts,
        colorScheme: brand.colorScheme,
        poweredBy: brand.poweredBy,
        seo: { description: brand.seo.description },
        seoImage: shown(brand.seoImage),
        logo: shown(brand.logo),
        logoDark: shown(brand.logoDark),
        logoText: brand.logoText,
        docsHome: readable ? { subtitle: docsHomeIn(brand.docsHome, project.docsHomeTranslations, pageLanguage).subtitle } : null,
      },
      address,
      // Live ones only: one being prepared is the team's preview.
      languages: { default: languages!.default, live: languages!.live },
      home: readable ? await portalHomePath(project.slug) : null,
    };
  },
});
