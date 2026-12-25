"use client";

import type { MediaUrls } from "@tuti/content";
import { type ComponentProps, type Ref, startTransition, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import type { PostStatus } from "@tuti/db";
import { ChevronDownIcon, FunnelIcon, ListFilterIcon, PlusIcon, SearchIcon } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import type { GuestDetails } from "@/components/guest-details";
import { HeldBadge } from "@/components/sample-badge";
import { NewPostForm } from "@/components/new-post-form";
import { usePortalHref } from "@/components/portal-base";
import { PortalAvatar } from "@/components/portal-avatar";
import { STATUS_ICONS, STATUS_TEXT, StatusLabel } from "@/components/post-status-badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { WidgetBar } from "@/components/widget-bar";
import { Skeleton } from "@/components/ui/skeleton";
import { alone, errorMessage, useTRPCClient, widgetCall } from "@/components/trpc";
import { VoteButton } from "@/components/vote-button";
import { heardSignOut } from "@/lib/heard-sign-out";
import { timeAgo } from "@/lib/format";
import { latestOnly } from "@/lib/latest-only";
import { guestTokenFor, guestTokenToSend, readGuestToken, subscribeGuestTokens } from "@/lib/widget-guest-token";
import { type KnownVotes, withAnswer } from "@/lib/widget-votes";
import { postPath } from "@/lib/post-urls";
import { WIDGET_IDENTIFY_MESSAGE, WIDGET_READY_MESSAGE } from "@/lib/widget-messages";
import type { WidgetIdea } from "@/server/operations/widget-panel";
import { MAX_SEARCH, searchWords, STATUS_PARAMS, statusNamed, WIDGET_SORTS } from "@/lib/post-filters";
import { cn } from "@/lib/utils";
import { moveScreen, useConversationOpen } from "@/components/widget-screen";
import { useLocale, useTranslations } from "next-intl";
import { useTeamLanguage } from "@/components/portal-look";

type SignedIn = { id: string; token: string; name: string; named: boolean; email: string | null };

type SignInResult = { signedIn: SignedIn } | { error: string } | { signedOut: true } | { pending: true } | { signingOut: true } | { asking: true };



/** A sign-in exchange that failed (the network, the server): said in the panel's language where it's shown. */
const SIGN_IN_FAILED = "sign-in-failed";
/** Every useWidgetSignIn on the page, told each token's result: one listener trades each token once, as each works only once. */
const subscribers = new Set<{
  projectSlug: string;
  client: ReturnType<typeof useTRPCClient>;
  refresh: () => void;
  tell: (result: SignInResult) => void;
  /** Told at once, not with the pages: see `signedInNow`. */
  landedNow: (result: SignInResult) => void;
}>();

// One sign-in exchange at a time, the page's latest identity only: a slower one for someone before
// can't set its cookie or tell the panel after nobody, or someone else, is signed in.
const exchange = latestOnly();

function onIdentify(event: MessageEvent) {
  // Only from the page that embeds us; the token proves who it's for, whatever site that is.
  const data = event.data as { type?: unknown; token?: unknown; asking?: unknown } | null;
  const first = subscribers.values().next().value;
  if (event.source !== window.parent || data?.type !== WIDGET_IDENTIFY_MESSAGE || !first) {
    return;
  }
  // On the portal the panel is (widgetSession.*: the request's own, never an input).
  const { client, refresh } = first;
  const tell = (result: SignInResult) => {
    for (const subscriber of subscribers) {
      subscriber.tell(result);
    }
  };
  // Traded (or cleared): the panel's reader cookie changed, so its pages are read again for whoever's here now (a private
  // portal shows itself only to its readers), with the news of who that is.
  const landed = (result: SignInResult) => {
    for (const subscriber of subscribers) {
      subscriber.landedNow(result);
    }
    startTransition(() => {
      refresh();
      tell(result);
    });
  };
  // The page is asking its app for a token: one's coming, or it says nobody's signed in.
  if (data.asking === true) {
    tell({ asking: true });
    return;
  }
  // The page signs nobody in: whoever was is on their way out (Home stops showing them at once).
  if (data.token === null) {
    tell({ signingOut: true });
    // Signed out here even if clearing the cookie fails (it lasts until the browser closes or the token expires).
    exchange(() => client.widgetSession.signOut.mutate({}, alone).catch(() => {}), () => landed({ signedOut: true }));
    return;
  }
  if (typeof data.token !== "string") {
    return;
  }
  // A token came: someone's signing in, however long trading it takes.
  tell({ pending: true });
  const token = data.token;
  exchange(
    // A failed exchange (the network, the server) signs nobody in, not whoever was before.
    () =>
      // With their guest's token, if they've been one here: what the guest did becomes theirs (server/guests.ts).
      client.widgetSession.signIn.mutate({ token }, { context: { ...widgetCall(null, readGuestToken(first.projectSlug)).context, alone: true } }).then(
        ({ person, refused }) => person ?? { error: refused ?? SIGN_IN_FAILED },
        () => ({ error: SIGN_IN_FAILED }),
      ),
    (result) => landed("error" in result ? { error: result.error } : { signedIn: result }),
  );
}

/**
 * Who the customer's page signs in to the widget (Tuti.identify): asks the page for a sign-in
 * token from the customer's app and trades it for a widget token (with `enabled`, so a page
 * that only might need it doesn't ask for a token it won't use).
 */
export function useWidgetSignIn(projectSlug: string, enabled = true) {
  const [signedIn, setSignedIn] = useState<SignedIn | null>(null);
  const [error, setError] = useState<string>();
  const t = useTranslations("widget");
  const client = useTRPCClient();
  const router = useRouter();
  // Whether it's known who's here: the page answered (someone, or nobody), or didn't within 3 seconds (a panel
  // opened on its own, or a page with an older script, which sends only tokens), or 10 once it said it's asking its app.
  const [known, setKnown] = useState(false);
  // The page said it signs nobody in, since it was last asked (enabled again, it's asked again): not
  // just that it didn't answer in time, nor that its token didn't check out.
  const [nobody, setNobody] = useState(false);
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (enabled !== wasEnabled) {
    setWasEnabled(enabled);
    setNobody(false);
  }
  // A token from the page is being traded.
  const [pending, setPending] = useState(false);
  // The page signed nobody in, and that's being done: whoever was signed in may not be any more.
  const [signingOut, setSigningOut] = useState(false);
  // Who the panel's cookie is for since the last exchange landed, without waiting for its pages to be read again.
  const [signedInNow, setSignedInNow] = useState<SignedIn | null>(null);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const signedNobodyIn = heardSignOut();
    const subscriber = {
      projectSlug,
      client,
      refresh: () => router.refresh(),
      landedNow: (result: SignInResult) => setSignedInNow("signedIn" in result ? result.signedIn : null),
      tell: (result: SignInResult) => {
        // The page is asking its app: a slow app gets 10 seconds, not 3; one that never answers is still given up on.
        if ("asking" in result) {
          clearTimeout(giveUp);
          giveUp = setTimeout(() => setKnown(true), 10_000);
          return;
        }
        setNobody(signedNobodyIn(result));
        // Someone's signing in: until it's traded (even after the 3 seconds), they may not be who's shown.
        if ("pending" in result) {
          clearTimeout(giveUp);
          setPending(true);
          return;
        }
        // Signing out: only Home, which hides whoever was, minds (a visitor's Messages carry on).
        if ("signingOut" in result) {
          setSigningOut(true);
          return;
        }
        setPending(false);
        setSigningOut(false);
        setKnown(true);
        // A token that doesn't check out: nobody's signed in, not whoever was before it.
        if ("error" in result) {
          setError(result.error);
          setSignedIn(null);
        } else if ("signedOut" in result) {
          setError(undefined);
          setSignedIn(null);
        } else {
          setError(undefined);
          setSignedIn(result.signedIn);
        }
      },
    };
    if (subscribers.size === 0) {
      window.addEventListener("message", onIdentify);
    }
    subscribers.add(subscriber);
    // Ready for a token (the page may have one; nothing secret in this message).
    window.parent.postMessage({ type: WIDGET_READY_MESSAGE }, "*");
    // Only if no token comes at all: once one has, it waits for its result.
    let giveUp = setTimeout(() => setKnown(true), 3000);
    return () => {
      clearTimeout(giveUp);
      subscribers.delete(subscriber);
      if (subscribers.size === 0) {
        window.removeEventListener("message", onIdentify);
      }
    };
  }, [projectSlug, enabled, client, router]);

  return {
    signedIn,
    // What's kept in the browser for each reader (the assistant's conversation) goes by this: it has nothing of theirs
    // to read again, and a page left before the pages come back would leave it under whoever was.
    signedInNow,
    // A failed exchange, in the panel's language; the server's own answers as it gives them.
    error: error === SIGN_IN_FAILED ? t("couldntSignIn") : error,
    known: !enabled || known,
    pending: enabled && pending,
    signingOut: enabled && signingOut,
    nobody: enabled && nobody,
  };
}

/** Signing in on the portal in a new tab, coming back to `path` there (the panel's own sign-in is the customer's page's). */
export const signInTo = (path: string) => `/sign-in?${new URLSearchParams({ next: path })}`;

/** A board as the widget's Feedback has it (widget.frame's `boards`), with its words for posting (its own, else the defaults). */
export type WidgetBoard = {
  slug: string;
  name: string;
  /** Its name's language: the panel's where it's translated, else the team's. */
  lang?: string;
  /** Its ideas the reader sees that aren't done yet. */
  count: number;
  /** How many of them are in each status (none for a status without any). */
  statuses: { status: PostStatus; count: number }[];
  /** Its button's words: its own, else "New post" (as the portal's header button). */
  button: string;
  /** Its form's: its own, else the defaults. */
  postButton: string;
  /** Its form's header: its button's own words, else "New idea". */
  heading: string;
  /** The heading's language where it's the board's own words (the team's, never translated), not the panel's. */
  headingLang?: string;
  titlePlaceholder: string;
  detailsPlaceholder: string;
};

/** Said after the panel puts a board or order in its address (history.pushState fires no event of its own). */
const ADDRESS_CHANGED = "tuti:widget-address";
const subscribeAddress = (changed: () => void) => {
  window.addEventListener("popstate", changed);
  window.addEventListener(ADDRESS_CHANGED, changed);
  return () => {
    window.removeEventListener("popstate", changed);
    window.removeEventListener(ADDRESS_CHANGED, changed);
  };
};
/** No store: what useSyncExternalStore reads is only whether the page's script has run (hydrated). */
const noStore = () => () => {};

/** The board a new post is being written on (`new`: its slug), "" for the address's board or the first (a title from Docs), else null. */
const postingIn = (params: URLSearchParams) => params.get("new") ?? (params.get("title") ? "" : null);

/** The address's board, order, new post, search (`q`: none while it's closed) and status, as one string (a snapshot useSyncExternalStore can compare). */
const addressOf = (search: string) => {
  const params = new URLSearchParams(search);
  return JSON.stringify([params.get("board"), params.get("sort"), postingIn(params), params.get("q"), params.get("status")]);
};
type Address = [board: string | null, sort: string | null, posting: string | null, q: string | null, status: string | null];
/** The list's part of the panel's address as the page was read: `board`, `sort`, `status`, `new` (a new post's board) and `q`. */
type GivenAddress = { board?: string; sort?: string; status?: string; new?: string; q?: string };
/** The address as the page was read (`given`), before the page's script runs. */
const givenAddress = (given: GivenAddress, defaultTitle?: string) =>
  JSON.stringify([given.board ?? null, given.sort ?? null, given.new ?? (defaultTitle ? "" : null), given.q ?? null, given.status ?? null]);

/**
 * The filters an address asks for, for this reader: a board only of several they see (any other is All boards), Mine only
 * where it's offered, and a status only without Mine (which lists every status). `set`: any of them is.
 */
function filtersOf<Board extends { slug: string }>(boards: Board[], boardAsked: string | null | undefined, asked: string | null | undefined, statusAsked: string | null | undefined, mine: boolean) {
  const board = boards.length > 1 ? boards.find(({ slug }) => slug === boardAsked) : undefined;
  const sort = mine && asked === "mine" ? ("mine" as const) : (WIDGET_SORTS.find((name) => name === asked) ?? "trending");
  const status = sort === "mine" ? undefined : statusNamed(statusAsked);
  return { board, sort, status, set: !!board || !!status || sort !== "trending" };
}

/**
 * `changes` in the panel's address, without `title` (that post was started): a new entry (Back goes to the board or order
 * before), or in place of this one (`replace`, as a search is typed).
 */
function moveAddress(changes: Record<string, string | null>, replace = false) {
  // A search still waiting to be written (FeedbackSearch's 250ms) goes into this entry first, so Back comes to what was
  // typed, not the words before it.
  const typing = document.getElementById(SEARCH_ID) as HTMLInputElement | null;
  const here = new URL(window.location.href);
  if (typing && !("q" in changes) && typing.value !== here.searchParams.get("q")) {
    here.searchParams.set("q", typing.value);
    window.history.replaceState(null, "", here);
  }
  const url = new URL(window.location.href);
  url.searchParams.delete("title");
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) {
      url.searchParams.delete(name);
    } else {
      url.searchParams.set(name, value);
    }
  }
  // Null, not Next's own history state: Next takes it as the page's own change and follows (useSearchParams).
  window.history[replace ? "replaceState" : "pushState"](null, "", url);
  window.dispatchEvent(new Event(ADDRESS_CHANGED));
}

/** Whether Feedback offers Mine (someone's here with ideas of their own), as its list last knew: for the header's filter. */
let mineOffered: boolean | null = null;
const mineWatchers = new Set<() => void>();
const offerMine = (offered: boolean) => {
  if (offered !== mineOffered) {
    mineOffered = offered;
    mineWatchers.forEach((changed) => changed());
  }
};
const watchMine = (changed: () => void) => {
  mineWatchers.add(changed);
  return () => void mineWatchers.delete(changed);
};

/**
 * Whether Feedback's filters (FeedbackFilters, atop the list) are open though none be set: opened by the header's Filter,
 * until one is set (from there they show while any is, and go as the last one is taken off) or Filter closes them; a
 * post read meanwhile leaves them open. `focus`: opened by Filter just now, so the first of them takes the focus as it shows, once.
 */
let filtersOpened = false;
let focusFilters = false;
const filtersWatchers = new Set<() => void>();
const openFilters = (opened: boolean, focus = false) => {
  focusFilters = focus;
  if (opened !== filtersOpened) {
    filtersOpened = opened;
    filtersWatchers.forEach((changed) => changed());
  }
};
const takeFiltersFocus = () => {
  const focus = focusFilters;
  focusFilters = false;
  return focus;
};
const watchFilters = (changed: () => void) => {
  filtersWatchers.add(changed);
  return () => void filtersWatchers.delete(changed);
};
const useFiltersOpened = () => useSyncExternalStore(watchFilters, () => filtersOpened, () => false);
/**
 * A pill's menu changed a filter just now: was it the last one, Filter takes the focus that pill had as the row goes
 * (WidgetFeedbackTools, with the render that pick brings it). A row that goes another way with the focus on a pill
 * (Back past its last filter) hands the focus over itself (FeedbackFilters); with the focus elsewhere or on nothing
 * (a sign-out under Mine, the reader on the host's page) it's someone else's, and stays.
 */
let filterPicked = false;

/** The search field's id: the header's Search opens it and gives it the focus. */
const SEARCH_ID = "widget-feedback-search";
/** The filters' row's: the header's Filter opens it. */
const FILTERS_ID = "widget-feedback-filters";

/**
 * Feedback's header controls, beside Close: Filter (the filters' row atop the list: FeedbackFilters; again, it closes the
 * row and takes every filter off, as Search does its words; a dot on it while any is set) and Search (a field atop the list, its words in the address's
 * `q`). None while a new post is written.
 */
export function WidgetFeedbackTools({ boards, portalSignedIn, address: given }: { boards: Pick<WidgetBoard, "slug">[]; portalSignedIn: boolean; address: GivenAddress }) {
  const t = useTranslations("widget");
  const address = useSyncExternalStore(subscribeAddress, () => addressOf(window.location.search), () => givenAddress(given));
  const [boardAsked, asked, posting, q, statusAsked] = JSON.parse(address) as Address;
  const mine = useSyncExternalStore(watchMine, () => mineOffered ?? portalSignedIn, () => portalSignedIn);
  const hydrated = useSyncExternalStore(noStore, () => true, () => false);
  const opened = useFiltersOpened();
  const { set } = filtersOf(boards, boardAsked, asked, statusAsked, mine);
  const filters = set || opened;
  const filter = useRef<HTMLButtonElement>(null);
  // With each render: a pill's pick is this one's (the address it changed renders this), and no later one's.
  useEffect(() => {
    // A filter set: the row is that filter's from here, so it goes as the last one is taken off.
    if (set) {
      openFilters(false);
    }
    // Gone with its last filter, taken off in a pill's menu: the focus that pill had comes to Filter.
    if (filterPicked && !filters) {
      filter.current?.focus();
    }
    filterPicked = false;
  });
  if (posting !== null) {
    return null;
  }
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={!hydrated}
        aria-label={t("filter")}
        title={t("filter")}
        aria-expanded={filters}
        aria-controls={filters ? FILTERS_ID : undefined}
        ref={filter}
        data-feedback-filter
        className="relative"
        onClick={() => {
          openFilters(!filters, !filters);
          if (set) {
            moveAddress({ board: null, sort: null, status: null });
          }
        }}
      >
        <FunnelIcon aria-hidden />
        {/* A filter set: a dot in the accent, so the header says so with the row scrolled away (the row itself says which). */}
        {set && <span data-filters-set aria-hidden className="absolute top-0.75 right-0.75 size-2 rounded-full bg-primary ring-2 ring-card" />}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        data-feedback-search
        disabled={!hydrated}
        aria-label={t("search")}
        title={t("search")}
        aria-expanded={q !== null}
        aria-controls={q !== null ? SEARCH_ID : undefined}
        onClick={() => moveAddress({ q: q === null ? "" : null })}
      >
        <SearchIcon aria-hidden />
      </Button>
    </>
  );
}

/** Whether a new post is being written on Feedback (`feedback`: there's a board to post on), as the panel's address says as it changes. */
const usePostingNow = (feedback: boolean, given: boolean) =>
  useSyncExternalStore(subscribeAddress, () => feedback && postingIn(new URLSearchParams(window.location.search)) !== null, () => given);

/** The tab's header, but not over a new post or a conversation in Messages (`conversation`: the address opens one): each has its own (WidgetBar). */
export function WidgetTabHeader({ feedback, posting: given, conversation, children }: { feedback: boolean; posting: boolean; conversation: boolean; children: React.ReactNode }) {
  const posting = usePostingNow(feedback, given);
  return useConversationOpen(conversation) || posting ? null : children;
}

/**
 * The panel's footer: the tabs, and "Powered by tuti" under them. No tabs while one item is open (`reading`), nor while a
 * new post is written on Feedback (its Back link the way out), which the panel's address says as it changes, nor while a
 * conversation is open in Messages (`conversation`: the address opens one), which Messages says.
 */
export function WidgetFooter({ reading, feedback, posting: given, conversation, poweredBy, tabs, children }: { reading: boolean; feedback: boolean; posting: boolean; conversation: boolean; poweredBy: boolean; tabs: React.ReactNode; children: React.ReactNode }) {
  const posting = usePostingNow(feedback, given);
  const alone = useConversationOpen(conversation) || reading || posting;
  return (
    <footer className={cn("flex flex-col gap-1 border-t pb-2", alone && (poweredBy ? "pt-2" : "hidden"))}>
      {!alone && tabs}
      {children}
    </footer>
  );
}

/**
 * Who votes and comments in the panel, and voting as them: the portal's signed-in reader (`portalSignedIn`, on the portal's
 * own site), else the person the customer's page signs in (useWidgetSignIn, by their token); where the project takes
 * guests (server/guests.ts) and nobody's signed in, a guest, by the panel's own guest token, made on their first action.
 * `initialGuests`: as the page was read (`ask`, their first vote or comment asks for a name and email; `known`, it doesn't).
 */
export function useWidgetVoter(projectSlug: string, portalSignedIn: boolean, initialGuests?: "ask" | "known") {
  const t = useTranslations("widget");
  const { signedIn, error, known, pending, signingOut } = useWidgetSignIn(projectSlug, !portalSignedIn);
  const client = useTRPCClient();
  const token = signedIn?.token ?? null;
  const viewer = portalSignedIn || !!signedIn;
  // As the list last answered; known once they've voted as one. Someone signed in or out: asked again until the list says
  // (their guest may have become an account's).
  const [guests, setGuests] = useState(initialGuests);
  const [guestsFor, setGuestsFor] = useState(token);
  if (token !== guestsFor) {
    setGuestsFor(token);
    setGuests((before) => (before === "known" ? "ask" : before));
  }
  // Their guest's token: kept from before (none as the page is read), here or in another tab, or made on their first vote
  // or post (one at a time here; guestTokenFor keeps one another tab made meanwhile).
  const guestToken = useSyncExternalStore(subscribeGuestTokens, () => readGuestToken(projectSlug), () => null);
  const making = useRef<Promise<string | null> | null>(null);
  const widgetGuest = () =>
    (making.current ??= guestTokenFor(projectSlug, () => client.widgetSession.guest.mutate({}, alone).then(({ token: made }) => made))
      // Failed (the network, the server): nothing's sent (see `vote`, and the form's); the next try asks again.
      .catch(() => null)
      .finally(() => {
        making.current = null;
      }));
  // Each call as the page's person (their token), else as their guest's token where they have one.
  const sentGuest = guestTokenToSend({ token, portalSignedIn, guestToken });
  const as = (guestNow = sentGuest) => widgetCall(token, guestTokenToSend({ token, portalSignedIn, guestToken: guestNow }));
  // Nobody's signed in (as far as the page said, or didn't within its time), and guests are welcome: they act as one.
  const guest = known && !viewer ? guests : undefined;
  // Who votes here: what's known of their votes is theirs only.
  const identity = portalSignedIn ? "portal" : (signedIn?.id ?? null);
  // A vote as the widget's person: their token, or (on the portal's own site) its signed-in session; else as a guest.
  const vote = async (number: number, voted: boolean, details?: GuestDetails): Promise<{ error: string } | { votes: number }> => {
    const guestNow = guest ? await widgetGuest() : null;
    // No token (it couldn't be made): not sent, rather than as whoever the panel's cookie is.
    if (guest && !guestNow) {
      return { error: t("couldntSend") };
    }
    return client.votes.set.mutate({ project: projectSlug, number, voted, ...(details && { guest: details }) }, as(guestNow)).then(
      (result) => {
        if (guest) {
          setGuests("known");
        }
        return { votes: result.votes };
      },
      (error: unknown) => ({ error: errorMessage(error) }),
    );
  };
  return { signedIn, error, known, pending, signingOut, token, viewer, guest, setGuests, widgetGuest, sentGuest, as, identity, vote };
}

/**
 * Where the list was left for a post opened from it (its address, the post and the scroll), kept in this tab while the post
 * is open (a reload too), taken once as a list shows again. Storage refused (a frame's, by the browser): nothing's kept.
 */
const LEFT_FOR_POST = "tuti:widget-left-for-post";
const leftForPost = {
  keep(left: { list: string; post: number; scroll: number }) {
    try {
      sessionStorage.setItem(LEFT_FOR_POST, JSON.stringify(left));
    } catch {}
  },
  take(): { list: string; post: number; scroll: number } | null {
    try {
      const left = sessionStorage.getItem(LEFT_FOR_POST);
      sessionStorage.removeItem(LEFT_FOR_POST);
      return left ? JSON.parse(left) : null;
    } catch {
      return null;
    }
  },
};

/**
 * Feedback's search, atop the list while it's open (the address's `q`, "" with nothing typed yet): its words go in the
 * address as they're typed (in place, not as entries of their own), a moment after the last key. Opened by the header's
 * Search, it takes the focus; Escape closes it (not the panel), the focus back on Search.
 */
function FeedbackSearch({ q }: { q: string }) {
  const feedback = useTranslations("feedback");
  const [typed, setTyped] = useState(q);
  // The address moved on its own (Back, Forward): its words.
  const [was, setWas] = useState(q);
  if (q !== was) {
    setWas(q);
    if (q.trim() !== typed.trim()) {
      setTyped(q);
    }
  }
  useEffect(() => {
    if (typed === new URLSearchParams(window.location.search).get("q")) {
      return;
    }
    const later = setTimeout(() => moveAddress({ q: typed }, true), 250);
    return () => clearTimeout(later);
  }, [typed]);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Opened with nothing in it: by Search (a reload or Back with words keeps the focus where it is).
    if (q === "") {
      field.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it opens
  }, []);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-input bg-card pl-2.5 transition-colors has-[input:focus-visible]:border-ring has-[input:focus-visible]:ring-3 has-[input:focus-visible]:ring-ring/50 dark:bg-background">
      <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <Input
        ref={field}
        id={SEARCH_ID}
        type="search"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            // Closes the search, not the panel (CLOSE_SCRIPT leaves a handled Escape alone).
            event.preventDefault();
            moveAddress({ q: null });
            document.querySelector<HTMLElement>("[data-feedback-search]")?.focus();
          }
        }}
        placeholder={feedback("searchIdeas")}
        aria-label={feedback("searchIdeas")}
        maxLength={MAX_SEARCH}
        // 13px as the mock where a pointer types; a touch screen keeps 16px, under which iOS zooms in on focus.
        className="h-[2.125rem] border-0 bg-transparent px-0 placeholder:text-[0.8125rem] focus-visible:ring-0 pointer-fine:text-[0.8125rem] dark:bg-transparent"
      />
    </div>
  );
}

/** A filter's pill: outlined, the one that's set in the accent (its soft tint, its text and a border in it, as a new post's board pills). */
const FILTER_PILL =
  "widget-press inline-flex h-7 items-center gap-1.5 rounded-full border pr-2 pl-2.5 text-[0.8125rem] font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0";
const filterPill = (set: boolean, className: string) =>
  cn(FILTER_PILL, set ? "border-primary/45 bg-soft font-semibold text-soft-foreground" : "border-border bg-card hover:bg-muted aria-expanded:bg-muted", className);
/** The statuses in the status filter's order: what's being worked on first (as the portal board's menu). */
const FILTER_STATUSES = ["IN_PROGRESS", "PLANNED", "UNDER_REVIEW", "OPEN", "COMPLETED", "CLOSED"] as const satisfies readonly PostStatus[];
const statusParam = (status: PostStatus) => Object.keys(STATUS_PARAMS).find((param) => STATUS_PARAMS[param] === status)!;

/**
 * Feedback's filters, atop the list once the header's Filter opens them, and whenever one is set (so a list that's
 * filtered says how; gone as the last one is taken off): the board (of several), the status and the order, each a pill with its own menu, the ones set in
 * the accent. Each goes in the panel's address (`board`, `status`, `sort`). The counts are the reader's ideas on the
 * board shown in each status, and each board's in the status shown. Mine lists every status, so the status is off with it.
 * With too little room the board's name is cut short first (its menu has it whole); then they wrap.
 */
function FeedbackFilters({ boards, board, status, sort, mine }: { boards: WidgetBoard[]; board?: WidgetBoard; status?: PostStatus; sort: "mine" | (typeof WIDGET_SORTS)[number]; mine: boolean }) {
  const t = useTranslations("widget");
  const feedback = useTranslations("feedback");
  const locale = useLocale();
  const row = useRef<HTMLDivElement>(null);
  const pick = (changes: Record<string, string | null>) => {
    filterPicked = true;
    moveAddress(changes);
  };
  // As the row goes with the focus on a pill (Back past its last filter): Filter takes it, before the pill is taken out
  // (a layout effect's cleanup is). Handed over here, not told to the header: on a page just read the header renders
  // the new address a commit before this row goes, and would hear of it too late. Only with the focus in this frame: a
  // browser that keeps a frame's focused element while the reader is on the host's page (Firefox; Chromium forgets it)
  // would take the focus from that page. Not while Filter holds the row open, none set: it isn't going then (in
  // development React runs this cleanup once as the row shows, its first pill just focused).
  useLayoutEffect(() => {
    const pills = row.current;
    return () => {
      if (!filtersOpened && document.hasFocus() && pills?.contains(document.activeElement)) {
        document.querySelector<HTMLElement>("[data-feedback-filter]")?.focus();
      }
    };
  }, []);
  useEffect(() => {
    // Opened by Filter just now: its first pill takes the focus (not as a filtered list is read, or the tab comes back).
    if (takeFiltersFocus()) {
      row.current?.querySelector("button")?.focus();
    }
  }, []);
  // Toasts appear top-center, where the row is: while it shows they start below it (globals.css), wherever it ends
  // (under the search's field, wrapped onto two lines, scrolled away). Placed again with each render, as what's above it changes.
  useEffect(() => {
    const root = document.documentElement;
    const place = () => root.style.setProperty("--widget-filters-bottom", `${row.current?.getBoundingClientRect().bottom ?? 0}px`);
    place();
    // Its own size too: its pills wrap again when their font comes, with no render.
    const observer = new ResizeObserver(place);
    if (row.current) {
      observer.observe(row.current);
    }
    window.addEventListener("scroll", place, { passive: true, capture: true });
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
      root.style.removeProperty("--widget-filters-bottom");
    };
  });
  const countIn = (among: WidgetBoard[], one?: PostStatus) => among.reduce((sum, { count, statuses }) => sum + (one ? (statuses.find((its) => its.status === one)?.count ?? 0) : count), 0);
  const count = (n: number) => <span className="ml-auto pl-4 text-xs text-muted-foreground tabular-nums">{n.toLocaleString(locale)}</span>;
  const chevron = <ChevronDownIcon aria-hidden className="opacity-60" />;
  const StatusIcon = status && STATUS_ICONS[status];
  return (
    <div ref={row} id={FILTERS_ID} role="group" aria-label={t("filter")} className="flex flex-wrap gap-1.5">
      {boards.length > 1 && (
        <DropdownMenu>
          {/* As wide as its name with room for it, down to 4rem without (the others keep theirs). */}
          <DropdownMenuTrigger className={filterPill(!!board, "max-w-max min-w-0 flex-[1_1_4rem]")}>
            <span className="sr-only">{feedback("boardMenu")} </span>
            <span lang={board?.lang} className="truncate">
              {board?.name ?? feedback("allBoards")}
            </span>
            {chevron}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-auto min-w-52">
            <DropdownMenuRadioGroup value={board?.slug ?? ""} onValueChange={(value: string) => value !== (board?.slug ?? "") && pick({ board: value || null })}>
              {[{ slug: "", name: feedback("allBoards"), lang: undefined, n: countIn(boards, status) }, ...boards.map((one) => ({ ...one, n: countIn([one], status) }))].map((one) => (
                <DropdownMenuRadioItem key={one.slug} value={one.slug} closeOnClick>
                  <span lang={one.lang}>{one.name}</span>
                  {count(one.n)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger disabled={sort === "mine"} className={filterPill(!!status, "shrink-0")}>
          <span className="sr-only">{feedback("statusLabel")} </span>
          {StatusIcon && <StatusIcon aria-hidden className={STATUS_TEXT[status]} />}
          {status ? feedback(`status.${status}`) : feedback(sort === "mine" ? "everyIdea" : "notDoneYet")}
          {chevron}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto min-w-52">
          <DropdownMenuRadioGroup value={status ? statusParam(status) : ""} onValueChange={(value: string) => statusNamed(value) !== status && pick({ status: value || null })}>
            <DropdownMenuRadioItem value="" closeOnClick>
              <ListFilterIcon aria-hidden className="text-muted-foreground" />
              {feedback("notDoneYet")}
              {count(countIn(board ? [board] : boards))}
            </DropdownMenuRadioItem>
            <DropdownMenuSeparator />
            {/* Each status with ideas on any board (the same ones whichever board is shown), and the one shown. */}
            {FILTER_STATUSES.filter((one) => one === status || countIn(boards, one) > 0).map((one) => {
              const Icon = STATUS_ICONS[one];
              return (
                <DropdownMenuRadioItem key={one} value={statusParam(one)} closeOnClick>
                  <Icon aria-hidden className={STATUS_TEXT[one]} />
                  {feedback(`status.${one}`)}
                  {count(countIn(board ? [board] : boards, one))}
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger className={filterPill(sort !== "trending", "shrink-0")}>
          <span className="sr-only">{feedback("sort")} </span>
          {sort === "mine" ? t("mine") : feedback(SORTS.find(([key]) => key === sort)![1])}
          {chevron}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto min-w-40">
          {/* Mine lists every status: picking it takes the status off, for good (it isn't back with another order). */}
          <DropdownMenuRadioGroup value={sort} onValueChange={(value: string) => value !== sort && pick({ sort: value === "trending" ? null : value, ...(value === "mine" && { status: null }) })}>
            {SORTS.map(([key, name]) => (
              <DropdownMenuRadioItem key={key} value={key} closeOnClick>
                {feedback(name)}
              </DropdownMenuRadioItem>
            ))}
            {mine && (
              <DropdownMenuRadioItem value="mine" closeOnClick>
                {t("mine")}
              </DropdownMenuRadioItem>
            )}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The orders, as the portal's board page names them (Trending first); Mine after them, for someone it has ideas for. */
const SORTS = [
  ["trending", "trending"],
  ["top", "top"],
  ["new", "newest"],
] as const;

/**
 * The widget's Feedback tab, as the portal's board: the ideas (its status where it says something, the title and a line
 * of its text) with their vote boxes, the search field once the header's Search opens it, and a floating button for the
 * tab's one action: the words of the board it opens (the one shown, else the first; "Share an idea" for a board without
 * its own), opening that board's form (the similar ideas as they type, to vote on instead). The board, status, order and search (the header's
 * Filter and Search: WidgetFeedbackTools; FeedbackFilters, FeedbackSearch) are in the panel's address (`board`, `status`, `sort`, `q`), so Back and a reload keep them. Reading needs no one; voting and posting are the portal's signed-in user's (`portalSignedIn`, on the
 * portal's own site) or the person the customer's page signs in (useWidgetSignIn); otherwise they sign in on the portal in
 * a new tab, coming back to that idea, or to the board with the title they typed. Where the project takes guests
 * (server/guests.ts), someone nobody signed in votes and posts as one instead, by the panel's own reader cookie.
 */
export function WidgetFeedback({
  projectSlug,
  boards,
  portalSignedIn,
  mediaUrls,
  screenshots,
  ideas: initialIdeas,
  more: initialMore = false,
  defaultTitle,
  guests: initialGuests,
  address: given,
}: {
  projectSlug: string;
  /** Every board the reader sees, oldest first (at least one). */
  boards: WidgetBoard[];
  portalSignedIn: boolean;
  /** For image uploads, which need the portal's sign-in. */
  mediaUrls: MediaUrls | null;
  /** "Attach a screenshot" to a post: where the server takes uploads. */
  screenshots: boolean;
  /** The ideas the address asks for, as whoever's here on the portal's own site (or nobody) sees them. */
  ideas: WidgetIdea[];
  /** More match than those (the list's first page). */
  more?: boolean;
  /** A title to start a post with (Docs' "Post feedback"): the form opens with it, on the address's board or the first. */
  defaultTitle?: string;
  /**
   * Where the project takes guests, as whoever's here on the portal's own site (or nobody): `ask`, they haven't been one
   * here yet, so their first vote or post asks for a name and email (both optional); `known`, they have.
   */
  guests?: "ask" | "known";
  /** The list's part of the address as the page was read (the panel reads its own address after that). */
  address: GivenAddress;
}) {
  const t = useTranslations("widget");
  const feedback = useTranslations("feedback");
  const locale = useLocale();
  // Ideas' titles: their people's words, in the default language (L3).
  const team = useTeamLanguage();
  const { signedIn, error, known, pending, token, viewer, guest, setGuests, widgetGuest, sentGuest, as, identity, vote } = useWidgetVoter(projectSlug, portalSignedIn, initialGuests);
  const link = usePortalHref();
  const client = useTRPCClient();
  const identityNow = useRef(identity);
  useEffect(() => {
    identityNow.current = identity;
  }, [identity]);
  // The board and order the address asks for: a board they don't see is All boards; Mine only for whoever has ideas here.
  // Read from the window's address, not Next's router: Back and Forward, and its own entries, as they happen.
  const address = useSyncExternalStore(subscribeAddress, () => addressOf(window.location.search), () => givenAddress(given, defaultTitle));
  const [boardAsked, asked, postAsked, q, statusAsked] = JSON.parse(address) as Address;
  // As much as widgetIdeas.list takes (an address can say more).
  const words = searchWords(q);
  // The header's filter offers Mine as this list does.
  const offered = viewer || guest === "known";
  const { board, sort, status, set } = filtersOf(boards, boardAsked, asked, statusAsked, offered);
  const mine = sort === "mine";
  const filtersOpened = useFiltersOpened();
  // A new entry in the panel's history (Back goes to the board or order before), without `title`: that post was started.
  const go = (changes: Record<string, string | null>) => {
    setStartTitle(undefined);
    moveAddress(changes);
  };
  useEffect(() => {
    offerMine(offered);
  }, [offered]);
  // The list shown and what it was asked for (whose, Mine or the order, the board and the search's words).
  const listKey = `${token}:${sort}:${board?.slug ?? ""}:${status ?? ""}:${words}`;
  // What the page's list was read for (the page's Feedback: `given`, nobody's token, Mine only for the portal's reader). A
  // panel brought back from Next's router cache may be at another address now (its own entries): that one's asked for.
  const read = filtersOf(boards, given.board, given.sort, given.status, portalSignedIn);
  const readKey = `${null}:${read.sort}:${read.board?.slug ?? ""}:${read.status ?? ""}:${searchWords(given.q)}`;
  const [list, setList] = useState<{ for: string; ideas: WidgetIdea[]; more?: boolean; failed?: true }>(() => ({ for: readKey, ideas: initialIdeas, more: initialMore }));
  // Each idea's votes, and whether they voted, as the server last answered (a list, similar ideas, or a vote): every
  // list shows these. Calls overlap, so each answer carries how recent it is (`stamp`: a read's when it was sent, a
  // vote's when it came back) and an older one never undoes a newer (withAnswer).
  const [votes, setVotes] = useState<KnownVotes>({ identity, ideas: {} });
  const answered = (at: string | null, ideas: { id: string; voteCount: number; voted: boolean }[], stamp: number) =>
    setVotes((before) => withAnswer(before, identityNow.current, at, ideas, stamp));
  // Bumped after each post, to list it.
  const [posted, setPosted] = useState(0);
  const latest = useRef(0);
  // What the page's list was read as: nobody's guest (the server has no guest token), so a guest's is asked for again.
  const listed = useRef(`${readKey}:${null}:0`);
  // What the list shown was last answered for (whose, with their guest's token, which order and board, after which post).
  const [answeredFor, setAnsweredFor] = useState(`${readKey}:${null}:0`);
  // The board a new post is written on, its form in the panel in place of the list (the address's `new`; a title from Docs
  // opens it on the address's board or the first, and starts that one post only).
  const postingTo = postAsked === null ? undefined : (boards.find(({ slug }) => slug === postAsked) ?? board ?? boards[0]);
  const posting = postingTo?.slug ?? null;
  // Each time a form opens (or the list shows), one more: a post that comes back after its form was left closes only that
  // form, never one opened since (even the same board's) with a draft in it. Another board picked in the form is the same form.
  const [shown, setShown] = useState({ posting, opening: 0 });
  if (shown.posting !== posting) {
    setShown({ posting, opening: shown.opening + (shown.posting && posting ? 0 : 1) });
  }
  const opening = shown.opening;
  const openingNow = useRef(opening);
  useEffect(() => {
    openingNow.current = opening;
  }, [opening]);
  const [startTitle, setStartTitle] = useState(defaultTitle);
  const opened = useRef(false);
  const bar = useRef<HTMLDivElement>(null);
  // Where the list was scrolled to as the form opened: back there after it (the form starts at the top).
  const listScroll = useRef(0);
  const writing = posting !== null;
  useEffect(() => {
    // Opened by its button (not by the address): the title takes the focus the button had; closed, the button takes it back.
    // By the board's slug, not its object: a refresh (someone signed in meanwhile) leaves the focus where it is.
    const scroller = document.querySelector("[data-widget-scroll]");
    if (writing && opened.current) {
      scroller?.scrollTo({ top: 0 });
      document.getElementById("post-title")?.focus();
    } else if (!writing && opened.current) {
      scroller?.scrollTo({ top: listScroll.current });
      bar.current?.querySelector("button")?.focus({ preventScroll: true });
    }
  }, [writing]);
  const open = (slug: string) => {
    opened.current = true;
    listScroll.current = document.querySelector("[data-widget-scroll]")?.scrollTop ?? 0;
    moveScreen("forward", () => go({ new: slug }));
  };
  // Another board for the post being written: the same form (what's typed stays), the address saying which (not a new entry).
  const postOn = (slug: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("new", slug);
    window.history.replaceState(null, "", url);
    window.dispatchEvent(new Event(ADDRESS_CHANGED));
  };
  // Back to the list (posted, or Back): the form's entry becomes the list's, without a title from the address, so a reload
  // or Back doesn't start a post (with that title) again. Replaced, not history.back(): in a frame that's the whole tab's
  // history, and the customer's page may have added its own entry since. Back animates (moveScreen); posted, the list comes
  // at once, in the commit that brings the post (NewPostForm's).
  const close = (animated: boolean) => {
    opened.current = true;
    setStartTitle(undefined);
    const url = new URL(window.location.href);
    url.searchParams.delete("new");
    url.searchParams.delete("title");
    // Posted: off any status too, so the list it comes back to has the new idea (Open, or held) on it.
    if (!animated) {
      url.searchParams.delete("status");
    }
    const move = () => {
      window.history.replaceState(null, "", url);
      window.dispatchEvent(new Event(ADDRESS_CHANGED));
    };
    if (animated) {
      moveScreen("back", move);
    } else {
      move();
    }
  };

  // Again for whoever the page signs in (their votes), for another board or order, and after posting; replies to older asks are ignored.
  useEffect(() => {
    const key = `${listKey}:${sentGuest}:${posted}`;
    if (key === listed.current) {
      return;
    }
    listed.current = key;
    const ask = ++latest.current;
    const at = identity;
    // eslint-disable-next-line react-hooks/purity -- in an effect, when the ask is sent, not during render
    const sent = performance.now();
    client.widgetIdeas.list.query({ project: projectSlug, mine, ...(board && { board: board.slug }), ...(sort !== "mine" && sort !== "trending" && { sort }), ...(status && { status }), ...(words && { q: words }) }, as()).then(
      ({ ideas: found, more, guests: on, guest: been }) => {
        if (ask === latest.current) {
          setList({ for: listKey, ideas: found, more });
          setAnsweredFor(key);
          // Known stays known: an answer read before their first vote came back doesn't ask again.
          setGuests((before) => (on ? (been || before === "known" ? "known" : "ask") : undefined));
          answered(at, found, sent);
        }
      },
      () => ask === latest.current && setList({ for: listKey, ideas: [], failed: true }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `listKey` has the token, order and board; `identity` changes with `token`; `answered` only sets state; `as` with the tokens.
  }, [projectSlug, listKey, sentGuest, posted]);
  // Until the list asked for comes, or while someone's being signed in, nobody's list (or votes) shows.
  const loading = pending || list.for !== listKey;
  // Back from a post opened here (its Back link, or the browser's): the list as it was left, scrolled there, the focus on
  // that idea's link, as after the new-post form. Once, as their own list first shows (it's known who's here, and their
  // list, with their guest's token, has come: the page's read, nobody's, may give way to it); only for the list it was
  // opened from.
  const cameBack = useRef(false);
  const theirs = known && !loading && answeredFor === `${listKey}:${sentGuest}:${posted}`;
  useEffect(() => {
    if (!theirs || cameBack.current) {
      return;
    }
    cameBack.current = true;
    const left = leftForPost.take();
    if (left?.list !== address) {
      return;
    }
    document.querySelector<HTMLElement>(`[data-post-link="${left.post}"]`)?.focus({ preventScroll: true });
    document.querySelector("[data-widget-scroll]")?.scrollTo({ top: left.scroll });
  }, [theirs, address]);
  // The list as the address has it (a new post's Back, before the page's script runs).
  const listHref = link(`/widget?${new URLSearchParams({ tab: "feedback", ...(boardAsked && { board: boardAsked }), ...(asked && { sort: asked }), ...(statusAsked && { status: statusAsked }), ...(q !== null && { q }) })}`);
  // A post in the panel (`post`), with the address's board and order to come back to.
  const postHref = (number: number) =>
    link(`/widget?${new URLSearchParams({ tab: "feedback", ...(boardAsked && { board: boardAsked }), ...(asked && { sort: asked }), ...(statusAsked && { status: statusAsked }), ...(q !== null && { q }), post: String(number) })}`);

  const voteFor = (post: { id: string; number: number; title: string; board: { slug: string }; voteCount: number; voted: boolean }) => {
    const shown = (votes.identity === identity && votes.ideas[post.id]) || post;
    return (
      <VoteButton
        project={projectSlug}
        number={post.number}
        count={shown.voteCount}
        voted={shown.voted}
        shape="compact"
        disabled={!known || pending}
        guest={guest}
        vote={async (voted, details) => {
          const at = identity;
          const result = await vote(post.number, voted, details);
          if ("error" in result) {
            return result;
          }
          answered(at, [{ id: post.id, voteCount: result.votes, voted }], performance.now());
          return {};
        }}
        signInHref={known && !viewer ? link(signInTo(postPath(post))) : undefined}
      />
    );
  };

  // Its button does nothing until the page's script runs: shown as such, so an early click isn't lost.
  const hydrated = useSyncExternalStore(noStore, () => true, () => false);
  const only = board ?? (boards.length === 1 ? boards[0] : undefined);
  // The board the floating button opens: the one shown, in its words; else the first, as "Share an idea" (its form picks the board).
  const opens = only ?? boards[0]!;
  return (
    <div className="flex min-h-full flex-1 flex-col gap-3">
      {/* Under a new post's header (WidgetBar is the first thing in what scrolls). */}
      {error && !postingTo && <p className="text-sm text-destructive">{error}</p>}
      {postingTo ? (
        // A new post, in the panel in place of the list (no tabs: WidgetFooter, nor the tab's header: WidgetTabHeader): the
        // shared header (Back to the list it came from), its board's own words as its title, boxes and button, and the boards
        // to post on (with more than one) beside the button.
        <section aria-labelledby="new-post-heading" data-widget-posting className="flex flex-1 flex-col gap-3">
          <WidgetBar back={listHref} onBack={() => close(true)} title={postingTo.heading} titleLang={postingTo.headingLang} headingId="new-post-heading" />
          {error && <p className="text-sm text-destructive">{error}</p>}
          {signedIn && <p className="text-sm text-muted-foreground">{t("postingAs", { name: signedIn.name })}</p>}
          <NewPostForm
            key={opening}
            projectSlug={projectSlug}
            boardSlug={postingTo.slug}
            mediaUrls={portalSignedIn ? mediaUrls : null}
            linkTarget="_blank"
            signedOut={!viewer && !guest}
            guest={guest}
            widgetGuest={widgetGuest}
            widgetGuestToken={sentGuest}
            // Back to the list, with the post on it.
            onPosted={() => {
              setPosted((n) => n + 1);
              if (openingNow.current === opening) {
                close(false);
              }
            }}
            similarVote={(post) => voteFor({ ...post, board: { slug: post.boardSlug } })}
            widgetToken={token}
            screenshots={screenshots}
            onSimilar={(posts, sent) => answered(identity, posts, sent)}
            defaultTitle={startTitle}
            postButton={postingTo.postButton}
            titlePlaceholder={postingTo.titlePlaceholder}
            detailsPlaceholder={postingTo.detailsPlaceholder}
            boxed
            footStart={
              boards.length > 1 && (
                // Radios (arrow keys move between them), drawn as outlined pills, the picked one in the accent (its soft tint,
                // its text and a border in it: never the tint alone, near grey for a grey accent); they wrap where names are long.
                <div role="radiogroup" aria-label={feedback("board")} className="flex min-w-0 flex-wrap gap-1.5">
                  {boards.map((one) => (
                    <label
                      key={one.slug}
                      lang={one.lang}
                      className="group flex min-w-0 cursor-pointer rounded-full has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset"
                    >
                      <input type="radio" name="board" value={one.slug} checked={one.slug === postingTo.slug} onChange={() => postOn(one.slug)} className="sr-only" />
                      {/* Its face gives when pressed (.widget-press), not the label: the radio in it stays put. */}
                      <span
                        className={cn(
                          "widget-press inline-flex h-7 min-w-0 items-center rounded-full border px-3 text-xs font-medium",
                          one.slug === postingTo.slug
                            ? "border-primary/45 bg-soft text-soft-foreground"
                            : "border-border bg-card text-muted-foreground group-hover:bg-muted group-hover:text-foreground",
                        )}
                      >
                        <span className="truncate">{one.name}</span>
                      </span>
                    </label>
                  ))}
                </div>
              )
            }
          />
        </section>
      ) : (
        <>
          {q !== null && <FeedbackSearch q={q} />}
          {(set || filtersOpened) && <FeedbackFilters boards={boards} board={board} status={status} sort={sort} mine={offered} />}
          {/* What the search found, said to screen readers as it changes (there from the field's opening, so it's heard). */}
          {q !== null && (
            <p role="status" className="sr-only">
              {loading || !words ? "" : list.failed ? t("couldntLoad") : list.more ? feedback("moreMatchFor", { count: list.ideas.length, q: words }) : list.ideas.length > 0 ? feedback("matchesFor", { count: list.ideas.length, q: words }) : feedback("noMatchFor", { q: words })}
            </p>
          )}
          <section aria-label={t("ideas")} aria-busy={loading} className="flex flex-col">
            {loading ? (
              <div className="flex flex-col gap-6 py-3">
                {[0, 1, 2].map((row) => (
                  <div key={row} className="flex items-center gap-3">
                    <div className="flex flex-1 flex-col gap-2">
                      <Skeleton className="h-4 w-2/3" />
                      <Skeleton className="h-3.5 w-1/3" />
                    </div>
                    <Skeleton className="h-12 w-[2.625rem]" />
                  </div>
                ))}
              </div>
            ) : list.ideas.length > 0 ? (
              // Rows divided by lines (the first has none: its hover mustn't give it a `::before`, which would take room in the
              // row and push its text over), which give way to a row's hover; the text 14px from the panel's edges. A focused title or
              // vote box scrolls clear of the floating button (36px and its 4px off the bottom) and its focus ring with room to spare.
              <ul className="-mx-3 -my-2.5 flex flex-col [&_:is(a,button)]:scroll-mb-16">
                {list.ideas.map((idea) => {
                  const title = "text-[0.875rem] leading-[1.35] font-semibold break-words";
                  return (
                    <li
                      key={idea.id}
                      className="widget-hover relative flex items-center gap-3 rounded-lg px-2.5 py-3 not-first:before:absolute not-first:before:inset-x-2.5 not-first:before:top-0 not-first:before:h-px not-first:before:bg-divider not-first:before:transition-opacity has-[a:hover,a:focus-visible]:bg-muted not-first:has-[a:hover,a:focus-visible]:before:opacity-0 [&:has(a:hover,a:focus-visible)+li]:before:opacity-0"
                    >
                      <div className="flex min-w-0 flex-1 flex-col items-start">
                        {/* Where it stands, above the title, once that says something: open ideas leave it out (most are), Mine doesn't. */}
                        {(mine || idea.status !== "OPEN" || idea.held) && (
                          <span className="mb-0.5 flex items-center gap-2">
                            {(mine || idea.status !== "OPEN") && <StatusLabel status={idea.status} className="gap-1.25 text-xs leading-4 [&>svg]:size-3" />}
                            {idea.held && <HeldBadge />}
                          </span>
                        )}
                        {/* Held or private: only its author's, whom the page's read of a post knows by the portal's session or the
                            panel's reader cookie (the person the page signs in), never by a guest's token. */}
                        {!viewer && (idea.held || idea.private) ? (
                          <span lang={team} className={cn("w-full", title)}>
                            {idea.title}
                          </span>
                        ) : (
                          // Opens in the panel, Back coming to this board, order and search; the whole row is its link.
                          <Link
                            href={postHref(idea.number)}
                            data-post-link={idea.number}
                            onClick={() => leftForPost.keep({ list: address, post: idea.number, scroll: document.querySelector("[data-widget-scroll]")?.scrollTop ?? 0 })}
                            lang={team}
                            className={cn("w-full outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring/50", title)}
                          >
                            {idea.title}
                          </Link>
                        )}
                        {/* Who posted it and when (as the portal's board: their face and name), then its comments, if any. Never its board. */}
                        {idea.author && (
                          <span className="mt-1.25 flex max-w-full min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                            {/* Face and name together: a long name breaks beside the face, not on a line of its own. */}
                            <span className="inline-flex min-w-0 items-start gap-1.5">
                              <PortalAvatar person={idea.author} className="size-4 text-[0.625rem]" />
                              <span className="min-w-0 font-semibold break-words text-foreground/80">{idea.author.name}</span>
                            </span>
                            <span>
                              {idea.createdAt && (
                                <time dateTime={idea.createdAt} suppressHydrationWarning>
                                  {timeAgo(new Date(idea.createdAt), undefined, locale, "narrow")}
                                </time>
                              )}
                              {!!idea.commentCount && ` · ${feedback("comments", { count: idea.commentCount })}`}
                            </span>
                          </span>
                        )}
                      </div>
                      {voteFor(idea)}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState
                title={list.failed ? t("couldntLoad") : words ? feedback("noMatchFor", { q: words }) : mine ? t("nothingMine") : status ? feedback("noPostsWithStatus") : only ? t("noPosts") : t("noIdeas")}
                description={
                  list.failed ? t("tryAgain") : words ? undefined : mine ? t("nothingMineLine") : status ? feedback("tryAnotherStatus") : only ? t("noPostsLine", { button: only.button }) : t("noIdeasLine")
                }
              />
            )}
          </section>

          {/* The tab's one action, floating over the list at the bottom: the shown board's words, else "Share an idea" (its form's
              board pills pick). In the list's flow at its end, so the last idea scrolls clear of it. */}
          <FloatingPill barRef={bar} disabled={!hydrated} onClick={() => open(opens.slug)}>
            {only ? only.button : feedback("shareIdea")}
          </FloatingPill>
        </>
      )}
    </div>
  );
}

/**
 * A tab's one action, floating over its list at the panel's bottom (Feedback's "Share an idea", Messages' "New message").
 * Put it at the list's end, in its flow, so the last row scrolls clear of it.
 */
export function FloatingPill({ barRef, children, ...props }: ComponentProps<typeof Button> & { barRef?: Ref<HTMLDivElement> }) {
  return (
    <div ref={barRef} className="pointer-events-none sticky -bottom-1 mt-auto flex justify-center pt-2">
      <Button
        className="pointer-events-auto h-9 gap-1.5 rounded-full px-4 text-xs font-semibold shadow-[0_8px_24px_rgb(0_0_0/0.16)] dark:shadow-[0_8px_24px_rgb(0_0_0/0.45)] [&_svg:not([class*='size-'])]:size-3.5"
        {...props}
      >
        <PlusIcon aria-hidden data-icon="inline-start" />
        {children}
      </Button>
    </div>
  );
}
