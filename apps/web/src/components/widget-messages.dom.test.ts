// @vitest-environment happy-dom
import { MESSAGES } from "@tuti/shared/messages";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";

/**
 * An open conversation in the widget's Messages while a message is on its way: the reads and the live stream's changes that
 * a journey can't put in a chosen order. (Shown at once, and back in the box if it can't go: e2e/widget.spec.ts.)
 */

/** Calls the test answers itself, in the order they came. */
const held = () => {
  const answers: ((value: unknown) => void)[] = [];
  return { answers, call: vi.fn(() => new Promise((resolve) => void answers.push(resolve))) };
};
const get = held();
const send = held();
const client = {
  widgetMessages: {
    get: { query: get.call },
    send: { mutate: send.call },
    upload: { mutate: async () => ({ id: "file-1", contentType: "text/plain", uploadUrl: "https://storage.example/file-1" }) },
    seen: { mutate: async () => ({}) },
    here: { mutate: async () => ({}) },
    list: {
      query: async () => ({
        conversations: [{ number: 1, subject: "Exports", yours: true, replied: false, closed: false, lastMessageAt: new Date().toISOString(), unseen: 0, by: null }],
        unseen: 0,
      }),
    },
  },
};
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/widget",
}));
vi.mock("@/components/trpc", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/components/trpc")>()), useTRPCClient: () => client }));
// Its imports reach the server's settings.
vi.stubEnv("APP_URL", "https://tuti.example");
vi.stubEnv("PORTAL_URL_TEMPLATE", "https://{project}.tuti.example");

let { WidgetMessages } = await import("./widget-messages");

const message = (id: string, body: string, fromTeam = false) => ({
  id, body, fromTeam, name: null, original: null, language: null, ai: false, answer: null, card: null, attachments: [], dropped: 0, createdAt: new Date().toISOString(),
});
const opened = (...messages: ReturnType<typeof message>[]) => ({
  subject: "Exports", awaitingReply: true, emailedTo: null, replyMs: null, backAt: null, withAi: false, answering: false, askPerson: false, teamLanguage: "en", messages,
});

let readers = 0;

/** Conversation 1 open, its first read answered with `messages`, for someone signed in on the portal (another in each test). */
async function open(...messages: ReturnType<typeof message>[]) {
  let reader: string | null = `reader-${++readers}`;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream<Uint8Array>({ start: (controller) => void (stream = controller) })));
  get.answers.length = send.answers.length = 0;
  vi.clearAllMocks();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const change = () => act(async () => stream.enqueue(new TextEncoder().encode("event: change\ndata: {}\n\n")));
  const read = (index: number, ...messages: ReturnType<typeof message>[]) => act(async () => get.answers[index]!(opened(...messages)));
  const shown = () => [...host.querySelectorAll("ol[aria-live] > li")];
  const texts = () => shown().map((li) => li.querySelector("[class*=whitespace-pre-wrap]")!.textContent);
  const type = (text: string) =>
    act(async () => {
      const box = host.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  /** Types `text` and presses Send, which does nothing while it's off (the message before it still on its way). */
  const press = async (text?: string) => {
    if (text !== undefined) {
      await type(text);
    }
    await act(async () => host.querySelector<HTMLButtonElement>("form button[type=submit]")!.click());
  };
  const click = (name: string) =>
    act(async () => [...host.querySelectorAll<HTMLElement>("a, button")].find((element) => (element.getAttribute("aria-label") ?? element.textContent!).includes(name))!.click());

  const show = (here: boolean, as: string | null = reader) => act(async () =>
    root.render(
      ((reader = as), here) && h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, timeZone: "UTC" } as never, h(WidgetMessages, { projectSlug: "acme", projectName: "Acme", portalSignedIn: true, portalReader: as, conversation: 1 })),
    ),
  );
  await show(true);
  await read(0, ...messages);
  return { host, show, change, read, shown, texts, type, press, click };
}

const hi = message("m1", "Hi! How can we help?", true);

test("a message on its way is there once whichever read brings the server's copy, the same element; the same words again are another message, and an older read never takes one away", async () => {
  const { host, change, read, shown, texts, press } = await open(hi);
  const replyWhere = () => host.querySelector("[data-widget-conversation] > [role=status]")!.textContent;
  expect(replyWhere()).toBe("");
  // The panel, which scrolls: it follows to the message before anything answers.
  host.dataset.widgetScroll = "";
  const scrolled = vi.spyOn(host, "scrollTo");
  await press("ok\n");
  expect(scrolled).toHaveBeenCalled();
  const [, first] = shown();
  // Where the reply comes, with it.
  expect(replyWhere()).toMatch(/^We'll reply here/);
  expect(texts()).toEqual([hi.body, "ok"]);

  // The live stream tells of it before the send has answered: that read has the server's copy.
  await change();
  const ok = message("m2", "ok");
  await read(1, hi, ok);
  expect(texts()).toEqual([hi.body, "ok"]);
  expect(shown()[1]).toBe(first);
  // Answered, it's read once more (2), and Send is ready without waiting for that. Pressed again on the box it left empty sends nothing.
  await act(async () => send.answers[0]!({}));
  await press();
  expect(send.call).toHaveBeenCalledTimes(1);

  // The same words again: another message. Then a change (read 3), the team's reply with it, answered before read 2 is.
  await press("ok");
  expect(texts()).toEqual([hi.body, "ok", "ok"]);
  await change();
  const again = message("m3", "ok");
  const reply = message("m4", "Great!", true);
  await read(3, hi, ok, again, reply);
  await read(2, hi, ok);
  expect(texts()).toEqual([hi.body, "ok", "ok", "Great!"]);
});

test("the same words as before, or twice before a read has the first, are messages of their own at once", async () => {
  const before = message("m0", "ok");
  const { read, texts, press } = await open(hi, before);
  await press("ok");
  expect(texts()).toEqual([hi.body, "ok", "ok"]);
  await act(async () => send.answers[0]!({}));
  await press("ok");
  // The server's copy of the first alone.
  await read(1, hi, before, message("m2", "ok"));
  expect(texts()).toEqual([hi.body, "ok", "ok", "ok"]);
});

test("an answer shows though a newer read is still on its way", async () => {
  const { change, read, texts } = await open(hi);
  await change();
  await change();
  await read(1, hi, message("m2", "Still there?", true));
  expect(get.call).toHaveBeenCalledTimes(3);
  expect(texts()).toEqual([hi.body, "Still there?"]);
});

test.each(["gone Back, the conversation open again before it fails", "gone Back", "gone from Messages"])("a message that can't be sent is back in the box, with why: %s", async (left) => {
  const { host, show, read, texts, press, click } = await open(hi);
  const fail = () => act(async () => send.answers[0]!(Promise.reject(new Error("Offline"))));
  await press("Thanks!");
  if (left === "gone from Messages") {
    await show(false);
    await fail();
    await show(true);
  } else {
    await click("Messages");
    if (left === "gone Back") {
      await fail();
    }
    await click("Exports");
  }
  await read(1, hi);
  if (left.endsWith("before it fails")) {
    await fail();
  }
  expect(texts()).toEqual([hi.body]);
  expect(host.querySelector("textarea")!.value).toBe("Thanks!");
  expect(host.querySelector("[role=alert]")!.textContent).toBe("Couldn't send it. Check your connection and try again.");
});

test("one the server has after all, its answer lost, goes from the box as it's read, with the error; what was typed since stays", async () => {
  const { host, change, read, texts, press, type } = await open(hi);
  await press("Thanks!");
  await act(async () => send.answers[0]!(Promise.reject(new Error("Offline"))));
  expect(host.querySelector("textarea")!.value).toBe("Thanks!");
  await change();
  await read(1, hi, message("m2", "Thanks!"));
  expect(texts()).toEqual([hi.body, "Thanks!"]);
  expect(host.querySelector("textarea")!.value).toBe("");
  expect(host.querySelector("[role=alert]")).toBeNull();
  // Read back before its answer is lost: it never comes back at all.
  await press("Bye");
  await type("One more");
  await change();
  await read(2, hi, message("m2", "Thanks!"), message("m3", "Bye"));
  await act(async () => send.answers[1]!(Promise.reject(new Error("Offline"))));
  expect(texts()).toEqual([hi.body, "Thanks!", "Bye"]);
  expect(host.querySelector("textarea")!.value).toBe("One more");
  expect(host.querySelector("[role=alert]")).toBeNull();
});

test("one that came back, sent again with a file: why that failed is said, not why it came back", async () => {
  const { host, press } = await open(hi);
  const alert = () => host.querySelector("[role=alert]");
  await press("Thanks!");
  await act(async () => send.answers[0]!(Promise.reject(new Error("Offline"))));
  const first = alert();
  const files = host.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(files, "files", { value: [new File(["notes"], "notes.txt", { type: "text/plain" })] });
  await act(async () => files.dispatchEvent(new Event("change", { bubbles: true })));
  await press();
  // Gone as it's sent, so the same words again are a new alert.
  expect(alert()).toBeNull();
  await act(async () => send.answers[1]!(Promise.reject(new Error("Offline"))));
  expect(alert()!.textContent).toBe("Couldn't send it. Check your connection and try again.");
  expect(alert()).not.toBe(first);
  expect(host.querySelector("textarea")!.value).toBe("Thanks!");
});

test("where it isn't known whose they are, a message stays in its box till it's shown, once it's saved", async () => {
  const { host, show, read, texts, press } = await open(hi);
  await show(false);
  await show(true, null);
  await read(1, hi);
  await press("Thanks!");
  await act(async () => send.answers[0]!({}));
  expect(texts()).toEqual([hi.body]);
  expect(host.querySelector("textarea")!.value).toBe("Thanks!");
  await read(2, hi, message("m2", "Thanks!"));
  expect(texts()).toEqual([hi.body, "Thanks!"]);
  expect(host.querySelector("textarea")!.value).toBe("");
});

test("one another page was sending (it's gone, or it's another panel in the tab) may still be on its way: shown as sent, then back in the box if it hasn't come", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  onTestFinished(() => void vi.useRealTimers());
  const { host, show, change, read, texts, press } = await open(hi);
  await press("Thanks!");
  await act(async () => send.answers[0]!({}));
  await press("Bye");
  // The page again, with only what the tab keeps.
  await show(false);
  vi.resetModules();
  ({ WidgetMessages } = await import("./widget-messages"));
  await show(true);
  await read(2, hi, message("m2", "Thanks!"));
  expect(texts()).toEqual([hi.body, "Thanks!", "Bye"]);
  expect(host.querySelector("textarea")!.value).toBe("");
  await act(async () => vi.advanceTimersByTime(10_000));
  expect(texts()).toEqual([hi.body, "Thanks!"]);
  expect(host.querySelector("textarea")!.value).toBe("Bye");
  expect(host.querySelector("[role=alert]")!.textContent).toBe("Couldn't send it. Check your connection and try again.");
  // It had got there after all.
  await change();
  await read(3, hi, message("m2", "Thanks!"), message("m3", "Bye"));
  expect(texts()).toEqual([hi.body, "Thanks!", "Bye"]);
  expect(host.querySelector("textarea")!.value).toBe("");
});

test("what couldn't be sent comes back to whoever wrote it, not to another account signed in in the same tab", async () => {
  const { host, show, read, press } = await open(hi);
  await press("Thanks!");
  await show(false);
  await act(async () => send.answers[0]!(Promise.reject(new Error("Offline"))));
  await show(true, "someone-else");
  await read(1, hi);
  expect(host.querySelector("textarea")!.value).toBe("");
  await show(false);
  await show(true, `reader-${readers}`);
  await read(2, hi);
  expect(host.querySelector("textarea")!.value).toBe("Thanks!");
});

test("two that can't be sent, both after they've left, are both back in the box", async () => {
  const { host, read, press, click } = await open(hi);
  await press("First");
  await click("Messages");
  await click("Exports");
  await read(1, hi);
  await press("Second");
  await click("Messages");
  for (const answer of send.answers) {
    await act(async () => answer(Promise.reject(new Error("Offline"))));
  }
  await click("Exports");
  await read(2, hi);
  expect(host.querySelector("textarea")!.value).toBe("First\n\nSecond");
});
