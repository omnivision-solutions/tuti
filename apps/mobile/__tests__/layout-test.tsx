import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert, type AlertButton } from "react-native";

import RootLayout from "~/app/_layout";

// The navigator as one line: whether the app's screens are mounted, and which group its guards allow.
jest.mock("expo-router", () => {
  const { Text: MockText } = jest.requireActual<typeof import("react-native")>("react-native");
  const Stack = ({ children }: { children: React.ReactNode }) => <>{children}</>;
  Stack.Protected = ({ guard, children }: { guard: boolean; children: React.ReactNode }) => (guard ? <>{children}</> : null);
  Stack.Screen = ({ name }: { name: string }) => <MockText>{`screen ${name}`}</MockText>;
  const theme = { dark: false, colors: {}, fonts: {} };
  return { DarkTheme: theme, DefaultTheme: theme, SplashScreen: { preventAutoHideAsync: async () => {}, hide: () => {} }, Stack, ThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> };
});
jest.mock("react-native-gesture-handler", () => ({ GestureHandlerRootView: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
// Tested on their own (notifications-test.tsx).
jest.mock("~/components/notifications", () => ({ useNotifications: () => {} }));
const mockStored = new Map<string, string>([["session", JSON.stringify({ server: "https://tuti.example.com", token: "token-1", cookie: "c", project: "acme" })]]);
jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
  getItemAsync: async (key: string) => mockStored.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockStored.set(key, value),
  deleteItemAsync: async (key: string) => void mockStored.delete(key),
}));
// A Tuti server from before the app's own calls (its spec has no `x-tuti-mobile`); the session holds.
const asked: string[] = [];
globalThis.fetch = jest.fn(async (url: string) => {
  asked.push(String(url));
  return String(url).endsWith("/api/v1/openapi.json")
    ? Response.json({
        openapi: "3.1.0",
        info: { title: "Tuti API" },
        paths: { "/conversations/{number}/messages": { post: { operationId: "conversations.reply", requestBody: { content: { "application/json": { schema: { properties: { requestId: {} } } } } } } } },
      })
    : Response.json({});
}) as unknown as typeof fetch;

describe("the app, signed in to a server that hasn't updated", () => {
  it("says so in place of every screen, and signs out from there once confirmed", async () => {
    await render(<RootLayout />);
    expect(await screen.findByText("This server runs an older Tuti than the app needs. Ask whoever runs it to update Tuti; the app opens again once it has.")).toBeTruthy();
    expect(screen.queryByText(/^screen /)).toBeNull();
    expect(asked.filter((url) => url.includes("/api/trpc/"))).toEqual([]);

    // Asked first, as everywhere (it drops what's being written): only the confirmed Sign out signs out.
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await fireEvent.press(screen.getByText("Sign out"));
    expect(mockStored.has("session")).toBe(true);
    const buttons = alert.mock.calls[0]![2] as AlertButton[];
    await act(async () => buttons.find((button) => button.style === "destructive")!.onPress!());
    expect(await screen.findByText("screen sign-in")).toBeTruthy();
    expect(screen.queryByText("screen index")).toBeNull();
    expect(mockStored.has("session")).toBe(false);
  });
});
