import { prisma, Product } from "@tuti/db";
import { headers } from "next/headers";
import { z } from "zod";

import { portalUrl, resolveHost } from "@/lib/hosts";
import { portalBase } from "@/lib/portal-request";

import { portalAddress, requestTarget, siteMount } from "../custom-domains";
import { pageLanguages } from "../language-addresses";
import { currentReader, mayRead } from "../portal-access";
import { boardNames, docsHomeIn, linksIn } from "../portal-labels";
import { PORTAL_BOARDS } from "../post-visibility";
import { getSession } from "../session";
import { branding } from "./branding";
import { hasUnseenAnnouncement } from "./changelog-seen";
import { defineOperation } from "./define";
import { colorSchemeOutput, fontsOutput, languagesOutput, shown, shownImage } from "./portal-shell";

/** Docs' article actions, all off: what someone who may not read the portal gets in their place. */
const NO_CONTENT_ACTIONS = { menu: false, copyMarkdown: false, chatGpt: false, claude: false, updatedDate: false };

/** One of the team's links, its label in the page's language where it's translated (`lang`: that language). */
const link = z.object({ label: z.string(), url: z.string(), lang: z.string().optional() });

/**
 * Where this request is: the team's own origin, where their HTML may run (their domain, or the site the portal is under;
 * not Tuti's own portal on the app's domain, nor a Tuti address; null anywhere else; only an expectation: TeamHtml checks
 * the page is there), and whether it's under a path of the team's site (`onSite`: its stored theme is the site's too).
 */
async function whereOf(slug: string) {
  const host = (await headers()).get("host");
  if (resolveHost(host).kind === "app") {
    return { ownOrigin: null, onSite: false };
  }
  const mount = (await portalBase()) ? await siteMount(slug) : null;
  if (mount) {
    return { ownOrigin: mount.origin, onSite: true };
  }
  const target = await requestTarget(host);
  return { ownOrigin: target.kind === "portal" && target.customDomain ? `${new URL(portalUrl(slug)).protocol}//${host}` : null, onSite: false };
}

/**
 * What every portal page's frame shows anyone on its address (`access: "portal"`: a private portal's sign-in page too):
 * its name, address and whether it's public (its search listing and share image), its look (Customize), its live
 * languages, whether its own widget is on it, and who's signed in here (their name and picture; their own id, the widget's
 * key for them). To someone who may read it, also its boards (their names in the page's language) and whether an
 * announcement is new to them. The team's HTML (Custom code) only on the team's own origin (`ownOrigin`: their domain or
 * site), the one place the frame runs it: never at a Tuti address, reader or not. Never what only a reader's pages use
 * (Docs' sidebar links, home and article actions) to someone who may not read it.
 */
export const getPortalFrame = defineOperation({
  name: "portal.frame",
  title: "Read the portal's frame",
  summary: "The portal's header, footer and look for anyone on its address: its name, branding, languages, boards and who's signed in.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "portal",
  input: z.object({}),
  output: z.object({
    name: z.string(),
    address: z.string(),
    public: z.boolean(),
    // The portal's look (Customize), as the layout, its metadata and the header and footer use it.
    brand: z
      .object({
        logo: shownImage,
        logoDark: shownImage,
        favicon: shownImage,
        color: z.string().nullable(),
        headerLinks: z.array(link),
        footerLinks: z.array(link),
        poweredBy: z.boolean(),
        contentActions: z.object({ menu: z.boolean(), copyMarkdown: z.boolean(), chatGpt: z.boolean(), claude: z.boolean(), updatedDate: z.boolean() }),
        docsHome: z.object({ title: z.string(), subtitle: z.string(), popular: z.boolean(), lang: z.string().optional() }),
        colorScheme: colorSchemeOutput,
        themeSwitch: z.boolean(),
        logoText: z.string(),
        logoLink: z.string().nullable(),
        sidebarLinks: z.array(link),
        seo: z.object({ title: z.string(), description: z.string() }),
        seoImage: shownImage,
        fonts: fontsOutput,
        customCss: z.string(),
        customHtml: z.string(),
      })
      .nullable(),
    ownOrigin: z.string().nullable(),
    onSite: z.boolean(),
    languages: languagesOutput.nullable(),
    readable: z.boolean(),
    boards: z.array(z.object({ slug: z.string(), name: z.string(), lang: z.string().optional() })),
    newChangelog: z.boolean(),
    // The products the project has switched off (docs/plan.md ST37): the portal has no tab or link for them.
    productsOff: z.array(z.enum(Object.values(Product) as [Product, ...Product[]])),
    you: z.object({ id: z.string(), name: z.string(), image: z.string().nullable() }).nullable(),
    widgetOnPortal: z.boolean(),
  }),
  run: async ({ projectId, pageLanguage }) => {
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        slug: true,
        name: true,
        language: true,
        portalAccess: true,
        widgetOnPortal: true,
        productsOff: true,
        docsHomeTranslations: true,
        navigationTranslations: true,
        boards: { where: PORTAL_BOARDS, orderBy: { createdAt: "asc" }, select: { slug: true, name: true, description: true, translations: true } },
      },
    });
    const [brand, address, languages, readable, session, { ownOrigin, onSite }] = await Promise.all([
      branding({ id: projectId }),
      portalAddress(project.slug),
      pageLanguages(project.slug),
      mayRead(projectId),
      getSession(),
      whereOf(project.slug),
    ]);
    // Only what the browser shows of each board: its other languages' names (some not live yet) stay on the server.
    const named = await boardNames({ language: pageLanguage ?? project.language, defaultLanguage: project.language });
    const off = project.productsOff;
    // None while Feedback is off, nor a changelog that's new while it's off: their pages are missing then (proxy.ts).
    const boards = readable && !off.includes("FEEDBACK") ? project.boards.map(named).map(({ slug, name, lang }) => ({ slug, name, lang })) : [];
    // An announcement they haven't seen anywhere (here, or in the widget on any device).
    const newChangelog = readable && !off.includes("CHANGELOG") && !!session && (await hasUnseenAnnouncement(projectId, session.user.id, await currentReader(projectId)));
    return {
      name: project.name,
      address,
      public: project.portalAccess === "PUBLIC",
      brand: brand && {
        ...brand,
        // Its images as the page shows them: not their uploads' ids.
        logo: shown(brand.logo),
        logoDark: shown(brand.logoDark),
        favicon: shown(brand.favicon),
        seoImage: shown(brand.seoImage),
        // Docs' own (its sidebar links, home and article actions), which a private portal's sign-in page doesn't show: empty.
        // The docs home's words in the page's language where they're translated (docs/plan.md L15).
        docsHome: docsHomeIn(brand.docsHome, project.docsHomeTranslations, pageLanguage),
        // The team's links' labels too (L15).
        headerLinks: linksIn(brand.headerLinks, project.navigationTranslations, pageLanguage),
        footerLinks: linksIn(brand.footerLinks, project.navigationTranslations, pageLanguage),
        sidebarLinks: linksIn(brand.sidebarLinks, project.navigationTranslations, pageLanguage),
        ...(!readable && { contentActions: NO_CONTENT_ACTIONS, docsHome: { title: "", subtitle: "", popular: false }, sidebarLinks: [] }),
        customHtml: ownOrigin ? brand.customHtml : "",
      },
      ownOrigin,
      onSite,
      languages: languages && { default: languages.default, live: languages.live },
      readable,
      boards,
      newChangelog,
      // Which products are off tells what the portal has: only to someone who may read it.
      productsOff: readable ? off : [],
      // Who's signed in here (portal sessions are per host); their own id is the widget's key for them.
      you: session ? { id: session.user.id, name: session.user.name, image: session.user.image ?? null } : null,
      widgetOnPortal: project.widgetOnPortal,
    };
  },
});
