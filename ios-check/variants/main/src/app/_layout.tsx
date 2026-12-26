import { SplashScreen, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";

import { confirmSignOut } from "~/app/inbox/projects";
import { useNotifications } from "~/components/notifications";
import { UpdateGate } from "~/components/update-gate";
import { SessionProvider, useSession } from "~/lib/session";
import { useColors, useNavigationTheme } from "~/lib/theme";

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  return (
    // The Inbox's rows swipe (react-native-gesture-handler), which needs its root.
    <GestureHandlerRootView style={{ flex: 1 }}>
      <UpdateGate>
        <SessionProvider>
          <Navigator />
        </SessionProvider>
      </UpdateGate>
    </GestureHandlerRootView>
  );
}

// Signed out, only sign-in (where `tuti://sign-in` links land); signed in, everything else. A screen whose guard turns
// false is left for the first one that's allowed.
function Navigator() {
  const { session, outdated } = useSession();
  const theme = useNavigationTheme();
  useNotifications();
  if (session !== undefined) {
    SplashScreen.hide();
  }
  if (outdated) {
    return <OutdatedServer />;
  }
  return (
    <ThemeProvider value={theme}>
      <Stack screenOptions={{ headerLargeTitleEnabled: true, headerShadowVisible: false }}>
        <Stack.Protected guard={!session}>
          <Stack.Screen name="sign-in" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={!!session}>
          <Stack.Screen name="index" options={{ title: "Inbox" }} />
          <Stack.Screen name="inbox/projects" options={{ title: "Projects", presentation: "formSheet", sheetAllowedDetents: "fitToContents", sheetGrabberVisible: true, sheetCornerRadius: Platform.OS === "android" ? 28 : undefined, headerShown: false }} />
          <Stack.Screen name="inbox/snooze" options={{ title: "Snooze", presentation: "formSheet", sheetAllowedDetents: "fitToContents", sheetGrabberVisible: true, sheetCornerRadius: 28, headerShown: false }} />
          <Stack.Screen name="conversation/[number]" options={{ title: "" }} />
          <Stack.Screen name="conversation/[number]/details" options={{ title: "Details", presentation: "formSheet", sheetAllowedDetents: [0.6, 1], sheetGrabberVisible: true, sheetCornerRadius: Platform.OS === "android" ? 28 : undefined, headerShown: false }} />
          <Stack.Screen name="notifications" options={{ title: "Notifications", headerLargeTitleEnabled: false }} />
          <Stack.Screen name="about" options={{ title: "About this app", presentation: "formSheet", sheetAllowedDetents: "fitToContents", sheetGrabberVisible: true, sheetCornerRadius: Platform.OS === "android" ? 28 : undefined, headerShown: false }} />
        </Stack.Protected>
      </Stack>
      <StatusBar style="auto" />
    </ThemeProvider>
  );
}

/** Said while the session's server hasn't updated to what the app needs: still signed in, and nothing to do here but wait. */
const OUTDATED_SESSION_SERVER = "This server runs an older Tuti than the app needs. Ask whoever runs it to update Tuti; the app opens again once it has.";

// A server that hasn't updated to what the app needs since signing in: said so, with no screen asking it for anything.
// Checked again on launch and each time the app comes back to the foreground; signing out (confirmed: it drops what's
// being written) leaves it.
function OutdatedServer() {
  const { signOut } = useSession();
  const colors = useColors();
  return (
    <View style={[styles.outdated, { backgroundColor: colors.page }]}>
      <Text style={[styles.message, { color: colors.text }]} accessibilityRole="alert">
        {OUTDATED_SESSION_SERVER}
      </Text>
      <Pressable onPress={() => confirmSignOut(signOut)} accessibilityRole="button" hitSlop={8}>
        <Text style={[styles.signOut, { color: colors.primary, textDecorationLine: colors.actionLine }]}>Sign out</Text>
      </Pressable>
      <StatusBar style="auto" />
    </View>
  );
}

const styles = StyleSheet.create({
  outdated: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 32 },
  message: { fontSize: 17, lineHeight: 24, textAlign: "center" },
  signOut: { fontSize: 17, fontWeight: "500" },
});
