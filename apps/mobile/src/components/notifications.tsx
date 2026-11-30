import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect, useEffectEvent, useRef } from "react";
import { Alert, AppState, Platform } from "react-native";

import { holdUpdates } from "~/components/update-gate";
import { askPermission, behaviourFor, onRegisterAgain, openTarget, registerAgain, registerDevice, registeredFor, shouldOffer, type Target, tapped } from "~/lib/notifications";
import { forgetChosen } from "~/lib/layout";
import { type Session, useSession } from "~/lib/session";
import { type Trpc, viaTrpc } from "~/lib/trpc";

const platform = Platform.OS === "ios" ? "ios" : "android";

/**
 * Keeps this phone registered while signed in: as each session gets its project (the API needs one), at each launch, on
 * coming back to the foreground (a registration that failed, or notifications turned on in the system's settings), when
 * the system gives a new token, and when notifications are allowed. The same session and token are sent once. Only with
 * the router to send it to: a server found current again (no longer outdated) has the phone registered then.
 */
function usePushRegistration(session: Session | null | undefined, trpc: Trpc | null) {
  const signedIn = session?.project && trpc ? session.token : null;
  const register = useEffectEvent((devicePushToken?: Notifications.DevicePushToken) => {
    if (trpc && session) {
      void registerDevice(trpc, session, platform, devicePushToken).catch(() => {});
    }
  });
  const registerUnlessDone = useEffectEvent(() => {
    if (session && !registeredFor(session)) {
      register();
    }
  });
  useEffect(() => {
    if (!signedIn) {
      return;
    }
    register();
    const changed = Notifications.addPushTokenListener((token) => register(token));
    // A phone already registered for the session reads no token again; the token listener covers a new one.
    const front = AppState.addEventListener("change", (state) => state === "active" && registerUnlessDone());
    const stop = onRegisterAgain(() => register());
    return () => {
      changed.remove();
      front.remove();
      stop();
    };
  }, [signedIn]);
}

/**
 * For the root layout: keeps the phone registered while signed in, and opens a tapped notification's conversation, the
 * app running or launched by the tap (once it knows whether anyone's signed in).
 */
export function useNotifications() {
  const { session, trpc, setProject, outdated } = useSession();
  usePushRegistration(session, trpc);

  // While the app is in front: a banner, except over the conversation it's about, and nothing signed out.
  const signedOut = session === null;
  useEffect(() => {
    Notifications.setNotificationHandler({ handleNotification: async (notification) => behaviourFor(notification, signedOut) });
  }, [signedOut]);

  // The tap waiting for the session to be read (a launch by the tap), or for its server to be current (nothing to open it
  // in while the app says it's outdated), then opened once.
  const waiting = useRef<Target | null>(null);
  const open = useEffectEvent((target: Target | null) => {
    waiting.current = target ?? waiting.current;
    const next = waiting.current;
    if (!next || session === undefined || outdated) {
      return;
    }
    waiting.current = null;
    // A launch that reads the last tap again doesn't open it again.
    Notifications.clearLastNotificationResponse();
    // A restart would land on the Inbox instead: the update waits for the next open, unless the tap opens nothing.
    const hold = holdUpdates();
    openTarget(next, session, setProject, {
      // A conversation chosen beside the list is forgotten first, so going back to the Inbox never pushes it.
      leave: () => {
        forgetChosen();
        return router.canDismiss() && router.dismissAll();
      },
      open: (path) => router.push(path),
      projects: () => (trpc ? viaTrpc(trpc.account.projects.query({})).then((answer) => answer.projects.map((p) => p.slug)) : Promise.resolve([])),
    })
      .then((opened) => (opened ? hold.keep() : hold.release()))
      .catch((e: Error) => {
        hold.release();
        Alert.alert("Couldn't switch project", e.message);
      });
  });
  useEffect(() => {
    open(tapped(Notifications.getLastNotificationResponse()));
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => open(tapped(response)));
    return () => subscription.remove();
  }, []);
  const ready = session !== undefined && !outdated;
  useEffect(() => {
    if (ready) {
      open(null);
    }
  }, [ready]);
}

/** As the signed-in Inbox first shows, once on this phone: what notifications are for, then the system's prompt. */
export async function offerNotifications() {
  if (!(await shouldOffer())) {
    return;
  }
  Alert.alert("Turn on notifications?", "Tuti tells you when someone writes to a conversation you'd get an email about.", [
    { text: "Not now", style: "cancel" },
    { text: "Turn on", onPress: () => void allow() },
  ]);
}

/** The system's prompt, and the phone registered once it's allowed. */
export async function allow() {
  const allowed = await askPermission(platform);
  if (allowed) {
    registerAgain();
  }
  return allowed;
}
