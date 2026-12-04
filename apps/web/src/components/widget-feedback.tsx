"use client";

import type { MediaUrls } from "@tuti/content";
import { startTransition, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { HeldBadge } from "@/components/sample-badge";
import { NewPostForm } from "@/components/new-post-form";
import { usePortalHref } from "@/components/portal-base";
import { StatusDot } from "@/components/post-status-badge";
import { pillClass } from "@/components/filter-pills";
import { Skeleton } from "@/components/ui/skeleton";
import { alone, errorMessage, useTRPCClient, widgetCall } from "@/components/trpc";
import { VoteButton } from "@/components/vote-button";
import { heardSignOut } from "@/lib/heard-sign-out";
import { latestOnly } from "@/lib/latest-only";
import { type KnownVotes, withAnswer } from "@/lib/widget-votes";
import { WIDGET_LABEL } from "@/lib/portal-look";
import { postPath } from "@/lib/post-urls";
import { WIDGET_IDENTIFY_MESSAGE, WIDGET_READY_MESSAGE } from "@/lib/widget-messages";
import type { WidgetIdea } from "@/server/operations/widget-panel";
import { useTranslations } from "next-intl";
import { useTeamLanguage } from "@/components/portal-look";

type SignedIn = { id: string; token: string; name: string; named: boolean; email: string | null };

type SignInResult = { signedIn: SignedIn } | { error: string } | { signedOut: true } | { pending: true } | { signingOut: true };


/**
 * A guest's visitor token (widgetSession.guest), in the panel's own storage (partitioned per embedding site; the
 * customer's page can't read it), and in memory too where storage is blocked. Its own, not Messages' visitor's: that one
 * comes with an email. Forgotten a day before the token expires (30 days): they're a new guest then.
 */
const guestTokens = {
  key: (projectSlug: string) => `tuti:guest:${projectSlug}`,
  memory: new Map<string, string>(),
  read(projectSlug: string): string | null {
    const key = guestTokens.key(projectSlug);
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(key);
    } catch {}
    try {
      const { token, at } = JSON.parse(raw ?? guestTokens.memory.get(key) ?? "null") ?? {};
      return typeof token === "string" && Date.now() - at < 29 * 86_400_000 ? token : null;
    } catch {
      return null;
    }
  },
  write(projectSlug: string, token: string) {
    const key = guestTokens.key(projectSlug);
    const raw = JSON.stringify({ token, at: Date.now() });
    guestTokens.memory.set(key, raw);
    try {
      window.localStorage.setItem(key, raw);
    } catch {}
  },
};
const unchanging = () => () => {};

/** A sign-in exchange that failed (the network, the server): said in the panel's language where it's shown. */
const SIGN_IN_FAILED = "sign-in-failed";
/** Every useWidgetSignIn on the page, told each token's result: one listener trades each token once, as each works only once. */
const subscribers = new Set<{ projectSlug: string; client: ReturnType<typeof useTRPCClient>; refresh: () => void; tell: (result: SignInResult) => void }>();

// One sign-in exchange at a time, the page's latest identity only: a slower one for someone before
// can't set its cookie or tell the panel after nobody, or someone else, is signed in.
const exchange = latestOnly();

function onIdentify(event: MessageEvent) {
  // Only from the page that embeds us; the token proves who it's for, whatever site that is.
  const data = event.data as { type?: unknown; token?: unknown } | null;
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
  const landed = (result: SignInResult) =>
    startTransition(() => {
      refresh();
      tell(result);
    });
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
      client.widgetSession.signIn.mutate({ token }, { context: { ...widgetCall(null, guestTokens.read(first.projectSlug)).context, alone: true } }).then(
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
  // Whether it's known who's here: the page answered (someone, or nobody), or didn't within 3 seconds
  // (a panel opened on its own, or a page with an older script, which only ever sends tokens).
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

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const signedNobodyIn = heardSignOut();
    const subscriber = {
      projectSlug,
      client,
      refresh: () => router.refresh(),
      tell: (result: SignInResult) => {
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
    const giveUp = setTimeout(() => setKnown(true), 3000);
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

/**
 * The widget's Feedback tab: "Suggest an idea" (the similar ideas as they type, to vote on instead),
 * then the trending ideas with their vote buttons, and Mine once someone's signed in. Reading needs no
 * one; voting and posting are the portal's signed-in user's (`portalSignedIn`, on the portal's own site)
 * or the person the customer's page signs in (useWidgetSignIn); otherwise they sign in on the portal in
 * a new tab, coming back to that idea, or to the board with the title they typed. Where the project takes guests
 * (server/guests.ts), someone nobody signed in votes and posts as one instead, by the panel's own reader cookie.
 */
export function WidgetFeedback({
  projectSlug,
  boardSlug,
  portalSignedIn,
  mediaUrls,
  screenshots,
  ideas: initialIdeas,
  defaultTitle,
  guests: initialGuests,
  ...texts
}: {
  projectSlug: string;
  boardSlug: string;
  portalSignedIn: boolean;
  /** For image uploads, which need the portal's sign-in. */
  mediaUrls: MediaUrls | null;
  /** "Attach a screenshot" to a post: where the server takes uploads. */
  screenshots: boolean;
  /** The trending ideas, as whoever's here on the portal's own site (or nobody) sees them. */
  ideas: WidgetIdea[];
  defaultTitle?: string;
  /**
   * Where the project takes guests, as whoever's here on the portal's own site (or nobody): `ask`, they haven't been one
   * here yet, so their first vote or post asks for a name and email (both optional); `known`, they have.
   */
  guests?: "ask" | "known";
  postButton?: string;
  titlePlaceholder?: string;
  detailsPlaceholder?: string;
}) {
  const t = useTranslations("widget");
  const status = useTranslations("feedback");
  // Ideas' titles: their people's words, in the default language (L3).
  const team = useTeamLanguage();
  const { signedIn, error, known, pending } = useWidgetSignIn(projectSlug, !portalSignedIn);
  const link = usePortalHref();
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
  // Their guest's visitor token: kept from before (none as the page is read), or made on their first vote or post.
  const storedGuest = useSyncExternalStore(unchanging, () => guestTokens.read(projectSlug), () => null);
  const [madeGuest, setMadeGuest] = useState<string | null>(null);
  const guestToken = madeGuest ?? storedGuest;
  const making = useRef<Promise<string | null> | null>(null);
  const widgetGuest = () =>
    guestToken
      ? Promise.resolve(guestToken)
      : (making.current ??= client.widgetSession.guest.mutate({}, alone).then(
          ({ token: made }) => {
            if (made) {
              guestTokens.write(projectSlug, made);
              setMadeGuest(made);
            }
            return made;
          },
          // Failed (the network, the server): nothing's sent (see `vote`, and the form's); the next try asks again.
          () => {
            making.current = null;
            return null;
          },
        ));
  // Each call as the page's person (their token), else as their guest's token where they have one.
  const as = (guestNow = guestToken) => widgetCall(token, token ? null : guestNow);
  // Nobody's signed in (as far as the page said, or didn't within its time), and guests are welcome: they act as one.
  const guest = known && !viewer ? guests : undefined;
  // Who votes here: what's known of their votes is theirs only.
  const identity = portalSignedIn ? "portal" : (signedIn?.id ?? null);
  const identityNow = useRef(identity);
  useEffect(() => {
    identityNow.current = identity;
  }, [identity]);
  const [mineAsked, setMineAsked] = useState(false);
  const mine = (viewer || guest === "known") && mineAsked;
  // The list shown and what it was asked for (whose, and whether Mine).
  const [list, setList] = useState<{ for: string; ideas: WidgetIdea[]; failed?: true }>({ for: `${null}:${false}`, ideas: initialIdeas });
  // Each idea's votes, and whether they voted, as the server last answered (a list, similar ideas, or a vote): every
  // list shows these. Calls overlap, so each answer carries how recent it is (`stamp`: a read's when it was sent, a
  // vote's when it came back) and an older one never undoes a newer (withAnswer).
  const [votes, setVotes] = useState<KnownVotes>({ identity, ideas: {} });
  const answered = (at: string | null, ideas: { id: string; voteCount: number; voted: boolean }[], stamp: number) =>
    setVotes((before) => withAnswer(before, identityNow.current, at, ideas, stamp));
  // Bumped after each post, to list it.
  const [posted, setPosted] = useState(0);
  const latest = useRef(0);
  const listed = useRef(`${null}:${null}:${false}:0`);

  // Again for whoever the page signs in (their votes), for Mine, and after posting; replies to older asks are ignored.
  useEffect(() => {
    const key = `${token}:${guestToken}:${mine}:${posted}`;
    if (key === listed.current) {
      return;
    }
    listed.current = key;
    const ask = ++latest.current;
    const at = identity;
    const sent = performance.now();
    client.widgetIdeas.list.query({ project: projectSlug, mine }, as()).then(
      ({ ideas: found, guests: on, guest: been }) => {
        if (ask === latest.current) {
          setList({ for: `${token}:${mine}`, ideas: found });
          // Known stays known: an answer read before their first vote came back doesn't ask again.
          setGuests((before) => (on ? (been || before === "known" ? "known" : "ask") : undefined));
          answered(at, found, sent);
        }
      },
      () => ask === latest.current && setList({ for: `${token}:${mine}`, ideas: [], failed: true }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `identity` changes with `token`; `answered` only sets state; `as` with the tokens.
  }, [projectSlug, token, guestToken, mine, posted]);
  // Until the list asked for comes, or while someone's being signed in, nobody's list (or votes) shows.
  const loading = pending || list.for !== `${token}:${mine}`;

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
          // As the widget's person: their token, or (on the portal's own site) its signed-in session; else as a guest.
          const guestNow = guest ? await widgetGuest() : null;
          // No token (it couldn't be made): not sent, rather than as whoever the panel's cookie is.
          if (guest && !guestNow) {
            return { error: t("couldntSend") };
          }
          return client.votes.set.mutate({ project: projectSlug, number: post.number, voted, ...(details && { guest: details }) }, as(guestNow)).then(
            (result) => {
              answered(at, [{ id: post.id, voteCount: result.votes, voted }], performance.now());
              if (guest) {
                setGuests("known");
              }
              return {};
            },
            (error: unknown) => ({ error: errorMessage(error) }),
          );
        }}
        signInHref={known && !viewer ? link(signInTo(postPath(post))) : undefined}
      />
    );
  };

  return (
    <div className="flex flex-col gap-4">
      {/* On the panel, not a card: its title box, Post (the tab's primary), and the details once it's opened. */}
      <section aria-labelledby="suggest-idea" className="flex flex-col gap-2">
        <h2 id="suggest-idea" className={WIDGET_LABEL}>
          {t("suggestIdea")}
        </h2>
        {signedIn && <p className="text-sm text-muted-foreground">{t("postingAs", { name: signedIn.name })}</p>}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <NewPostForm
          projectSlug={projectSlug}
          boardSlug={boardSlug}
          mediaUrls={portalSignedIn ? mediaUrls : null}
          linkTarget="_blank"
          collapsible
          signedOut={!viewer && !guest}
          guest={guest}
          widgetGuest={widgetGuest}
          widgetGuestToken={guestToken}
          onPosted={() => setPosted((n) => n + 1)}
          similarVote={(post) => voteFor({ ...post, board: { slug: post.boardSlug } })}
          widgetToken={token}
          screenshots={screenshots}
          onSimilar={(posts, sent) => answered(identity, posts, sent)}
          defaultTitle={defaultTitle}
          {...texts}
        />
      </section>

      <section aria-label={t("ideas")} aria-busy={loading} className="flex flex-col gap-3">
        {!viewer && guest !== "known" && <h2 className={WIDGET_LABEL}>{t("trending")}</h2>}
        {(viewer || guest === "known") && (
          <div role="group" aria-label={t("show")} className="flex gap-1.5">
            {(
              [
                [t("trending"), false],
                [t("mine"), true],
              ] as const
            ).map(([name, value]) => (
              <button key={name} type="button" className={pillClass(mine === value)} aria-pressed={mine === value} onClick={() => setMineAsked(value)}>
                {name}
              </button>
            ))}
          </div>
        )}
        {loading ? (
          <div className="flex flex-col gap-3">
            {[0, 1, 2].map((row) => (
              <div key={row} className="flex items-center gap-3">
                <Skeleton className="h-[2.875rem] w-[2.625rem]" />
                <Skeleton className="h-4 flex-1" />
              </div>
            ))}
          </div>
        ) : list.ideas.length > 0 ? (
          <ul className="flex flex-col divide-y">
            {list.ideas.map((idea) => (
              <li key={idea.id} className="flex items-center gap-3 py-3">
                {voteFor(idea)}
                <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <a href={link(postPath(idea))} target="_blank" rel="noreferrer" lang={team} className="font-medium break-words hover:underline">
                    {idea.title}
                  </a>
                  {/* Where it stands, once that says something: Trending's open ideas leave it out (most are). */}
                  {idea.held && <HeldBadge />}
                  {(mine || idea.status !== "OPEN") && (
                    <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                      <StatusDot status={idea.status} />
                      {status(`status.${idea.status}`)}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title={list.failed ? t("couldntLoad") : mine ? t("nothingMine") : t("noIdeas")}
            description={list.failed ? t("tryAgain") : mine ? t("nothingMineLine") : t("noIdeasLine")}
          />
        )}
      </section>
    </div>
  );
}
