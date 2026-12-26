"use client";

import { LoaderCircleIcon, SearchIcon, SparklesIcon } from "lucide-react";
import Link from "@/components/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { AskAIButton } from "@/components/docs-assistant";
import { useDocsAssistant } from "@/components/docs-assistant-context";
import { LockedMark } from "@/components/docs-collections";
import { useDocsSearch } from "@/components/docs-search-calls";
import { usePortalHref, usePortalSlug } from "@/components/portal-base";
import { EmptyState } from "@/components/empty-state";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { docsHref } from "@/lib/widget-docs";
import type { DocsSearchResult } from "@/server/docs-search";
import { useTranslations } from "next-intl";
import { useTeamLanguage } from "@/components/portal-look";

/** How long typing pauses before the box searches (as on the portal). */
const SEARCH_DELAY_MS = 150;

/** Search results in the widget's Docs tab, each opening the article with the search kept, so going back returns to them. */
export function WidgetSearchResults({ query, results }: { query: string; results: DocsSearchResult[] }) {
  const at = usePortalHref();
  const t = useTranslations("helpCenter");
  // Each result's title and snippet: a translation's in its language (L10), else the team's words.
  const team = useTeamLanguage();
  return (
    <ul aria-label={t("searchResults")} className="flex flex-col gap-4">
      {results.map((result) => (
        <li key={result.slug} className="flex flex-col gap-0.5">
          <Link href={at(docsHref({ q: query, article: result.slug }))} lang={result.lang ?? team} className="break-words text-primary hover:underline">
            {result.title}
            {result.locked && <LockedMark />}
          </Link>
          {result.snippet && (
            <p lang={result.lang ?? team} className="text-sm break-words text-muted-foreground">
              {result.snippet}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What the Docs tab says when nothing matches the search. */
export function WidgetNoResults({ query, onBrowse }: { query: string; onBrowse?: () => void }) {
  const at = usePortalHref();
  const t = useTranslations("helpCenter");
  return (
    <EmptyState
      title={t("noMatchFor", { q: query })}
      description={t("tryOther")}
      action={
        <Link href={at(docsHref({}))} onClick={onBrowse} className={buttonVariants({ variant: "outline" })}>
          {t("allArticles")}
        </Link>
      }
    />
  );
}

/** The search field's id: the header's Search opens it and gives it the focus. */
const SEARCH_ID = "widget-docs-search";

/** Whether the Help tab's search field is open: the address has a search (`q`), or `focus=search`. */
const searchOpen = (params: Pick<URLSearchParams, "get">) => !!params.get("q")?.trim() || params.get("focus") === "search";

/**
 * The Help tab's header controls, beside Close, as Feedback's (WidgetFeedbackTools): Ask AI (the panel's assistant, where
 * there is one) and Search, which opens the field atop the list (WidgetDocsSearch) and, pressed again, closes it, back
 * to the docs. A link to the address that has the field open (or closed) until the page's script runs, so the search is
 * reachable without it; then in place, the address only saying so.
 */
export function WidgetDocsTools() {
  const w = useTranslations("widget");
  const a = useTranslations("answers");
  const assistant = useDocsAssistant();
  const at = usePortalHref();
  const router = useRouter();
  const params = useSearchParams();
  const open = searchOpen(params);
  // The address with the field the other way: opened, or closed (its search, if any, dropped).
  const other = new URLSearchParams(params);
  other.delete("q");
  other.delete("focus");
  if (!open) {
    other.set("focus", "search");
  }
  const href = `${at("/widget")}?${other}`;
  return (
    <>
      {assistant && (
        <Button variant="ghost" size="icon-sm" aria-label={a("askAI")} title={a("askAI")} onClick={assistant.open}>
          <SparklesIcon aria-hidden />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        nativeButton={false}
        render={<a href={href} />}
        data-docs-search
        aria-label={w("search")}
        title={w("search")}
        aria-expanded={open}
        aria-controls={open ? SEARCH_ID : undefined}
        onClick={(event) => {
          event.preventDefault();
          // A search at the address: the server's docs again. Else nothing new to read, only the field.
          if (params.get("q")) {
            router.replace(href);
          } else {
            // Null, not Next's own history state: Next takes it as the page's own change and follows (useSearchParams).
            window.history.replaceState(null, "", href);
          }
        }}
      >
        <SearchIcon aria-hidden />
      </Button>
    </>
  );
}

/**
 * The widget Help tab's search, and what's under it: closed (only `children`, the docs) until the header's Search opens
 * it (WidgetDocsTools), or the address has a search or `focus=search` (Home's search card). Closed, what was typed is gone.
 */
export function WidgetDocsSearch({ query, children }: { query: string; children: ReactNode }) {
  return searchOpen(useSearchParams()) ? <DocsSearchField query={query}>{children}</DocsSearchField> : children;
}

/**
 * The search field while it's open. A plain GET form to `?q=` until the page's
 * script runs (so it works without JavaScript); then results come as the reader types, as in the
 * portal's search box (components/docs-search-box.tsx), with "Ask AI" for what they typed. Enter
 * still searches at `?q=`. `children`: what the server rendered for the URL's search (`query`), or
 * the docs when there's none, shown while the box holds that. What they searched for as they typed is
 * counted in the team's insights once they're done (opening a result, asking the AI, closing the field, leaving the tab;
 * `?q=` counts it there).
 */
function DocsSearchField({ query, children }: { query: string; children: ReactNode }) {
  const t = useTranslations("helpCenter");
  const w = useTranslations("widget");
  const slug = usePortalSlug();
  const { search, log } = useDocsSearch();
  const at = usePortalHref();
  const router = useRouter();
  // Opened by the header's Search or from Home's search card (`focus=search`): the caret in the box, ready to type.
  const focus = useSearchParams().get("focus") === "search";
  // Once the page's script runs (false while rendering on the server and hydrating).
  const enhanced = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [typed, setTyped] = useState(query);
  // Where the box sent the panel (Enter, or cleared): arriving there keeps what they've typed since.
  const [sent, setSent] = useState<string | null>(null);
  // Another search in the URL (back and forward): the box holds it.
  const [shownQuery, setShownQuery] = useState(query);
  if (query !== shownQuery) {
    setShownQuery(query);
    setSent(null);
    if (query !== sent) {
      setTyped(query);
    }
  }
  // React hears no input while it commits a view transition (the panel's move to a search's address, between leaving
  // the old screen and showing the new one), and sets the box back to what it rendered: a key pressed then is lost.
  // Heard here as well (the same text as onChange's, when React hears it too).
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = box.current!;
    const heard = () => setTyped(input.value);
    input.addEventListener("input", heard);
    return () => input.removeEventListener("input", heard);
  }, []);
  /** The latest search that came back; `failed` when it couldn't search (not counted in the insights). */
  const [found, setFound] = useState<{ query: string; results: DocsSearchResult[]; failed?: true } | null>(null);
  const latest = useRef(0);
  // What to count when they're done: the last search that came back.
  const searched = useRef<{ query: string; results: number } | null>(null);

  const q = typed.trim();
  // As the URL has it: the server's rendering under the box.
  const live = q !== query;
  useEffect(() => {
    const request = ++latest.current;
    if (!live || !q) {
      return;
    }
    const timer = setTimeout(async () => {
      let results: DocsSearchResult[] | null = null;
      try {
        results = await search(slug, q);
      } catch {
        // Offline, or the server failed: said below, and not counted as a search.
      }
      if (request === latest.current) {
        setFound(results ? { query: q, results } : { query: q, results: [], failed: true });
        searched.current = results ? { query: q, results: results.length } : null;
      }
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [slug, q, live, search]);

  const count = () => {
    if (searched.current) {
      log(slug, searched.current.query, searched.current.results);
    }
    searched.current = null;
  };
  // Leaving the list (opening a result, another tab): what they searched for counts.
  const countRef = useRef(count);
  useEffect(() => {
    countRef.current = count;
  });
  useEffect(() => () => countRef.current(), []);

  // Results for an earlier query stay until this one's come, so the list doesn't flicker as they type.
  const results = found ? found.results : [];
  const pending = live && q !== "" && found?.query !== q;

  return (
    <>
      {/* One 36px box, the portal's control corners (10px), as Feedback's search (Ask AI is in the tab's header). */}
      <div className="flex items-center gap-2 rounded-lg border border-input bg-card pr-1 pl-2.5 transition-colors has-[input:focus-visible]:border-ring has-[input:focus-visible]:ring-3 has-[input:focus-visible]:ring-ring/50 dark:bg-background">
        <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <form
          role="search"
          action={at("/widget")}
          onSubmit={(event) => {
            event.preventDefault();
            // `?q=` counts it itself, so a search as typed still on its way isn't kept to count again.
            latest.current++;
            searched.current = null;
            setSent(q);
            router.push(at(docsHref({ q })));
          }}
          className="flex min-w-0 flex-1 items-center gap-2"
        >
          <input type="hidden" name="tab" value="docs" />
          <Input
            ref={box}
            id={SEARCH_ID}
            type="search"
            name="q"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              // Cleared after a search at `?q=`: back to the docs, the field still open.
              if (!event.target.value.trim() && query) {
                setSent("");
                router.replace(at("/widget?tab=docs&focus=search"));
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                // Closes the search, not the panel (CLOSE_SCRIPT leaves a handled Escape alone): as the header's Search
                // pressed again, the focus back on it. With no Search to go back to (the empty Help center at a
                // collection's address, under that screen's header), Escape is the panel's.
                const search = document.querySelector<HTMLElement>("[data-docs-search]");
                if (search) {
                  event.preventDefault();
                  search.click();
                  search.focus();
                }
              }
            }}
            maxLength={200}
            autoFocus={focus}
            placeholder={w("searchPlaceholder")}
            aria-label={t("searchTheDocs")}
            // 13px as the mock where a pointer types; a touch screen keeps 16px, under which iOS zooms in on focus.
            className="h-[2.125rem] border-0 bg-transparent px-0 placeholder:text-[0.8125rem] focus-visible:ring-0 pointer-fine:text-[0.8125rem] dark:bg-transparent"
          />
          {/* Without the page's script, the only way to search. */}
          {!enhanced && (
            <Button type="submit" size="sm">
              {w("search")}
            </Button>
          )}
        </form>
        {/* Searching as they type: so the box never looks stuck. */}
        {pending && <LoaderCircleIcon aria-hidden className="mr-1.5 size-4 shrink-0 animate-spin text-muted-foreground" />}
      </div>
      {!live ? (
        <>
          {query && <AskAIButton question={query} />}
          {children}
        </>
      ) : (
        q && (
          <>
            <AskAIButton question={q} onAsk={count} />
            <div aria-busy={pending} className="flex flex-col gap-4">
              {results.length > 0 && <WidgetSearchResults query={found!.query} results={results} />}
              {pending && results.length === 0 && (
                <div aria-hidden className="flex flex-col gap-2">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3.5 w-5/6" />
                  <Skeleton className="h-3.5 w-1/2" />
                </div>
              )}
              {!pending && found?.failed && (
                <p role="alert" className="text-sm text-muted-foreground">
                  Couldn&apos;t search just now. Keep typing to try again.
                </p>
              )}
              {!pending && !found?.failed && results.length === 0 && <WidgetNoResults query={q} onBrowse={() => setTyped("")} />}
            </div>
          </>
        )
      )}
    </>
  );
}
