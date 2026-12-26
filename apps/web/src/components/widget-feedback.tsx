"use client";

import { type ComponentProps, type Ref, startTransition, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { PlusIcon } from "lucide-react";

import type { GuestDetails } from "@/components/guest-details";
import { Button } from "@/components/ui/button";
import { alone, errorMessage, useTRPCClient, widgetCall } from "@/components/trpc";
import { heardSignOut } from "@/lib/heard-sign-out";
import { latestOnly } from "@/lib/latest-only";
import { guestTokenFor, guestTokenToSend, readGuestToken, subscribeGuestTokens } from "@/lib/widget-guest-token";
import { WIDGET_IDENTIFY_MESSAGE, WIDGET_READY_MESSAGE } from "@/lib/widget-messages";
import { nobodyShown, pagesMoved } from "@/lib/widget-nobody-shown";
import { useTranslations } from "next-intl";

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
  // portal shows itself only to its readers), with the news of who that is. `asRead`: they're that person's (or nobody's) as they are.
  const landed = (result: SignInResult, asRead = false) => {
    pagesMoved();
    for (const subscriber of subscribers) {
      subscriber.landedNow(result);
    }
    startTransition(() => {
      if (!asRead) {
        refresh();
      }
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
    // Always asked, whatever the panel's page came with: another tab of the site may have set the cookie since. On most
    // openings on most sites nobody was signed in, and the pages needn't be read again: as they are now and once that's done, a
    // page opened meanwhile included.
    const asRead = nobodyShown();
    exchange(() => client.widgetSession.signOut.mutate({}, alone).catch(() => {}), () => landed({ signedOut: true }, asRead && nobodyShown()));
    return;
  }
  if (typeof data.token !== "string") {
    return;
  }
  pagesMoved();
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
