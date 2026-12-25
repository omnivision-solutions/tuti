"use client";

import type { ApiOperation } from "@tuti/shared/api-reference";
import { CornerDownLeftIcon, LoaderCircleIcon, LockIcon, SearchIcon, SparklesIcon } from "lucide-react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Fragment, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { useDocsAssistant } from "@/components/docs-assistant-context";
import { useDocsSearch } from "@/components/docs-search-calls";
import { usePortalHref, usePortalSlug } from "@/components/portal-base";
import { useTeamLanguage } from "@/components/portal-look";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "cn";
import { highlightParts } from "@/lib/highlight";
import { useShortcutLabel } from "@/lib/shortcut-keys";
import type { DocsSearchResult } from "@/server/docs-search";
import { Method } from "@/components/api-method";

/** How long typing pauses before the box searches. */
const SEARCH_DELAY_MS = 150;

/** `text` with the words the query's words begin marked, as the search matched them. */
function Highlighted({ text, query }: { text: string; query: string }) {
  return highlightParts(text, query).map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-sm bg-highlight px-0.5 text-highlight-foreground">
        {part}
      </mark>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

type Option = { id: string; href: string; result?: DocsSearchResult };

/** What the box, and its dialog, are called: with AI answers on, it asks as well as searches (the dialog's first row is "Ask AI"). */
const useBoxLabel = (askAI: boolean) => {
  const t = useTranslations("helpCenter");
  return askAI ? t("searchOrAsk") : t("searchDocs");
};

/**
 * The docs' one box for searching and asking, in the header: a plain GET form to /help
 * until the page's script runs (so it works without JavaScript), then a button that opens a search
 * dialog, as does ⌘K / Ctrl+K with `shortcut`. In it, results come as the reader types: first
 * "Ask AI" (or, with answers off, all the results) for what they typed, then the articles it finds,
 * each with the passage that matched and the words it matched marked. Arrow keys move between them,
 * Enter opens one. "Ask AI" asks in the portal's assistant (components/docs-assistant.tsx), where
 * they can follow up; without one, it goes to /help?q=. What they searched for is counted in the
 * team's insights once they're done (picking an article or "Ask AI", or closing it; /help?q= counts it there).
 */
export function DocsSearchBox({
  askAI,
  shortcut = false,
  query = "",
  inHeader = false,
  hero = false,
  className,
}: {
  askAI: boolean;
  shortcut?: boolean;
  /** What it starts with: the search on the page. */
  query?: string;
  /** The header's: taller below tablet width (where it's the whole width, see DocsSearch), narrower from there. */
  inHeader?: boolean;
  /** The docs home's big box, under its heading. */
  hero?: boolean;
  className?: string;
}) {
  const at = usePortalHref();
  const t = useTranslations("helpCenter");
  const label = useBoxLabel(askAI);
  // Once the page's script runs (false while rendering on the server and hydrating).
  const enhanced = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [open, setOpen] = useState(false);
  const assistant = useDocsAssistant();
  const shortcutText = useShortcutLabel("K");
  useEffect(() => {
    if (!shortcut) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key?.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcut]);

  // Without JavaScript it can only search (asking the AI needs the assistant): named for that.
  if (!enhanced) {
    return (
      <>
        {/* On phones the header's is the button's icon from the start, a link to the help center's own box until the script
            runs: the whole box would take a second line of the header till then. Without JavaScript, the box. */}
        {inHeader && (
          <Link
            href={at("/help")}
            aria-label={t("searchTheDocs")}
            className={cn("hidden size-9 items-center justify-center rounded-lg text-muted-foreground max-sm:[@media(scripting:enabled)]:flex", className)}
          >
            <SearchIcon aria-hidden className="size-4" />
          </Link>
        )}
        <form role="search" action={at("/help")} className={cn("relative", className, inHeader && "max-sm:[@media(scripting:enabled)]:hidden")}>
          <SearchIcon aria-hidden className={cn("pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground", hero && "left-4 size-5")} />
          <Input
            key={query}
            type="search"
            name="q"
            defaultValue={query}
            maxLength={200}
            placeholder={t("searchDocs")}
            aria-label={t("searchTheDocs")}
            className={cn("pl-8", inHeader && "h-9 md:h-8", hero && "h-14 rounded-lg bg-card pl-11 text-base shadow-sm")}
          />
        </form>
      </>
    );
  }
  return (
    <div role="search" className={cn("relative", className)}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        // Its text in its name (the search on the page, if any, after what the box does), for screen readers and voice control.
        aria-label={query ? t("boxWithQuery", { label, q: query }) : label}
        aria-haspopup="dialog"
        className={cn(
          "flex items-center gap-2 rounded-lg text-left text-muted-foreground transition-colors outline-none hover:bg-muted/50 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
          "w-full border border-input px-2.5 text-sm dark:bg-input/30",
          inHeader
            ? "h-9 max-sm:w-9 max-sm:justify-center max-sm:border-transparent max-sm:px-0 max-sm:dark:bg-transparent md:w-64 md:rounded-lg"
            : hero
              ? cn("h-[3.75rem] gap-3 rounded-xl bg-card px-5 text-[1.0625rem] shadow-card dark:bg-card", assistant && askAI && "pr-2.5")
              : "h-8",
        )}
      >
        <SearchIcon aria-hidden className={cn("shrink-0", hero ? "size-5" : "size-4")} />
        <span className={cn("flex-1 truncate", query && "text-foreground", inHeader && "max-sm:hidden")}>{query || label}</span>
        {/* The home's box says it too: ⌘K is the header's (the same box). */}
        {(shortcut || hero) && (
          <kbd aria-hidden className="rounded-md border border-b-2 bg-muted px-1.5 font-sans text-xs max-md:hidden">
            {shortcutText}
          </kbd>
        )}
        {/* Room for Ask AI (over it, below), as wide as it is in the page's language. */}
        {hero && askAI && assistant && (
          <span aria-hidden className={buttonVariants({ className: "invisible font-semibold" })}>
            <SparklesIcon />
            {t("askAI")}
          </span>
        )}
      </button>
      {/* The home's box: Ask AI at its end, straight to the assistant. */}
      {hero && askAI && assistant && (
        <Button
          type="button"
          onClick={() => assistant.open()}
          className="absolute top-1/2 right-2.5 -translate-y-1/2 font-semibold"
        >
          <SparklesIcon />
          {t("askAI")}
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        {open && <SearchDialog askAI={askAI} initialQuery={query} onClose={() => setOpen(false)} />}
      </Dialog>
    </div>
  );
}

function SearchDialog({ askAI, initialQuery, onClose }: { askAI: boolean; initialQuery: string; onClose: () => void }) {
  const slug = usePortalSlug();
  const { search, log } = useDocsSearch();
  const at = usePortalHref();
  const router = useRouter();
  const assistant = useDocsAssistant();
  const listId = useId();
  const t = useTranslations("helpCenter");
  const h = useTranslations("header");
  const label = useBoxLabel(askAI);
  // The articles' titles and passages: the team's words.
  const team = useTeamLanguage();
  const [query, setQuery] = useState(initialQuery);
  /** The latest search that came back; `failed` when it couldn't search (not counted in the insights). */
  const [found, setFound] = useState<{ query: string; results: DocsSearchResult[]; failed?: true } | null>(null);
  const [active, setActive] = useState(0);
  const latest = useRef(0);
  // What to count when they're done: the last search that came back.
  const searched = useRef<{ query: string; results: number } | null>(null);

  const q = query.trim();
  useEffect(() => {
    const request = ++latest.current;
    if (!q) {
      return;
    }
    const timer = setTimeout(async () => {
      let results: DocsSearchResult[] | null = null;
      try {
        results = await search(slug, q, true);
      } catch {
        // Offline, or the server failed: said below, and not counted as a search.
      }
      if (request === latest.current) {
        setFound(results ? { query: q, results } : { query: q, results: [], failed: true });
        searched.current = results ? { query: q, results: results.length } : null;
      }
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [slug, q, search]);

  // Results for an earlier query stay until this one's come, so the list doesn't flicker as they type.
  const results = q && found ? found.results : [];
  const pending = q !== "" && found?.query !== q;
  const options: Option[] = q
    ? [{ id: "all", href: `/help?${new URLSearchParams({ q })}` }, ...results.map((result) => ({ id: result.slug, href: `/help/${result.slug}`, result }))]
    : [];
  const current = Math.min(active, Math.max(options.length - 1, 0));

  const done = (counted: boolean) => {
    if (counted && searched.current) {
      log(slug, searched.current.query, searched.current.results);
    }
    searched.current = null;
  };
  // Closed without picking one (Escape, a click outside): what they searched for counts too.
  useEffect(
    () => () => {
      if (searched.current) {
        log(slug, searched.current.query, searched.current.results);
      }
    },
    [slug, log],
  );
  const choose = (option: Option) => {
    // Ask AI: in the assistant, where they can follow up (it doesn't count searches, so this does).
    if (option.id === "all" && askAI && assistant) {
      done(true);
      onClose();
      assistant.ask(q);
      return;
    }
    // /help?q= counts the search itself.
    done(option.id !== "all");
    onClose();
    router.push(at(option.href));
  };

  return (
    <DialogContent
      showCloseButton={false}
      className="top-3 max-h-[calc(100dvh-1.5rem)] translate-y-0 grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:top-[12vh] sm:max-h-[76vh] sm:max-w-xl"
    >
      <DialogTitle className="sr-only">{label}</DialogTitle>
      <div className="flex items-center gap-3 border-b px-4">
        {pending ? (
          <LoaderCircleIcon aria-hidden className="size-5 shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <SearchIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
        )}
        <input
          autoFocus
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={options.length > 0 ? `${listId}-${current}` : undefined}
          aria-label={label}
          placeholder={label}
          maxLength={200}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (options.length > 0) {
                setActive((current + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
              }
            } else if (event.key === "Enter" && !event.nativeEvent.isComposing && options[current]) {
              // (Not the Enter that ends composing a word with an input method: that one's the reader's.)
              event.preventDefault();
              choose(options[current]);
            }
          }}
          className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div className="overflow-y-auto p-2" aria-busy={pending}>
        {!q ? (
          <div className="flex flex-col items-center gap-3 px-3 py-6 text-sm text-muted-foreground">
            <p>{askAI ? t("typeToSearchOrAsk") : t("typeToSearch")}</p>
            {/* The way back to the conversation as it was (the header has no button of its own for it). */}
            {askAI && assistant && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  onClose();
                  assistant.open();
                }}
              >
                <SparklesIcon />
                {t("openAssistant")}
              </Button>
            )}
          </div>
        ) : (
          <ul id={listId} role="listbox" aria-label={t("searchResults")} className="flex flex-col gap-0.5">
            {options.map((option, i) => (
              <li key={option.id} id={`${listId}-${i}`} role="option" aria-selected={i === current}>
                <Link
                  href={at(option.href)}
                  tabIndex={-1}
                  onMouseMove={() => setActive(i)}
                  onClick={(event) => {
                    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) {
                      event.preventDefault();
                      choose(option);
                    }
                  }}
                  className={cn("flex items-center gap-3 rounded-lg px-3 py-2.5", i === current && "bg-muted")}
                >
                  {option.result ? (
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-center gap-1.5 break-words">
                        {/* An API reference's operation: its method first, as the reference's cards list them. */}
                        {option.result.method && <Method kind={option.result.method as ApiOperation["kind"]} />}
                        <span lang={option.result.lang ?? team} className="min-w-0 break-words">
                          {option.result.title}
                        </span>
                        {option.result.locked && <LockIcon aria-label={h("locked")} className="size-3.5 shrink-0 text-muted-foreground" />}
                      </span>
                      {option.result.snippet && (
                        <span lang={option.result.lang ?? team} className="line-clamp-1 text-sm break-words text-muted-foreground">
                          <Highlighted text={option.result.snippet} query={q} />
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      {askAI ? <SparklesIcon aria-hidden className="size-4 shrink-0" /> : <SearchIcon aria-hidden className="size-4 shrink-0" />}
                      <span className="shrink-0 font-medium">{askAI ? t("askAIColon") : t("allResultsFor")}</span>
                      <span className="truncate text-muted-foreground">{q}</span>
                    </span>
                  )}
                  <CornerDownLeftIcon aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", i !== current && "invisible")} />
                </Link>
              </li>
            ))}
            {pending && results.length === 0 && (
              <li aria-hidden className="flex flex-col gap-2 px-3 py-2.5">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3.5 w-5/6" />
              </li>
            )}
            {!pending && found?.failed && (
              <li role="alert" className="px-3 py-4 text-center text-sm text-muted-foreground">
                {t("searchFailed")}
              </li>
            )}
            {!pending && !found?.failed && results.length === 0 && (
              <li className="px-3 py-4 text-center text-sm text-muted-foreground">{t("noMatchDialog", { q })}</li>
            )}
          </ul>
        )}
      </div>
    </DialogContent>
  );
}
