import { toPlainText } from "@tuti/content";
import { prisma } from "@tuti/db";
import { textIn } from "@tuti/jobs";
import { answersEnabled } from "@tuti/shared";
import { z } from "zod";

import { initial } from "@/lib/format";
import { visibleEntry } from "@/lib/reader-groups";

import { aiAvailable } from "../ai-turn";
import { publishedEntries } from "../changelog-queries";
import { articleById, articleNamed, articleTabs, docsContents, listedArticle, lockedForReader, movedArticle, publishedArticle, stillAsked } from "../docs-queries";
import { articleLinkTargets } from "../article-link-targets";
import { searchForReader } from "../docs-search";
import { canActIn } from "../membership";
import { mediaUrls } from "../media-urls";
import { currentReader } from "../portal-access";
import { linksIn } from "../portal-labels";
import { PORTAL_BOARDS } from "../post-visibility";
import { getSession } from "../session";
import { portalReaderHome, suggestedArticles, teamFaces, usualReplyMs, whatsNewSeen } from "../widget-home";
import { type Context, defineOperation } from "./define";
import { askAPerson } from "./docs-escalate";
import { MAX_DOCS_SLUG, shownArticle, shownDocs, shownLocked } from "./docs-portal";
import { widgetSettings } from "./widget";

/** A page's own parts, by name, as it shows them: an internal read, in no spec and no MCP tool, so each is the page's type. */
const parts = (keys: string[]) => z.object(Object.fromEntries(keys.map((key) => [key, z.unknown()])));

/** An address's part (a search, an article's slug or ID, a tab or collection): no NUL, which Postgres can't hold. */
const named = z.string().max(MAX_DOCS_SLUG).refine((text) => !text.includes("\0"));

const slugOf = async (projectId: string) => (await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true } })).slug;

/**
 * The project's slug, and the panel's language where it isn't the project's (its address's, /de/widget): updates read in
 * it where they're translated, as on the portal's changelog (docs/plan.md L17).
 */
async function panelOf({ projectId, pageLanguage }: Context) {
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, language: true } });
  return { slug: project.slug, language: pageLanguage && pageLanguage !== project.language ? pageLanguage : null };
}

/** Whoever's signed in on the portal itself (its session, on its own site) and may act in it: voting, posting, commenting. */
async function portalPerson(projectId: string) {
  const session = await getSession();
  return session && (await canActIn(session.user.id, projectId)) ? session : null;
}

/** The team's faces as the panel shows them: a picture, else an initial, never whose they are (no id, no name). */
const faces = async (projectId: string) => (await teamFaces(projectId)).map(({ name, image }) => ({ initial: initial(name), image }));

/**
 * The widget's panel for whoever may read the portal: the project's name, its first board on the portal (its words for
 * posting), whether there are docs to list, Messages and its AI-first line (on `messages`), the team's settings for the
 * panel (its links, title, greeting and the parts it turned off), the docs' assistant (where the server has AI answers),
 * whoever's signed in on the portal itself (voting, posting, their uploads), and who's on the team (faces, how soon they
 * usually reply: on `tab`s that show Home or Messages). Never anyone's id but the signed-in person's own, the assistant's key for their conversation.
 */
export const getWidgetFrame = defineOperation({
  name: "widget.frame",
  title: "Read the widget's panel",
  summary: "The widget panel's frame for the portal's reader: what it has (boards, docs, messages), the team's settings for it, and who's signed in.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({ tab: z.string().max(20).optional() }),
  output: parts(["name", "board", "docs", "messages", "aiFirst", "settings", "assistant", "signedIn", "uploads", "team"]),
  run: async (context, { tab }) => {
    const { projectId } = context;
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        slug: true,
        name: true,
        // The first board on the portal (a Team only board isn't).
        boards: { where: PORTAL_BOARDS, orderBy: { createdAt: "asc" }, take: 1, select: { slug: true, postButton: true, titlePlaceholder: true, detailsPlaceholder: true } },
        articles: { where: listedArticle, take: 1, select: { id: true } },
        supportInbox: true,
        widgetAiFirst: true,
        widgetTranslations: true,
      },
    });
    // Who's on the team (faces, how soon they reply) only where it shows: Home and Messages. Not a tab that never shows
    // Home (Feedback, What's new, the Help center when there are docs); an unknown one falls back to Home, so it counts.
    const showsTeam = project.supportInbox && tab !== "feedback" && tab !== "whats-new" && !(tab === "docs" && project.articles.length > 0);
    const [settings, person, session, ask, team, replyMs, aiFirst, { language }] = await Promise.all([
      widgetSettings({ id: projectId }),
      portalPerson(projectId),
      answersEnabled() ? getSession() : null,
      answersEnabled() ? askAPerson(project.slug) : null,
      showsTeam ? faces(projectId) : [],
      showsTeam ? usualReplyMs(projectId) : null,
      // Messages' AI first where the AI can answer a new conversation now (aiAvailable): only on Messages, the one tab that uses it.
      tab === "messages" && project.widgetAiFirst ? aiAvailable(projectId) : false,
      panelOf(context),
    ]);
    // The team's words in the panel's language where they're translated (docs/plan.md L15), each marked with it.
    const inPanel = (text: string) => textIn(project.widgetTranslations, language, text);
    return {
      name: project.name,
      board: project.boards[0] ?? null,
      docs: project.articles.length > 0,
      messages: project.supportInbox,
      aiFirst,
      settings: settings && {
        links: linksIn(settings.links, project.widgetTranslations, language),
        title: (settings.title && inPanel(settings.title)) || settings.title,
        greeting: (settings.greeting && inPanel(settings.greeting)) || settings.greeting,
        ...(settings.title && inPanel(settings.title) && { titleLang: language! }),
        ...(settings.greeting && inPanel(settings.greeting) && { greetingLang: language! }),
        hidden: settings.hidden,
      },
      // The key the assistant keeps the signed-in person's conversation under (their own id), and the team's address to ask.
      assistant: answersEnabled() ? { viewer: session?.user.id ?? null, askAPerson: ask } : null,
      signedIn: !!person,
      // Their images in posts and comments: only for the portal's own reader (uploads need its session).
      uploads: person ? await mediaUrls() : null,
      team: { faces: team, replyMs },
    };
  },
});

/**
 * The panel's Home for whoever may read the portal: the latest update they may see (its title, in the panel's language
 * where it's translated, and when), the articles
 * most read lately, what's new to them (seen), and the portal's signed-in reader's first name and their ideas' news.
 */
export const getWidgetHome = defineOperation({
  name: "widget.home",
  title: "Read the widget's Home",
  summary: "The widget's Home for the portal's reader: the latest update, suggested articles, what's new to them and their ideas' news.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({ docs: z.boolean() }),
  output: parts(["latest", "suggested", "seen", "portalReader"]),
  run: async (context, { docs }) => {
    const { projectId } = context;
    const [{ slug, language }, reader, session] = await Promise.all([panelOf(context), currentReader(projectId), getSession()]);
    const [latest, suggested, seen, portalReader] = await Promise.all([
      // None yet: null (the read says every part, filled or not).
      publishedEntries(slug, reader, { take: 1, language }).then(([entry]) => (entry ? { title: entry.title, publishedAt: entry.publishedAt, lang: entry.lang ?? null } : null)),
      docs ? suggestedArticles(slug).then((articles) => articles.map(({ slug, title }) => ({ slug, title }))) : [],
      // The portal's signed-in reader's, on its own site (see widget.whatsNew).
      whatsNewSeen(projectId, session?.user.id ?? null, reader),
      portalReaderHome(projectId),
    ]);
    return { latest, suggested, seen, portalReader };
  },
});

/**
 * What's new in the panel, for whoever may read the portal: the ten newest updates they may see, plus the latest
 * announcement and every one that may be unread to them (what the launcher's dot and Home's "2 new" are about), each as
 * its card shows it (its cover, date, tags, title and first lines, in the panel's language where it's translated); when the latest announcement went out; what's new to
 * them; and whether someone's signed in on the portal itself (only they mark it seen here).
 */
export const getWidgetWhatsNew = defineOperation({
  name: "widget.whatsNew",
  title: "Read the widget's What's new",
  summary: "The widget's What's new for the portal's reader: the latest updates they may see as cards, and which may be new to them.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({}),
  output: parts(["entries", "announcedAt", "seen", "signedIn", "media"]),
  run: async (context) => {
    const { projectId } = context;
    const [{ slug, language }, reader, session] = await Promise.all([panelOf(context), currentReader(projectId), getSession()]);
    const [recent, announced, seen] = await Promise.all([
      publishedEntries(slug, reader, { take: 10, language }),
      prisma.changelogEntry.findFirst({
        where: { projectId, announced: true, publishedAt: { not: null }, ...visibleEntry(reader) },
        orderBy: { publishedAt: "desc" },
        select: { number: true, publishedAt: true },
      }),
      whatsNewSeen(projectId, session?.user.id ?? null, reader),
    ]);
    // The latest announcement and every one that may be unread are always in the list (after newer quiet ones if need be).
    const wanted = new Set([...(announced ? [announced.number] : []), ...seen.fresh.map((entry) => entry.number)]);
    const missing = [...wanted].filter((number) => !recent.some((entry) => entry.number === number));
    const older = missing.length > 0 ? await publishedEntries(slug, reader, { numbers: missing, take: missing.length, language }) : [];
    // Older than the ten newest, so after them; newest first too.
    const entries = [...recent, ...older];
    return {
      entries: entries.map((entry) => ({
        number: entry.number,
        title: entry.title,
        summary: toPlainText(entry.doc).slice(0, 400),
        cover: entry.cover,
        tags: entry.tags,
        sample: entry.sample,
        publishedAt: entry.publishedAt,
        // The language its title and text are in: the panel's where it's translated, else the team's (null).
        lang: entry.lang ?? null,
      })),
      announcedAt: announced?.publishedAt?.toISOString() ?? null,
      seen,
      signedIn: !!session,
      media: await mediaUrls(...entries.map((entry) => entry.cover)),
    };
  },
});

/**
 * The panel's Help center for whoever may read the portal: one article (`article`: its slug in any language, an old slug,
 * or its ID; one locked for them by its title alone; `missing` when there's none they may see), a search's results
 * (`q`: never counted here, the panel counts it from the browser), or the docs a level at a time (the docs' tabs with
 * articles, its collections and articles in none). As the portal's docs give them: never an article's ids, raw text or who
 * may read it.
 */
export const getWidgetDocs = defineOperation({
  name: "widget.docs",
  title: "Read the widget's Help center",
  summary: "The widget's Help center for the portal's reader: an article, a search's results, or the docs' collections.",
  method: "GET",
  internal: true,
  scope: "read",
  access: "reader",
  input: z.object({ q: named.optional(), article: named.optional() }),
  output: parts(["view"]),
  run: async ({ projectId }, { q, article: asked }) => {
    const slug = await slugOf(projectId);
    if (asked) {
      // An article's ID opens it at its slug; another language's slug, or an old slug of one that has since moved, where it is now.
      const byId = await articleById(slug, asked);
      const moved = byId ?? ((await publishedArticle(slug, asked)) ? null : ((await articleNamed(slug, asked))?.slug ?? (await movedArticle(slug, asked))));
      const at = moved ?? asked;
      // One locked for this reader: its title, and what to do.
      const readable = await publishedArticle(slug, at);
      const locked = readable ? null : await lockedForReader(slug, at);
      if (!stillAsked(asked, byId !== null, readable ?? locked)) {
        return { view: { kind: "missing" as const } };
      }
      if (!readable) {
        return { view: { kind: "locked" as const, slug: at, article: shownLocked(locked!) } };
      }
      const [media, links] = await Promise.all([mediaUrls(readable.doc), articleLinkTargets(slug, readable.doc)]);
      return { view: { kind: "article" as const, slug: at, article: shownArticle(readable), media, links } };
    }
    if (q) {
      return { view: { kind: "search" as const, results: await searchForReader(projectId, slug, q, 10, { log: false }) } };
    }
    // The widget lists articles: a tab of API references only isn't one of its tabs.
    const docs = shownDocs(await docsContents(slug));
    return { view: { kind: "list" as const, docs: { ...docs, tabs: articleTabs(docs) } } };
  },
});
