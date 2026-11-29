import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo, Alert, Share } from "react-native";

import About from "~/app/about";
import { AboutFooter, published } from "~/components/about";

// The build (expo-application's native module) and what expo-updates says it runs: an update unless a test says otherwise.
jest.mock("expo", () => ({ requireOptionalNativeModule: () => ({ nativeApplicationVersion: "1.0.0", nativeBuildVersion: "3" }) }));
jest.mock("expo-constants", () => ({ expoConfig: { version: "1.0.0" } }));
const update = new Date(2026, 10, 29, 14, 5);
const mockUpdates = {
  isEnabled: true,
  isEmbeddedLaunch: false,
  updateId: "0f3c9a2b-1d4e-4f6a-8b7c-5e9d0a1b2c3d",
  createdAt: update as Date | null,
  channel: "production" as string | null,
  isUpdatePending: false,
  reloadAsync: jest.fn(async () => {}),
};
jest.mock("expo-updates", () => ({
  get isEnabled() {
    return mockUpdates.isEnabled;
  },
  get isEmbeddedLaunch() {
    return mockUpdates.isEmbeddedLaunch;
  },
  get updateId() {
    return mockUpdates.updateId;
  },
  get createdAt() {
    return mockUpdates.createdAt;
  },
  get channel() {
    return mockUpdates.channel;
  },
  useUpdates: () => ({ isUpdatePending: mockUpdates.isUpdatePending }),
  reloadAsync: () => mockUpdates.reloadAsync(),
}));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ router: { push: (path: string) => mockPush(path) } }));
jest.mock("~/lib/session", () => ({ useSession: () => ({ session: { server: "https://feedback.acme.com" } }) }));

beforeEach(() => {
  Object.assign(mockUpdates, { isEnabled: true, isEmbeddedLaunch: false, createdAt: update, channel: "production", isUpdatePending: false });
  mockUpdates.reloadAsync.mockClear();
  mockPush.mockClear();
});

// Each row as its label and value, the way a screen reader reads it.
const row = (label: string) => screen.getByText(label).parent;

describe("the footer", () => {
  it("says the version and the update's date, and opens About", async () => {
    await render(<AboutFooter />);
    await fireEvent.press(screen.getByRole("button", { name: `About this app, Tuti 1.0.0 (3) · update ${published(update)}` }));
    expect(mockPush).toHaveBeenCalledWith("/about");
  });

  it("says built-in when the build's own JavaScript runs", async () => {
    mockUpdates.isEmbeddedLaunch = true;
    await render(<AboutFooter />);
    expect(screen.getByText("Tuti 1.0.0 (3) · built-in")).toBeTruthy();
  });
});

describe("the About sheet", () => {
  it("lists the version, update, its date, channel and server", async () => {
    await render(<About />);
    for (const [label, value] of [
      ["Version", "1.0.0 (3)"],
      ["Update", "0f3c9a2b"],
      ["Published", published(update)],
      ["Channel", "production"],
      ["Server", "feedback.acme.com"],
    ]) {
      expect(row(label)).toBe(row(value!));
    }
    expect(screen.queryByText("New update downloaded")).toBeNull();
    expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull();
  });

  it("says Built-in, with no date, for the build's own JavaScript", async () => {
    mockUpdates.isEmbeddedLaunch = true;
    await render(<About />);
    expect(row("Update")).toBe(row("Built-in"));
    expect(screen.queryByText("Published")).toBeNull();
  });

  it("offers a restart when a downloaded update waits", async () => {
    mockUpdates.isUpdatePending = true;
    await render(<About />);
    expect(screen.getByText("New update downloaded")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Restart to update" }));
    expect(mockUpdates.reloadAsync).toHaveBeenCalled();
  });

  it("announces an update downloaded while the sheet is open to VoiceOver (Jest's platform is iOS), not one already waiting", async () => {
    const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
    await render(<About />);
    mockUpdates.isUpdatePending = true;
    await screen.rerender(<About />);
    expect(announce).toHaveBeenCalledWith("New update downloaded");
    expect(announce).toHaveBeenCalledTimes(1);

    await screen.unmount();
    await render(<About />);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it("says why when the restart fails", async () => {
    mockUpdates.isUpdatePending = true;
    mockUpdates.reloadAsync.mockRejectedValueOnce(new Error("No update to launch."));
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await render(<About />);
    await fireEvent.press(screen.getByRole("button", { name: "Restart to update" }));
    expect(alert).toHaveBeenCalledWith("Couldn't restart", "No update to launch.");
  });

  it("says Updates off in development, with what there is", async () => {
    Object.assign(mockUpdates, { isEnabled: false, createdAt: null, channel: null });
    await render(<About />);
    expect(row("Update")).toBe(row("Updates off"));
    expect(row("Version")).toBe(row("1.0.0 (3)"));
    expect(screen.queryByText("Channel")).toBeNull();
  });

  it("shares the details as text", async () => {
    const share = jest.spyOn(Share, "share").mockImplementation(async () => ({ action: "sharedAction", activityType: undefined }));
    await render(<About />);
    await fireEvent.press(screen.getByRole("button", { name: "Share details" }));
    expect(share).toHaveBeenCalledWith({ message: `Version: 1.0.0 (3)\nUpdate: 0f3c9a2b\nPublished: ${published(update)}\nChannel: production\nServer: feedback.acme.com` });
  });
});
