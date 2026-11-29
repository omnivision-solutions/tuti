import * as Updates from "expo-updates";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, AppState, Keyboard, StyleSheet, Text, View } from "react-native";

import { isBusy } from "~/lib/conversation";
import { useColors } from "~/lib/theme";

/** How long the check and download may hold the app: past it, the app goes on with what it runs, and tries again next open. */
export const GATE_LIMIT_MS = 10_000;

// A notification's conversation opened since the app came to the front: a restart would leave it for the Inbox.
let held = false;
/** No restart till the app has been in the background: the update downloaded meanwhile applies on the next launch. */
export const holdUpdates = () => void (held = true);

const UPDATING = "Updating Tuti…";

/**
 * Every open (launch, and each return from the background) runs the newest update: the app opens straight in and checks
 * behind it; one published since is downloaded behind "Updating Tuti…" and the app restarts on it. Offline, slow
 * (`GATE_LIMIT_MS`) or failing, the gate goes and the app runs as it is. Never while a reply, note, file, Draft with AI,
 * a notification's Reply or Close, or a sign-in is on its way (`isBusy`), nor over a notification's conversation just opened: the round is skipped, and an update already
 * downloaded waits for the next launch or About's Restart to update. Drafts are kept on the phone, so a restart loses
 * nothing else.
 */
export function UpdateGate({ children }: { children: ReactNode }) {
  const [updating, setUpdating] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) {
      return;
    }
    const round = async () => {
      if (running.current || isBusy() || held) {
        return;
      }
      running.current = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      // A check answering after the limit raises no gate.
      let over = false;
      const limit = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), GATE_LIMIT_MS)));
      // A rollback to the built-in code (`eas update:roll-back-to-embedded`) applies the same way.
      const work = Updates.checkForUpdateAsync().then(async ({ isAvailable, isRollBackToEmbedded }) => {
        if (!(isAvailable || isRollBackToEmbedded) || over) {
          return false;
        }
        setUpdating(true);
        Keyboard.dismiss();
        AccessibilityInfo.announceForAccessibility(UPDATING);
        const fetched = await Updates.fetchUpdateAsync();
        return fetched.isNew || fetched.isRollBackToEmbedded;
      });
      // The limit lets the app go on but stops neither the check nor the download: no next round till they're done.
      void work.catch(() => {}).finally(() => (running.current = false));
      try {
        const fetched = await Promise.race([limit, work]);
        if (fetched && !isBusy() && !held) {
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
    void round();
    // Been in the background since the last round: iOS's Notification Center, app switcher or a system alert only make
    // the app inactive, and coming back from those isn't an open.
    let away = false;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        held = false;
        away = true;
      } else if (state === "active" && away) {
        away = false;
        void round();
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
