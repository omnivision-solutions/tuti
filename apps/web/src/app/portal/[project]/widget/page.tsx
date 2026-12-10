import { TrpcProvider } from "@/components/trpc";
import { ArrowUpIcon, BellIcon, BookOpenIcon, ChevronRightIcon, FileTextIcon, HouseIcon, LightbulbIcon, MessageCircleIcon, SearchIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ChangelogEntryView } from "@/components/changelog-entry";
import { PoweredByTuti } from "@/components/portal-look";
import { PORTAL_FONT_CLASSES } from "@/components/portal-fonts";
import { HeldBadge, SampleBadge } from "@/components/sample-badge";
import { DocsAssistantProvider } from "@/components/docs-assistant";
import { PortalBaseProvider } from "@/components/portal-base";
import { ChangelogSeen } from "@/components/changelog-seen";
import { EmptyState } from "@/components/empty-state";
import { WidgetWide } from "@/components/widget-wide";
import { WidgetScreen } from "@/components/widget-screen";
import { WidgetClose } from "@/components/widget-close";
import { WidgetBar } from "@/components/widget-bar";
import { WidgetReactions } from "@/components/widget-reactions";
import { WidgetComment, WidgetComments } from "@/components/widget-comments";
import { CommentList } from "@/components/comments";
import { COMMENTS_HEADING } from "@/lib/comment-threads";
import { displayDoc } from "@/lib/display-doc";
import { mediaStorage } from "@tuti/shared/storage";
import { WidgetThemeScript } from "@/components/widget-theme-script";
import { WidgetFeedback, WidgetFeedbackTools, WidgetFooter, WidgetTabHeader } from "@/components/widget-feedback";
import { WidgetGreeting, WidgetHomeRise, WidgetHomeVisitor, WidgetIdeaNews } from "@/components/widget-home";
import { WidgetDocs } from "@/components/widget-docs";
import { WidgetLocked } from "@/components/widget-locked";
import { WidgetBodyFonts, WidgetLookProvider, WidgetPart, WidgetQuickLinks, WidgetTitle } from "@/components/widget-look";
import { TeamReplyLine, WidgetMessages } from "@/components/widget-messages";
import { NewBadge, UnreadCount, UnreadDot, WidgetUnread } from "@/components/widget-whats-new";
import { appUrl } from "@/lib/hosts";
import { withBase } from "@/lib/portal-base";
import { portalFontStyle } from "@/lib/portal-fonts";
import { WIDGET_LABEL, WIDGET_TILE } from "@/lib/portal-look";
import { cn } from "@/lib/utils";
import { docsBack, docsHref, panelScreenKey } from "@/lib/widget-docs";
import { docsSearchQuery } from "@/lib/portal-docs-reads";
import { seenByOpening } from "@/lib/whats-new";
import { brandCss } from "@/lib/colors";
import { MAX_POST_TITLE } from "@/server/operations/create";
import { serverCaller, unlessForbidden } from "@/server/trpc/server";
import { pageTranslator, portalBase, portalHref, portalLanguage, portalLinkBase, portalLinks, teamLanguage } from "@/lib/portal-request";
import { PortalIntl } from "@/components/portal-language";
import { withLanguage } from "@/lib/language-addresses";
import { DEFAULT_LANGUAGE } from "@tuti/shared";
import { MESSAGES } from "@tuti/shared/messages";
import { Avatar, AvatarFallback, AvatarGroup, AvatarImage } from "@/components/ui/avatar";
import { boardTexts } from "@/lib/board-texts";
import { postButtonText } from "@/components/new-post-menu";
import { searchWords, WIDGET_SORTS } from "@/lib/post-filters";
import { rowDate, shortDate } from "@/lib/format";
import { RichText } from "@tuti/content/react";
import { isEmptyDoc } from "@tuti/content";
import { PortalAvatar } from "@/components/portal-avatar";
import { StatusDotLabel, StatusLabel } from "@/components/post-status-badge";
import { VoteTally } from "@/components/vote-button";
import { WidgetPost, WidgetPostComment, WidgetPostVote } from "@/components/widget-post";
import { changelogEntryParam, postNumberFromParam, postPath } from "@/lib/post-urls";
import { timeAgo } from "@/lib/format";

export const metadata: Metadata = { robots: { index: false } };

/**
 * The panel's tabs, in the order of the bar at its bottom. Docs is "Help center" here (inside a product,
 * people look for help); the portal's part stays Docs. Updates is the changelog (its part and address stay What's new's).
 */
const TABS = [
  { tab: "home", href: "/widget", name: "home", Icon: HouseIcon },
  { tab: "feedback", href: "/widget?tab=feedback", name: "feedback", Icon: LightbulbIcon },
  { tab: "whats-new", href: "/widget?tab=whats-new", name: "updates", Icon: BellIcon },
  { tab: "docs", href: "/widget?tab=docs", name: "help", Icon: BookOpenIcon },
  { tab: "messages", href: "/widget?tab=messages", name: "messages", Icon: MessageCircleIcon },
] as const;

/**
 * What the widget script shows in its iframe on customers' sites: a home with a way into each
 * part, feedback, the changelog (Updates), the docs (once they have articles) and messages with the team.
 * The panel's own frame: a header, the tab's content scrolling under it, the tabs at the bottom and
 * "Powered by tuti" (unless the project may hide it). Outside the portal's (site) layout; the only
 * page that other sites may frame (see proxy.ts). Links that leave it open a new tab.
 */
export default async function WidgetPage(props: PageProps<"/portal/[project]/widget">) {
  const [{ project: slug }, { tab: tabParam, q, article, docsTab, collection, title, display, entry, board: boardParam, sort: sortParam, new: newParam, from, conversation, post: postParam }] = await Promise.all([props.params, props.searchParams]);
  // What anyone on the portal's address sees (portal.shell: its look and languages), and the panel for whoever may read it
  // (widget.frame); a private portal shows nothing until whoever's here may read it.
  const caller = await serverCaller();
  const [{ brand, languages }, frame, base, { language: addressLanguage, prefix }] = await Promise.all([
    caller.portal.shell({}),
    unlessForbidden((c) => c.widget.frame({ project: slug, tab: typeof tabParam === "string" ? tabParam.slice(0, 20) : undefined }), null),
    portalBase(),
    portalLanguage(),
  ]);
  if (!brand || (frame && !frame.settings)) {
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
  if (!frame) {
    return (
      <PortalBaseProvider base={base} slug={slug} prefix={prefix}>
        {/* Its sign-in (WidgetLocked: widgetSession.signIn) goes through /api/trpc. */}
        <TrpcProvider base={base}>
        {intl(
        <main {...look} className={cn("widget-panel flex min-h-dvh flex-col gap-4 bg-card p-4", PORTAL_FONT_CLASSES)}>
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
  const settings = frame.settings!;
  // An off product's part (widget.frame's `off`) never opens, not even by its address.
  const hasDocs = frame.docs || (tabParam === "docs" && typeof article === "string" && !frame.off.includes("docs"));
  const tabs = TABS.filter(
    ({ tab }) =>
      (tab !== "docs" || hasDocs) &&
      (tab !== "messages" || frame.messages) &&
      (tab !== "feedback" || !frame.off.includes("feedback")) &&
      (tab !== "whats-new" || !frame.off.includes("whatsNew")),
  );
  const tab = tabs.find(({ tab }) => tab === tabParam)?.tab ?? "home";
  // The docs' assistant, in the panel, when the server has AI answers (asked from the Help center, Messages, and the page
  // around the panel: the portal's Ask AI).
  const assistant = frame.assistant
    ? {
        projectName: frame.name,
        viewer: frame.assistant.viewer,
        // "Post this as feedback" opens the Feedback tab, with the question as the title (unless the team turned Feedback off).
        feedbackPath: frame.board && !settings.hidden.includes("feedback") ? "/widget?tab=feedback" : null,
        askAPerson: frame.assistant.askAPerson,
      }
    : null;
  // Home's own (widget.home): the latest update, what's new to them, the portal's reader's news.
  // And, where Feedback is on, the posts its list shows them as the page is read: Home's Trending, and In progress's alone.
  const ideasIn = (status?: "IN_PROGRESS") =>
    frame.board ? unlessForbidden((c) => c.widgetIdeas.list({ project: slug, limit: 3, ...(status && { status }) }), null).then((read) => read?.ideas ?? []) : [];
  const [home, trending, inProgress] = tab === "home" ? await Promise.all([caller.widget.home({ project: slug, docs: hasDocs }), ideasIn(), ideasIn("IN_PROGRESS")]) : [null, [], []];
  // One item open (an article or API operation, a changelog entry): the panel widens for it and drops the tab bar (its
  // Back link is the way out).
  // A post opened from Feedback (its number, `post`).
  const post = tab === "feedback" && frame.boards.length > 0 && typeof postParam === "string" && /^[1-9]\d{0,8}$/.test(postParam) ? Number(postParam) : null;
  // An update opened from Updates (its slug), or by its number (Tuti.open's `entry`, or an older link).
  const update = tab === "whats-new" && typeof entry === "string" && changelogEntryParam(entry) ? entry : null;
  const reading = (tab === "docs" && typeof article === "string" && article !== "") || update !== null || post !== null;
  // A new message, its own screen (`new` on Messages, no tabs): Back to Home or Messages, where it was opened from.
  const composing = tab === "messages" && typeof newParam === "string";
  const composeBack = composing ? (docsBack(from, undefined) ?? docsBack("messages", undefined)!) : null;
  // A collection opened in the Help center (not a search in it, nor an article): its own screen, no tab bar (WM12).
  const inCollection = tab === "docs" && typeof collection === "string" && collection !== "" && !docsSearchQuery(q) && !(typeof article === "string" && article !== "");
  // A post, an update, an article (or API operation), a collection or a new message: its own header in place of the tab's (WidgetBar, in what scrolls).
  const ownHeader = post !== null || update !== null || composing || inCollection || (tab === "docs" && typeof article === "string" && article !== "");
  // Feedback's new post (`new`, or a title from Docs' "Post this as feedback"): its own header too, and no tabs, as the
  // panel's address says (WidgetTabHeader, WidgetFooter): its form opens and closes in the panel, without the server.
  const feedbackForm = tab === "feedback" && frame.boards.length > 0;
  const posting = feedbackForm && (typeof newParam === "string" || (typeof title === "string" && title !== ""));

  return (
    <PortalBaseProvider base={base} slug={slug} prefix={prefix}>
      {/* What the widget saves or uploads goes through /api/trpc (a signed-in reader's images in posts and comments). */}
      <TrpcProvider base={base}>
      {intl(
      <WithAssistant assistant={assistant}>
      <WidgetHomeVisitor projectSlug={slug} enabled={tab === "home"} portalReader={home?.portalReader ?? null}>
      <WidgetLookProvider saved={settings} appOrigin={appUrl().origin}>
    <main {...look} className={cn("widget-panel flex h-dvh flex-col bg-card", PORTAL_FONT_CLASSES)}>
      {/* First, before anything shows. */}
      <WidgetThemeScript scheme={brand.colorScheme} />
      <WidgetBodyFonts style={fonts} />
      {css && <style>{css}</style>}
      {ownHeader ? null : (
        // The project's logo and name and Close, on the tab's own surface (WM17, WM14): Home's page
        // colour, its greeting scrolling with the cards; the other tabs' card colour, a hairline under it
        // (an article in it has its own, WidgetBar). Feedback's filter and search beside Close.
        // Not over a new post (it has its own, WidgetBar).
        <WidgetTabHeader feedback={feedbackForm} posting={posting}>
        <header className={cn("flex items-center justify-between gap-2 px-4 py-2", home ? "bg-background" : "border-b bg-card")}>
          <TabLogo name={frame.name} brand={brand} />
          <div className="flex shrink-0 items-center gap-1">
            {tab === "feedback" && frame.boards.length > 0 && (
              <WidgetFeedbackTools
                boards={frame.boards}
                portalSignedIn={frame.signedIn}
                address={{ board: str(boardParam), sort: str(sortParam), new: str(newParam) ?? (str(title) ? "" : undefined), q: str(q) }}
              />
            )}
            <WidgetClose inline={display === "inline"} />
          </div>
        </header>
        </WidgetTabHeader>
      )}
      {/* One item (an article or API operation, a changelog entry): the floating panel widens for it; a post stays at the
          list's width. Outside the keyed view below, so going from one item to another keeps it wide rather than narrowing
          it in between. */}
      {reading && post === null && <WidgetWide />}
      {/* What scrolls (a conversation scrolls itself to its newest message here). Each view (a tab, an update opened from
          Updates, an article, from another's link too) starts at its top: the same element would keep the scroll from the
          one before. A new message keeps Messages' (the conversation it starts opens in place, keeping the focus). Home's
          cards are white on the page colour. Moving from one view to another animates (WidgetScreen), whichever way
          it's done: its place in the panel, its tab and what's open in it, and how deep. */}
      <WidgetScreen
        key={panelScreenKey({
          tab,
          entry: typeof entry === "string" ? entry : undefined,
          article: typeof article === "string" ? article : undefined,
          collection: inCollection && typeof collection === "string" ? collection : undefined,
          post,
        })}
        screen={[tab, post, entry, article, collection, docsSearchQuery(q), docsTab, conversation, composing && "new"].map((part) => (typeof part === "string" || typeof part === "number" ? part : "")).join("\n")}
        tab={tab}
        tabBar={!reading && !composing && !inCollection}
        depth={reading ? 2 : composing || (tab === "docs" && (typeof collection === "string" || docsSearchQuery(q))) || (tab === "messages" && typeof conversation === "string") ? 1 : 0}
      >
      <div
        data-widget-scroll
        // One item open: what's scrolled to (a heading, a focused link) lands below its pinned header (WidgetBar).
        // A new post's too, which opens in the panel without the server (data-widget-posting).
        className={cn("flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4", home && "bg-background", (reading || inCollection) && "scroll-pt-14", "has-[[data-widget-posting]]:scroll-pt-14")}>
        {home && <Home home={home} trending={trending} inProgress={inProgress} messages={frame.messages} docs={hasDocs} feedback={!!frame.board} team={frame.team} />}
        {tab === "whats-new" &&
          (update ? (
            <WhatsNewEntry slug={slug} update={update} home={from === "home"} />
          ) : (
            <WhatsNew slug={slug} />
          ))}
        {tab === "docs" && (
          <WidgetDocs
            projectSlug={slug}
            query={docsSearchQuery(q)}
            article={typeof article === "string" ? article : undefined}
            docsTab={typeof docsTab === "string" ? docsTab : undefined}
            collection={typeof collection === "string" ? collection : undefined}
            from={docsBack(from, conversation)}
            messages={frame.messages}
          />
        )}
        {composeBack && <WidgetBar back={withBase(base, withLanguage(prefix, composeBack.href))} backLabel={t(composeBack.label)} />}
        {tab === "messages" && (
          <Messages
            projectName={frame.name}
            slug={slug}
            team={frame.team}
            portalSignedIn={frame.signedIn}
            composing={composing}
            conversation={typeof conversation === "string" && /^[1-9]\d{0,8}$/.test(conversation) ? Number(conversation) : undefined}
          />
        )}
        {post !== null && (
          <WidgetPostView
            boards={frame.boards}
            slug={slug}
            number={post}
            board={typeof boardParam === "string" ? boardParam : undefined}
            sort={typeof sortParam === "string" ? sortParam : undefined}
            q={str(q)}
            home={from === "home"}
            portalSignedIn={frame.signedIn}
          />
        )}
        {tab === "feedback" && post === null && (
          <Feedback
            slug={slug}
            boards={frame.boards}
            board={typeof boardParam === "string" ? boardParam : undefined}
            sort={typeof sortParam === "string" ? sortParam : undefined}
            posting={typeof newParam === "string" ? newParam : undefined}
            q={str(q)}
            portalSignedIn={frame.signedIn}
            uploads={frame.uploads}
            title={typeof title === "string" ? title.slice(0, MAX_POST_TITLE) : undefined}
          />
        )}
      </div>
      </WidgetScreen>
      <WidgetFooter
        reading={!!reading || composing || inCollection}
        // A form only where there's a board to post on (no boards: Feedback's empty state, with the tabs).
        feedback={feedbackForm}
        posting={posting}
        poweredBy={!!brand.poweredBy}
        // None while one item is open (not even handed over).
        tabs={!reading && !composing && <nav aria-label={t("nav")} style={{ viewTransitionName: "widget-tabs" }} className="flex overflow-x-clip">
          {tabs.map(({ tab: key, href, name, Icon }) => {
            const active = key === tab;
            const link = (
              <Link
                key={key}
                href={withBase(base, withLanguage(prefix, href))}
                aria-current={active ? "page" : undefined}
                className={cn(
                  // Its focus ring inset: the bar clips what reaches past the panel's sides (the held tab's hit area).
                  "widget-press group flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 pt-1.5 pb-1 text-xs focus-visible:outline-offset-[-2px]",
                  // The open tab only changes colour: a bolder label would be wider and could wrap where the others fit.
                  active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {/* The open tab: a neutral pill behind its icon (the accent is the header's). */}
                <span className={cn("relative grid h-7 w-11 place-items-center rounded-full transition-colors", !active && "group-hover:bg-muted")}>
                  {/* Its own box, so a move between tabs slides only the pill (globals.css), the icons staying in the bar. */}
                  {active && <span className="widget-tab-pill absolute inset-0 rounded-full bg-accent" />}
                  <Icon aria-hidden className="relative size-5" />
                </span>
                {/* Five tabs leave a label about 70px: a long one ("Centro de ayuda") wraps at its space, a single long word is hyphenated, never cut. */}
                <span className="max-w-full text-center leading-4 break-words hyphens-auto">{t(name)}</span>
              </Link>
            );
            // Home is always there; the others unless the team turned them off.
            return key === "home" ? link : (
              <WidgetPart key={key} part={key === "whats-new" ? "whatsNew" : key}>
                {link}
              </WidgetPart>
            );
          })}
        </nav>}
      >
        {brand.poweredBy && <PoweredByTuti source="widget" className="self-center" />}
      </WidgetFooter>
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

/** Home's cards: white on the panel's page colour, as the portal's cards. */
const CARD = "rounded-xl bg-card px-4 shadow-card ring-1 ring-card-edge";
/** Home's cards' second lines, boxes and popular articles: 12px, a step under the panel's smallest (`text-xs`), so the titles lead. */
const SMALL = "text-[0.75rem]/4";
/**
 * Home's boxes that only look like one (writing to the team, searching): the words (SMALL), and a plain muted icon on the
 * right. As tall as a real box (42px), a tap target.
 */
const FAKE_BOX = cn("flex items-center gap-2 rounded-lg border border-input bg-card px-3 py-3 text-muted-foreground dark:bg-background", SMALL);
/**
 * A row of a card (`overflow-hidden`) reaching its edges, so its hover fills the card to its rounded corners; its focus ring
 * inside it, where the card doesn't clip it.
 */
const CARD_ROW =
  "widget-hover flex items-center gap-3 px-4 text-left outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset";

/**
 * The panel's home, as cards: writing to the team (a few of their faces, when they usually reply, and a message box that
 * opens Messages with what they wrote); searching for help (a box that only looks like one, opening Help), with the most read articles; sharing feedback (once there's a board
 * on the portal: `feedback`); the latest update; then, on every Home, once the page says who's here the news of their ideas,
 * and the team's quick links.
 */
async function Home({
  home: { latest, media, suggested, seen },
  trending,
  inProgress,
  messages,
  docs,
  feedback,
  team: { faces, replyMs, backAt },
}: {
  home: Awaited<ReturnType<Awaited<ReturnType<typeof serverCaller>>["widget"]["home"]>>;
  /** Up to three of Feedback's posts as the page is read (widgetIdeas.list): Trending's, and In progress's. */
  trending: Idea[];
  inProgress: Idea[];
  messages: boolean;
  docs: boolean;
  feedback: boolean;
  team: Team;
}) {
  const at = await portalLinks();
  const [{ t, language }, { t: status }, team] = await Promise.all([pageTranslator("widget"), pageTranslator("feedback"), teamLanguage()]);
  return (
    <WidgetHomeRise className="flex flex-col gap-3">
      {/* The greeting scrolls with the cards: only the logo row stays put. */}
      <div className="flex flex-col pt-1 pb-2">
        <WidgetGreeting />
        <WidgetTitle />
      </div>
      {messages && (
        <WidgetPart part="messages">
          {/* One link, the whole card: its box only looks like one, and opens a new message's own screen. */}
          <Link href={at("/widget?tab=messages&new=1&from=home")} className={cn(CARD, "widget-hover group flex flex-col gap-3 py-4 hover:bg-muted")}>
            <span className="flex items-center gap-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold">{t("sendMessage")}</span>
                <TeamReplyLine replyMs={replyMs} backAt={backAt} className={SMALL} />
              </span>
              <TeamFaces faces={faces} />
            </span>
            {/* Its words in the link's name too, so "click Write a message" finds it; the arrow is only drawn. */}
            <span className={FAKE_BOX}>
              <span className="min-w-0 flex-1 truncate">{t("writeMessage")}</span>
              <ArrowUpIcon aria-hidden className="size-4 shrink-0" />
            </span>
          </Link>
        </WidgetPart>
      )}
      {docs && (
        <WidgetPart part="docs">
          <div className={cn(CARD, "overflow-hidden px-0")}>
            {/* Its top one link, as the message card: its box only looks like one, and opens Help with its search focused. */}
            <Link
              href={at("/widget?tab=docs&focus=search")}
              className={cn(CARD_ROW, "flex-col items-stretch gap-3 pt-4", suggested.length > 0 ? "pb-2" : "pb-4")}
            >
              <span className="flex flex-col">
                <span className="font-semibold">{t("findAnswer")}</span>
                <span className={cn(SMALL, "text-muted-foreground")}>{t("searchHelpCenter")}</span>
              </span>
              {/* Its words in the link's name too; the magnifier is only drawn, on the right as the message card's arrow. */}
              <span className={FAKE_BOX}>
                <span className="min-w-0 flex-1 truncate">{t("searchForHelp")}</span>
                <SearchIcon aria-hidden className="size-4 shrink-0" />
              </span>
            </Link>
            {suggested.length > 0 && (
              // The most read: rows to the card's edges (the last to its bottom), so a hover fills it to its rounded corners;
              // spacing alone between them, each led by an article's icon.
              <ul aria-label={t("suggestedArticles")} className="flex flex-col">
                {suggested.map((article, index) => (
                  <li key={article.slug}>
                    <Link
                      href={at(docsHref({ article: article.slug, opener: { from: "home" } }))}
                      className={cn(CARD_ROW, "gap-2.5 py-1.75", index === suggested.length - 1 && "pb-4")}
                    >
                      <FileTextIcon aria-hidden className="size-[0.9375rem] shrink-0 text-muted-foreground" />
                      <span lang={article.lang ?? team} className={cn(SMALL, "min-w-0 flex-1 break-words")}>
                        {article.title}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </WidgetPart>
      )}
      {feedback && (
        <WidgetPart part="feedback">
          <div className={cn(CARD, "overflow-hidden px-0")}>
            <Link href={at("/widget?tab=feedback")} className={cn(CARD_ROW, "py-2.5")}>
              <span className={cn(WIDGET_TILE, "size-8")}>
                <LightbulbIcon aria-hidden />
              </span>
              <span className="min-w-0 flex-1 font-semibold">{t("shareFeedback")}</span>
              <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </div>
        </WidgetPart>
      )}
      {latest && (
        <WidgetPart part="whatsNew">
          {/* "2 new" once the widget's script says what this visitor has seen, beside See all (Updates, which marks them
              seen); the latest update under it, opening in the panel with Back to Home (and marking it seen, where that marks nothing else unshown). */}
          <WidgetUnread {...seen}>
            <section aria-label={t("latestUpdate")} className={cn(CARD, "overflow-hidden px-0")}>
              <CardHeader heading={t("latestUpdate")} href={at("/widget?tab=whats-new")}>
                <UnreadCount />
              </CardHeader>
              <Link href={at(`/widget?tab=whats-new&entry=${latest.slug}&from=home`)} className={cn(CARD_ROW, "flex-col items-stretch gap-0 pt-1 pb-3.5")}>
                {latest.cover && (
                  // Its title says what it is.
                  <div aria-hidden className="mb-2.5">
                    <RichText doc={latest.cover} mediaUrls={media} className="[&_img]:aspect-[2/1] [&_img]:w-full [&_img]:rounded-lg [&_img]:border-0 [&_img]:object-cover" />
                  </div>
                )}
                <span className="mb-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <time dateTime={new Date(latest.publishedAt).toISOString()}>{shortDate(new Date(latest.publishedAt), language)}</time>
                  <NewBadge slug={latest.slug} />
                </span>
                <span lang={latest.lang ?? team} className="text-sm font-semibold break-words">
                  {latest.title}
                </span>
              </Link>
            </section>
          </WidgetUnread>
        </WidgetPart>
      )}
      {feedback && (
        <WidgetPart part="feedback">
          <IdeaRows heading={t("trending")} ideas={trending} />
          <IdeaRows heading={status("status.IN_PROGRESS")} ideas={inProgress} />
        </WidgetPart>
      )}
      <WidgetPart part="feedback">
        <WidgetIdeaNews className={cn(CARD, "py-3")} />
      </WidgetPart>
      <WidgetQuickLinks className={CARD} />
    </WidgetHomeRise>
  );
}

/** A Home card's header (Trending's, the latest update's): its heading, what's beside it (`children`), and "See all" (`href`). */
async function CardHeader({ heading, href, children }: { heading: string; href: string; children?: React.ReactNode }) {
  const { t } = await pageTranslator("widget");
  return (
    <div className="flex items-center gap-3 px-4 pt-3 pb-1">
      <h2 className="min-w-0 flex-1 text-sm font-semibold">{heading}</h2>
      {children}
      <Link href={href} className="widget-press flex shrink-0 items-center rounded-sm text-sm font-medium text-primary hover:underline">
        {t("seeAll")}
        <ChevronRightIcon aria-hidden className="size-4" />
      </Link>
    </div>
  );
}

type Idea = Awaited<ReturnType<Awaited<ReturnType<typeof serverCaller>>["widgetIdeas"]["list"]>>["ideas"][number];

/**
 * One of Home's Feedback sections (Trending, In progress): a card of up to three posts as the Feedback tab's rows in their
 * compact form (as the inbox's details panel: the status over the title, the votes on the right), each opening in the panel
 * with Back to Home, and "See all" opening Feedback. None: nothing.
 */
async function IdeaRows({ heading, ideas }: { heading: string; ideas: Idea[] }) {
  if (ideas.length === 0) {
    return null;
  }
  const at = await portalLinks();
  const team = await teamLanguage();
  return (
    <section aria-label={heading} className={cn(CARD, "overflow-hidden px-0")}>
      <CardHeader heading={heading} href={at("/widget?tab=feedback")} />
      <ul className="flex flex-col pb-1">
        {ideas.map((idea, index) => (
          // A held or focused row's hairlines fade, its own and the next's, as the Feedback tab's.
          <li key={idea.id} className="[&:has(a:hover,a:focus-visible)+li_[data-hairline]]:border-transparent">
            <Link href={at(`/widget?tab=feedback&post=${idea.number}&from=home`)} className={cn(CARD_ROW, "group")}>
              <span data-hairline className={cn("flex min-w-0 flex-1 items-center gap-2.5 self-stretch py-2.5 transition-colors group-hover:border-transparent group-focus-visible:border-transparent", index > 0 && "border-t")}>
                <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  {/* The status where it says something and awaiting approval (their own, held), as the Feedback tab's; Sample, as the portal's board. */}
                  {(idea.status !== "OPEN" || idea.held || idea.sample) && (
                    <span className="flex items-center gap-2">
                      {idea.status !== "OPEN" && <StatusLabel status={idea.status} className="gap-1.25 text-xs leading-4 [&>svg]:size-3" />}
                      {idea.held && <HeldBadge />}
                      {idea.sample && <SampleBadge />}
                    </span>
                  )}
                  <span lang={team} className="max-w-full text-sm leading-[1.35] font-semibold wrap-anywhere">
                    {idea.title}
                  </span>
                </span>
                {/* Never as voted: the page's read knows only the portal's session, not whom the customer's page signs in. */}
                <VoteTally count={idea.voteCount} voted={false} shape="compact" className="h-[2.625rem] w-[2.375rem] text-[0.8125rem] [&_svg]:size-3.5" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A tab's header (Home's, Help's): the portal's logo (and its dark one, with its text), or a square of the name's first letter and the name. */
function TabLogo({ name, brand }: { name: string; brand: { logo: LogoImage | null; logoDark: LogoImage | null; logoText: string } }) {
  const { logo, logoDark, logoText } = brand;
  const image = (image: LogoImage, className?: string) => (
    // eslint-disable-next-line @next/next/no-img-element -- from media storage, already resized
    <img src={image.url} alt={logoText ? "" : name} width={image.width} height={image.height} className={cn("h-7 w-auto max-w-40 object-contain object-left", className)} />
  );
  return (
    <p className="flex min-w-0 items-center gap-2 font-heading text-base font-semibold">
      {logo ? (
        <>
          {image(logo, logoDark ? "dark:hidden" : undefined)}
          {logoDark && image(logoDark, "hidden dark:block")}
        </>
      ) : (
        <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">
          {Array.from((logoText || name).trim())[0]?.toUpperCase()}
        </span>
      )}
      {(!logo || logoText) && <span className="truncate">{logoText || name}</span>}
    </p>
  );
}

type LogoImage = { url: string; width: number; height: number };

/** A query parameter given once, else none. */
const str = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

/** Who's on the team (widget.frame): up to three faces, and how soon they usually reply. */
type Team = { faces: { initial: string; image: string | null }[]; replyMs: number | null; backAt: string | null };

/** Up to three of the team's faces (teamFaces): on Home's "Send us a message", and atop Messages. */
function TeamFaces({ faces, size }: { faces: Team["faces"]; size?: "sm" }) {
  return (
    faces.length > 0 && (
      <AvatarGroup aria-hidden className="-space-x-0.5">
        {faces.map((face, i) => (
          <Avatar key={i} size={size}>
            {face.image && <AvatarImage src={face.image} alt="" />}
            <AvatarFallback>{face.initial}</AvatarFallback>
          </Avatar>
        ))}
      </AvatarGroup>
    )
  );
}

/**
 * The ideas on every board or one (`board`), in `sort`'s order or Mine, and posting one (starting with `title`, a question
 * from Docs' "Post this as feedback"), for anyone; voting and posting once they're signed in, or as a guest (see
 * WidgetFeedback).
 */
async function Feedback({
  slug,
  boards,
  board,
  sort,
  posting,
  q,
  portalSignedIn,
  uploads,
  title,
}: {
  slug: string;
  /** Every board they see (widget.frame's). */
  boards: { slug: string; name: string; lang?: string; count: number; postButton: string | null; titlePlaceholder: string | null; detailsPlaceholder: string | null }[];
  /** The address's board and order (`?board=`, `?sort=`), as WidgetFeedback reads them. */
  board?: string;
  sort?: string;
  /** A new post's board (`?new=`), its form open in place of the list. */
  posting?: string;
  /** The search's words (`?q=`), its field open atop the list ("" with none yet). */
  q?: string;
  /** Whoever's signed in on the portal itself, and may act in it (widget.frame). */
  portalSignedIn: boolean;
  uploads: React.ComponentProps<typeof WidgetFeedback>["mediaUrls"];
  title?: string;
}) {
  if (boards.length === 0) {
    const { t } = await pageTranslator("widget");
    return <EmptyState title={t("noBoards")} description={t("noBoardsLine")} />;
  }
  // Portal sessions are per host and their cookies aren't sent to an iframe on another site:
  // there, the customer's page signs people in (Tuti.identify), or they sign in in a new tab.
  // Each board's own words where the team set them, else the page's language's (as the portal's board page).
  // The panel's form: Post, and "What's on your mind?" under the title, where the board has no words of its own.
  const { t } = await pageTranslator("feedback");
  const [{ t: widget }, team] = await Promise.all([pageTranslator("widget"), teamLanguage()]);
  const defaults = { postButton: widget("post"), titlePlaceholder: t("titlePlaceholder"), detailsPlaceholder: widget("whatsOnYourMind") };
  // As WidgetFeedback asks as it first shows: Mine only for the portal's signed-in reader, a board only of several.
  const mine = portalSignedIn && sort === "mine";
  const shown = boards.length > 1 ? boards.find((one) => one.slug === board)?.slug : undefined;
  const order = WIDGET_SORTS.find((name) => name === sort);
  // Its person is told on the page (useWidgetSignIn): as the page is read, only the portal's session, if any.
  const read = await unlessForbidden((caller) =>
    caller.widgetIdeas.list({ project: slug, mine, ...(shown && { board: shown }), ...(!mine && order && order !== "trending" && { sort: order }), ...(searchWords(q) && { q: searchWords(q) }) }),
  );
  return (
    <WidgetFeedback
      projectSlug={slug}
      boards={boards.map((one) => ({ slug: one.slug, name: one.name, lang: one.lang, count: one.count, button: postButtonText(one, t("shareIdea")), heading: postButtonText(one, widget("newIdea")), headingLang: one.postButton ? team : undefined, ...boardTexts(one, defaults) }))}
      portalSignedIn={portalSignedIn}
      mediaUrls={uploads}
      screenshots={!!mediaStorage()}
      ideas={read?.ideas ?? []}
      more={read?.more}
      guests={read?.guests ? (read.guest ? "known" : "ask") : undefined}
      defaultTitle={title}
      address={{ board, sort, new: posting, q }}
    />
  );
}

/**
 * Their conversations with the team: signed in on the portal itself, or by the customer's page (Tuti.identify).
 * A new message's own screen says who they're writing to (the team's faces and when they usually reply, as on Home).
 */
async function Messages({
  projectName,
  slug,
  team: { faces, replyMs, backAt },
  portalSignedIn,
  composing,
  conversation,
}: {
  projectName: string;
  slug: string;
  team: Team;
  portalSignedIn: boolean;
  /** A new message's own screen: the team's faces, what they're asked and when they usually reply, over the box. */
  composing: boolean;
  /** The conversation to open (an article opened from its AI answer going back to it). */
  conversation?: number;
}) {
  const { t } = await pageTranslator("widget");
  const replyLine = <TeamReplyLine replyMs={replyMs} backAt={backAt} />;
  const intro = composing && (
    <section aria-labelledby="new-message" className="flex flex-col items-start gap-3">
      <h1 id="new-message" className="font-heading text-lg font-bold tracking-tight break-words">
        {t("helpWith")}
      </h1>
      <span className="flex max-w-full items-center gap-2.5">
        <TeamFaces faces={faces} size="sm" />
        {replyLine}
      </span>
    </section>
  );
  return (
    <WidgetMessages
      projectSlug={slug}
      projectName={projectName}
      portalSignedIn={portalSignedIn}
      conversation={conversation}
      newMessage={intro || undefined}
    />
  );
}

/**
 * Updates, the changelog's tab (as the approved mock): the latest as a card (its cover, date, "New" while it's unread, title,
 * two lines and its reactions; the card opens it), then the earlier ones under "Earlier" as rows of their title and date,
 * an unread one with its dot. Showing them marks them seen.
 */
async function WhatsNew({ slug }: { slug: string }) {
  // The updates (widget.whatsNew): the latest announcement and every one that may be unread are in the list,
  // what the button's "new" dot and Home's "2 new" are about; opening this tab marks them seen. Only on the portal's own
  // site: elsewhere its cookies aren't sent, and the page's script records it for people it signs in (Tuti.identify).
  const [{ entries, announcedAt: at, seen, signedIn, reacter, media }, link, { t, language }, team] = await Promise.all([
    (await serverCaller()).widget.whatsNew({ project: slug }),
    portalLinks(),
    pageTranslator("widget"),
    teamLanguage(),
  ]);
  if (entries.length === 0) {
    return <EmptyState title={t("noUpdates")} className="my-auto border-0" />;
  }
  const [latest, ...earlier] = entries;
  const href = (entrySlug: string) => link(`/widget?tab=whats-new&entry=${entrySlug}`);
  return (
    <WidgetUnread {...seen} at={at}>
      <ChangelogSeen projectSlug={slug} at={at} signedIn={signedIn} />
      <article
        aria-labelledby={`entry-${latest.slug}`}
        className="widget-hover relative flex shrink-0 flex-col overflow-hidden rounded-xl bg-card ring-1 ring-card-edge shadow-card has-[h2_a:hover]:bg-muted dark:bg-muted/40 dark:has-[h2_a:hover]:bg-muted"
      >
        {latest.cover && (
          <div aria-hidden>
            <RichText doc={latest.cover} mediaUrls={media} className="[&_img]:h-30 [&_img]:w-full [&_img]:rounded-none [&_img]:border-0 [&_img]:object-cover" />
          </div>
        )}
        <div className="flex flex-col px-3.5 pt-3 pb-3.5">
          <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <time dateTime={latest.publishedAt.toISOString()}>{shortDate(latest.publishedAt, language)}</time>
            <NewBadge slug={latest.slug} />
            {latest.sample && <SampleBadge />}
          </div>
          <h2 id={`entry-${latest.slug}`} lang={latest.lang ?? team} className="mb-1 font-heading text-sm font-bold tracking-tight break-words">
            {/* The whole card opens it (the link's area stretched over it), its reactions above that. */}
            <Link
              href={href(latest.slug)}
              className="outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
            >
              {latest.title}
            </Link>
          </h2>
          <p lang={latest.lang ?? team} className="mb-3 line-clamp-2 text-xs break-words text-muted-foreground">
            {latest.summary}
          </p>
          <div className="relative z-10 self-start">
            <WidgetReactions pills projectSlug={slug} slug={latest.slug} counts={latest.reactions} reacted={latest.reacted} portalSignedIn={reacter} />
          </div>
        </div>
      </article>
      {earlier.length > 0 && (
        <section aria-labelledby="earlier-updates" className="flex flex-col gap-1">
          <h2 id="earlier-updates" className={cn(WIDGET_LABEL, "px-1")}>
            {t("earlierUpdates")}
          </h2>
          <ul className="-mx-1 flex flex-col">
            {earlier.map((entry) => (
              <li key={entry.slug} className="group/row">
                {/* Hairlines between rows, gone around the one hovered (as Help's rows). */}
                <Link
                  href={href(entry.slug)}
                  className="widget-hover group flex items-center rounded-lg px-3 text-left hover:bg-muted focus-visible:bg-muted"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-3 self-stretch border-b py-2.5 group-hover:border-transparent group-focus-visible:border-transparent group-last/row:border-transparent">
                    <UnreadDot slug={entry.slug} />
                    <span lang={entry.lang ?? team} className="min-w-0 flex-1 text-xs font-medium break-words">
                      {entry.title}
                    </span>
                    {entry.sample && <SampleBadge />}
                    <time dateTime={entry.publishedAt.toISOString()} className="shrink-0 text-xs text-muted-foreground">
                      {rowDate(entry.publishedAt, language, new Date())}
                    </time>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </WidgetUnread>
  );
}

/**
 * One entry, from its card in Updates (or Home's), under the shared header: back to Updates, its portal page, Close. Opened
 * from Home (`home`): Back goes there, and, Home's way to it skipping Updates' list, opening it marks it seen where that
 * marks nothing else unshown (seenByOpening).
 */
async function WhatsNewEntry({ slug, update, home }: { slug: string; update: string; home: boolean }) {
  // As on its portal page (changelog.portalEntry): the entry with its reactions, its comments (the team's marked, the
  // reader's own theirs to edit, no one's id), and whether the portal's signed-in reader may comment and react here, on
  // its own site; elsewhere whoever the customer's page signs in (WidgetReactions). None it may not see.
  const read = await unlessForbidden((caller) => caller.changelog.portalEntry({ project: slug, slug: update }));
  const [{ t, language }, teamLang] = await Promise.all([pageTranslator("widget"), teamLanguage()]);
  const backHref = await portalHref(home ? "/widget" : "/widget?tab=whats-new");
  const backLabel = home ? t("home") : t("updates");
  if (!read) {
    return (
      <>
        <WidgetBar back={backHref} backLabel={backLabel} />
        <EmptyState title={t("updateGone")} description={t("updateGoneLine")} />
      </>
    );
  }
  const { entry, comments, commenter: portalSignedIn, media } = read;
  const commentMedia = media.comments;
  const news = home ? await (await serverCaller()).widget.whatsNew({ project: slug }) : null;
  const seenAt = news && seenByOpening(news.seen.fresh, news.seen.seen, entry.slug);
  const page = (
    <div className="flex flex-col gap-4">
      <WidgetBar back={backHref} backLabel={backLabel} open={await portalHref(`/changelog/${entry.slug}`)} />
      <ChangelogEntryView
        entry={entry}
        heading="h1"
        mediaUrls={media.entry}
        linkTarget="_blank"
        // Its ideas' links at the panel's language's address too (/de/feedback/…), as its portal page's.
        base={await portalLinkBase()}
        // The portal's words in the panel's language; the entry's the team's (their `lang`), as its portal page.
        language={language}
        lang={teamLang}
      />
      <WidgetReactions projectSlug={slug} slug={entry.slug} counts={entry.reactions} reacted={entry.reacted} portalSignedIn={portalSignedIn} />
      <section className="flex flex-col gap-3 border-t pt-5" aria-label={t("comments")}>
        <h2 id={COMMENTS_HEADING} tabIndex={-1} className="font-heading font-semibold outline-none">
          {t("commentCount", { count: comments.length })}
        </h2>
        <WidgetComments
          projectSlug={slug}
          slug={entry.slug}
          portalSignedIn={portalSignedIn}
          portalMine={portalSignedIn ? comments.filter((c) => c.mine).map((c) => c.id) : []}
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
  return news && seenAt ? (
    <WidgetUnread {...news.seen} at={seenAt}>
      <ChangelogSeen projectSlug={slug} at={seenAt} signedIn={news.signedIn} />
      {page}
    </WidgetUnread>
  ) : (
    page
  );
}

/**
 * A post opened from Feedback, in the panel (its tab bar gone): Back to the list it came from (its board and order), and the
 * post as its portal page has it (feedback.portalPost: none they may not see, as there): its status, title and vote box, who
 * posted it and when, its text, and its comments (not its status changes), with the box docked under them (WidgetPost:
 * as on Feedback's list, the portal's reader, the person the customer's page signs in, or a guest; else the way to sign in).
 */
async function WidgetPostView({
  slug,
  number,
  board,
  sort,
  q,
  home,
  portalSignedIn,
  boards,
}: {
  slug: string;
  number: number;
  board?: string;
  sort?: string;
  /** Feedback's search, to come back to. */
  q?: string;
  /** Opened from Home (its news of their ideas): Back goes there. */
  home: boolean;
  portalSignedIn: boolean;
  /** Every board they see (widget.frame's): the post's own words for its header. */
  boards: { slug: string; postButton: string | null }[];
}) {
  // Every part given, an open search with nothing in it ("") too.
  const list = (params: Record<string, string | undefined>) =>
    `/widget?${new URLSearchParams({ tab: "feedback", ...Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined)) })}`;
  const read = await unlessForbidden((caller) => caller.feedback.portalPost({ project: slug, number }));
  // Merged into another: that one, here too.
  const merged = read?.merged ? postNumberFromParam(read.merged.split("/").pop() ?? "") : null;
  if (merged !== null) {
    redirect(await portalHref(list({ board, sort, q, post: String(merged), from: home ? "home" : undefined })));
  }
  const [{ t, language }, { t: f }, lang, at] = await Promise.all([pageTranslator("widget"), pageTranslator("feedback"), teamLanguage(), portalLinks()]);
  // Pinned at the top of what scrolls, outside the post so it stays over its comments too.
  // Opened from Home (its news of their ideas): Back there.
  const backHref = at(home ? "/widget" : list({ board, sort, q }));
  const backLabel = home ? t("home") : undefined;
  const back = <WidgetBar back={backHref} backLabel={backLabel} title={t("request")} />;
  if (!read?.post || !read.standing) {
    // As a locked article: signed in, that they may not; signed out, the way to sign in (a new tab).
    return (
      <>
        {back}
        {/* Signed in: the portal's reader, or the person the customer's page signs in (the panel's reader cookie). */}
        {portalSignedIn || read?.signedIn ? <EmptyState title={t("chatCardGone")} /> : (
          <div className="flex flex-col gap-3">
            <p className="font-medium">{t("chatCardGone")}</p>
            <WidgetLocked />
          </div>
        )}
      </>
    );
  }
  // Its comments only: the status changes ("Moved to Planned") are its portal page's.
  const { post, comments, standing, voter, media, guests, guest } = read;
  const path = postPath(post);
  const ownWords = boards.find((one) => one.slug === post.board.slug)?.postButton ?? null;
  return (
    <WidgetPost
      projectSlug={slug}
      number={post.number}
      postId={post.id}
      path={path}
      portalSignedIn={portalSignedIn}
      guests={guests ? (guest ? "known" : "ask") : undefined}
      uploads={voter && read.uploads ? { projectSlug: slug, mediaUrls: {} } : undefined}
    >
      {/* Its title the board's own words where it has them ("Report a bug"), in the team's language; else "Request". */}
      <WidgetBar
        back={backHref}
        backLabel={backLabel}
        title={ownWords ?? t("request")}
        titleLang={ownWords ? lang : undefined}
        open={at(path)}
      />
      {/* The panel's own type, smaller than its portal page's: the title 16px, the rest at 13px (`text-xs`). */}
      <article aria-labelledby="post-title" className="flex flex-col">
        <div className="flex items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusDotLabel status={post.status} />
              {post.sample && <SampleBadge />}
            </div>
            <h1 id="post-title" lang={lang} className="font-heading text-base leading-snug font-bold tracking-tight break-words">
              {post.title}
            </h1>
          </div>
          <WidgetPostVote count={post.voteCount} voted={standing.voted} />
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
          <PortalAvatar person={post.author} className="size-5 text-xs" />
          <span>{post.author.name}</span>
          <span aria-hidden>·</span>
          <time dateTime={post.createdAt.toISOString()}>{timeAgo(post.createdAt, undefined, language)}</time>
        </div>
        {!isEmptyDoc(displayDoc(post)) && (
          // Images no wider than the panel, and no taller than most of it.
          <RichText
            lang={lang}
            doc={displayDoc(post)}
            mediaUrls={media?.post ?? null}
            className="rich-text mt-3 text-xs leading-normal break-words [&_img]:max-h-80 [&_img]:w-auto [&_img]:max-w-full"
          />
        )}
      </article>
      <section className="flex flex-col gap-3 border-t pt-3.5" aria-label={f("commentsLabel")}>
        <h2 className={WIDGET_LABEL}>{f("comments", { count: comments.length })}</h2>
        <CommentList
          portal
          widget
          lang={lang}
          language={language}
          comments={comments}
          mediaUrls={media?.comments ?? null}
          // Reply and Like for the portal's signed-in reader, as its page; the widget's person only comments.
          ability={voter ? { can: "act", postId: post.id, project: slug, number: post.number, portal: true } : undefined}
        />
      </section>
      <WidgetPostComment />
    </WidgetPost>
  );
}
