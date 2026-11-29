import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import { router } from "expo-router";
import * as Updates from "expo-updates";
import { Pressable, StyleSheet, Text } from "react-native";

import { useColors } from "~/lib/theme";

// The build's version and build number, read from the app's own bundle: expo-application's native module, in every build
// already (expo-notifications needs it), its JavaScript package not one of the app's. Without it, the config's version.
const application = requireOptionalNativeModule<{ nativeApplicationVersion?: string | null; nativeBuildVersion?: string | null }>("ExpoApplication");

/** "1.0.0 (3)": the app's version and its build number. */
export function version() {
  const name = application?.nativeApplicationVersion || Constants.expoConfig?.version || "?";
  const build = application?.nativeBuildVersion;
  return build ? `${name} (${build})` : name;
}

/** An update's date, short, in the phone's own format: "Nov 29, 14:05". */
export const published = (date: Date) => date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** The JavaScript running: an update's (with its date), the build's own, or no updates at all (development). */
export function running() {
  if (!Updates.isEnabled) {
    return { kind: "off" as const };
  }
  if (Updates.isEmbeddedLaunch || !Updates.createdAt) {
    return { kind: "built-in" as const };
  }
  return { kind: "update" as const, id: Updates.updateId ?? "", createdAt: Updates.createdAt };
}

// One muted line under a screen: which build and update the phone runs. Opens the About sheet.
export function AboutFooter() {
  const colors = useColors();
  const now = running();
  const text = `Tuti ${version()} · ${now.kind === "update" ? `update ${published(now.createdAt)}` : now.kind === "built-in" ? "built-in" : "updates off"}`;
  return (
    <Pressable onPress={() => router.push("/about")} accessibilityRole="button" accessibilityLabel={`About this app, ${text}`} hitSlop={8} style={styles.footer}>
      <Text style={[styles.text, { color: colors.muted }]}>{text}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // At the bottom of the screen: its scroll view's content grows to fill it.
  footer: { alignSelf: "center", marginTop: "auto", paddingTop: 24, paddingBottom: 8 },
  text: { fontSize: 12, textAlign: "center" },
});
