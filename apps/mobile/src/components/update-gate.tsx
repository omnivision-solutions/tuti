import * as Updates from "expo-updates";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, AppState, Keyboard, StyleSheet, Text, View } from "react-native";

import { isBusy } from "~/lib/conversation";
import { useColors } from "~/lib/theme";

/** How long the check and download may hold the app: past it, the app goes on with what it runs, and tries again next open. */
export const GATE_LIMIT_MS = 10_000;

// Notification taps still being opened, and whether one opened its conversation since the app came to the front: a
// restart would leave it for the Inbox.
const pending = new Set<object>();
let kept = false;
/**
 * No restart while a tap is being opened. It decides: `keep` (its conversation opened) holds the restart till the app
 * has been in the background, and the update downloaded meanwhile applies on the next launch; `release` (it opened
 * nothing) touches only this hold.
 */
export function holdUpdates() {
  const hold = {};
  pending.add(hold);
  const decide = (keep: boolean) => {
    // A conversation opened holds the restart even when the tap was taken before a trip to the background.
    kept ||= keep;
    if (pending.delete(hold) && pending.size === 0) {
      tell(true);
    }
  };
  return { keep: () => decide(true), release: () => decide(false) };
}
// Rounds waiting for the taps being opened to decide (`holdsSettled`): told true once none are left, false once the
// app's gone to the background (no gate then).
const waiting: ((settled: boolean) => void)[] = [];
const tell = (settled: boolean) => waiting.splice(0).forEach((done) => done(settled));
const holdsSettled = () => new Promise<boolean>((resolve) => (pending.size ? waiting.push(resolve) : resolve(true)));

const UPDATING = "Updating Tuti…";

/** Away at least this long, a return is an open like a launch: the gate may restart the app. Shorter, it only downloads. */
export const AWAY_MS = 15 * 60_000;

/**
 * Updates apply at launch, or on return after `AWAY_MS` away: the app opens straight in and checks behind it; one
 * published since is downloaded behind "Updating Tuti…" and the app restarts on it. Offline, slow (`GATE_LIMIT_MS`) or
 * failing, the gate goes and the app runs as it is. A shorter return only downloads, quietly: the update applies at the
 * next launch or with About's Restart to update. So does one found while a restart is off: something on its way that a
 * restart would lose (`isBusy`: at launch only a sign-in's way back), or a notification's conversation just opened.
 */
export function UpdateGate({ children }: { children: ReactNode }) {
  const [updating, setUpdating] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) {
      return;
    }
    const restartOff = () => isBusy() || kept || pending.size > 0;
    // `open`: a launch or a long return, where the gate may restart the app.
    const round = async (open: boolean) => {
      if (running.current) {
        return;
      }
      running.current = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      // A check answering after the limit raises no gate: its update only downloads.
      let over = false;
      const limit = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), GATE_LIMIT_MS)));
      // A rollback to the built-in code (`eas update:roll-back-to-embedded`) applies the same way.
      const work = Updates.checkForUpdateAsync().then(async ({ isAvailable, isRollBackToEmbedded }) => {
        if (!(isAvailable || isRollBackToEmbedded)) {
          return false;
        }
        const fetching = Updates.fetchUpdateAsync();
        void fetching.catch(() => {});
        // A tap still being opened (its project being checked): the gate's decided once it opens or not. Past the limit
        // (`over`) it raises none; gone to the background, the wait ends without one.
        const gate = open && (await holdsSettled()) && !over && !restartOff();
        if (gate) {
          setUpdating(true);
          Keyboard.dismiss();
          AccessibilityInfo.announceForAccessibility(UPDATING);
        }
        const fetched = await fetching;
        return gate && (fetched.isNew || fetched.isRollBackToEmbedded);
      });
      // The limit lets the app go on but stops neither the check nor the download: no next round till they're done.
      void work.catch(() => {}).finally(() => (running.current = false));
      try {
        // A tap during the download, still being opened: the restart waits for it too, within the limit.
        const restart = await Promise.race([limit, work.then((ready) => ready && holdsSettled())]);
        if (restart && !restartOff()) {
          await Updates.reloadAsync();
        }
      } catch {
        // Offline or failing: the app goes on as it is.
      } finally {
        over = true;
        clearTimeout(timer);
        setUpdating(false);
      }
    };
    // A process started in the background (a notification's action) has its launch round once it's first in front.
    let launched = AppState.currentState === "active";
    if (launched) {
      void round(true);
    }
    // When it went to the background. iOS's Notification Center, app switcher or a system alert only make the app
    // inactive: coming back from those isn't a return.
    let leftAt: number | null = null;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        pending.clear();
        kept = false;
        tell(false);
        leftAt = Date.now();
      } else if (state === "active" && !launched) {
        launched = true;
        void round(true);
      } else if (state === "active" && leftAt !== null) {
        const away = Date.now() - leftAt;
        leftAt = null;
        void round(away >= AWAY_MS);
      }
    });
    return () => subscription.remove();
  }, []);
  return (
    <>
      {/* Hidden from screen readers while the gate covers it (iOS and Android). */}
      <View style={styles.app} accessibilityElementsHidden={updating} importantForAccessibility={updating ? "no-hide-descendants" : "auto"}>
        {children}
      </View>
      {updating && <Updating />}
    </>
  );
}

function Updating() {
  const colors = useColors();
  return (
    <View style={[StyleSheet.absoluteFill, styles.gate, { backgroundColor: colors.page }]} accessibilityViewIsModal>
      <ActivityIndicator color={colors.muted} />
      <Text style={[styles.text, { color: colors.text }]}>{UPDATING}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1 },
  gate: { alignItems: "center", justifyContent: "center", gap: 12 },
  text: { fontSize: 17 },
});
