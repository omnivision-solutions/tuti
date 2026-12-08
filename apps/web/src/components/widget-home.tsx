"use client";

import { ArrowUpIcon, ExternalLinkIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, use, useEffect, useMemo, useRef, useState } from "react";

import { usePortalHref } from "@/components/portal-base";
import { StatusDot } from "@/components/post-status-badge";
import { useWidgetSignIn } from "@/components/widget-feedback";
import { carryToMessages } from "@/components/widget-messages";
import { useWidgetLook } from "@/components/widget-look";
import { timeAgo } from "@/lib/format";
import { WIDGET_LABEL, WIDGET_ROW } from "@/lib/portal-look";
import { WIDGET_SHOWN_MESSAGE } from "@/lib/widget-messages";
import { cn } from "@/lib/utils";
import { useTRPCClient, widgetCall } from "@/components/trpc";
import type { IdeaNews } from "@/server/widget-home";
import { useLocale, useTranslations } from "next-intl";
import { useTeamLanguage } from "@/components/portal-look";

const Visitor = createContext<{ name: string | null; news: IdeaNews[] }>({ name: null, news: [] });

/**
 * Who the customer's page signs in on the widget's Home (Tuti.identify, asked once for the greeting
 * and the news together), and the news of their ideas. Nobody, until the page says who. Once it says
 * nobody, whoever's signed in on the portal itself (`portalReader`, when its cookie reaches the panel).
 */
export function WidgetHomeVisitor({
  projectSlug,
  enabled,
  portalReader,
  children,
}: {
  projectSlug: string;
  enabled: boolean;
  /** Their first name (if they gave one) and their ideas' news; null for nobody. */
  portalReader: { name: string | null; news: IdeaNews[] } | null;
  children: ReactNode;
}) {
  const { signedIn, pending, signingOut, nobody } = useWidgetSignIn(projectSlug, enabled);
  const client = useTRPCClient();
  // Who was signed in as Home was left: the page may have signed them out, or someone else in, since
  // (another tab heard it), so they're nobody here until the page says who again.
  const [stale, setStale] = useState<typeof signedIn>(null);
  if (!enabled && signedIn && stale !== signedIn) {
    setStale(signedIn);
  }
  // Nobody while the page's next answer is on its way (signing someone in or out): never the person before.
  const current = enabled && !pending && !signingOut && signedIn !== stale ? signedIn : null;
  const token = current?.token ?? null;
  // Whose news it is: someone signed in since sees none of theirs.
  const [news, setNews] = useState<{ token: string; news: IdeaNews[] } | null>(null);
  useEffect(() => {
    if (!token) {
      return;
    }
    let current = true;
    // As the person the token is for (widgetIdeas.news).
    client.widgetIdeas.news.query({ project: projectSlug }, widgetCall(token)).then(
      ({ news: result }) => current && setNews({ token, news: result }),
      // No news is fine: Home stays as it is.
      () => {},
    );
    return () => {
      current = false;
    };
  }, [client, projectSlug, token]);
  // The page's person wins; the portal's only once the page has said it signs nobody in (a page slow to
  // answer, or whose token didn't check out, may be signing someone else in).
  const portal = nobody ? portalReader : null;
  const value = useMemo(
    // Only a name their app gave: one made up from their email, or "Anonymous", isn't a greeting.
    () =>
      current
        ? { name: current.named ? current.name.trim() || null : null, news: token && news?.token === token ? news.news : [] }
        : { name: portal?.name ?? null, news: portal?.news ?? [] },
    [current, token, news, portal],
  );
  return <Visitor value={value}>{children}</Visitor>;
}

/** Home's greeting: the team's (Customize → Widget), or "Hi Sam 👋" once the page (or the portal's sign-in) says who's here, else "Hi there 👋". */
export function WidgetGreeting() {
  const { name } = use(Visitor);
  const { greeting, greetingLang } = useWidgetLook();
  const t = useTranslations("widget");
  const team = useTeamLanguage();
  // The team's own greeting is their words (its `lang`); the default, the widget's.
  return greeting ? (
    <p lang={greetingLang ?? team} className={GREETING}>
      {greeting}
    </p>
  ) : (
    <p className={GREETING}>{name ? t("hiName", { name: name.split(/\s+/)[0]! }) : t("hiThere")}</p>
  );
}

const GREETING = "font-heading text-2xl font-bold tracking-[-0.02em] break-words";

/**
 * Home's message box: what they write opens Messages with it in a new message (where someone signed out gives their email
 * first, and the AI may answer first), so sending is Messages' own. Empty, it just opens Messages.
 */
export function WidgetHomeMessage({ href }: { href: string }) {
  const router = useRouter();
  const t = useTranslations("widget");
  const [text, setText] = useState("");
  // Home gone (to Messages, which read it as it rendered, before this runs; or anywhere else): nothing left to carry.
  useEffect(() => () => carryToMessages(""), []);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        carryToMessages(text.trim() ? text : "");
        router.push(href);
      }}
      className="flex items-center gap-2 rounded-lg border border-input bg-card py-1 pr-1 pl-3 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-background"
    >
      <input
        aria-label={t("message")}
        placeholder={t("messagePlaceholder")}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className="min-w-0 flex-1 bg-transparent py-1.5 outline-none placeholder:text-muted-foreground"
      />
      <button type="submit" aria-label={t("continueInMessages")} className="grid size-8 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary/90">
        <ArrowUpIcon aria-hidden className="size-4" />
      </button>
    </form>
  );
}

/** The news of their ideas ("Dark mode is now Planned"), each opening its post on the portal in a new tab: a card on Home (`className`). */
export function WidgetIdeaNews({ className }: { className?: string }) {
  const { news } = use(Visitor);
  const at = usePortalHref();
  const t = useTranslations("widget");
  const status = useTranslations("feedback");
  const language = useLocale();
  const team = useTeamLanguage();
  if (news.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby="idea-news" className={cn("flex flex-col gap-1", className)}>
      <h2 id="idea-news" className={WIDGET_LABEL}>
        {t("yourIdeas")}
      </h2>
      <ul className="flex flex-col divide-y">
        {news.map((item) => (
          <li key={item.href}>
            <a href={at(item.href)} target="_blank" rel="noreferrer" className={WIDGET_ROW}>
              <StatusDot status={item.status} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium break-words">
                  {/* The idea's title: its people's words, in the default language (L3). */}
                  {t.rich("ideaNow", { title: (<span lang={team}>{item.title}</span>) as never, status: status(`status.${item.status}`) })}
                </span>
                <span className="text-sm text-muted-foreground">{timeAgo(new Date(item.at), new Date(), language)}</span>
              </span>
              <ExternalLinkIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Whether the panel's page has shown Home once (its sections rose then). */
let homeShown = false;

/**
 * Home's sections: rising into place one after another as the panel first shows (globals.css), not on a return to Home.
 * The floating panel's page can load hidden (the loader holds it until it has): they rise again as the loader says it has
 * just come on screen (`appeared`), once.
 */
export function WidgetHomeRise({ className, children }: { className?: string; children: ReactNode }) {
  const [rise] = useState(() => !homeShown);
  const sections = useRef<HTMLDivElement>(null);
  useEffect(() => {
    homeShown = true;
    if (!rise) {
      return;
    }
    const shown = (event: MessageEvent) => {
      if (event.source === window.parent && event.data?.type === WIDGET_SHOWN_MESSAGE && event.data.appeared === true) {
        removeEventListener("message", shown);
        for (const animation of sections.current?.getAnimations({ subtree: true }) ?? []) {
          if (animation instanceof CSSAnimation && animation.animationName === "widget-panel-rise") {
            animation.currentTime = 0;
            animation.play();
          }
        }
      }
    };
    addEventListener("message", shown);
    return () => removeEventListener("message", shown);
  }, [rise]);
  return (
    <div ref={sections} className={cn(className, rise && "widget-rise")}>
      {children}
    </div>
  );
}
