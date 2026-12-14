import { excerpt } from "@tuti/content";
import { prisma } from "@tuti/db";
import { liveDomain, projectWith, textIn } from "@tuti/jobs";
import { SIGNED_OUT } from "@/lib/read-access";

import { customDomainTarget } from "@/lib/custom-domains";
import { appUrl, portalUrl } from "@/lib/hosts";
import { SLUG_PATTERN } from "@/lib/project-slugs";
import { displayDoc } from "@/lib/display-doc";
import { changelogKey } from "@/lib/post-urls";
import { lastingImage } from "@/server/media-urls";
import { inLanguage, reactionCounts } from "@/server/changelog-queries";
import { preferredLanguage } from "@/lib/language-addresses";
import { DEFAULT_LANGUAGE, isLanguage, languageLimit, liveLanguages } from "@tuti/shared";
import { changelogOn, latestAnnounced, latestAnnouncement } from "@/server/operations/changelog-seen";
import { DEFAULT_WIDGET_COLOR, defaultLauncherColor, servedIcon, textColorOn, widgetSettings } from "@/server/operations/widget";

/** Longer than a publish's transaction lasts: see `now` below. */
const PUBLISH_MARGIN_MS = 10_000;

/**
 * For the widget script on customers' sites, read once per page view: when the
 * project's latest announced changelog entry was published (within 30 days), so
 * the launcher can show it's new to this visitor, and how the launcher looks (its
 * name, colour, corner and icon: the chat bubble unless the plan includes picking one;
 * the quick links are the panel's, which reads them itself), and the project's colour scheme (Customize → Branding:
 * light or dark for the button and panel where the site doesn't pick one; "system" is the visitor's).
 * Public and the same for everyone, so any site may read it, without cookies; what
 * a signed-in visitor has seen on other devices comes from /api/widget/seen. A private
 * portal says nothing about its changelog here (no latest), since anyone may ask, only that
 * it's private (`private`): /api/widget/seen tells someone the page signs in who may read it.
 * With the popup on (Settings → Changelog), the latest announcement itself too (`announcement`: its slug, title,
 * a short excerpt, cover and reaction counts, public on the portal too), for the card the script shows by the launcher;
 * whose reactions are whose is /api/widget/seen's.
 */
export async function GET(request: Request) {
  const slug = new URL(request.url).searchParams.get("project") ?? "";
  // Kept apart by the site asking: a browser's copy for the portal isn't reused for the team's site (Get set up counts that one).
  const headers = { "access-control-allow-origin": "*", "cache-control": "public, max-age=60", vary: "Origin" };
  if (!SLUG_PATTERN.test(slug)) {
    return Response.json({ error: "Unknown project" }, { status: 404, headers });
  }
  // A little before the reads: an announcement published while they run, or whose publish hasn't committed yet (it's
  // dated when the publish starts), is after this visit, so the next one shows it. Ignored in those seconds, a card can
  // show once more.
  const now = new Date(Date.now() - PUBLISH_MARGIN_MS).toISOString();
  const [entry, settings, project, forSome] = await Promise.all([
    // Everyone's: an entry for some groups only never lights the launcher here (the answer is the same for everyone).
    latestAnnouncement({ slug, portalAccess: "PUBLIC" }, SIGNED_OUT),
    widgetSettings({ slug }),
    prisma.project.findUnique({ where: { slug }, select: {
        productsOff: true,
        plan: true,
        widgetSeenAt: true,
        portalAccess: true,
        colorScheme: true,
        brandColor: true,
        language: true,
        languages: { select: { code: true, live: true }, orderBy: [{ createdAt: "asc" }, { code: "asc" }] },
        widgetTranslations: true,
      },
    }),
    // The newest announcement for some groups (`groups` below), read alongside.
    latestAnnounced({ project: { slug, portalAccess: "PUBLIC", ...changelogOn }, emailOnly: false, groups: { some: {} } }),
  ]);
  // The launcher's own colour, else the portal's accent (Settings → Branding) where it stands out in light and dark; null
  // otherwise: the loader's brand green, which has a dark-mode shade.
  // The brand green kept as its own (picked while the accent was another colour) is the green's default again, with its shade.
  const fallback = defaultLauncherColor(project?.brandColor ?? null);
  const own = settings?.color === DEFAULT_WIDGET_COLOR && fallback === DEFAULT_WIDGET_COLOR ? null : settings?.color;
  const color = own ?? (fallback === DEFAULT_WIDGET_COLOR ? null : fallback);
  const launcher = settings && {
    label: settings.label,
    color,
    textColor: color && textColorOn(color),
    position: settings.position,
    // Built-in icons by name; an image by its lasting link.
    ...(project && servedIcon(settings, project.plan)),
  };
  // On a site of the team's (not the app or the portal, at Tuti's address or its own domain): the widget
  // is set up (Home's "Get set up"). Once: the domain is only looked up until then. A portal under a
  // path of the team's site (acme.com/portal) shares that site's origin, which counts. Not the portal's own
  // tag (`from=portal`, Customize → Widget), on whatever address the portal is.
  const from = new URL(request.url).searchParams.get("from") === "portal" ? null : siteOrigin(request.headers.get("origin") ?? request.headers.get("referer"));
  if (project && !project.widgetSeenAt && from && from !== appUrl().origin && from !== new URL(portalUrl(slug)).origin && !(await isOwnDomain(slug, from))) {
    await prisma.project.updateMany({ where: { slug, widgetSeenAt: null }, data: { widgetSeenAt: new Date() } });
  }
  // With the support inbox on, the script asks /api/widget/seen about the team's messages to whoever the page signs in.
  // `hidden`: the parts the team turned off (Customize → Widget), which light no dot on the launcher (its panel doesn't
  // lead to them) but still count for the page (Tuti.unseen), which may open them itself. `private`: a portal that isn't
  // public, whose latest announcement /api/widget/seen tells only someone signed in who may read it.
  const latest = entry?.at ?? null;
  // `groups`: a newer announcement is for some reader groups only (not said which, or what): the script asks
  // /api/widget/seen for the newest one the person the page signs in may read, as it does on a private portal.
  const forGroups = !!forSome && (!latest || forSome.at > latest);
  // The popup's card: plain text only (the script puts it in as text), its cover a lasting link to its smallest size.
  // Read only with the popup on: every page load of every site with the widget asks this.
  const card =
    entry && settings?.popup
      ? await prisma.changelogEntry.findUnique({
          where: { id: entry.id },
          select: { id: true, number: true, slug: true, title: true, body: true, content: true, cover: { select: { id: true, status: true, width: true, height: true } } },
        })
      : null;
  // The portal's languages, its default first (`languages`): the script opens the panel at the one the widget's locale picks
  // (docs/plan.md L20), and words its own buttons in it.
  const languages = project && [isLanguage(project.language) ? project.language : DEFAULT_LANGUAGE, ...liveLanguages(project.languages, languageLimit(project.plan))];
  // The card in the language the script asks for (`language`: the widget's locale, or the browser's languages as an
  // Accept-Language list; de-AT is de) where it's one of the portal's live ones and the entry is translated into it (its
  // version there current), else the default language's, as its page (docs/plan.md L17). `lang`: the language its title
  // and excerpt are in, when one was asked for.
  const asked = languages && new URL(request.url).searchParams.get("language");
  const wanted = asked ? preferredLanguage(asked, languages) : null;
  const language = wanted && wanted !== languages?.[0] ? wanted : null;
  const [[shown], counts] = card ? await Promise.all([inLanguage([card], language), reactionCounts([card.id])]) : [[], null];
  // The launcher's label in that language too, where the team's is translated there (docs/plan.md L15), with that language
  // (`lang`, for the panels it names); else as written, saying none (the page's language applies, as before).
  const translatedLabel = launcher && project ? textIn(project.widgetTranslations, language, launcher.label) : null;
  const shownLauncher = launcher && (translatedLabel ? { ...launcher, label: translatedLabel, lang: language! } : launcher);
  const announcement = shown
    ? {
        slug: changelogKey(shown),
        title: shown.title,
        excerpt: excerpt(displayDoc(shown), 200).text.replace(/\s+/g, " "),
        image: lastingImage(shown.cover)?.url ?? null,
        reactions: counts!(shown.id),
        ...(card && asked && languages && { lang: shown.lang ?? languages[0] }),
      }
    : null;
  return Response.json(
    {
      latest: latest?.toISOString() ?? null,
      ...(announcement && { announcement }),
      // When this answer was made (a browser may reuse it for a minute): the script's record of this visit, so an
      // announcement published since counts as new on the next one, even if this page view was told the one before.
      now,
      launcher: shownLauncher,
      // Not while Messages or the inbox is off (Project.productsOff): the widget's Messages refuses then.
      inbox: !!settings?.messages && !!project && !project.productsOff.includes("INBOX"),
      hidden: settings?.hidden ?? [],
      colorScheme: project?.colorScheme ?? "system",
      ...(languages && { languages }),
      ...(project && project.portalAccess !== "PUBLIC" && { private: true }),
      ...(forGroups && { groups: true }),
    },
    { headers },
  );
}

/** CORS preflight, for browsers that send one (e.g. when extensions or proxies add headers). */
export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET",
      "access-control-allow-headers": "*",
      "access-control-max-age": "86400",
    },
  });
}

/**
 * Whether `origin` is the project's live custom domain, read from the database now (not the cached
 * address links use, which a mount on the team's site takes first, and another process may still hold).
 */
async function isOwnDomain(slug: string, origin: string): Promise<boolean> {
  if (!customDomainTarget()) {
    return false;
  }
  const domain = await prisma.customDomain.findFirst({
    where: { hostname: new URL(origin).hostname, project: { slug, ...projectWith("customDomain") }, ...liveDomain },
    select: { hostname: true },
  });
  return domain !== null;
}

/** A request's site (its Origin, or its Referer's origin); null if there isn't one. */
function siteOrigin(header: string | null): string | null {
  try {
    const origin = header ? new URL(header).origin : null;
    // An opaque origin (a browser extension's, a sandboxed frame's) is "null": no site.
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}
