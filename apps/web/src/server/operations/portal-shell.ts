import { prisma } from "@tuti/db";
import { z } from "zod";

import { portalAddress } from "../custom-domains";
import { pageLanguages } from "../language-addresses";
import { mayRead } from "../portal-access";
import { portalHomePath } from "../portal-home";
import { docsHomeIn } from "../portal-labels";
import { branding } from "./branding";
import { defineOperation } from "./define";

/**
 * What a portal shows anyone on its host before they may read it (`access: "portal"`): what a private portal's sign-in
 * page shows a signed-out visitor, and what its pages' search listings and link cards are made from. Its name, branding
 * (Customize), its address and its live languages. Only to someone who may read it (null for anyone else): `home`, the
 * page it opens on (it names a board), and the branding only a reader's pages use. What tells a
 * portal's contents (its boards, collections, what's new) is a `reader` read.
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
    brand: z.unknown(),
    address: z.string(),
    languages: z.object({ default: z.string(), live: z.array(z.string()) }),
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
      // Not what a private portal's sign-in page doesn't show: the docs' sidebar links, home and article actions (Docs is a
      // reader's), and the team's HTML (Custom code), which never goes to someone who may not read the portal.
      // The docs home's words in the page's language where they're translated (docs/plan.md L15).
      brand: brand && (readable ? { ...brand, docsHome: docsHomeIn(brand.docsHome, project.docsHomeTranslations, pageLanguage) } : { ...brand, contentActions: null, customHtml: null, docsHome: null, sidebarLinks: null }),
      address,
      // Live ones only: one being prepared is the team's preview.
      languages: { default: languages!.default, live: languages!.live },
      home: readable ? await portalHomePath(project.slug) : null,
    };
  },
});
