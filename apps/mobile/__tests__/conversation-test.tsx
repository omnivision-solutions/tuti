import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo, AppState, StyleSheet } from "react-native";

import ConversationRoute, { ConversationPane } from "~/app/conversation/[number]";
import { onForgetChosen } from "~/lib/layout";
import { ApiError } from "~/lib/api";
import { cached, cacheGeneration, conversationKey, forgetCached, inboxKey, keep, startCache } from "~/lib/offline";
import { CLOSE_LEFT, type Conversation, FIRST_SENT, forgetDrafts, getDraft, type Message, type Unsent, updateDraft } from "~/lib/conversation";
import { getTriage, showTriage } from "~/lib/details";
import { restTrpc } from "./fake-trpc";

jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("expo-router", () => {
  const React = require("react");
  return {
    Stack: { Screen: () => null },
    useLocalSearchParams: () => ({ number: "12" }),
    router: { back: jest.fn(), canGoBack: () => true, dismissTo: jest.fn() },
    // Focused once it's on screen, and again when the test says it came back (`mockFocus`).
    useFocusEffect: (effect: () => void) => {
      mockFocus = effect;
      // Not run while something is over the screen (`mockCovered`: the details sheet).
      React.useEffect(() => (mockCovered ? undefined : effect()), [effect, mockCovered]);
    },
  };
});
let mockFocus: (() => void) | null = null;
let mockCovered = false;
jest.mock("expo-router/react-navigation", () => ({ useHeaderHeight: () => 120 }));
// A plain view with its props, so a test reads the offset it was given.
jest.mock("react-native/Libraries/Components/Keyboard/KeyboardAvoidingView", () => {
  const React = require("react");
  const { View } = require("react-native");
  return { __esModule: true, default: (props: object) => React.createElement(View, { ...props, testID: "keyboard-avoiding" }) };
});
jest.mock("expo-symbols", () => ({ SymbolView: () => null }));
jest.mock("expo-image-picker", () => ({ UIImagePickerPreferredAssetRepresentationMode: { Compatible: "compatible" } }));
jest.mock("expo-document-picker", () => ({}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));
// The phone's files: drafts are kept in memory here.
jest.mock("expo-file-system", () => {
  class Entry {
    exists = false;
    create() {}
    delete() {}
    textSync() {
      return "";
    }
    writeSync() {}
  }
  return { File: Entry, Directory: Entry, Paths: { document: "documents" } };
});

const mockSession = { server: "https://tuti.example.com", token: "token-1", cookie: "c", project: "acme", owner: "owner-1" };
const mockApi = jest.fn<(path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>>();
// The router as the teammate in acme, answered by REST route (__tests__/fake-trpc.ts): a test serves and checks mockApi.
const mockClient = { trpc: restTrpc(mockApi, () => mockSession.project), project: mockSession.project };
jest.mock("~/lib/session", () => ({ useClient: () => mockClient, useSession: () => ({ session: mockSession }) }));
// The live stream is tested on its own (src/lib/conversation.test.ts).
jest.mock("~/lib/conversation", () => ({ ...jest.requireActual<object>("~/lib/conversation"), watchLive: () => () => {} }));

const key = "https://tuti.example.com|acme|12";
const NETWORK = "Couldn't reach tuti.example.com. Check the address and your connection.";
const SAID = `Not sent: ${FIRST_SENT}`;

const message = (fields: Partial<Message>): Message => ({
  id: "m0",
  author: "user",
  name: "Maya Chen",
  channel: "widget",
  body: "Hi! The export stops at 500 rows.",
  note: false,
  attachments: [],
  attachmentsDropped: 0,
  teamText: null,
  language: null,
  translationError: null,
  createdAt: "2026-11-25T09:00:00.000Z",
  fromYou: false,
  fromAddress: null,
  seenAt: null,
  emailStatus: null,
  emailError: null,
  requestId: null,
  ...fields,
});
const conversation = (messages: Message[], status: Conversation["status"] = "open"): Conversation => ({
  number: 12,
  subject: "CSV export stops at 500 rows",
  status,
  user: { id: null, name: "Maya Chen", email: "e2e-maya@example.com", verified: true },
  company: null,
  unread: false,
  onlineUntil: null,
  assignee: null,
  spam: false,
  snoozedUntil: null,
  origin: "widget",
  spamReason: null,
  handledBy: "team",
  priority: false,
  waitingSince: null,
  createdAt: "2026-11-25T09:00:00.000Z",
  url: "https://tuti.example.com/app/acme/inbox/12",
  lastMessageAt: "2026-11-25T09:00:00.000Z",
  handBack: false,
  reportSpam: { blockSender: null, blockDomain: null },
  notSpam: { unblocks: null, removesRule: null },
  canRetryTranslation: false,
  posts: [],
  messages,
});
// The first version, saved though its answer was lost, and the edit of it that kept its id.
const first = message({ id: "m1", author: "team", name: "Olive", fromYou: true, body: "Thanks!", requestId: "u1", createdAt: "2026-11-25T09:05:00.000Z" });
const edit: Unsent = { id: "u1", body: "Thanks, Maya! A fix is on its way.", note: false, close: false, files: [], seen: "2026-11-25T09:00:00.000Z", error: NETWORK };

let announce: jest.SpiedFunction<typeof AccessibilityInfo.announceForAccessibility>;
beforeEach(() => {
  announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
  updateDraft(key, (draft) => ({ ...draft, unsent: [edit] }));
});
afterEach(() => {
  forgetDrafts();
  mockApi.mockReset();
  announce.mockRestore();
});

describe("an edit kept as its first version had already gone out", () => {
  it("is said with why when a fetch finds it, and stays the same bubble", async () => {
    let answer!: (value: Conversation) => void;
    mockApi.mockImplementation((path) => (path === "/conversations/12" ? new Promise((resolve) => (answer = resolve as never)) : Promise.resolve({})));
    // Its error is in the draft before the conversation loads; the list shows once it has.
    await render(<ConversationRoute />);
    await act(async () => answer(conversation([message({}), first])));

    expect(await screen.findByText(SAID)).toBeTruthy();
    expect(announce).toHaveBeenCalledWith(SAID);
    expect(announce).not.toHaveBeenCalledWith("Not sent");
    // A new id for the server, the same bubble for the list.
    const kept = getDraft(key).unsent[0]!;
    expect(kept.id).not.toBe("u1");
    expect(kept.key).toBe("u1");
  });

  it("is said with why when Retry comes back request_id_used, and not as a bare Not sent", async () => {
    let saved = false;
    mockApi.mockImplementation((path, init) => {
      if (path === "/conversations/12") {
        return Promise.resolve(conversation(saved ? [message({}), first] : [message({})]));
      }
      if (path === "/conversations/12/messages" && init?.method === "POST") {
        saved = true;
        return Promise.reject(new ApiError(409, "request_id_used", "This requestId was already used for another reply"));
      }
      return Promise.resolve({});
    });
    await render(<ConversationRoute />);
    const retry = await screen.findByRole("button", { name: "Retry" });

    await fireEvent.press(retry);

    expect(await screen.findByText(SAID)).toBeTruthy();
    expect(announce).toHaveBeenCalledWith(SAID);
    expect(announce).not.toHaveBeenCalledWith("Not sent");
    // The same bubble: its Retry is the one a screen reader was on.
    expect(screen.getByRole("button", { name: "Retry" })).toBe(retry);
  });
});

describe("a Send and close whose reply arrived, the conversation still waiting on the user", () => {
  it("shows that only the close is left, never as Not sent", async () => {
    const closing: Unsent = { id: "u1", body: "Thanks!", note: false, close: true, files: [], seen: "2026-11-25T09:00:00.000Z", error: NETWORK };
    updateDraft(key, (draft) => ({ ...draft, unsent: [closing] }));
    mockApi.mockImplementation((path) => (path === "/conversations/12" ? Promise.resolve(conversation([message({}), first], "waiting")) : Promise.resolve({})));
    await render(<ConversationRoute />);

    expect(await screen.findByText(CLOSE_LEFT)).toBeTruthy();
    expect(screen.queryByText(/^Not sent/)).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("announces a failed Retry as sent but not closed, never as Not sent", async () => {
    const closing: Unsent = { id: "u1", body: "Thanks!", note: false, close: true, files: [], seen: "2026-11-25T09:00:00.000Z", error: NETWORK };
    updateDraft(key, (draft) => ({ ...draft, unsent: [closing] }));
    let online = true;
    mockApi.mockImplementation((path, init) => {
      if (path === "/conversations/12") {
        return Promise.resolve(conversation([message({}), first], "waiting"));
      }
      if (path === "/conversations/12/messages" && init?.method === "POST" && !online) {
        return Promise.reject(new ApiError(0, "unreachable", NETWORK));
      }
      return Promise.resolve({});
    });
    await render(<ConversationRoute />);
    await screen.findByText(CLOSE_LEFT);
    online = false;

    await fireEvent.press(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText(`Sent, but not closed: ${NETWORK}`)).toBeTruthy();
    expect(announce).toHaveBeenCalledWith(`Sent, but not closed: ${NETWORK}`);
    expect(announce).not.toHaveBeenCalledWith("Not sent");
  });
});

describe("reading offline", () => {
  beforeEach(() => {
    forgetDrafts();
    // A signed-in session's own cache, empty.
    startCache(mockSession.owner);
  });
  afterEach(() => void jest.useRealTimers());

  it("shows a conversation as it was last opened, saying it's offline and when, with no connection", async () => {
    jest.useFakeTimers({ now: new Date("2026-11-25T10:00:00Z") });
    mockApi.mockImplementation(async (path) => (path === "/conversations/12" ? conversation([message({})]) : {}));
    const opened = await render(<ConversationRoute />);
    await screen.findByText("Hi! The export stops at 500 rows.");
    await opened.unmount();

    jest.setSystemTime(new Date("2026-11-25T10:20:00Z"));
    mockApi.mockImplementation(() => Promise.reject(new ApiError(0, "unreachable", NETWORK)));
    await render(<ConversationRoute />);
    expect(await screen.findByText("Hi! The export stops at 500 rows.")).toBeTruthy();
    expect(screen.getByText("Offline · updated 20 minutes ago")).toBeTruthy();
    expect(screen.queryByText(NETWORK)).toBeNull();
  });

  it("keeps what's on screen when a refresh finds no connection, rather than an older kept copy, saying so", async () => {
    mockApi.mockImplementation(async (path) => (path === "/conversations/12" ? conversation([message({ body: "The newest." })]) : {}));
    const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
    await render(<ConversationRoute />);
    await screen.findByText("The newest.");
    // What was kept is older (a change the sheet made since, say).
    keep(conversationKey(mockSession, 12), conversation([message({ body: "An older copy." })]), cacheGeneration(), mockSession.owner);

    mockApi.mockImplementation(() => Promise.reject(new ApiError(0, "unreachable", NETWORK)));
    announce.mockClear();
    await act(async () => mockFocus!());
    expect(screen.getByText("The newest.")).toBeTruthy();
    expect(screen.queryByText("An older copy.")).toBeNull();
    expect(screen.getByText(/^Offline · updated/)).toBeTruthy();
    // Said to VoiceOver too.
    expect(announce).toHaveBeenCalledWith(expect.stringMatching(/^Offline · updated/));
  });

  it("dates the note from the last load that landed, and moves it on with the clock", async () => {
    jest.useFakeTimers({ now: new Date("2026-11-25T10:00:00Z") });
    mockApi.mockImplementation(async (path) => (path === "/conversations/12" ? conversation([message({})]) : {}));
    await render(<ConversationRoute />);
    await screen.findByText("Hi! The export stops at 500 rows.");
    // Nothing kept (signed out elsewhere meanwhile, say): the note still dates from that load.
    forgetCached();

    await act(() => jest.advanceTimersByTimeAsync(15 * 60_000));
    mockApi.mockImplementation(() => Promise.reject(new ApiError(0, "unreachable", NETWORK)));
    await act(async () => mockFocus!());
    expect(screen.getByText("Offline · updated 15 minutes ago")).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(5 * 60_000));
    expect(screen.getByText("Offline · updated 20 minutes ago")).toBeTruthy();
  });

  it("keeps nothing from a load that answers after everything was forgotten (signed out)", async () => {
    let answer!: (conversation: Conversation) => void;
    mockApi.mockImplementation((path) => (path === "/conversations/12" ? new Promise((resolve) => (answer = resolve as never)) : Promise.resolve({})));
    await render(<ConversationRoute />);
    forgetCached();
    await act(async () => answer(conversation([message({ body: "Another account's customer." })])));
    expect(cached(conversationKey(mockSession, 12), mockSession.owner)).toBeNull();
  });

  it("says why when it was never opened", async () => {
    mockApi.mockImplementation(() => Promise.reject(new ApiError(0, "unreachable", NETWORK)));
    await render(<ConversationRoute />);
    expect(await screen.findByText(NETWORK)).toBeTruthy();
  });

  it("says the server's words, not the kept copy, when the server answers with an error", async () => {
    mockApi.mockImplementation(async (path) => (path === "/conversations/12" ? conversation([message({})]) : {}));
    const opened = await render(<ConversationRoute />);
    await screen.findByText("Hi! The export stops at 500 rows.");
    await opened.unmount();

    mockApi.mockImplementation(() => Promise.reject(new ApiError(404, "not_found", "Conversation not found.")));
    await render(<ConversationRoute />);
    expect(await screen.findByText("Conversation not found.")).toBeTruthy();
    expect(screen.queryByText("Hi! The export stops at 500 rows.")).toBeNull();
  });
});

it("shows a picture's small copy, in its own shape before it's there, a tap opening the picture itself; without one, the picture as it was sent", async () => {
  const picture = (name: string, fields: object) => ({ id: name, filename: name, contentType: "image/jpeg", size: 3_000_000, url: `https://files.example/${name}`, ...fields });
  const attachments = [
    picture("wide", { previewUrl: "https://files.example/wide-preview", width: 4000, height: 1000 }),
    picture("tall", { previewUrl: "https://files.example/tall-preview", width: 1170, height: 2532 }),
    picture("moving", { previewUrl: null, width: 300, height: 200 }),
    // Not read yet, and an older server's, which doesn't say.
    picture("new", { previewUrl: null, width: null, height: null }),
    picture("older", {}),
  ] as Message["attachments"];
  mockApi.mockImplementation(async (path) => (path === "/conversations/12" ? conversation([message({ attachments })]) : {}));
  await render(<ConversationRoute />);
  await screen.findByLabelText("wide");
  const image = (name: string) => screen.getByLabelText(name).children[0] as ReturnType<typeof screen.getByLabelText>;
  const drawn = () => attachments.map(({ filename }) => [image(filename).props.source.uri, StyleSheet.flatten(image(filename).props.style).aspectRatio]);
  const at = (name: string) => `https://files.example/${name}`;
  // No taller than 220 by 280.
  const known = [[at("wide-preview"), 4], [at("tall-preview"), 220 / 280], [at("moving"), 1.5]];
  expect(drawn()).toEqual([...known, [at("new"), 4 / 3], [at("older"), 4 / 3]]);

  for (const { filename } of attachments) {
    await fireEvent(image(filename), "load", { nativeEvent: { source: { width: 2000, height: 1000 } } });
  }
  expect(drawn()).toEqual([...known, [at("new"), 2], [at("older"), 2]]);

  await fireEvent.press(screen.getByLabelText("wide"));
  expect(jest.requireMock<{ openBrowserAsync: jest.Mock }>("expo-web-browser").openBrowserAsync).toHaveBeenCalledWith(at("wide"));
});

describe("a reply the server has, while the conversation is fetched again", () => {
  beforeEach(() => forgetDrafts());
  /** The conversation, then each fetch after it and each reply, answered when the test says. */
  async function open() {
    const fetches: { resolve: (conversation: Conversation) => void; reject: (error: Error) => void }[] = [];
    const replies: { body: { body: string; requestId: string; seen?: string }; resolve: (message: object) => void }[] = [];
    let opened = false;
    mockApi.mockImplementation((path, init) => {
      if (path === "/conversations/12/messages") {
        return new Promise((resolve) => replies.push({ body: init!.body as never, resolve }));
      }
      if (path !== "/conversations/12") {
        return Promise.resolve({});
      }
      if (!opened) {
        opened = true;
        return Promise.resolve(conversation([message({})]));
      }
      return new Promise((resolve, reject) => fetches.push({ resolve: resolve as never, reject }));
    });
    await render(<ConversationRoute />);
    await screen.findByText("Hi! The export stops at 500 rows.");
    return { fetches, replies };
  }
  const reply = async (body: string) => {
    await fireEvent.changeText(screen.getByLabelText("Reply"), body);
    await fireEvent.press(screen.getByRole("button", { name: "Send" }));
  };
  /** What the server saved of a reply: its answer, and the message in later fetches. */
  const savedAs = (id: string, { body }: { body: { body: string; requestId: string } }, minute: number) =>
    message({ id, author: "team", name: "Olive", fromYou: true, body: body.body, requestId: body.requestId, createdAt: `2026-11-25T09:${10 + minute}:00.000Z` });
  /** The messages shown, oldest first. */
  const shown = () => (screen.getByTestId("messages").props.data as ({ message: Message } | { unsent: Unsent })[]).map((one) => ("unsent" in one ? `waiting: ${one.unsent.body}` : one.message.body)).reverse();
  const ASKED = "Hi! The export stops at 500 rows.";

  it("shows it as sent at once, and once: before, while and after the fetch that brings it", async () => {
    const { fetches, replies } = await open();
    await reply("A fix is on its way.");
    expect(screen.getByText("Sending…")).toBeTruthy();
    const saved = savedAs("m1", replies[0]!, 0);
    await act(async () => replies[0]!.resolve({ ...saved, keptOpen: false }));
    expect(screen.queryByText("Sending…")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(shown()).toEqual([ASKED, "A fix is on its way."]);

    // Its own live change asks again before the send's fetch is in, which is then an older one, not shown.
    await act(async () => mockFocus!());
    expect(fetches).toHaveLength(2);
    await act(async () => fetches[0]!.resolve(conversation([message({}), saved])));
    expect(getDraft(key).unsent).toEqual([]);
    expect(shown()).toEqual([ASKED, "A fix is on its way."]);
    await act(async () => fetches[1]!.resolve(conversation([message({}), saved, message({ id: "m2", body: "Thanks!" })])));
    expect(shown()).toEqual([ASKED, "A fix is on its way.", "Thanks!"]);
  });

  it("stays shown when that fetch fails", async () => {
    const { fetches, replies } = await open();
    await reply("A fix is on its way.");
    await act(async () => replies[0]!.resolve({ ...savedAs("m1", replies[0]!, 0), keptOpen: false }));
    await act(async () => fetches[0]!.reject(new ApiError(0, "unreachable", NETWORK)));
    expect(shown()).toEqual([ASKED, "A fix is on its way."]);
    expect(screen.queryByText(/^Not sent/)).toBeNull();
  });

  it("keeps two in the server's order, each answered in its own time, the second saying what was seen of theirs", async () => {
    const { replies } = await open();
    await reply("First.");
    await reply("Second.");
    // The last message fetched, not the reply before it: they may have written in between.
    expect(replies.map(({ body }) => body.seen)).toEqual(["2026-11-25T09:00:00.000Z", "2026-11-25T09:00:00.000Z"]);
    await act(async () => replies[1]!.resolve({ ...savedAs("m2", replies[1]!, 2), keptOpen: false }));
    expect(shown()).toEqual([ASKED, "Second.", "waiting: First."]);
    await act(async () => replies[0]!.resolve({ ...savedAs("m1", replies[0]!, 1), keptOpen: false }));
    expect(shown()).toEqual([ASKED, "First.", "Second."]);
    await reply("Third.");
    expect(replies[2]!.body.seen).toBe("2026-11-25T09:00:00.000Z");
  });

  it("still says Sending… on a repeated Send and close, till the fetch tells whether it closed", async () => {
    const closing: Unsent = { id: "u1", body: "Thanks!", note: false, close: true, files: [], seen: null, error: NETWORK };
    updateDraft(key, (draft) => ({ ...draft, unsent: [closing] }));
    const { fetches, replies } = await open();
    await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
    await act(async () => replies[0]!.resolve(first));
    expect(screen.getByText("Sending…")).toBeTruthy();
    await act(async () => fetches[0]!.resolve(conversation([message({}), first], "closed")));
    expect(shown()).toEqual([ASKED, "Thanks!"]);
  });
});

describe("what was kept, while the server is asked", () => {
  // The app in front, so a conversation is read as it's looked at.
  const app = AppState as { currentState: unknown };
  const { currentState } = app;
  beforeEach(() => {
    app.currentState = "active";
    forgetDrafts();
    startCache(mockSession.owner);
  });
  afterEach(() => {
    app.currentState = currentState;
    jest.useRealTimers();
  });
  const keepIt = (fields: Partial<Conversation> = {}, at?: number) => keep(conversationKey(mockSession, 12), { ...conversation([message({})]), ...fields }, cacheGeneration(), mockSession.owner, at);
  /** The conversation answers when the test says, each fetch on its own; anything else at once. */
  function hold() {
    const fetches: { resolve: (conversation: Conversation) => void; reject: (error: Error) => void }[] = [];
    mockApi.mockImplementation((path) => (path === "/conversations/12" ? new Promise((resolve, reject) => fetches.push({ resolve: resolve as never, reject })) : Promise.resolve(path === "/conversations/12/messages" ? first : {})));
    return fetches;
  }
  const posts = (path: string) => mockApi.mock.calls.filter(([asked, init]) => asked === path && init?.method === "POST").map(([, init]) => init!.body);
  const canSend = () => screen.getByRole("button", { name: "Send" }).props.accessibilityState.disabled === false;

  it("shows the messages at once, but not where it stands, and neither sends nor marks it read till the server has answered", async () => {
    keepIt({ unread: true, priority: true, handBack: true });
    const fetches = hold();
    await render(<ConversationPane number={12} onLeave={() => {}} />);
    expect(screen.getByText("Hi! The export stops at 500 rows.")).toBeTruthy();
    expect(screen.queryByText(/^Offline/)).toBeNull();
    expect(screen.queryByRole("button", { name: /details$/ })).toBeNull();
    expect(screen.queryByText("Priority")).toBeNull();
    expect(getTriage(key)).toBeNull();

    // Written meanwhile, and not sent.
    await fireEvent.changeText(screen.getByLabelText("Reply"), "A fix is on its way.");
    expect(canSend()).toBe(false);
    await fireEvent.press(screen.getByRole("button", { name: "Send" }));
    expect(posts("/conversations/12/messages")).toEqual([]);
    expect(posts("/conversations/12/read")).toEqual([]);

    // They wrote again since it was kept: the reply answers what's shown now.
    const since = message({ id: "m2", body: "It stopped again.", createdAt: "2026-11-25T09:30:00.000Z" });
    await act(async () => fetches[0]!.resolve({ ...conversation([message({}), since]), unread: true }));
    expect(screen.getByText("It stopped again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open, unassigned, details" })).toBeTruthy();
    expect(posts("/conversations/12/read")).toEqual([{ seen: since.createdAt }]);
    expect(canSend()).toBe(true);
    await fireEvent.press(screen.getByRole("button", { name: "Send" }));
    expect(posts("/conversations/12/messages")).toEqual([expect.objectContaining({ body: "A fix is on its way.", seen: since.createdAt })]);
  });

  it("keeps the messages being read in place as newer ones come in with the server's answer", async () => {
    keepIt();
    const fetches = hold();
    await render(<ConversationRoute />);
    const place = () => screen.getByTestId("messages").props.maintainVisibleContentPosition;
    expect(place()).toBeUndefined();
    const at = (y: number) => ({ nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 390, height: 2000 }, layoutMeasurement: { width: 390, height: 800 } } });
    await fireEvent(screen.getByTestId("messages"), "scrollBeginDrag", at(0));
    await fireEvent(screen.getByTestId("messages"), "scroll", at(100));
    await act(async () => fetches[0]!.resolve(conversation([message({}), message({ id: "m2", body: "It stopped again." })])));
    expect(place()).toBeTruthy();
  });

  it("keeps what's written when the server says the AI has it: Take over comes first", async () => {
    keepIt();
    const fetches = hold();
    await render(<ConversationRoute />);
    await fireEvent.changeText(screen.getByLabelText("Reply"), "A fix is on its way.");
    await act(async () => fetches[0]!.resolve({ ...conversation([message({})]), handledBy: "ai" }));
    expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(getDraft(key).reply).toBe("A fix is on its way.");
  });

  it("sends no unsent reply again from a copy: Retry waits for the server too", async () => {
    keepIt();
    updateDraft(key, (draft) => ({ ...draft, unsent: [edit] }));
    const fetches = hold();
    await render(<ConversationRoute />);
    await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
    expect(posts("/conversations/12/messages")).toEqual([]);
    await act(async () => fetches[0]!.resolve(conversation([message({})])));
    await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
    expect(posts("/conversations/12/messages")).toHaveLength(1);
    // The fetch after it, so nothing is left sending.
    await act(async () => fetches[1]!.resolve(conversation([message({}), first])));
  });

  it("says it's offline once a fetch has waited in vain, though a newer one has started, and asks again; replies can be sent then, as ever", async () => {
    jest.useFakeTimers({ now: new Date("2026-11-25T10:00:00Z") });
    keepIt();
    const fetches = hold();
    await render(<ConversationRoute />);
    await act(async () => mockFocus!());
    expect(fetches).toHaveLength(2);
    await act(async () => fetches[0]!.reject(new ApiError(408, "unreachable", NETWORK)));
    expect(screen.getByText(/^Offline · updated/)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Reply"), "A fix is on its way.");
    expect(canSend()).toBe(true);
    await act(async () => fetches[1]!.reject(new ApiError(408, "unreachable", NETWORK)));
    await act(() => jest.advanceTimersByTimeAsync(30_000));
    expect(fetches).toHaveLength(3);
    await act(async () => fetches[2]!.resolve(conversation([message({ body: "From the server." })])));
    expect(screen.getByText("From the server.")).toBeTruthy();
    expect(screen.queryByText(/^Offline/)).toBeNull();
  });

  it.each([
    ["Try again", async () => fireEvent.press(screen.getByRole("button", { name: "Try again" }))],
    ["by itself after half a minute", async () => act(() => jest.advanceTimersByTimeAsync(30_000))],
  ])("comes back from a server that failed (%s), its age said meanwhile, and the reply can be sent then", async (_, again) => {
    const at = new Date("2026-11-25T10:00:00Z");
    jest.useFakeTimers({ now: at });
    keepIt({}, at.getTime() - 5 * 60_000);
    const fetches = hold();
    await render(<ConversationRoute />);
    await fireEvent.changeText(screen.getByLabelText("Reply"), "A fix is on its way.");
    await act(async () => fetches[0]!.reject(new ApiError(502, "not_tuti", "tuti.example.com didn't answer like a Tuti server (502).")));
    expect(screen.getByText(/\(502\)/)).toBeTruthy();
    expect(screen.getByText("Updated 5 minutes ago")).toBeTruthy();
    expect(screen.getByText("Hi! The export stops at 500 rows.")).toBeTruthy();
    expect(canSend()).toBe(false);

    await again();
    expect(fetches).toHaveLength(2);
    await act(async () => fetches[1]!.resolve(conversation([message({})])));
    expect(screen.queryByText(/\(502\)/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(canSend()).toBe(true);
  });

  it.each([
    ["goes, from the screen and the phone, when it's deleted, but not the project's others", new ApiError(404, "NOT_FOUND", "There's no conversation #12."), ["acme"], false, true],
    ["goes with all that's kept of its project when they're off the team", new ApiError(404, "NOT_FOUND", "No such project, or it isn't yours"), [], false, false],
    ["stays when the server is only down", new ApiError(502, "not_tuti", "tuti.example.com didn't answer like a Tuti server (502)."), [], true, true],
  ])("%s", async (_, error, projects, stays, othersStay) => {
    keepIt();
    keep(inboxKey(mockSession, "open"), { rows: [] }, cacheGeneration(), mockSession.owner);
    const fetches = hold();
    const held = mockApi.getMockImplementation()!;
    mockApi.mockImplementation((path, init) => (path === "/projects" ? Promise.resolve({ projects: projects.map((slug) => ({ slug })) }) : held(path, init)));
    await render(<ConversationRoute />);
    await act(async () => fetches[0]!.reject(error));
    expect(screen.getByText(error.message)).toBeTruthy();
    expect(screen.queryByText("Hi! The export stops at 500 rows.") !== null).toBe(stays);
    expect([conversationKey(mockSession, 12), inboxKey(mockSession, "open")].map((one) => cached(one, mockSession.owner) !== null)).toEqual([stays, othersStay]);
  });

  it.each([
    ["no picture whose link may have stopped working, till the server gives a new one", 61 * 60_000, undefined],
    ["a picture whose link still works", 59 * 60_000, "https://files.example.com/old"],
  ])("draws %s", async (_, age, uri) => {
    jest.useFakeTimers({ now: new Date("2026-11-25T10:00:00Z") });
    const picture = (url: string) => [message({ attachments: [{ id: "a1", filename: "screen.png", contentType: "image/png", size: 1000, url }] })];
    keepIt({ messages: picture("https://files.example.com/old") }, Date.now() - age);
    const fetches = hold();
    await render(<ConversationRoute />);
    const box = () => screen.getByLabelText("screen.png");
    const drawn = () => (box().children[0] as unknown as { props: { source: { uri?: string } } }).props.source.uri;
    expect(drawn()).toBe(uri);
    expect(!!box().props.accessibilityState?.disabled).toBe(uri === undefined);
    await act(async () => fetches[0]!.resolve(conversation(picture("https://files.example.com/new"))));
    expect(drawn()).toBe("https://files.example.com/new");
  });
});

describe("in a wide window (a tablet, a foldable opened)", () => {
  const window = globalThis as unknown as { mockWindow: { width: number; height: number } };
  const narrow = { ...window.mockWindow };
  const dismissTo = () => jest.requireMock<{ router: { dismissTo: jest.Mock } }>("expo-router").router.dismissTo;
  beforeEach(() => {
    forgetDrafts();
    dismissTo().mockClear();
    mockApi.mockImplementation(async (path) => (path === "/conversations/12" ? conversation([message({})]) : {}));
  });
  afterEach(() => void (window.mockWindow = narrow));

  it("hands the conversation to the Inbox, beside its list, however it was opened (a link, a notification)", async () => {
    window.mockWindow = { ...narrow, width: 1280, height: 800 };
    await render(<ConversationRoute />);
    expect(dismissTo()).toHaveBeenCalledWith({ pathname: "/", params: { c: "12", p: "acme" } });
    expect(screen.queryByText("Hi! The export stops at 500 rows.")).toBeNull();
  });

  it("hands it over when the window widens with it open (a foldable opened)", async () => {
    const view = await render(<ConversationRoute />);
    await screen.findByText("Hi! The export stops at 500 rows.");
    expect(dismissTo()).not.toHaveBeenCalled();

    window.mockWindow = { ...narrow, width: 900, height: 1280 };
    await view.rerender(<ConversationRoute />);
    expect(dismissTo()).toHaveBeenCalledWith({ pathname: "/", params: { c: "12", p: "acme" } });
  });

  it("empties the pane, rather than going back, once a Send and close has closed it", async () => {
    window.mockWindow = { ...narrow, width: 1280, height: 800 };
    const closing: Unsent = { id: "u1", body: "Thanks!", note: false, close: true, files: [], seen: "2026-11-25T09:00:00.000Z", error: NETWORK };
    updateDraft(key, (draft) => ({ ...draft, unsent: [closing] }));
    mockApi.mockImplementation((path) => (path === "/conversations/12" ? Promise.resolve(conversation([message({}), first], "waiting")) : Promise.resolve({})));
    const back = jest.requireMock<{ router: { back: jest.Mock } }>("expo-router").router.back;
    back.mockClear();
    const leave = jest.fn();
    await render(<ConversationPane number={12} onLeave={leave} />);
    await screen.findByText(CLOSE_LEFT);

    // Retry closes it (the reply had arrived): done with.
    await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {});
    expect(leave).toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
  });

  it("shows the conversation again when the window narrows before the hand-off has taken it", async () => {
    const view = await render(<ConversationRoute />);
    await screen.findByText("Hi! The export stops at 500 rows.");
    window.mockWindow = { ...narrow, width: 900, height: 1280 };
    await view.rerender(<ConversationRoute />);
    expect(dismissTo()).toHaveBeenCalled();

    // Folded back before the Inbox came to the front (dismissTo hasn't popped it here).
    window.mockWindow = narrow;
    await view.rerender(<ConversationRoute />);
    expect(await screen.findByText("Hi! The export stops at 500 rows.")).toBeTruthy();
  });

  it("waits, when the window widens with the details sheet over it, till the sheet has closed to hand it over", async () => {
    const view = await render(<ConversationRoute />);
    await screen.findByText("Hi! The export stops at 500 rows.");
    mockCovered = true;
    try {
      window.mockWindow = { ...narrow, width: 1280, height: 800 };
      await view.rerender(<ConversationRoute />);
      expect(dismissTo()).not.toHaveBeenCalled();
      // Still under the sheet, and seen again as it closes: never blank meanwhile.
      expect(screen.getByText("Hi! The export stops at 500 rows.")).toBeTruthy();
    } finally {
      mockCovered = false;
    }
    await view.rerender(<ConversationRoute />);
    expect(dismissTo()).toHaveBeenCalledWith({ pathname: "/", params: { c: "12", p: "acme" } });
    expect(screen.queryByText("Hi! The export stops at 500 rows.")).toBeNull();
  });

  it("keeps the composer on the keyboard in the pane on iOS: the Inbox already put it under the header", async () => {
    window.mockWindow = { ...narrow, width: 1280, height: 800 };
    const view = await render(<ConversationPane number={12} onLeave={() => {}} />);
    await screen.findByText("Hi! The export stops at 500 rows.");
    expect(screen.getByTestId("keyboard-avoiding").props.keyboardVerticalOffset).toBe(0);
    await view.unmount();

    // Its own screen still lifts it by the header it's under.
    window.mockWindow = narrow;
    await render(<ConversationRoute />);
    await screen.findByText("Hi! The export stops at 500 rows.");
    expect(screen.getByTestId("keyboard-avoiding").props.keyboardVerticalOffset).toBe(120);
  });

  it("forgets a conversation chosen beside the Inbox when it opens on its own (a narrow window)", async () => {
    const forgotten = jest.fn();
    const stop = onForgetChosen(forgotten);
    try {
      await render(<ConversationRoute />);
      await screen.findByText("Hi! The export stops at 500 rows.");
      expect(forgotten).toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it("draws its own header beside the list: who it's with and where it stands, each opening the details", async () => {
    window.mockWindow = { ...narrow, width: 1280, height: 800 };
    await render(<ConversationPane number={12} onLeave={() => {}} />);
    expect(await screen.findByText("Hi! The export stops at 500 rows.")).toBeTruthy();
    expect(screen.getByRole("header", { name: /^Maya Chen/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Open, unassigned, details$/ })).toBeTruthy();
    expect(dismissTo()).not.toHaveBeenCalled();
  });
});

describe("a conversation the AI has", () => {
  const withAi: Conversation = { ...conversation([message({})]), handledBy: "ai", priority: false };
  /** The server: the conversation as it is, each change answered with it as it is then. */
  function serve(start: Conversation) {
    let now = start;
    mockApi.mockImplementation(async (path, init) => {
      if (path === "/conversations/12" && init?.method === "PATCH") {
        now = { ...now, ...(init.body as Partial<Conversation>) };
      }
      return path === "/conversations/12" ? now : {};
    });
  }
  const patches = () => mockApi.mock.calls.filter(([, init]) => init?.method === "PATCH").map(([, init]) => init!.body);
  beforeEach(() => {
    forgetDrafts();
    startCache(mockSession.owner);
  });

  it("says the AI has it in place of the reply box; Take over makes it the team's, and then the reply box is there", async () => {
    const focus = jest.spyOn(AccessibilityInfo, "sendAccessibilityEvent").mockImplementation(() => {}).mockClear();
    serve(withAi);
    await render(<ConversationRoute />);

    expect(await screen.findByText("The AI has this conversation.")).toBeTruthy();
    // No composer to type a reply or a note into: taking over comes before typing.
    expect(screen.queryByLabelText("Reply")).toBeNull();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);

    await fireEvent.press(screen.getByRole("button", { name: "Take over" }));
    expect(patches()).toEqual([{ handledBy: "team" }]);
    expect(await screen.findByLabelText("Reply")).toBeTruthy();
    expect(screen.queryByText("The AI has this conversation.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
    expect(announce).toHaveBeenCalledWith("Taken over");
    // A screen reader's focus, on the button that's gone, is on the reply field.
    expect(focus).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({ accessibilityLabel: "Reply" }) }), "focus");
    // Kept for reading offline as the team's.
    expect(cached<Conversation>(conversationKey(mockSession, 12), mockSession.owner)?.data.handledBy).toBe("team");
  });

  it("drops Hand back as Take over answers: whether it's offered is the server's to say again once the team has it", async () => {
    // A stale offer on screen as it's taken over; the update answers without `handBack`, as conversations.update does.
    let now: Omit<Conversation, "handBack"> & { handBack?: boolean } = { ...withAi, handBack: true };
    mockApi.mockImplementation(async (path, init) => {
      if (path === "/conversations/12" && init?.method === "PATCH") {
        const { handBack: _handBack, ...rest } = { ...now, ...(init.body as Partial<Conversation>) };
        now = rest;
      }
      return path === "/conversations/12" ? now : {};
    });
    await render(<ConversationRoute />);
    await screen.findByText("The AI has this conversation.");
    expect(getTriage(key)?.handBack).toBe(true);

    await fireEvent.press(screen.getByRole("button", { name: "Take over" }));
    expect(await screen.findByLabelText("Reply")).toBeTruthy();
    expect(getTriage(key)).toMatchObject({ handledBy: "team" });
    expect(getTriage(key)?.handBack).toBeUndefined();
  });

  it("moves a screen reader to the reply field when a fetch brings it before Take over's own answer, and only then", async () => {
    const focus = jest.spyOn(AccessibilityInfo, "sendAccessibilityEvent").mockImplementation(() => {}).mockClear();
    serve(withAi);
    await render(<ConversationRoute />);
    await screen.findByText("The AI has this conversation.");
    // The change is made on the server, its answer still on its way, when the stream's fetch answers.
    let answer!: (conversation: Conversation) => void;
    const taken: Conversation = { ...withAi, handledBy: "team" };
    mockApi.mockImplementation((path, init) => (init?.method === "PATCH" ? new Promise((resolve) => (answer = resolve as never)) : Promise.resolve(path === "/conversations/12" ? taken : {})));

    await fireEvent.press(screen.getByRole("button", { name: "Take over" }));
    await act(async () => mockFocus!());
    expect(await screen.findByLabelText("Reply")).toBeTruthy();
    expect(focus).toHaveBeenCalledTimes(1);
    await act(async () => answer(taken));

    // Later the AI gets it and a teammate elsewhere takes it over: focus stays where it is.
    serve(withAi);
    await act(async () => mockFocus!());
    await screen.findByText("The AI has this conversation.");
    serve(taken);
    await act(async () => mockFocus!());
    await screen.findByLabelText("Reply");
    expect(focus).toHaveBeenCalledTimes(1);
    focus.mockRestore();
  });

  it("puts the reply box back when a teammate elsewhere takes it over, and takes it away when the AI gets one", async () => {
    serve(withAi);
    await render(<ConversationRoute />);
    await screen.findByText("The AI has this conversation.");

    // Fetched again (the stream said it changed): the team's now.
    serve({ ...withAi, handledBy: "team" });
    await act(async () => mockFocus!());
    expect(await screen.findByLabelText("Reply")).toBeTruthy();
    serve(withAi);
    await act(async () => mockFocus!());
    expect(await screen.findByText("The AI has this conversation.")).toBeTruthy();
    expect(screen.queryByLabelText("Reply")).toBeNull();
  });

  it("says why Take over didn't happen, in the server's words, and offers it still", async () => {
    serve(withAi);
    await render(<ConversationRoute />);
    await screen.findByText("The AI has this conversation.");
    mockApi.mockImplementation((path, init) =>
      init?.method === "PATCH" ? Promise.reject(new ApiError(403, "forbidden", "You can't change this conversation.")) : Promise.resolve(path === "/conversations/12" ? withAi : {}),
    );

    await fireEvent.press(screen.getByRole("button", { name: "Take over" }));
    expect(await screen.findByText("You can't change this conversation.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
    expect(screen.queryByLabelText("Reply")).toBeNull();
  });

  it("puts no unsent reply back into a composer that isn't there: Edit says to take over first", async () => {
    updateDraft(key, (draft) => ({ ...draft, unsent: [edit] }));
    serve(withAi);
    await render(<ConversationRoute />);

    await fireEvent.press(await screen.findByRole("button", { name: "Edit" }));
    expect(await screen.findByText("Take over first, then Edit.")).toBeTruthy();
    expect(getDraft(key).unsent).toEqual([edit]);
    expect(getDraft(key).reply).toBe("");
  });

  it("puts no unsent reply back over what's being written: Edit says to send or clear it first", async () => {
    updateDraft(key, (draft) => ({ ...draft, reply: "Also: the export", unsent: [edit] }));
    serve({ ...withAi, handledBy: "team" });
    await render(<ConversationRoute />);

    await fireEvent.press(await screen.findByRole("button", { name: "Edit" }));
    expect(await screen.findByText("Send or clear what's being written first, then Edit.")).toBeTruthy();
    expect(getDraft(key).unsent).toEqual([edit]);
    expect(getDraft(key).reply).toBe("Also: the export");
  });

  it("says Priority on its page while it's marked, as the details sheet changes it", async () => {
    serve({ ...withAi, handledBy: "team", priority: true });
    await render(<ConversationRoute />);
    expect(await screen.findByText("Priority")).toBeTruthy();

    await act(async () => showTriage(key, { status: "open", assignee: null, spam: false, snoozedUntil: null, handledBy: "team", priority: false }));
    expect(screen.queryByText("Priority")).toBeNull();
  });

  describe("read offline", () => {
    const offline = () => mockApi.mockImplementation(() => Promise.reject(new ApiError(0, "unreachable", NETWORK)));

    it("is shown as it was kept, the AI's and priority, and Take over says why it can't", async () => {
      serve({ ...withAi, priority: true });
      const opened = await render(<ConversationRoute />);
      await screen.findByText("The AI has this conversation.");
      await opened.unmount();

      offline();
      await render(<ConversationRoute />);
      expect(await screen.findByText("The AI has this conversation.")).toBeTruthy();
      expect(screen.getByText(/^Offline · updated/)).toBeTruthy();
      expect(screen.getByText("Priority")).toBeTruthy();
      expect(screen.queryByLabelText("Reply")).toBeNull();

      await fireEvent.press(screen.getByRole("button", { name: "Take over" }));
      expect(await screen.findByText(NETWORK)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
    });

    it("never offers Hand back from a kept copy: whether it's offered is the server's to say now", async () => {
      // Kept as the server answered it, offered then.
      keep(conversationKey(mockSession, 12), { ...conversation([message({})]), handledBy: "team", handBack: true }, cacheGeneration(), mockSession.owner);
      offline();
      await render(<ConversationRoute />);
      expect(await screen.findByText(/^Offline · updated/)).toBeTruthy();
      expect(getTriage(key)).toMatchObject({ handledBy: "team" });
      expect(getTriage(key)?.handBack).toBeUndefined();
    });

    it("reads one kept before the app knew who has it as the team's, and not priority", async () => {
      // As a version of the app from before kept it (or a server from before answered): neither field.
      const { handledBy: _handledBy, priority: _priority, ...old } = conversation([message({})]);
      keep(conversationKey(mockSession, 12), old, cacheGeneration(), mockSession.owner);
      offline();
      await render(<ConversationRoute />);

      expect(await screen.findByText("Hi! The export stops at 500 rows.")).toBeTruthy();
      expect(screen.getByText(/^Offline · updated/)).toBeTruthy();
      expect(screen.getByLabelText("Reply")).toBeTruthy();
      expect(screen.queryByText("The AI has this conversation.")).toBeNull();
      expect(screen.queryByText("Priority")).toBeNull();
    });
  });
});

describe("a translated conversation", () => {
  it("shows a customer's message in the team's language, its original a tap away, and why one couldn't be translated", async () => {
    const translated = message({ id: "m1", body: "¿Puedo exportar más filas?", teamText: "Can I export more rows?", language: "es" });
    const failed = message({ id: "m2", body: "Hola", language: "es", translationError: "the provider timed out" });
    const unqueued = message({ id: "m3", body: "Gracias", translationError: "Couldn't queue its translation" });
    // An older server's answer, or a conversation kept on the phone from before: no teamText at all, shown as written.
    const { teamText: _, ...kept } = message({ id: "m4", body: "Hi from before" });
    mockApi.mockImplementation((path) => (path === "/conversations/12" ? Promise.resolve(conversation([translated, failed, unqueued, kept as Message])) : Promise.resolve({})));
    await render(<ConversationRoute />);

    expect((await screen.findByText("Can I export more rows?")).props.accessibilityLanguage).toBeUndefined();
    expect(screen.getByText("Translated from Español ·")).toBeTruthy();
    expect(screen.getByText("Couldn't translate it: the provider timed out")).toBeTruthy();
    expect(screen.getByText("Couldn't queue its translation")).toBeTruthy();
    expect(screen.getByText("Hi from before")).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Show original" }));

    // Read in the customer's language's voice (VoiceOver); the translation was in the phone's.
    expect(screen.getByText("¿Puedo exportar más filas?").props.accessibilityLanguage).toBe("es");
    expect(screen.queryByText("Can I export more rows?")).toBeNull();
    expect(screen.getByRole("button", { name: "Show translation" })).toBeTruthy();
  });

  it("shows a reply sent translated as the team wrote it, what the customer got a tap away; an unnamed language just says Translated", async () => {
    const reply = message({ id: "m1", author: "team", name: "Olive", body: "Sí, hasta 10.000 filas.", teamText: "Yes, up to 10,000 rows.", language: "es" });
    // Its language unnamed (a phone whose Intl can't name it says the same).
    const unnamed = message({ id: "m2", body: "Merci", teamText: "Thanks", language: null });
    mockApi.mockImplementation((path) => (path === "/conversations/12" ? Promise.resolve(conversation([reply, unnamed])) : Promise.resolve({})));
    await render(<ConversationRoute />);

    expect(await screen.findByText("Yes, up to 10,000 rows.")).toBeTruthy();
    expect(screen.getByText("Sent in Español ·")).toBeTruthy();
    expect(screen.getByText("Translated ·")).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Show translation" }));

    expect(screen.getByText("Sí, hasta 10.000 filas.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show yours" })).toBeTruthy();
  });

  it("shows the AI's reply in the team's language, what the customer got a tap away: nothing of the team's to call yours", async () => {
    const answer = message({ id: "m1", author: "ai", body: "Sí, hasta 10.000 filas.", teamText: "Yes, up to 10,000 rows.", language: "es" });
    mockApi.mockImplementation((path) => (path === "/conversations/12" ? Promise.resolve(conversation([answer])) : Promise.resolve({})));
    await render(<ConversationRoute />);

    expect(await screen.findByText("Yes, up to 10,000 rows.")).toBeTruthy();
    expect(screen.getByText("Sent in Español ·")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Show as sent" }));
    expect(screen.getByText("Sí, hasta 10.000 filas.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Show in your language" }));
    expect(screen.getByText("Yes, up to 10,000 rows.")).toBeTruthy();
  });
  it("names the language on a phone without Intl.DisplayNames (Hermes on Android)", async () => {
    // The phone's Intl lacks it.
    const displayNames = Object.getOwnPropertyDescriptor(Intl, "DisplayNames")!;
    Reflect.deleteProperty(Intl, "DisplayNames");
    try {
      const translated = message({ id: "m1", body: "¿Puedo exportar más filas?", teamText: "Can I export more rows?", language: "es" });
      const reply = message({ id: "m2", author: "team", name: "Olive", body: "Sí, hasta 10.000 filas.", teamText: "Yes, up to 10,000 rows.", language: "es" });
      // A regional variant by its base language's name.
      const regional = message({ id: "m3", body: "¿Y en PDF?", teamText: "And as a PDF?", language: "es-419" });
      mockApi.mockImplementation((path) => (path === "/conversations/12" ? Promise.resolve(conversation([translated, reply, regional])) : Promise.resolve({})));
      await render(<ConversationRoute />);

      expect(await screen.findByText("Sent in Español ·")).toBeTruthy();
      expect(screen.getAllByText("Translated from Español ·")).toHaveLength(2);
    } finally {
      Object.defineProperty(Intl, "DisplayNames", displayNames);
    }
  });

  describe("a message whose translation failed", () => {
    const failed = message({ id: "m1", body: "Hola", language: "es", translationError: "the provider timed out" });

    it("has Try again, which translates the conversation's failed messages again: Translating… till the result is in", async () => {
      const focus = jest.spyOn(AccessibilityInfo, "sendAccessibilityEvent").mockImplementation(() => {}).mockClear();
      let shown = conversation([failed]);
      shown.canRetryTranslation = true;
      mockApi.mockImplementation((path) => (path === "/conversations/12" ? Promise.resolve(shown) : Promise.resolve({ retried: 1 })));
      await render(<ConversationRoute />);
      expect(await screen.findByText("Couldn't translate it: the provider timed out ·")).toBeTruthy();

      // Queued again, the server cleared why it failed.
      shown = { ...shown, messages: [{ ...failed, translationError: null }] };
      await fireEvent.press(screen.getByRole("button", { name: "Try again" }));

      expect(mockApi).toHaveBeenCalledWith("/conversations/12/translation-retries", { method: "POST", body: {} });
      expect(await screen.findByText("Translating…")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      // VoiceOver hears it, and a screen reader's focus, on the button that's gone, is on the line.
      expect(announce).toHaveBeenCalledWith("Translating…");
      expect(focus).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({ children: "Translating…" }) }), "focus");

      // The live refresh brings the translation.
      shown = { ...shown, messages: [{ ...failed, translationError: null, teamText: "Hello" }] };
      await act(async () => mockFocus!());
      expect(await screen.findByText("Hello")).toBeTruthy();
      expect(screen.queryByText("Translating…")).toBeNull();
    });

    it("ends Translating… once the job settles the message's language without translating it, or after 45 minutes", async () => {
      const unknown = { ...failed, language: null };
      let shown = { ...conversation([unknown, { ...unknown, id: "m2" }]), canRetryTranslation: true };
      mockApi.mockImplementation((path) => (path === "/conversations/12" ? Promise.resolve(shown) : Promise.resolve({ retried: 2 })));
      await render(<ConversationRoute />);
      jest.useFakeTimers();
      try {
        shown = { ...shown, messages: shown.messages.map((one) => ({ ...one, translationError: null })) };
        await fireEvent.press((await screen.findAllByRole("button", { name: "Try again" }))[0]!);
        expect(await screen.findAllByText("Translating…")).toHaveLength(2);

        // m1: nothing to translate after all (in the team's language).
        shown = { ...shown, messages: [{ ...shown.messages[0]!, language: "en" }, shown.messages[1]!] };
        await act(async () => mockFocus!());
        expect(screen.getAllByText("Translating…")).toHaveLength(1);

        await act(async () => jest.advanceTimersByTime(45 * 60_000));
        expect(screen.queryByText("Translating…")).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    it("stays Translating… till the messages come back queued: no second Try again meanwhile", async () => {
      let answer: ((value: Conversation) => void) | null = null;
      mockApi.mockImplementation((path) =>
        path !== "/conversations/12"
          ? Promise.resolve({ retried: 1 })
          : answer === null
            ? Promise.resolve({ ...conversation([failed]), canRetryTranslation: true })
            : new Promise((resolve) => (answer = resolve as never)),
      );
      await render(<ConversationRoute />);
      const button = await screen.findByRole("button", { name: "Try again" });
      answer = () => {};
      await fireEvent.press(button);

      expect(screen.getByRole("button", { name: "Translating…" })).toBeTruthy();
      await act(async () => answer!({ ...conversation([{ ...failed, translationError: null }]), canRetryTranslation: true }));
      expect(screen.getByText("Translating…")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(mockApi.mock.calls.filter(([path]) => path === "/conversations/12/translation-retries")).toHaveLength(1);
    });

    it("moves a screen reader's focus once: not when a teammate's Try again brings Translating… back", async () => {
      const focus = jest.spyOn(AccessibilityInfo, "sendAccessibilityEvent").mockImplementation(() => {}).mockClear();
      const queued = { ...failed, translationError: null };
      let shown = { ...conversation([failed]), canRetryTranslation: true };
      mockApi.mockImplementation((path) => (path === "/conversations/12" ? Promise.resolve(shown) : Promise.resolve({ retried: 1 })));
      await render(<ConversationRoute />);
      shown = { ...shown, messages: [queued] };
      await fireEvent.press(await screen.findByRole("button", { name: "Try again" }));
      expect(await screen.findByText("Translating…")).toBeTruthy();

      // It failed again, then a teammate's Try again queued it again.
      shown = { ...shown, messages: [failed] };
      await act(async () => mockFocus!());
      shown = { ...shown, messages: [queued] };
      await act(async () => mockFocus!());

      expect(screen.getByText("Translating…")).toBeTruthy();
      expect(focus.mock.calls.filter(([, event]) => event === "focus")).toHaveLength(1);
    });

    it("doesn't move a screen reader later when Try again's own refresh didn't show it Translating…", async () => {
      const focus = jest.spyOn(AccessibilityInfo, "sendAccessibilityEvent").mockImplementation(() => {}).mockClear();
      let fetches = 0;
      mockApi.mockImplementation((path) => {
        if (path !== "/conversations/12") {
          return Promise.resolve({ retried: 1 });
        }
        fetches++;
        // The first load shows it failed; Try again's refresh fails (a network blip); a later one brings it queued.
        return fetches === 2
          ? Promise.reject(new ApiError(0, "network", "Couldn't reach tuti.example.com."))
          : Promise.resolve({ ...conversation([fetches === 1 ? failed : { ...failed, translationError: null }]), canRetryTranslation: true });
      });
      await render(<ConversationRoute />);
      await fireEvent.press(await screen.findByRole("button", { name: "Try again" }));
      await act(async () => mockFocus!());

      expect(await screen.findByText("Translating…")).toBeTruthy();
      expect(focus.mock.calls.filter(([, event]) => event === "focus")).toHaveLength(0);
    });

    it("doesn't move a screen reader later when a newer refresh was shown instead of Try again's own", async () => {
      const focus = jest.spyOn(AccessibilityInfo, "sendAccessibilityEvent").mockImplementation(() => {}).mockClear();
      const queued = { ...conversation([{ ...failed, translationError: null }]), canRetryTranslation: true };
      const stillFailed = { ...conversation([failed]), canRetryTranslation: true };
      let fetches = 0;
      let answerRetry: ((value: Conversation) => void) | null = null;
      mockApi.mockImplementation((path) => {
        if (path !== "/conversations/12") {
          return Promise.resolve({ retried: 1 });
        }
        fetches++;
        // 1: the first load; 2: Try again's own, answering last; 3: a live refresh meanwhile, shown; 4: later, queued.
        return fetches === 2 ? new Promise((resolve) => (answerRetry = resolve as never)) : Promise.resolve(fetches === 3 ? stillFailed : fetches === 1 ? stillFailed : queued);
      });
      await render(<ConversationRoute />);
      await fireEvent.press(await screen.findByRole("button", { name: "Try again" }));
      await act(async () => mockFocus!());
      await act(async () => answerRetry!(queued));
      await act(async () => mockFocus!());

      expect(await screen.findByText("Translating…")).toBeTruthy();
      expect(focus.mock.calls.filter(([, event]) => event === "focus")).toHaveLength(0);
    });

    it("moves a screen reader to Translating… when a live refresh started meanwhile is the one shown", async () => {
      const focus = jest.spyOn(AccessibilityInfo, "sendAccessibilityEvent").mockImplementation(() => {}).mockClear();
      const queued = { ...conversation([{ ...failed, translationError: null }]), canRetryTranslation: true };
      let fetches = 0;
      const answers: ((value: Conversation) => void)[] = [];
      mockApi.mockImplementation((path) => {
        if (path !== "/conversations/12") {
          return Promise.resolve({ retried: 1 });
        }
        fetches++;
        // 1: the first load; then Try again's own and the stream's refresh for the same change, both on their way.
        return fetches === 1 ? Promise.resolve({ ...conversation([failed]), canRetryTranslation: true }) : new Promise((resolve) => answers.push(resolve as never));
      });
      await render(<ConversationRoute />);
      await fireEvent.press(await screen.findByRole("button", { name: "Try again" }));
      await act(async () => mockFocus!());
      // Try again's answers first (it started first), then the stream's, the one shown.
      await act(async () => answers[0]!(queued));
      // Not shown yet: no second Try again meanwhile.
      expect(screen.getByRole("button", { name: "Translating…" })).toBeTruthy();
      await act(async () => answers[1]!(queued));

      expect(await screen.findByText("Translating…")).toBeTruthy();
      expect(focus.mock.calls.filter(([, event]) => event === "focus")).toHaveLength(1);
    });

    it("says why when Try again can't run", async () => {
      mockApi.mockImplementation((path) =>
        path === "/conversations/12"
          ? Promise.resolve({ ...conversation([failed]), canRetryTranslation: true })
          : Promise.reject(new ApiError(409, "translation_off", "This project doesn't translate conversations")),
      );
      await render(<ConversationRoute />);
      await fireEvent.press(await screen.findByRole("button", { name: "Try again" }));

      expect(await screen.findByText("This project doesn't translate conversations")).toBeTruthy();
      expect(screen.getByText("Couldn't translate it: the provider timed out ·")).toBeTruthy();
      expect(announce).not.toHaveBeenCalledWith("Translating…");
    });

    it("has no Try again where it can't run, or from a server that doesn't say", async () => {
      const { canRetryTranslation: _, ...older } = conversation([failed]);
      for (const shown of [conversation([failed]), older]) {
        mockApi.mockImplementation((path) => (path === "/conversations/12" ? Promise.resolve(shown) : Promise.resolve({})));
        const { unmount } = await render(<ConversationRoute />);
        expect(await screen.findByText("Couldn't translate it: the provider timed out")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
        await unmount();
      }
    });
  });
});

describe("Draft with AI from what's written in the reply", () => {
  const open = conversation([message({})]);
  function serve(draft: () => Promise<unknown>) {
    mockApi.mockImplementation(async (path) => (path === "/conversations/12/suggested-reply" ? draft() : path === "/conversations/12" ? open : {}));
  }
  const drafted = () => mockApi.mock.calls.filter(([path]) => path === "/conversations/12/suggested-reply").map(([, init]) => init!.body);
  beforeEach(() => updateDraft(key, (draft) => ({ ...draft, unsent: [] })));

  it("drafts from the notes, takes their place, and Undo brings them back while the reply is still the draft", async () => {
    updateDraft(key, (draft) => ({ ...draft, reply: "say sorry, fix by friday" }));
    serve(async () => ({ status: "suggested", draft: "Sorry! A fix is due Friday." }));
    await render(<ConversationRoute />);

    const draft = await screen.findByRole("button", { name: "Draft with AI" });
    expect(draft.props.accessibilityHint).toBe("From what you wrote, which it replaces");
    await fireEvent.press(draft);
    expect(await screen.findByText("Drafted from what you wrote")).toBeTruthy();
    expect(announce).toHaveBeenCalledWith("Drafted from what you wrote");
    expect(drafted()).toEqual([{ instructions: "say sorry, fix by friday" }]);
    // Not offered under the Note tab, where the reply it would change isn't shown.
    await fireEvent.press(screen.getByRole("tab", { name: "Note" }));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await fireEvent.press(screen.getByRole("tab", { name: "Reply" }));
    expect(getDraft(key).reply).toBe("Sorry! A fix is due Friday.");

    const focus = jest.spyOn(AccessibilityInfo, "sendAccessibilityEvent").mockImplementation(() => {}).mockClear();
    await fireEvent.press(screen.getByRole("button", { name: "Undo" }));
    expect(getDraft(key).reply).toBe("say sorry, fix by friday");
    // A screen reader's focus, on the Undo that's gone, is on the reply with the notes back.
    expect(focus).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({ accessibilityLabel: "Reply" }) }), "focus");
    focus.mockRestore();
    expect(screen.queryByText("Drafted from what you wrote")).toBeNull();
  });

  it("offers no Undo, nor says it replaced the notes, when they typed while it drafted: the draft goes below", async () => {
    updateDraft(key, (draft) => ({ ...draft, reply: "say sorry" }));
    let answer!: (value: unknown) => void;
    serve(() => new Promise((resolve) => (answer = resolve)));
    await render(<ConversationRoute />);
    await fireEvent.press(await screen.findByRole("button", { name: "Draft with AI" }));
    await fireEvent.changeText(screen.getByLabelText("Reply"), "say sorry, and refund");
    await act(async () => answer({ status: "suggested", draft: "Sorry!" }));

    expect(getDraft(key).reply).toBe("say sorry, and refund\n\nSorry!");
    expect(screen.queryByText("Drafted from what you wrote")).toBeNull();
    expect(announce).not.toHaveBeenCalledWith("Drafted from what you wrote");
  });

  it("offers no Undo when the box was cleared while it drafted: the notes are gone already", async () => {
    updateDraft(key, (draft) => ({ ...draft, reply: "say sorry" }));
    let answer!: (value: unknown) => void;
    serve(() => new Promise((resolve) => (answer = resolve)));
    await render(<ConversationRoute />);
    await fireEvent.press(await screen.findByRole("button", { name: "Draft with AI" }));
    await fireEvent.changeText(screen.getByLabelText("Reply"), "");
    await act(async () => answer({ status: "suggested", draft: "Sorry!" }));

    expect(getDraft(key).reply).toBe("Sorry!");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(announce).not.toHaveBeenCalledWith("Drafted from what you wrote");
  });

  it("offers no Undo once the draft is sent, though a failed send's Edit brings the same text back", async () => {
    updateDraft(key, (draft) => ({ ...draft, reply: "say sorry" }));
    mockApi.mockImplementation(async (path, init) => {
      if (path === "/conversations/12/suggested-reply") return { status: "suggested", draft: "Sorry!" };
      if (path === "/conversations/12/messages" && init?.method === "POST") throw new ApiError(0, "unreachable", NETWORK);
      return path === "/conversations/12" ? open : {};
    });
    await render(<ConversationRoute />);
    await fireEvent.press(await screen.findByRole("button", { name: "Draft with AI" }));
    await screen.findByRole("button", { name: "Undo" });

    await fireEvent.press(screen.getByRole("button", { name: "Send" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Edit" }));
    expect(getDraft(key).reply).toBe("Sorry!");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("offers no Undo once the draft is edited, and drafts from the docs alone with the box empty", async () => {
    updateDraft(key, (draft) => ({ ...draft, reply: "say sorry" }));
    serve(async () => ({ status: "suggested", draft: "Sorry!" }));
    await render(<ConversationRoute />);
    await fireEvent.press(await screen.findByRole("button", { name: "Draft with AI" }));
    await screen.findByText("Drafted from what you wrote");
    await fireEvent.changeText(screen.getByLabelText("Reply"), "Sorry! More soon.");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();

    await fireEvent.changeText(screen.getByLabelText("Reply"), "");
    expect(screen.getByRole("button", { name: "Draft with AI" }).props.accessibilityHint).toBeUndefined();
    await fireEvent.press(screen.getByRole("button", { name: "Draft with AI" }));
    await screen.findByDisplayValue("Sorry!");
    expect(drafted()).toEqual([{ instructions: "say sorry" }, {}]);
    expect(screen.queryByText("Drafted from what you wrote")).toBeNull();
  });
});
