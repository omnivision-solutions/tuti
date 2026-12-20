import { DarkTheme, DefaultTheme, type Theme } from "expo-router";
import { useColorScheme } from "react-native";

// The web app's own look (packages/ui/src/globals.css, "The app's own look", light and dark), as hex: React Native
// doesn't read oklch. The home page's paper, ink and olive: the main action is ink in light and lime in dark, and what
// says something by its colour keeps it (an internal note's amber, the error red, people's faces).
// A screen takes its colours from `useColors()`, never a literal, so both appearances follow the phone's.
const light = {
  page: "#f6f8f2", // --background
  text: "#1c2119", // --foreground
  card: "#ffffff",
  primary: "#1c2119",
  onPrimary: "#ffffff",
  secondary: "#ecf0e4",
  muted: "#4a5045", // --muted-foreground
  border: "#dadfd2",
  input: "#c3cab9",
  error: "#be1218", // --destructive-foreground
  soft: "#e6f0d1",
  onSoft: "#1c2119",
  customer: "#eef1e8", // --inbox-customer: a user's message
  note: "#ffefe2", // --inbox-note: the team's internal note
  onNote: "#9a3b06", // --highlight-foreground
  // People's faces where they have no picture (the Inbox's rows), one colour per person, and their initials.
  faces: ["#925651", "#83623a", "#456f4e", "#356d73", "#486491", "#785480"],
  onFace: "#ffffff",
  // A row's Snooze, behind it as it's swiped (its Close is `primary`); white text.
  snooze: "#5a675f",
  // Someone who's there now (the dot on their face): green in both appearances, whatever the main colour is.
  online: "#12804a",
  // A text-only action (Sign out, Try again, a sheet's action row) is in `primary`: in light that's the text's own ink,
  // so it's underlined at rest, as the web app's links are; in dark it's lime, a colour apart.
  actionLine: "underline" as "underline" | "none",
};
export type Colors = typeof light;

const dark: Colors = {
  page: "#1c2119",
  text: "#ffffff",
  card: "#212b1d",
  primary: "#d7ff49",
  onPrimary: "#1c2119",
  secondary: "#2a3425",
  muted: "#c3c8be",
  border: "#3b3f37",
  input: "#4a5045",
  error: "#ff9d99",
  soft: "#303b2a",
  onSoft: "#e6f0d1",
  customer: "#2a3425",
  note: "#312012",
  onNote: "#ffb27a",
  faces: ["#925651", "#83623a", "#456f4e", "#356d73", "#486491", "#785480"],
  onFace: "#ffffff",
  snooze: "#5a675f",
  online: "#3dcf7f",
  actionLine: "none",
};

export const useColors = (): Colors => (useColorScheme() === "dark" ? dark : light);

/** The navigation's colours (headers, screen backgrounds), for the root layout's ThemeProvider. */
export function useNavigationTheme(): Theme {
  const isDark = useColorScheme() === "dark";
  const colors = isDark ? dark : light;
  const base = isDark ? DarkTheme : DefaultTheme;
  return {
    ...base,
    colors: { ...base.colors, primary: colors.primary, background: colors.page, card: colors.page, text: colors.text, border: colors.border },
  };
}
