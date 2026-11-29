import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { type Api, createApi } from "./api";
import { createTrpc, type Trpc } from "./trpc";
import { draftsGoWith, forgetDrafts } from "./conversation";
import { latestOnly } from "./inbox";
import { dismissDelivered, forgetDeviceId, removeDevice } from "./notifications";
import { forgetCached, startCache } from "./offline";
import { afterChanged, afterEnded, forgetSession, inOrder, keepSession, readSession, recheckOnForeground, type Session, sessionHolds, writeSession } from "./session-store";
import { checkServer, OUTDATED_SERVER, type SignedIn } from "./sign-in";

export type { Session };

type SessionContext = {
  /** undefined while it's read from storage. */
  session: Session | null | undefined;
  signIn: (signedIn: SignedIn) => Promise<void>;
  signOut: () => Promise<void>;
  setProject: (slug: string) => Promise<void>;
  /** The API as the teammate, in their project: null when signed out. */
  api: Api | null;
  /** The web app's router (/api/trpc) as the teammate: null when signed out, or when the server is `outdated`. Each call names its project. */
  trpc: Trpc | null;
  /** The session's server runs an older Tuti than the app needs (it doesn't serve the app's own calls): nothing is asked of it. */
  outdated: boolean;
};

const Context = createContext<SessionContext | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  // The token of the session whose server was found too old for the app, updated since or not: checked with the session.
  const [outdatedFor, setOutdatedFor] = useState<string | null>(null);

  // Storage is written one change at a time, in order: a project chosen just before signing out can't write the session
  // back after it's deleted.
  const [inTurn] = useState(inOrder);

  const save = useCallback((next: Session | null) => inTurn(() => keepSession(next, setSession, writeSession)), [inTurn]);

  const signOut = useCallback(async () => {
    // The phone stops getting this teammate's notifications: sent before the session ends, its answer never waited for.
    // A 401 to it signs nothing out.
    const removed = session?.project ? removeDevice(createTrpc(session, () => {}), session.project) : null;
    // What's on the lock screen goes too: the last account's customers' messages. Best effort, never waited for.
    void dismissDelivered();
    setSession(null);
    forgetDrafts();
    // And what was kept to read offline: the next person never sees this one's customers.
    forgetCached();
    await inTurn(async () => {
      await removed;
      await forgetSession();
    });
  }, [inTurn, session]);

  // The project chosen last wins: a choice still waiting its turn when a newer one comes is dropped, and one is saved
  // only into the session still stored (signed out, or into another account, meanwhile: nothing is written).
  const [choices] = useState(latestOnly);
  const choose = useCallback(
    (from: Session, project: string) => {
      const mine = choices.start();
      return inTurn(async () => {
        const stored = await readSession();
        if (!choices.isLatest(mine) || stored?.token !== from.token) {
          return;
        }
        await keepSession({ ...stored, project }, (next) => setSession((now) => afterChanged(now, next)), writeSession);
      });
    },
    [inTurn, choices],
  );

  // A session found ended (a check, a 401, which can answer late): signed out only if it's still the one in use, so a
  // teammate who signed out and back in meanwhile stays signed in.
  const ended = useCallback(async (which: Session) => {
    setSession((now) => afterEnded(now, which));
    // What was being written goes with the session, so whoever signs in next never sees or sends it.
    await inTurn(async () => {
      if (draftsGoWith(await readSession(), which)) {
        forgetDrafts();
        forgetCached();
        // And what's on the lock screen, as on signing out: ended by the server (removed, a password reset) too. And the
        // phone's id, as a sign-out changes it: a push sent before and delivered after names the old one.
        void dismissDelivered();
        await forgetDeviceId();
      }
      await forgetSession(which);
    });
  }, [inTurn]);

  // Signed out only once the server says the session ended (a 401 that isn't proof of it).
  const endedUnlessHolds = useCallback(
    async (which: Session) => {
      if (!(await sessionHolds(which))) {
        await ended(which);
      }
    },
    [ended],
  );

  // Reading the session keeps it going (API calls don't): at launch, and on coming back to the foreground twice a day, as
  // an app left open for days never launches again. One that ended elsewhere signs out here. Its server is checked too,
  // as at sign-in: one that hasn't updated since (or was never checked, signed in by an older app) is said to be outdated
  // rather than asked for calls it doesn't serve; one updated since is used again.
  const lastChecked = useRef(0);
  const check = useCallback(
    async (stored: Session) => {
      lastChecked.current = Date.now();
      const [holds, outdated] = await Promise.all([
        sessionHolds(stored),
        // Only the server saying it's older counts: unreachable, or unchecked just now, leaves things as they are.
        checkServer(stored.server).then(
          () => false,
          (error: unknown) => (error instanceof Error && error.message === OUTDATED_SERVER ? true : null),
        ),
      ]);
      if (!holds) {
        await ended(stored);
      } else if (outdated !== null) {
        setOutdatedFor((now) => (outdated ? stored.token : now === stored.token ? null : now));
      }
    },
    [ended],
  );
  useEffect(() => {
    void readSession().then((restored) => {
      setSession(restored);
      if (restored) {
        void check(restored);
      }
    });
  }, [check]);
  // While its server is outdated, every time the app comes back: an update made meanwhile (in the browser, say) is seen.
  const outdated = !!session && outdatedFor === session.token;
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (session && (outdated ? state === "active" : recheckOnForeground(state, true, lastChecked.current, Date.now()))) {
        void check(session);
      }
    });
    return () => subscription.remove();
  }, [session, outdated, check]);

  const value = useMemo<SessionContext>(
    () => ({
      session,
      // Every sign-in starts with nothing kept, however the last session went (a restored phone, a lost keystore), and
      // owns what it keeps from then on.
      signIn: (signedIn) => save({ ...signedIn, owner: startCache() }),
      signOut,
      // Shown once saved, and only if it's still the session in use (signed out meanwhile stays signed out).
      setProject: (project) => (session ? choose(session, project) : Promise.resolve()),
      api: session ? createApi(session, () => void ended(session)) : null,
      // A 401 from the router is checked before signing out: a server older than the app's token (outdated) answers one
      // to a session that still holds.
      trpc: session && !outdated ? createTrpc(session, () => void endedUnlessHolds(session)) : null,
      outdated,
    }),
    [session, save, signOut, ended, endedUnlessHolds, choose, outdated],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSession() {
  const context = useContext(Context);
  if (!context) {
    throw new Error("useSession is used outside SessionProvider");
  }
  return context;
}

/** For signed-in screens: the API as the teammate. */
export function useApi(): Api {
  const { api } = useSession();
  if (!api) {
    throw new Error("useApi is used on a signed-out screen");
  }
  return api;
}

/** For signed-in screens: the router as the teammate. */
export function useTrpc(): Trpc {
  const { trpc } = useSession();
  if (!trpc) {
    throw new Error("useTrpc is used on a signed-out screen");
  }
  return trpc;
}
