import { toPlainText } from "@tuti/content";
import { ChangelogTag, PostStatus, type Product, prisma } from "@tuti/db";
import { textIn } from "@tuti/jobs";
import { answersEnabled } from "@tuti/shared";
import { cookies } from "next/headers";
import { z } from "zod";

import { initial } from "@/lib/format";
import { messagesOn, WIDGET_PARTS, type WidgetPart } from "@/lib/portal-look";
import { ACTIVE_STATUSES } from "@/lib/post-filters";
import { REACTIONS } from "@/lib/reactions";
import { visibleEntry } from "@/lib/reader-groups";

import { aiAvailable } from "../ai-turn";
import { WIDGET_READER_COOKIE } from "../auth/portal-readers";
import { changelogKey } from "@/lib/post-urls";
import { entryAt, publishedEntries, READER_ORDER } from "../changelog-queries";
import { articleById, articleNamed, articleTabs, type DocsCollection, docsContents, listedArticle, lockedForReader, movedArticle, popularArticles, publishedArticle, stillAsked } from "../docs-queries";
import { articleLinkTargets } from "../article-link-targets";
import { searchForReader } from "../docs-search";
import { canActIn } from "../membership";
import { mediaUrls } from "../media-urls";
import { currentReader } from "../portal-access";
import { linksIn } from "../portal-labels";
import { boardsWithCounts, statusCountsByBoard } from "../post-lists";
import { PORTAL_BOARDS } from "../post-visibility";
import { getSession } from "../session";
import { backAt, portalReaderHome, suggestedArticles, teamFaces, usualReplyMs, whatsNewSeen } from "../widget-home";
import { latestAnnouncement } from "./changelog-seen";
import { type Context, defineOperation } from "./define";
import { productsOff } from "./products";
import { askAPerson } from "./docs-escalate";
import { MAX_DOCS_SLUG } from "./docs-portal";
import { widgetSettings } from "./widget";
import { widgetViewer } from "./widget-panel";

/** Signed links to the images and files shown, by their storage key (mediaUrls); null where the server has no uploads. */
const media = z.record(z.string(), z.string()).nullable();
/** What may be new to them in What's new (whatsNewSeen): the announcements they may not have seen, and up to when they have. */
const seen = z.object({ fresh: z.array(z.object({ slug: z.string(), at: z.iso.datetime() })), seen: z.iso.datetime().nullable() });
/** An update's cover image, as a document of that one image (publishedEntries). */
const cover = z
  .object({
    type: z.literal("doc"),
    content: z.array(z.object({ type: z.literal("image"), attrs: z.object({ mediaId: z.string(), w: z.number(), h: z.number(), alt: z.string() }) })),
  })
  .nullable();
/** The language a text is in where it's a translation into the panel's; null: the team's. */
const lang = z.string().nullable();
/** A docs article as a link: its slug and title, or its title alone with a lock. */
// `lang` and `own`: its title's language and its slug where it's translated into the page's (DocsArticleLink).
const articleLink = z.object({ slug: z.string(), title: z.string(), locked: z.literal(true).optional(), lang: z.string().optional(), own: z.string().optional() });
/** A collection as the panel lists it (DocsCollection, without `sample`): what's in it, or its name with a lock. */
const collection = z.object({
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  icon: z.string().nullable(),
  articles: z.array(articleLink),
  get collections() {
    return z.array(collection);
  },
  locked: z.literal(true).optional(),
  lang: z.string().optional(),
});
/** An article's collection, where it has one. */
const inCollection = z.object({ slug: z.string(), name: z.string() }).nullable();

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

/** The panel's part each product is: an off product's part goes from the panel (docs/plan.md ST38). */
const PART_OF: Record<Product, WidgetPart> = { FEEDBACK: "feedback", HELP_CENTER: "docs", INBOX: "messages", CHANGELOG: "whatsNew" };

/**
 * Whether the panel has Messages: on in the widget, and its product not off. Only then does the panel show who's on the
 * team (their faces), on Home and Messages, and an article's writer's face.
 */
const panelMessages = (project: Parameters<typeof messagesOn>[0] & { productsOff: Product[] }) =>
  messagesOn(project) && !project.productsOff.some((product) => PART_OF[product] === "messages");

/** The team's faces as the panel shows them: a picture, else an initial, never whose they are (no id, no name). */
const faces = async (projectId: string) => (await teamFaces(projectId)).map(({ name, image }) => ({ initial: initial(name), image }));

/**
 * The widget's panel for whoever may read the portal: the project's name, its first board on the portal (its words for
 * posting) and every board they see (Feedback's switcher: each with its count and words), whether there are docs to list, Messages and its AI-first line (on `messages`), the team's settings for the
 * panel (its links, title, greeting and the parts it turned off), the docs' assistant (where the server has AI answers),
 * whoever's signed in on the portal itself (voting, posting, their uploads), and who's on the team (faces, how soon they
 * usually reply: on `tab`s that show Home or Messages). Never anyone's id but the signed-in person's own, the key their tab keeps their conversation with the assistant and their unsent messages under.
 * An off product's part (Project.productsOff) is `off`, and its board, docs or Messages read as none: it goes from the panel,
 * its tab, Home's way into it and an address opening it alike, where a part the team only hid can still be opened by the page.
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
  output: z.object({
    name: z.string(),
    board: z.object({ slug: z.string(), postButton: z.string().nullable(), titlePlaceholder: z.string().nullable(), detailsPlaceholder: z.string().nullable() }).nullable(),
    /**
     * Every board the reader sees, oldest first: its name (in the panel's language where it's translated, `lang`), how many
     * of its ideas they see aren't done yet, and its own words for posting (null: the defaults). None where Feedback is off.
     */
    boards: z
      .array(
        z.object({
          slug: z.string(),
          name: z.string(),
          lang: z.string().optional(),
          count: z.number().int(),
          /** How many of its ideas they see are in each status (none for a status without any): the status filter's counts. */
          statuses: z.array(z.object({ status: z.enum(PostStatus), count: z.number().int() })),
          postButton: z.string().nullable(),
          titlePlaceholder: z.string().nullable(),
          detailsPlaceholder: z.string().nullable(),
        }),
      ),
    docs: z.boolean(),
    messages: z.boolean(),
    off: z.array(z.enum(WIDGET_PARTS)),
    aiFirst: z.boolean(),
    settings: z
      .object({
        links: z.array(z.object({ label: z.string(), url: z.string(), lang: z.string().optional() })),
        title: z.string(),
        greeting: z.string(),
        titleLang: z.string().optional(),
        greetingLang: z.string().optional(),
        hidden: z.array(z.enum(WIDGET_PARTS)),
      })
      .nullable(),
    assistant: z.object({ viewer: z.string().nullable(), askAPerson: z.object({ email: z.string() }).nullable() }).nullable(),
    signedIn: z.boolean(),
    /** The signed-in person's own id: what they wrote and couldn't send is kept in their tab under it (Messages). */
    reader: z.string().nullable(),
    /** The request came with the widget's reader cookie (its person's, still good or not): this may be theirs. */
    cookie: z.boolean(),
    uploads: media,
    team: z.object({
      faces: z.array(z.object({ initial: z.string(), image: z.string().nullable() })),
      replyMs: z.number().nullable(),
      // Outside office hours, when the team is back (ISO 8601), said in place of the usual reply time; null while it's in.
      backAt: z.string().nullable(),
    }),
  }),
  run: async (context, { tab }) => {
    const { projectId } = context;
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        slug: true,
        name: true,
        // The first board on the portal (a Team only board isn't).
        boards: { where: PORTAL_BOARDS, orderBy: { createdAt: "asc" }, take: 1, select: { slug: true, postButton: true, titlePlaceholder: true, detailsPlaceholder: true } },
        // In an index's order: with none given Prisma asks for them by id, and Postgres may read every project's.
        articles: { where: listedArticle, orderBy: { slug: "asc" }, take: 1, select: { id: true } },
        supportInbox: true,
        widgetHidden: true,
        widgetAiFirst: true,
        widgetTranslations: true,
        productsOff: true,
        language: true,
      },
    });
    const off = WIDGET_PARTS.filter((part) => project.productsOff.some((product) => PART_OF[product] === part));
    const docs = project.articles.length > 0 && !off.includes("docs");
    const messages = panelMessages(project);
    // Who's on the team (faces, how soon they reply) only where it shows: Home and Messages. Not a tab that never shows
    // Home (Feedback, Updates, the Help center when there are docs); an unknown one, or an off product's, falls back to
    // Home, so it counts.
    const showsTeam =
      messages &&
      !(tab === "feedback" && !off.includes("feedback")) &&
      !(tab === "whats-new" && !off.includes("whatsNew")) &&
      !(tab === "docs" && docs);
    const [settings, person, session, ask, team, replyMs, away, aiFirst, { language }, boards] = await Promise.all([
      widgetSettings({ id: projectId }),
      portalPerson(projectId),
      answersEnabled() ? getSession() : null,
      answersEnabled() ? askAPerson(project.slug) : null,
      showsTeam ? faces(projectId) : [],
      showsTeam ? usualReplyMs(projectId) : null,
      showsTeam ? backAt(projectId) : null,
      // Messages' AI first where the AI can answer a new conversation now (aiAvailable): only on Messages, the one tab that uses it.
      tab === "messages" && messages && project.widgetAiFirst ? aiAvailable(projectId) : false,
      panelOf(context),
      // The boards only where they show: Feedback.
      tab !== "feedback" || off.includes("feedback")
        ? []
        : widgetViewer(context.actor, projectId).then(async (viewer) => {
            const boards = await boardsWithCounts(projectId, viewer, { language: context.pageLanguage ?? project.language, defaultLanguage: project.language });
            const statuses = await statusCountsByBoard(boards.map(({ id }) => id), viewer);
            return boards.map((board) => ({ ...board, statuses: statuses(board.id) }));
          }),
    ]);
    // The team's words in the panel's language where they're translated (docs/plan.md L15), each marked with it.
    const inPanel = (text: string) => textIn(project.widgetTranslations, language, text);
    return {
      name: project.name,
      board: off.includes("feedback") ? null : (project.boards[0] ?? null),
      boards: boards.map(({ slug, name, lang, statuses, postButton, titlePlaceholder, detailsPlaceholder }) => ({
        slug,
        name,
        lang,
        // From the same read as `statuses`, so the two always add up (an idea done in between isn't in one and not the other).
        count: statuses.reduce((sum, its) => sum + (ACTIVE_STATUSES.includes(its.status) ? its.count : 0), 0),
        statuses,
        postButton,
        titlePlaceholder,
        detailsPlaceholder,
      })),
      docs,
      messages,
      off,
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
      reader: person?.user.id ?? null,
      cookie: (await cookies()).has(WIDGET_READER_COOKIE),
      // Their images in posts and comments: only for the portal's own reader (uploads need its session).
      uploads: person ? await mediaUrls() : null,
      team: { faces: team, replyMs, backAt: away },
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
  output: z.object({
    // Its cover too (as What's new's card has it), with `media`'s links to it; its slug opens it (and says whether it's new).
    latest: z.object({ slug: z.string(), title: z.string(), publishedAt: z.iso.datetime(), lang, cover }).nullable(),
    media,
    // `lang`: its title's language where it's translated into the page's.
    suggested: z.array(z.object({ slug: z.string(), title: z.string(), lang: z.string().optional() })),
    seen,
    portalReader: z
      .object({
        name: z.string().nullable(),
        news: z.array(z.object({ title: z.string(), number: z.number(), status: z.enum(PostStatus), voteCount: z.number(), href: z.string(), at: z.iso.datetime() })),
      })
      .nullable(),
  }),
  run: async (context, { docs }) => {
    const { projectId } = context;
    const [{ slug, language }, reader, session, off] = await Promise.all([panelOf(context), currentReader(projectId), getSession(), productsOff(projectId)]);
    // Home spans the products: an off one's part is empty (Project.productsOff), as its own reads refuse then.
    const [latest, suggested, seen, portalReader] = await Promise.all([
      // None yet: null (the read says every part, filled or not).
      off.includes("CHANGELOG")
        ? null
        : publishedEntries(slug, reader, { take: 1, language }).then(([entry]) =>
            entry ? { slug: entry.slug, title: entry.title, publishedAt: entry.publishedAt, lang: entry.lang ?? null, cover: entry.cover } : null,
          ),
      docs && !off.includes("HELP_CENTER") ? suggestedArticles(slug).then((articles) => articles.map(({ slug, title, lang }) => ({ slug, title, ...(lang && { lang }) }))) : [],
      // The portal's signed-in reader's, on its own site (see widget.whatsNew).
      whatsNewSeen(projectId, session?.user.id ?? null, reader),
      portalReaderHome(projectId),
    ]);
    return { latest, suggested, seen, portalReader, media: latest?.cover ? await mediaUrls(latest.cover) : null };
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
  output: z.object({
    entries: z.array(
      z.object({
        // Its address's last part (changelogPath): its card opens it by it.
        slug: z.string(),
        title: z.string(),
        summary: z.string(),
        cover,
        tags: z.array(z.enum(ChangelogTag)),
        sample: z.boolean(),
        publishedAt: z.iso.datetime(),
        lang,
        // Its reactions (its card shows them), and the reader's own.
        reactions: z.record(z.enum(REACTIONS), z.number().int()),
        reacted: z.array(z.enum(REACTIONS)),
      }),
    ),
    announcedAt: z.iso.datetime().nullable(),
    seen,
    signedIn: z.boolean(),
    // Whether the portal's signed-in reader may react here (as changelog.portalEntry's `commenter`).
    reacter: z.boolean(),
    media,
  }),
  run: async (context) => {
    const { projectId } = context;
    const [{ slug, language }, reader, session] = await Promise.all([panelOf(context), currentReader(projectId), getSession()]);
    const userId = context.actor.kind === "user" ? context.actor.userId : undefined;
    const [recent, announced, seen, reacter] = await Promise.all([
      publishedEntries(slug, reader, { take: 10, language, userId }),
      // The latest that went out lately (a backdated one by when it went out), else the latest by date.
      latestAnnouncement({ id: projectId }, reader).then(
        async (fresh) =>
          fresh ??
          prisma.changelogEntry
            .findFirst({ where: { projectId, announced: true, publishedAt: { not: null }, ...visibleEntry(reader) }, orderBy: READER_ORDER, select: { number: true, slug: true, publishedAt: true } })
            .then((entry) => entry && { ...entry, at: entry.publishedAt! }),
      ),
      whatsNewSeen(projectId, session?.user.id ?? null, reader),
      userId ? canActIn(userId, projectId) : false,
    ]);
    // The latest announcement and every one that may be unread are always in the list (after newer quiet ones if need be).
    const wanted = new Set([...(announced ? [changelogKey(announced)] : []), ...seen.fresh.map((entry) => entry.slug)]);
    const missing = [...wanted].filter((key) => !recent.some((entry) => entry.slug === key));
    const older =
      missing.length > 0
        ? await publishedEntries(slug, reader, { at: { OR: missing.map((key) => entryAt(key) ?? { id: "" }) }, take: missing.length, language, userId })
        : [];
    // Older than the ten newest, so after them; newest first too.
    const entries = [...recent, ...older];
    return {
      entries: entries.map((entry) => ({
        slug: entry.slug,
        title: entry.title,
        summary: toPlainText(entry.doc).slice(0, 400),
        cover: entry.cover,
        tags: entry.tags,
        sample: entry.sample,
        publishedAt: entry.publishedAt,
        // The language its title and text are in: the panel's where it's translated, else the team's (null).
        lang: entry.lang ?? null,
        reactions: entry.reactions,
        reacted: entry.reacted,
      })),
      announcedAt: announced?.at.toISOString() ?? null,
      seen,
      signedIn: !!session,
      reacter,
      media: await mediaUrls(...entries.map((entry) => entry.cover)),
    };
  },
});

/**
 * The panel's Help center for whoever may read the portal: one article (`article`: its slug in any language, an old slug,
 * or its ID; one locked for them by its title alone; `missing` when there's none they may see), a search's results
 * (`q`: never counted here, the panel counts it from the browser), or the docs a level at a time (the docs' tabs with
 * articles, its collections and articles in none, and the most read of them lately: popularArticles). As the portal's docs give them: never an article's ids, raw text or who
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
  output: z.object({
    view: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("missing") }),
      z.object({
        kind: z.literal("locked"),
        slug: z.string(),
        article: z.object({ title: z.string(), language: lang, untranslated: z.boolean(), collection: inCollection, signedIn: z.boolean() }),
      }),
      z.object({
        kind: z.literal("article"),
        slug: z.string(),
        article: z.object({
          title: z.string(),
          language: lang,
          untranslated: z.boolean(),
          collection: inCollection,
          doc: z.record(z.string(), z.unknown()),
          // When changes to it last went live, as its portal page's "Updated" (none where the team hides it), and the face
          // of who wrote it while they're on the team and the panel has Messages (as the team's faces, panelMessages: never whose).
          updatedAt: z.iso.datetime().nullable().optional(),
          author: z.object({ initial: z.string(), image: z.string().nullable() }).nullable().optional(),
        }),
        media,
        // Where its links to the portal's other articles go (articleLinkTargets), with their previews.
        links: z.object({
          addresses: z.array(z.string()),
          articles: z.record(
            z.string(),
            z.object({ slug: z.string(), preview: z.object({ title: z.string(), description: z.string(), collection: z.string().nullable() }) }).nullable(),
          ),
        }),
      }),
      z.object({
        kind: z.literal("search"),
        results: z.array(z.object({ slug: z.string(), title: z.string(), snippet: z.string(), locked: z.literal(true).optional(), lang: z.string().optional() })),
      }),
      z.object({
        kind: z.literal("list"),
        docs: z.object({
          collections: z.array(collection),
          uncollected: z.array(articleLink),
          tabs: z.array(
            z.object({
              slug: z.string(),
              name: z.string(),
              collections: z.array(collection),
              uncollected: z.array(articleLink),
              locked: z.literal(true).optional(),
              lang: z.string().optional(),
              // Its most read lately (as `popular`, for its articles).
              popular: z.array(articleLink),
            }),
          ),
          signedIn: z.boolean(),
        }),
        // The most read lately that this reader may open (the docs home's Popular articles), where the team shows them;
        // with tabs, each tab's own instead.
        popular: z.array(articleLink),
      }),
    ]),
  }),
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
        const { title, language, untranslated, collection, signedIn } = locked!;
        return { view: { kind: "locked" as const, slug: at, article: { title, language, untranslated, collection, signedIn } } };
      }
      const [media, links, made, project] = await Promise.all([
        mediaUrls(readable.doc),
        articleLinkTargets(slug, readable.doc),
        prisma.article.findUnique({ where: { projectId_publicId: { projectId, publicId: readable.publicId } }, select: { createdById: true } }),
        prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { articleUpdatedDate: true, supportInbox: true, widgetHidden: true, productsOff: true } }),
      ]);
      // Its writer's face only where the panel shows the team's (panelMessages).
      const writer = made?.createdById && panelMessages(project)
        ? await prisma.teamMember.findUnique({ where: { projectId_userId: { projectId, userId: made.createdById } }, select: { user: { select: { name: true, image: true } } } })
        : null;
      const { title, language, untranslated, collection, doc } = readable;
      const updatedAt = project.articleUpdatedDate ? (readable.updatedAt?.toISOString() ?? null) : null;
      const author = writer ? { initial: initial(writer.user.name), image: writer.user.image } : null;
      return { view: { kind: "article" as const, slug: at, article: { title, language, untranslated, collection, doc, updatedAt, author }, media, links } };
    }
    if (q) {
      return { view: { kind: "search" as const, results: await searchForReader(projectId, slug, q, 10, { log: false }) } };
    }
    // The widget lists articles: a tab of API references only isn't one of its tabs, and it links none.
    const docs = await docsContents(slug);
    // Each collection once: a tab's are the same objects as the top level's, which is how findCollection finds its tab.
    const shown = new Map(docs.collections.map((collection) => [collection, listed(collection)]));
    // Popular articles where the team shows them (Settings → Help center), per tab as on the portal: none in a locked one.
    const { docsPopular } = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { docsPopular: true } });
    const popularIn = async (view: Parameters<typeof popularArticles>[1]) => (docsPopular ? popularArticles(slug, view) : []);
    const tabs = await Promise.all(
      articleTabs(docs).map(async ({ slug, name, collections, uncollected, locked, lang }) => ({
        slug,
        name,
        collections: collections.map((collection) => shown.get(collection) ?? listed(collection)),
        uncollected,
        locked,
        lang,
        popular: await popularIn({ collections, uncollected }),
      })),
    );
    const popular = tabs.length > 0 ? [] : await popularIn(docs);
    return { view: { kind: "list" as const, docs: { collections: [...shown.values()], uncollected: docs.uncollected, tabs, signedIn: docs.signedIn }, popular } };
  },
});

/** A collection as the panel lists it, and the ones in it: whether it's sample content isn't shown there. */
const listed = ({ slug, name, description, icon, articles, collections, locked, lang }: DocsCollection): DocsCollection => ({
  slug,
  name,
  description,
  icon,
  articles,
  collections: collections.map(listed),
  locked,
  lang,
});
