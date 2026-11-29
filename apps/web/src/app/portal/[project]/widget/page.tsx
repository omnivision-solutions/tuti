import { TrpcProvider } from "@/components/trpc";
import { prisma } from "@tuti/db";
import { BookOpenIcon, ChevronRightIcon, FileTextIcon, HouseIcon, LightbulbIcon, MegaphoneIcon, MessageCircleIcon, SearchIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { BackLink } from "@/components/back-link";
import { ChangelogEntryView } from "@/components/changelog-entry";
import { TagBadge } from "@/components/changelog-tag";
import { PoweredByTuti } from "@/components/portal-look";
import { PORTAL_FONT_CLASSES } from "@/components/portal-fonts";
import { SampleBadge } from "@/components/sample-badge";
import { DocsAssistantProvider } from "@/components/docs-assistant";
import { PortalBaseProvider } from "@/components/portal-base";
import { ChangelogSeen } from "@/components/changelog-seen";
import { EmptyState } from "@/components/empty-state";
import { WidgetClose } from "@/components/widget-close";
import { WidgetReactions } from "@/components/widget-reactions";
import { WidgetComment, WidgetComments } from "@/components/widget-comments";
import { CommentList } from "@/components/comments";
import { COMMENTS_HEADING } from "@/lib/comment-threads";
import { displayDoc } from "@/server/content";
import { mediaStorage } from "@tuti/shared/storage";
import { WidgetThemeScript } from "@/components/widget-theme-script";
import { WidgetFeedback } from "@/components/widget-feedback";
import { WidgetGreeting, WidgetHomeVisitor, WidgetIdeaNews } from "@/components/widget-home";
import { WidgetDocs } from "@/components/widget-docs";
import { WidgetLocked } from "@/components/widget-locked";
import { WidgetBodyFonts, WidgetLookProvider, WidgetPart, WidgetQuickLinks, WidgetTitle } from "@/components/widget-look";
import { WidgetMessages } from "@/components/widget-messages";
import { UnreadCount, UnreadDot, WidgetUnread } from "@/components/widget-whats-new";
import { widgetHeaderStyle } from "@/lib/colors";
import { appUrl } from "@/lib/hosts";
import { withBase } from "@/lib/portal-base";
import { portalFontStyle } from "@/lib/portal-fonts";
import { WIDGET_ROW, WIDGET_TILE } from "@/lib/portal-look";
import { cn } from "@/lib/utils";
import { docsHref } from "@/lib/widget-docs";
import { publishedEntries } from "@/server/changelog-queries";
import { aiAvailable } from "@/server/ai-turn";
import { listedArticle } from "@/server/docs-queries";
import { brandCss, branding } from "@/server/operations/branding";
import { MAX_POST_TITLE } from "@/server/operations/create";
import { askAPerson } from "@/server/operations/docs-escalate";
import { widgetSettings } from "@/server/operations/widget";
import { unlessForbidden } from "@/server/trpc/server";
import { canActIn } from "@/server/membership";
import { currentReader, mayRead } from "@/server/portal-access";
import { visibleEntry } from "@/lib/reader-groups";
import { portalBase, portalHref, portalLanguage, portalLinkBase, portalLinks, teamLanguage } from "@/server/portal-base";
import { pageLanguages } from "@/server/language-addresses";
import { pageTranslator } from "@/server/portal-language";
import { PortalIntl } from "@/components/portal-language";
import { withLanguage } from "@/lib/language-addresses";
import { answersEnabled, DEFAULT_LANGUAGE } from "@tuti/shared";
import { MESSAGES } from "@tuti/shared/messages";
import { getSession } from "@/server/session";
import { portalReaderHome, suggestedArticles, teamFaces, usualReplyMs, whatsNewSeen } from "@/server/widget-home";
import { mediaUrls } from "@/server/media-urls";
import { Avatar, AvatarFallback, AvatarGroup, AvatarImage } from "@/components/ui/avatar";
import { boardTexts } from "@/lib/board-texts";
import { formatDate, initial, replyTimeUnit, timeAgo } from "@/lib/format";
import { RichText } from "@tuti/content/react";
import { toPlainText } from "@tuti/content";
import { PORTAL_BOARDS } from "@/server/post-visibility";

export const metadata: Metadata = { robots: { index: false } };

/**
 * The panel's tabs, in the order of the bar at its bottom. Docs is "Help center" here (inside a product,
 * people look for help); the portal's part stays Docs.
 */
const TABS = [
  { tab: "home", href: "/widget", name: "home", Icon: HouseIcon },
  { tab: "feedback", href: "/widget?tab=feedback", name: "feedback", Icon: LightbulbIcon },
  { tab: "docs", href: "/widget?tab=docs", name: "helpCenter", Icon: BookOpenIcon },
  { tab: "messages", href: "/widget?tab=messages", name: "messages", Icon: MessageCircleIcon },
] as const;

/**
 * What the widget script shows in its iframe on customers' sites: a home with a way into each
 * part (and the changelog, What's new, which opens from it), feedback, the docs (once they have
 * articles) and messages with the team.
 * The panel's own frame: a header, the tab's content scrolling under it, the tabs at the bottom and
 * "Powered by tuti" (unless the project may hide it). Outside the portal's (site) layout; the only
 * page that other sites may frame (see proxy.ts). Links that leave it open a new tab.
 */
export default async function WidgetPage(props: PageProps<"/portal/[project]/widget">) {
  const [{ project: slug }, { tab: tabParam, q, article, docsTab, collection, title, display, entry }] = await Promise.all([props.params, props.searchParams]);
  const [project, settings, brand, base, languages, { language: addressLanguage, prefix }] = await Promise.all([
    prisma.project.findUnique({
      where: { slug },
      select: {
        id: true,
        name: true,
        // The first board on the portal (a Team only board isn't).
        boards: { where: PORTAL_BOARDS, orderBy: { createdAt: "asc" }, take: 1, select: { slug: true, postButton: true, titlePlaceholder: true, detailsPlaceholder: true } },
        articles: { where: listedArticle, take: 1, select: { id: true } },
        supportInbox: true,
        widgetAiFirst: true,
      },
    }),
    widgetSettings({ slug }),
    branding({ slug }),
    portalBase(),
    pageLanguages(slug),
    portalLanguage(),
  ]);
  if (!project || !settings || !brand) {
    notFound();
  }
  // The panel's language (docs/plan.md, Languages): its address's (/de/widget; L20's locale picks the address), else the
  // default's, as the portal's pages. Its own words follow it; the team's keep their own (L3).
  const language = addressLanguage ?? languages?.default ?? DEFAULT_LANGUAGE;
  const { t } = await pageTranslator("widget");
  const intl = (children: React.ReactNode) => (
    <PortalIntl language={language} teamLanguage={languages?.default ?? DEFAULT_LANGUAGE} messages={MESSAGES[language]}>
      {children}
    </PortalIntl>
  );
  // The portal's accent colour; the logo and links are the portal header's, which the panel doesn't have.
  const css = brandCss(brand.color);
  // The portal's tokens (globals.css: lines, greys, cards, controls' `portal:` look) and its fonts (else Inter), on the panel.
  const fonts = portalFontStyle(brand.fonts);
  const look = { "data-portal-look": true, style: fonts as React.CSSProperties };
  // A private portal shows nothing until whoever's here may read it (see portal-access.ts).
  if (!(await mayRead(project.id))) {
    return (
      <PortalBaseProvider base={base} slug={slug} prefix={prefix}>
        {/* Its sign-in (WidgetLocked: widgetSession.signIn) goes through /api/trpc. */}
        <TrpcProvider base={base}>
        {intl(
        <main {...look} className={cn("flex min-h-dvh flex-col gap-4 bg-card p-4", PORTAL_FONT_CLASSES)}>
          <WidgetThemeScript scheme={brand.colorScheme} />
          <WidgetBodyFonts style={fonts} />
          {css && <style>{css}</style>}
          <div className="flex justify-end">
            <WidgetClose inline={display === "inline"} />
          </div>
          <WidgetLocked />
        </main>,
        )}
        </TrpcProvider>
      </PortalBaseProvider>
    );
  }
  // Docs once an article is listed, or when asked for one (Tuti.open({ article }) may open an unlisted one).
  const hasDocs = project.articles.length > 0 || (tabParam === "docs" && typeof article === "string");
  const tabs = TABS.filter(({ tab }) => (tab !== "docs" || hasDocs) && (tab !== "messages" || project.supportInbox));
  // What's new isn't a tab: Home opens it (so does `?tab=whats-new`, from Tuti.open and inline mounts), with Home lit in the bar.
  const whatsNew = tabParam === "whats-new";
  const tab = tabs.find(({ tab }) => tab === tabParam)?.tab ?? "home";
  // The docs' assistant, in the panel, when the server has AI answers (asked from the Help center, Messages, and the page
  // around the panel: the portal's Ask AI).
  const session = answersEnabled() ? await getSession() : null;
  const assistant = answersEnabled()
    ? {
        projectName: project.name,
        viewer: session?.user.id ?? null,
        // "Post this as feedback" opens the Feedback tab, with the question as the title (unless the team turned Feedback off).
        feedbackPath: project.boards.length > 0 && !settings.hidden.includes("feedback") ? "/widget?tab=feedback" : null,
        askAPerson: await askAPerson(slug),
      }
    : null;
  // Messages' AI first (Settings → Workflows) where the AI can answer a new conversation now, as the server decides
  // (aiAvailable): its first line says so. Only worked out on Messages, the one tab that uses it.
  const aiFirst = tab === "messages" && project.widgetAiFirst && (await aiAvailable(project.id));

  return (
    <PortalBaseProvider base={base} slug={slug} prefix={prefix}>
      {/* What the widget saves or uploads goes through /api/trpc (a signed-in reader's images in posts and comments). */}
      <TrpcProvider base={base}>
      {intl(
      <WithAssistant assistant={assistant}>
      <WidgetHomeVisitor projectSlug={slug} enabled={tab === "home" && !whatsNew} portalReader={tab === "home" && !whatsNew ? await portalReaderHome(project.id) : null}>
      <WidgetLookProvider saved={{ links: settings.links, title: settings.title, greeting: settings.greeting, hidden: settings.hidden }} appOrigin={appUrl().origin}>
    <main {...look} className={cn("flex h-dvh flex-col bg-card", PORTAL_FONT_CLASSES)}>
      {/* First, before anything shows. */}
      <WidgetThemeScript scheme={brand.colorScheme} />
      <WidgetBodyFonts style={fonts} />
      {css && <style>{css}</style>}
      <header style={widgetHeaderStyle(brand.color)} className={cn("flex flex-col gap-5 px-4 py-2", tab === "home" && !whatsNew && "pb-6")}>
        <div className="flex items-center justify-between gap-2">
          {/* Not a heading: an article in Docs has the page's. */}
          <p className="truncate font-heading text-base font-semibold">{whatsNew ? t("whatsNew") : tab === "home" ? project.name : t(TABS.find(({ tab: key }) => key === tab)!.name)}</p>
          {/* In the header's text colour: the page's focus ring is the project's colour, the header's too. */}
          <WidgetClose
            inline={display === "inline"}
            className="text-current hover:bg-current/15 hover:text-current focus-visible:border-current focus-visible:ring-current/50"
          />
        </div>
        {tab === "home" && !whatsNew && (
          <div className="flex flex-col gap-1">
            <WidgetGreeting />
            <WidgetTitle />
          </div>
        )}
      </header>
      {/* What scrolls (a conversation scrolls itself to its newest message here). Each view (a tab, What's new, an
          update opened from it, an article, from another's link too) starts at its top: the same element would keep the
          scroll from the one before. */}
      <div
        key={
          whatsNew
            ? `whats-new-${typeof entry === "string" ? entry : ""}`
            : tab === "docs" && typeof article === "string"
              ? `docs-${article}`
              : tab
        }
        data-widget-scroll className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
        {tab === "home" && !whatsNew && (
          <Home
            projectId={project.id}
            slug={slug}
            messages={project.supportInbox}
            docs={hasDocs}
            feedback={project.boards.length > 0}
          />
        )}
        {whatsNew &&
          (typeof entry === "string" && /^[1-9]\d{0,8}$/.test(entry) ? (
            <WhatsNewEntry projectId={project.id} slug={slug} number={Number(entry)} />
          ) : (
            <WhatsNew projectId={project.id} slug={slug} />
          ))}
        {tab === "docs" && (
          <WidgetDocs
            projectId={project.id}
            projectSlug={slug}
            query={typeof q === "string" ? q.trim().slice(0, 200) : ""}
            article={typeof article === "string" ? article : undefined}
            docsTab={typeof docsTab === "string" ? docsTab : undefined}
            collection={typeof collection === "string" ? collection : undefined}
          />
        )}
        {tab === "messages" && <Messages projectId={project.id} projectName={project.name} slug={slug} aiFirst={aiFirst} />}
        {tab === "feedback" && (
          <Feedback slug={slug} projectId={project.id} board={project.boards[0]} title={typeof title === "string" ? title.slice(0, MAX_POST_TITLE) : undefined} />
        )}
      </div>
      <footer className="flex flex-col gap-1 border-t pb-2">
        <nav aria-label={t("nav")} className="flex">
          {tabs.map(({ tab: key, href, name, Icon }) => {
            const active = key === tab;
            const link = (
              <Link
                key={key}
                href={withBase(base, withLanguage(prefix, href))}
                // In What's new, Home is lit as its section, not the page they're on.
                aria-current={active ? (whatsNew ? "true" : "page") : undefined}
                className={cn(
                  "group flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 pt-1.5 pb-1 text-xs transition-colors",
                  active ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {/* The open tab: a neutral pill behind its icon (the accent is the header's). */}
                <span className={cn("grid h-7 w-11 place-items-center rounded-full transition-colors", active ? "bg-accent" : "group-hover:bg-muted")}>
                  <Icon aria-hidden className="size-5" />
                </span>
                <span className="max-w-full truncate">{t(name)}</span>
              </Link>
            );
            // Home is always there; the others unless the team turned them off.
            return key === "home" ? link : (
              <WidgetPart key={key} part={key}>
                {link}
              </WidgetPart>
            );
          })}
        </nav>
        {brand.poweredBy && <PoweredByTuti source="widget" className="self-center" />}
      </footer>
    </main>
      </WidgetLookProvider>
      </WidgetHomeVisitor>
      </WithAssistant>,
      )}
      </TrpcProvider>
    </PortalBaseProvider>
  );
}

/** The panel inside the docs' assistant, where the server has AI answers. */
function WithAssistant({ assistant, children }: { assistant: Omit<React.ComponentProps<typeof DocsAssistantProvider>, "children"> | null; children: React.ReactNode }) {
  return assistant ? <DocsAssistantProvider {...assistant}>{children}</DocsAssistantProvider> : children;
}

/**
 * The panel's home: searching for help first, with suggested articles; writing to the team (a few of
 * their faces and when they usually reply); once the page says who's here, the news of their ideas;
 * then feedback, What's new with its latest update, and the team's quick links.
 */
async function Home({
  projectId,
  slug,
  messages,
  docs,
  feedback,
}: {
  projectId: string;
  slug: string;
  messages: boolean;
  docs: boolean;
  feedback: boolean;
}) {
  const reader = await currentReader(projectId);
  const [latest, suggested, faces, replyMs, seen, at] = await Promise.all([
    prisma.changelogEntry.findFirst({
      where: { project: { slug }, publishedAt: { not: null }, ...visibleEntry(reader) },
      orderBy: [{ publishedAt: "desc" }, { number: "desc" }],
      select: { title: true, publishedAt: true },
    }),
    docs ? suggestedArticles(slug) : [],
    messages ? teamFaces(projectId) : [],
    messages ? usualReplyMs(projectId) : null,
    // The portal's signed-in reader's, on its own site (see WhatsNew).
    getSession().then((session) => whatsNewSeen(projectId, session?.user.id ?? null, reader)),
    portalLinks(),
  ]);
  const [{ t, language }, team] = await Promise.all([pageTranslator("widget"), teamLanguage()]);
  return (
    <div className="flex flex-col gap-3">
      {docs && (
        <WidgetPart part="docs">
          <div className="flex flex-col gap-1">
            {/* A plain GET form: the Help center tab searches as it opens. */}
            <form
              action={at("/widget")}
              role="search"
              aria-label={t("helpCenter")}
              className="flex items-center gap-2 rounded-lg border border-input px-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50"
            >
              <input type="hidden" name="tab" value="docs" />
              <input
                type="search"
                name="q"
                aria-label={t("searchForHelp")}
                placeholder={t("searchForHelp")}
                maxLength={200}
                className="min-w-0 flex-1 bg-transparent py-2.5 outline-none placeholder:text-muted-foreground"
              />
              <button type="submit" aria-label={t("search")} className="shrink-0 text-muted-foreground hover:text-foreground">
                <SearchIcon aria-hidden className="size-4" />
              </button>
            </form>
            {suggested.length > 0 && (
              <ul aria-label={t("suggestedArticles")} className="flex flex-col divide-y">
                {suggested.map((article) => (
                  <li key={article.slug}>
                    <Link href={at(docsHref({ article: article.slug }))} className={cn(WIDGET_ROW, "break-words")}>
                      <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      <span lang={team} className="min-w-0 flex-1">
                        {article.title}
                      </span>
                      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </WidgetPart>
      )}
      {messages && (
        <WidgetPart part="messages">
          <Link href={at("/widget?tab=messages")} className={WIDGET_ROW}>
            {faces.length > 0 ? (
              <TeamFaces faces={faces} />
            ) : (
              <span className={WIDGET_TILE}>
                <MessageCircleIcon aria-hidden />
              </span>
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{t("sendMessage")}</span>
              {replyMs !== null && <span className="text-sm text-muted-foreground">{t("usuallyReplies", replyTimeUnit(replyMs))}</span>}
            </span>
            <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        </WidgetPart>
      )}
      <WidgetPart part="feedback">
        <WidgetIdeaNews />
      </WidgetPart>
      {/* Feedback, What's new and the team's links: one list of rows (each part may be off), the lines on each row's wrapper
          (a row's hover reaches past them). */}
      <div className="flex flex-col divide-y empty:hidden">
        {feedback && (
          <WidgetPart part="feedback">
            <div>
              <Link href={at("/widget?tab=feedback")} className={WIDGET_ROW}>
                <span className={WIDGET_TILE}>
                  <LightbulbIcon aria-hidden />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{t("shareIdea")}</span>
                  <span className="text-sm text-muted-foreground">{t("shareIdeaLine")}</span>
                </span>
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </div>
          </WidgetPart>
        )}
        {latest && (
          <WidgetPart part="whatsNew">
            {/* "2 new" once the widget's script says what this visitor has seen; the latest update either way. */}
            <WidgetUnread {...seen}>
              <div>
                <Link href={at("/widget?tab=whats-new")} className={WIDGET_ROW}>
                  <span className={WIDGET_TILE}>
                    <MegaphoneIcon aria-hidden />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-center gap-2">
                      <span className="font-medium">{t("whatsNew")}</span>
                      <UnreadCount />
                    </span>
                    <span className="text-sm break-words text-muted-foreground">
                      <span lang={team}>{latest.title}</span> · {timeAgo(latest.publishedAt!, new Date(), language)}
                    </span>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </div>
            </WidgetUnread>
          </WidgetPart>
        )}
        <WidgetQuickLinks />
      </div>
    </div>
  );
}

/** Up to three of the team's faces (teamFaces): on Home's "Send us a message", and atop Messages. */
function TeamFaces({ faces }: { faces: Awaited<ReturnType<typeof teamFaces>> }) {
  return (
    faces.length > 0 && (
      <AvatarGroup aria-hidden className="-space-x-0.5">
        {faces.map((face) => (
          <Avatar key={face.id}>
            {face.image && <AvatarImage src={face.image} alt="" />}
            <AvatarFallback>{initial(face.name)}</AvatarFallback>
          </Avatar>
        ))}
      </AvatarGroup>
    )
  );
}

/**
 * Suggesting an idea (starting with `title`, a question from Docs' "Post this as feedback") and the
 * trending ideas, for anyone; voting and posting once they're signed in (see WidgetFeedback).
 */
async function Feedback({
  slug,
  projectId,
  board,
  title,
}: {
  slug: string;
  projectId: string;
  board?: { slug: string; postButton: string | null; titlePlaceholder: string | null; detailsPlaceholder: string | null };
  title?: string;
}) {
  if (!board) {
    const { t } = await pageTranslator("widget");
    return <EmptyState title={t("noBoards")} description={t("noBoardsLine")} />;
  }
  // Portal sessions are per host and their cookies aren't sent to an iframe on another site:
  // there, the customer's page signs people in (Tuti.identify), or they sign in in a new tab.
  const session = await getSession();
  const portalSignedIn = !!session && (await canActIn(session.user.id, projectId));
  // The board's own words where the team set them, else the page's language's (as the portal's board page).
  const { t } = await pageTranslator("feedback");
  return (
    <WidgetFeedback
      projectSlug={slug}
      boardSlug={board.slug}
      portalSignedIn={portalSignedIn}
      mediaUrls={portalSignedIn ? await mediaUrls() : null}
      // Its person is told on the page (useWidgetSignIn): as the page is read, only the portal's session, if any.
      ideas={(await unlessForbidden((caller) => caller.widgetIdeas.list({ project: slug })))?.ideas ?? []}
      defaultTitle={title}
      // The board's own words, as on the portal's box.
      {...boardTexts(board, { postButton: t("submitPost"), titlePlaceholder: t("titlePlaceholder"), detailsPlaceholder: t("detailsPlaceholder") })}
    />
  );
}

/**
 * Their conversations with the team: signed in on the portal itself, or by the customer's page (Tuti.identify).
 * Above them, who they're writing to: the team's faces and when they usually reply, as on Home.
 */
async function Messages({ projectId, projectName, slug, aiFirst }: { projectId: string; projectName: string; slug: string; aiFirst: boolean }) {
  const [session, faces, replyMs, { t }] = await Promise.all([getSession(), teamFaces(projectId), usualReplyMs(projectId), pageTranslator("widget")]);
  const team = (
    // Centred atop the tab (WidgetMessages' TeamCard), with what to do next (New message) under it.
    <section aria-label={t("theTeam")} className="flex flex-col items-center gap-2 text-center">
      <TeamFaces faces={faces} />
      <span className="flex max-w-full flex-col">
        <span className="font-medium break-words">{t("teamOf", { name: projectName })}</span>
        {replyMs !== null && <span className="text-sm text-muted-foreground">{t("usuallyReplies", replyTimeUnit(replyMs))}</span>}
      </span>
    </section>
  );
  return <WidgetMessages projectSlug={slug} portalSignedIn={!!session && (await canActIn(session.user.id, projectId))} team={team} aiFirst={aiFirst} />;
}

/**
 * The changelog, opened from Home's What's new row, with the way back to Home: a section per entry between lines (its
 * cover, date, tags, title, two lines and Read more), the ones published since the visitor last looked marked unread.
 * Showing them marks them seen.
 */
async function WhatsNew({ projectId, slug }: { projectId: string; slug: string }) {
  // Only on the portal's own site: elsewhere its cookies aren't sent, and the page's script
  // records it for people it signs in (Tuti.identify).
  const [session, link, reader, { t, language }, team] = await Promise.all([getSession(), portalLinks(), currentReader(projectId), pageTranslator("widget"), teamLanguage()]);
  const [recent, announced, seen] = await Promise.all([
    publishedEntries(slug, reader, { take: 10 }),
    prisma.changelogEntry.findFirst({
      where: { project: { slug }, announced: true, publishedAt: { not: null }, ...visibleEntry(reader) },
      orderBy: { publishedAt: "desc" },
      select: { number: true, publishedAt: true },
    }),
    whatsNewSeen(projectId, session?.user.id ?? null, reader),
  ]);
  // The latest announcement and every one that may be unread are always in the list (after newer quiet ones if
  // need be): they're what the button's "new" dot and Home's "2 new" are about, and opening this tab marks them seen.
  const wanted = new Set([...(announced ? [announced.number] : []), ...seen.fresh.map((entry) => entry.number)]);
  const missing = [...wanted].filter((number) => !recent.some((entry) => entry.number === number));
  const older = missing.length > 0 ? await publishedEntries(slug, reader, { numbers: missing, take: missing.length }) : [];
  // Older than the ten newest, so after them; newest first too.
  const entries = [...recent, ...older];
  const at = announced?.publishedAt?.toISOString() ?? null;
  const back = <BackLink href={link("/widget")}>{t("home")}</BackLink>;
  if (entries.length === 0) {
    return (
      <>
        {back}
        <EmptyState title={t("nothingNew")} description={t("nothingNewLine")} />
      </>
    );
  }
  const media = await mediaUrls(...entries.map((entry) => entry.cover));
  return (
    <WidgetUnread {...seen} at={at}>
      <ChangelogSeen projectSlug={slug} at={at} signedIn={!!session} />
      <div className="flex flex-col">
        {back}
        {entries.map((entry) => (
          <article key={entry.number} aria-labelledby={`entry-${entry.number}`} className="flex flex-col gap-3 border-b py-4 last:border-b-0">
            {entry.cover && (
              <RichText doc={entry.cover} mediaUrls={media} className="overflow-hidden rounded-lg [&_img]:aspect-[2/1] [&_img]:w-full [&_img]:object-cover" />
            )}
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <UnreadDot number={entry.number} />
                <time dateTime={entry.publishedAt.toISOString()}>{formatDate(entry.publishedAt, language)}</time>
                {entry.tags.map((tag) => (
                  <TagBadge key={tag} tag={tag} />
                ))}
                {entry.sample && <SampleBadge />}
              </div>
              <h2 id={`entry-${entry.number}`} lang={team} className="font-heading font-semibold break-words">
                {entry.title}
              </h2>
              <p lang={team} className="line-clamp-2 text-sm break-words text-muted-foreground">
                {toPlainText(entry.doc).slice(0, 400)}
              </p>
              <Link href={link(`/widget?tab=whats-new&entry=${entry.number}`)} className="self-start text-sm font-medium text-primary hover:underline">
                {t.rich("readMore", { title: (<span lang={team}>{entry.title}</span>) as never, hidden: (chunks) => <span className="sr-only">{chunks}</span> })}
              </Link>
            </div>
          </article>
        ))}
      </div>
    </WidgetUnread>
  );
}

/** One entry, from its card's Read more, with the way back to the list. */
async function WhatsNewEntry({ projectId, slug, number }: { projectId: string; slug: string; number: number }) {
  // As Feedback: the portal's signed-in reader on its own site, else whoever the customer's page signs in (WidgetReactions).
  const session = await getSession();
  const portalSignedIn = !!session && (await canActIn(session.user.id, projectId));
  const [entry] = await publishedEntries(slug, await currentReader(projectId), { number, take: 1, userId: portalSignedIn ? session.user.id : undefined });
  const [{ t, language }, teamLang] = await Promise.all([pageTranslator("widget"), teamLanguage()]);
  const back = <BackLink href={await portalHref("/widget?tab=whats-new")}>{t("whatsNew")}</BackLink>;
  if (!entry) {
    return (
      <>
        {back}
        <EmptyState title={t("updateGone")} description={t("updateGoneLine")} />
      </>
    );
  }
  // As on its portal page (whatever the panel's person, the list is everyone's).
  const [comments, team] = await Promise.all([
    prisma.changelogComment.findMany({
      where: { entryId: entry.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, body: true, content: true, createdAt: true, asReader: true, author: { select: { id: true, name: true, image: true } } },
    }),
    prisma.teamMember.findMany({ where: { projectId }, select: { userId: true } }),
  ]);
  const commentMedia = await mediaUrls(...comments.map(displayDoc));
  return (
    <div className="flex flex-col gap-4">
      {back}
      <ChangelogEntryView
        entry={entry}
        heading="h1"
        mediaUrls={await mediaUrls(entry.doc, entry.cover)}
        linkTarget="_blank"
        // Its ideas' links at the panel's language's address too (/de/feedback/…), as its portal page's.
        base={await portalLinkBase()}
        // The portal's words in the panel's language; the entry's the team's (their `lang`), as its portal page.
        language={language}
        lang={teamLang}
      />
      <WidgetReactions projectSlug={slug} number={entry.number} counts={entry.reactions} reacted={entry.reacted} portalSignedIn={portalSignedIn} />
      <section className="flex flex-col gap-3 border-t pt-5" aria-label={t("comments")}>
        <h2 id={COMMENTS_HEADING} tabIndex={-1} className="font-heading font-semibold outline-none">
          {t("commentCount", { count: comments.length })}
        </h2>
        <WidgetComments
          projectSlug={slug}
          number={entry.number}
          entryId={entry.id}
          portalSignedIn={portalSignedIn}
          portalMine={portalSignedIn ? comments.filter((c) => c.author.id === session.user.id).map((c) => c.id) : []}
          // Images only for the portal's reader: uploads need its session.
          uploads={portalSignedIn && mediaStorage() ? { projectSlug: slug, mediaUrls: commentMedia ?? {} } : undefined}
          mediaUrls={commentMedia}
        >
          <div className="pt-2">
            <CommentList
              portal
              language={language}
              lang={teamLang}
              comments={comments}
              teamUserIds={new Set(team.map((m) => m.userId))}
              mediaUrls={commentMedia}
              editable={(comment, text) => (
                <WidgetComment commentId={comment.id} author={comment.author.name} doc={displayDoc(comment)}>
                  {text}
                </WidgetComment>
              )}
            />
          </div>
        </WidgetComments>
      </section>
    </div>
  );
}
