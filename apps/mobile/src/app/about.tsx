import * as Updates from "expo-updates";
import { useEffect, useRef } from "react";
import { AccessibilityInfo, Alert, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from "react-native";

import { published, running, version } from "~/components/about";
import { hostOf } from "~/lib/server";
import { useSession } from "~/lib/session";
import { useColors } from "~/lib/theme";

const IOS = Platform.OS === "ios";

// About this app, a sheet from the Notifications screen's footer: the build and update the phone runs, and a restart
// when a downloaded update waits for one.
export default function About() {
  const colors = useColors();
  const { session } = useSession();
  const { isUpdatePending } = Updates.useUpdates();
  const now = running();
  // VoiceOver has no live regions: an update downloaded while the sheet is open is announced (TalkBack reads the row's).
  const pendingAtOpen = useRef(isUpdatePending);
  useEffect(() => {
    if (IOS && isUpdatePending && !pendingAtOpen.current) {
      AccessibilityInfo.announceForAccessibility("New update downloaded");
    }
  }, [isUpdatePending]);
  const rows: [string, string][] = [
    ["Version", version()],
    ["Update", now.kind === "update" ? now.id.slice(0, 8) : now.kind === "built-in" ? "Built-in" : "Updates off"],
    ...(now.kind === "update" ? [["Published", published(now.createdAt)] as [string, string]] : []),
    ...(Updates.channel ? [["Channel", Updates.channel] as [string, string]] : []),
    ...(session?.server ? [["Server", hostOf(session.server)] as [string, string]] : []),
  ];
  const details = rows.map(([label, value]) => `${label}: ${value}`).join("\n");

  return (
    <ScrollView contentContainerStyle={styles.sheet}>
      <Text style={[styles.title, { color: colors.text }]} accessibilityRole="header">
        About this app
      </Text>
      <View style={IOS ? [styles.card, { backgroundColor: colors.card }] : undefined}>
        {rows.map(([label, value]) => (
          <View key={label} style={[styles.row, IOS && { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth }]} accessible>
            <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
            <Text style={[styles.value, { color: colors.muted }]} selectable>
              {value}
            </Text>
          </View>
        ))}
        {isUpdatePending && (
          <View style={styles.row}>
            <Text style={[styles.label, { color: colors.primary }]} accessibilityLiveRegion="polite">
              New update downloaded
            </Text>
          </View>
        )}
      </View>
      {isUpdatePending && (
        <Pressable
          onPress={() => Updates.reloadAsync().catch((e: Error) => Alert.alert("Couldn't restart", e.message))}
          accessibilityRole="button"
          style={({ pressed }) => [styles.primary, { backgroundColor: colors.primary, opacity: pressed ? 0.8 : 1 }]}
        >
          <Text style={[styles.primaryText, { color: colors.onPrimary }]}>Restart to update</Text>
        </Pressable>
      )}
      {/* Share, not copy: the app has no clipboard module, and adding one would need a new build. */}
      <Pressable onPress={() => void Share.share({ message: details })} accessibilityRole="button" hitSlop={8} style={styles.share}>
        <Text style={[styles.shareText, { color: colors.primary, textDecorationLine: colors.actionLine }]}>Share details</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: 16, paddingTop: IOS ? 20 : 8, paddingBottom: 40, gap: 12 },
  title: { fontSize: 18, fontWeight: "600", marginBottom: 4 },
  card: { borderRadius: 12, paddingLeft: 14, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingVertical: 10, paddingRight: IOS ? 12 : 0 },
  label: { fontSize: 16, flexShrink: 1 },
  value: { flex: 1, fontSize: 16, textAlign: "right" },
  primary: { minHeight: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", marginTop: 4 },
  primaryText: { fontSize: 16, fontWeight: "600" },
  share: { alignSelf: "center", paddingVertical: 8 },
  shareText: { fontSize: 16, fontWeight: "500" },
});
