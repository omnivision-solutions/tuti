import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";
import { AppState, Text } from "react-native";

import { AWAY_MS, GATE_LIMIT_MS, holdUpdates, UpdateGate } from "~/components/update-gate";
import { attach, draftWithAi, trackSend } from "~/lib/conversation";
import { updateConversation } from "~/lib/details";

const mockUpdates = {
  isEnabled: true,
  checkForUpdateAsync: jest.fn(async (): Promise<{ isAvailable: boolean; isRollBackToEmbedded?: boolean }> => ({ isAvailable: true })),
  fetchUpdateAsync: jest.fn(async (): Promise<{ isNew: boolean; isRollBackToEmbedded?: boolean }> => ({ isNew: true })),
  reloadAsync: jest.fn(async () => {}),
};
jest.mock("expo-updates", () => ({
  get isEnabled() {
    return mockUpdates.isEnabled;
  },
  checkForUpdateAsync: () => mockUpdates.checkForUpdateAsync(),
  fetchUpdateAsync: () => mockUpdates.fetchUpdateAsync(),
  reloadAsync: () => mockUpdates.reloadAsync(),
}));

jest.mock("expo-router", () => ({}));
jest.mock("expo-file-system", () => ({ File: class {} }));

const dev = __DEV__;
const setDev = (on: boolean) => Object.assign(globalThis, { __DEV__: on });
let foreground: ((state: string) => void) | undefined;
// Work left on its way by a test, finished after it so the next starts idle.
let leftOver: (() => void)[] = [];
beforeEach(() => {
  setDev(false);
  mockUpdates.isEnabled = true;
  mockUpdates.checkForUpdateAsync.mockReset().mockResolvedValue({ isAvailable: true });
  mockUpdates.fetchUpdateAsync.mockReset().mockResolvedValue({ isNew: true });
  mockUpdates.reloadAsync.mockReset().mockResolvedValue(undefined);
  // Launched in front, unless a test says otherwise.
  Object.assign(AppState, { currentState: "active" });
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    foreground = listener as (state: string) => void;
    return { remove: () => {} };
  });
});
afterEach(async () => {
  await act(async () => leftOver.forEach((finish) => finish()));
  leftOver = [];
  // A held round lasts till the app has been in the background.
  await act(async () => foreground?.("background"));
  foreground = undefined;
  setDev(dev);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

// Back from exactly `ms` in the background (the clock held still on each side): by default long enough to be an open.
const comeBack = (ms = AWAY_MS) =>
  act(async () => {
    const now = jest.spyOn(Date, "now");
    const left = Date.now();
    now.mockReturnValue(left);
    foreground!("background");
    now.mockReturnValue(left + ms);
    foreground!("active");
  });
const app = () => render(<UpdateGate><Text>Inbox</Text></UpdateGate>);
const settle = () => act(async () => {});

describe("the update gate", () => {
  it("downloads a new update behind the gate, then restarts on it", async () => {
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await settle();
    expect(screen.getByText("Updating Tuti…")).toBeTruthy();
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it("restarts on the built-in code when an update is rolled back", async () => {
    mockUpdates.checkForUpdateAsync.mockResolvedValue({ isAvailable: false, isRollBackToEmbedded: true });
    mockUpdates.fetchUpdateAsync.mockResolvedValue({ isNew: false, isRollBackToEmbedded: true });
    await app();
    await settle();
    expect(mockUpdates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it("raises no gate when there's nothing new", async () => {
    mockUpdates.checkForUpdateAsync.mockResolvedValue({ isAvailable: false });
    await app();
    await settle();
    expect(mockUpdates.checkForUpdateAsync).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    expect(mockUpdates.fetchUpdateAsync).not.toHaveBeenCalled();
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("lets the app go on when the download takes too long", async () => {
    jest.useFakeTimers();
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise(() => {}));
    await app();
    await act(() => jest.advanceTimersByTimeAsync(0));
    expect(screen.getByText("Updating Tuti…")).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(GATE_LIMIT_MS));
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    expect(screen.getByText("Inbox")).toBeTruthy();
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("starts no second check while a download past the limit still runs", async () => {
    jest.useFakeTimers();
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await act(() => jest.advanceTimersByTimeAsync(GATE_LIMIT_MS));
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    await comeBack();
    expect(mockUpdates.checkForUpdateAsync).toHaveBeenCalledTimes(1);
    // Once it's done, the next open checks again.
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
    await comeBack();
    expect(mockUpdates.checkForUpdateAsync).toHaveBeenCalledTimes(2);
  });

  it("raises no gate for a check that answers after the limit", async () => {
    jest.useFakeTimers();
    let answer!: (result: { isAvailable: boolean }) => void;
    mockUpdates.checkForUpdateAsync.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await app();
    await act(() => jest.advanceTimersByTimeAsync(GATE_LIMIT_MS));
    await act(async () => answer({ isAvailable: true }));
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    // Downloaded quietly, for the next launch.
    expect(mockUpdates.fetchUpdateAsync).toHaveBeenCalledTimes(1);
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("lets the app go on when the check fails (offline)", async () => {
    mockUpdates.checkForUpdateAsync.mockRejectedValue(new Error("Network request failed"));
    await app();
    await settle();
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("lets the app go on when the download fails", async () => {
    mockUpdates.fetchUpdateAsync.mockRejectedValue(new Error("Network request failed"));
    await app();
    await settle();
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("checks nothing in development", async () => {
    setDev(true);
    await app();
    await settle();
    expect(mockUpdates.checkForUpdateAsync).not.toHaveBeenCalled();
  });

  it("checks nothing in a build without updates", async () => {
    mockUpdates.isEnabled = false;
    await app();
    await settle();
    expect(mockUpdates.checkForUpdateAsync).not.toHaveBeenCalled();
  });

  it("applies an update on a return after 15 minutes away, like a launch", async () => {
    mockUpdates.checkForUpdateAsync.mockResolvedValue({ isAvailable: false });
    await app();
    await settle();
    mockUpdates.checkForUpdateAsync.mockResolvedValue({ isAvailable: true });
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await comeBack(20 * 60_000);
    expect(screen.getByText("Updating Tuti…")).toBeTruthy();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it("only downloads on a short return: no gate, no restart", async () => {
    mockUpdates.checkForUpdateAsync.mockResolvedValue({ isAvailable: false });
    await app();
    await settle();
    mockUpdates.checkForUpdateAsync.mockResolvedValue({ isAvailable: true });
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await comeBack(2 * 60_000);
    expect(mockUpdates.fetchUpdateAsync).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("started in the background (a notification's action), has its launch round once first in front", async () => {
    Object.assign(AppState, { currentState: "background" });
    await app();
    await settle();
    expect(mockUpdates.checkForUpdateAsync).not.toHaveBeenCalled();
    await act(async () => foreground!("active"));
    expect(mockUpdates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it("raises no gate while something a restart would lose is on its way: it only downloads", async () => {
    trackSend("unsent-1", new Promise<void>((resolve) => leftOver.push(resolve)));
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await settle();
    expect(mockUpdates.fetchUpdateAsync).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("raises no gate over a notification's conversation just opened: it only downloads", async () => {
    let answer!: (result: { isAvailable: boolean }) => void;
    mockUpdates.checkForUpdateAsync.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    holdUpdates().keep();
    await act(async () => answer({ isAvailable: true }));
    expect(mockUpdates.fetchUpdateAsync).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("raises no gate for a tap that opens nothing only after the limit: it only downloads", async () => {
    jest.useFakeTimers();
    let answer!: (result: { isAvailable: boolean }) => void;
    mockUpdates.checkForUpdateAsync.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    const { release } = holdUpdates();
    await act(async () => answer({ isAvailable: true }));
    await act(() => jest.advanceTimersByTimeAsync(GATE_LIMIT_MS));
    await act(async () => release());
    await act(async () => finish({ isNew: true }));
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("raises no gate and never restarts while a triage started before the check answered is pending", async () => {
    let answer!: (result: { isAvailable: boolean }) => void;
    mockUpdates.checkForUpdateAsync.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await app();
    // A swipe's Close, before the check answers.
    const client = { project: "acme", trpc: { conversations: { update: { mutate: () => new Promise((resolve) => leftOver.push(() => resolve({}))) } } } };
    void updateConversation(client as unknown as Parameters<typeof updateConversation>[0], 7, { status: "closed" });
    await act(async () => answer({ isAvailable: true }));
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("never restarts once a reply starts sending during the download", async () => {
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await settle();
    // A notification's Reply while the update downloads: downloaded, kept for the next launch.
    trackSend("unsent-2", new Promise<void>((resolve) => leftOver.push(resolve)));
    await act(async () => finish({ isNew: true }));
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("never restarts once Draft with AI starts during the download", async () => {
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await settle();
    const client = { project: "acme", trpc: { conversations: { suggestReply: { mutate: () => new Promise((resolve) => leftOver.push(() => resolve({ status: "no_answer" }))) } } } };
    void draftWithAi(client as unknown as Parameters<typeof draftWithAi>[0], 7);
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("never restarts over a notification's conversation, till the app has been in the background", async () => {
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await settle();
    // The tap's conversation opens while the update downloads.
    holdUpdates().keep();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
    // The gate goes as the download's done, not over the conversation till the limit.
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    // Back from the background, the next round restarts on it.
    mockUpdates.fetchUpdateAsync.mockResolvedValue({ isNew: true });
    await comeBack();
    expect(mockUpdates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it("restarts once the tap holding it turns out to open nothing", async () => {
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await settle();
    const { release } = holdUpdates();
    release();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it("raises the gate and restarts when a tap still being opened as the check answers opens nothing", async () => {
    let answer!: (result: { isAvailable: boolean }) => void;
    mockUpdates.checkForUpdateAsync.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    // A launch by a tap: its project still being checked as the check answers.
    const { release } = holdUpdates();
    await act(async () => answer({ isAvailable: true }));
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    await act(async () => release());
    expect(screen.getByText("Updating Tuti…")).toBeTruthy();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it("restarts when a tap during the download opens nothing after it finishes", async () => {
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await settle();
    expect(screen.getByText("Updating Tuti…")).toBeTruthy();
    const { release } = holdUpdates();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
    await act(async () => release());
    expect(mockUpdates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it("ends the wait for a tap still being opened when the app goes to the background, and checks again on return", async () => {
    let answer!: (result: { isAvailable: boolean }) => void;
    mockUpdates.checkForUpdateAsync.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await app();
    holdUpdates();
    await act(async () => answer({ isAvailable: true }));
    expect(screen.queryByText("Updating Tuti…")).toBeNull();
    await act(async () => foreground!("background"));
    await comeBack();
    expect(mockUpdates.checkForUpdateAsync).toHaveBeenCalledTimes(2);
    expect(mockUpdates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it("never restarts over a conversation a tap opens after a trip to the background", async () => {
    mockUpdates.checkForUpdateAsync.mockResolvedValueOnce({ isAvailable: false });
    await app();
    await settle();
    // Taken before the background, its conversation only opens after the return, while that round downloads.
    const { keep } = holdUpdates();
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await comeBack();
    keep();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("keeps another tap's hold when one opens nothing", async () => {
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await settle();
    // Two taps while the update downloads: one opens nothing, the other's still being opened.
    const nothing = holdUpdates();
    holdUpdates();
    nothing.release();
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("checks nothing coming back from Notification Center or the app switcher (inactive, never in the background)", async () => {
    mockUpdates.checkForUpdateAsync.mockResolvedValue({ isAvailable: false });
    await app();
    await settle();
    await act(async () => {
      foreground!("inactive");
      foreground!("active");
    });
    expect(mockUpdates.checkForUpdateAsync).toHaveBeenCalledTimes(1);
  });

  it("never restarts while a file uploads", async () => {
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await settle();
    // A photo picked while the update downloads.
    const client = { project: "acme", trpc: { conversations: { upload: { mutate: () => new Promise((_, reject) => leftOver.push(() => reject(new Error("stopped")))) } } } };
    void attach(client as unknown as Parameters<typeof attach>[0], "draft-1", { uri: "file:///photo.jpg", name: "photo.jpg", contentType: "image/jpeg", size: 1 });
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).not.toHaveBeenCalled();
  });

  it("starts no second download while one is going", async () => {
    let finish!: (result: { isNew: boolean }) => void;
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await app();
    await settle();
    await comeBack();
    expect(mockUpdates.checkForUpdateAsync).toHaveBeenCalledTimes(1);
    await act(async () => finish({ isNew: true }));
    expect(mockUpdates.reloadAsync).toHaveBeenCalledTimes(1);
  });

  it("hides the app behind it from screen readers", async () => {
    mockUpdates.fetchUpdateAsync.mockReturnValue(new Promise((resolve) => leftOver.push(() => resolve({ isNew: false }))));
    await app();
    await settle();
    expect(screen.getByText("Updating Tuti…")).toBeTruthy();
    // Hidden on both platforms, not only by the gate's iOS-only accessibilityViewIsModal.
    let behind = screen.getByText("Inbox", { includeHiddenElements: true }).parent;
    while (behind && behind.props.importantForAccessibility === undefined) {
      behind = behind.parent;
    }
    expect(behind?.props).toMatchObject({ importantForAccessibility: "no-hide-descendants", accessibilityElementsHidden: true });
  });
});
