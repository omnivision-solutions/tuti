// @vitest-environment happy-dom
import { MESSAGES } from "@tuti/shared/messages";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// conversations.reply, each call held till the test answers it: which one goes when, and what's typed as it fails, are races in the browser.
const calls = vi.hoisted(() => [] as { body: string; note: boolean; requestId: string; answer: () => void; fail: () => void }[]);
vi.mock("@/components/trpc", () => ({
  useTRPCClient: () => ({
    conversations: {
      // A preview that never answers.
      translateReply: { mutate: () => new Promise(() => {}) },
      reply: { mutate: ({ body, note, requestId }: { body: string; note: boolean; requestId: string }) => new Promise((resolve, reject) => calls.push({ body, note, requestId, answer: () => resolve({}), fail: () => reject(new Error("offline")) })) },
    },
  }),
  errorMessage: (_: unknown, otherwise: string) => otherwise,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

let { ReplyForm } = await import("./reply-form");
let { SendingMessages, SendingReplies } = await import("./sending-messages");
/** The page's memory gone, its storage kept. */
const reload = async () => {
  await act(async () => root.unmount());
  vi.resetModules();
  ({ ReplyForm } = await import("./reply-form"));
  ({ SendingMessages, SendingReplies } = await import("./sending-messages"));
};

let number = 0;
let root: Root;
beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  toast.error.mockClear();
  // Drafts are kept by conversation.
  number++;
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

/** A conversation with none of theirs in it yet (`page`: with these, by their ids), and its reply box. */
async function conversation(translated?: { language: string; teamLanguage: string }) {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const page = (saved: string[]) => act(async () =>
    root.render(
      h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, timeZone: "UTC" } as never, h(SendingReplies, {
        saved,
        children: [
          h("ol", { key: "messages" }, h(SendingMessages, { me: { id: "u1", name: "Olive" }, wait: null, projectSlug: "acme", number })),
          h(ReplyForm, { key: "form", projectSlug: "acme", number, userId: "u1", filesLastFor: 60_000, translated }),
        ],
      })),
    ),
  );
  await page([]);
  const field = () => box.querySelector("textarea")!;
  const button = (name: string) => [...box.querySelectorAll<HTMLElement>("button, [role=tab]")].find((button) => button.textContent.trim() === name)!;
  /** What a key does: the browser's text in the box, with it, is what React is told. */
  const type = (text: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), field().value + text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  };
  return {
    page,
    field,
    type,
    send: async (text: string, name = "Send") => {
      await act(async () => type(text));
      await act(async () => button(name).click());
    },
    tab: (name: string) => act(async () => button(name).click()),
    shown: () => [...box.querySelectorAll("ol .inbox-bubble")].map((bubble) => bubble.textContent),
    alerts: () => [...box.querySelectorAll("[role=alert]")].map((alert) => alert.textContent),
  };
}

test("replies sent one after another go one at a time, in the order written", async () => {
  const { send, shown } = await conversation();
  await send("Reports, then Export.");
  await send("Then pick PDF.");
  expect(shown()).toEqual(["Reports, then Export.", "Then pick PDF."]);
  expect(calls.map((call) => call.body)).toEqual(["Reports, then Export."]);
  await act(async () => calls[0]!.answer());
  expect(calls.map((call) => call.body)).toEqual(["Reports, then Export.", "Then pick PDF."]);
});

test("one that can't be sent is back in the box with those waiting behind it, none of them sent, before what's written since", async () => {
  const { field, type, send, shown, alerts } = await conversation();
  await send("Reports, then Export.");
  await send("Then pick PDF.");
  await act(async () => type("Thanks for"));
  await act(async () => calls[0]!.fail());
  expect(shown()).toEqual([]);
  expect(field().value).toBe("Reports, then Export.\n\nThen pick PDF.\n\nThanks for");
  expect(alerts()).toEqual(["Couldn't reach Tuti. Try again."]);
  expect(calls).toHaveLength(1);
  // Sent again: each as it was first sent, by its id, so one saved after all (only its answer lost) isn't sent twice.
  await send(" waiting.");
  expect(shown()).toEqual(["Reports, then Export.", "Then pick PDF.", "Thanks for waiting."]);
  expect(calls[1]).toMatchObject({ body: "Reports, then Export.", requestId: calls[0]!.requestId });
  await act(async () => calls[1]!.answer());
  await act(async () => calls[2]!.answer());
  expect(calls.slice(2).map((call) => call.body)).toEqual(["Then pick PDF.", "Thanks for waiting."]);
  expect(new Set(calls.map((call) => call.requestId)).size).toBe(3);
});

test("a key pressed the moment a reply comes back loses none of it", async () => {
  const { field, type, send } = await conversation();
  await send("Reports, then Export.");
  await act(async () => type("Thank"));
  // Not in act, which would render at once: the failure is handled, React's next render still to come, as the key comes.
  calls[0]!.fail();
  for (let i = 0; i < 20; i++) await null;
  type("s");
  await act(async () => {});
  expect(field().value).toBe("Reports, then Export.\n\nThanks");
});

test("a reply that couldn't be sent, once they're writing a note: said there, and back in its own tab", async () => {
  const { field, type, send, tab, alerts } = await conversation();
  await send("On its way.");
  await tab("Internal note");
  await act(async () => type("Ask billing."));
  await act(async () => calls[0]!.fail());
  expect(alerts()).toEqual(["Not sent: it's back in the Reply tab"]);
  expect(field().value).toBe("Ask billing.");
  await tab("Reply");
  expect(alerts()).toEqual([]);
  expect(field().value).toBe("On its way.");
});

test("a note sent behind a reply that fails is back in its tab too: each tab's is said", async () => {
  const { field, send, tab, alerts } = await conversation();
  await send("On its way.");
  await tab("Internal note");
  await send("Ask billing.", "Add note");
  await act(async () => calls[0]!.fail());
  expect(field().value).toBe("Ask billing.");
  expect(alerts()).toEqual(["Couldn't reach Tuti. Try again.", "Not sent: it's back in the Reply tab"]);
});

test("closing the tab on a reply not saved yet, the browser asks first; saved, it doesn't", async () => {
  const { send } = await conversation();
  const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  await send("On its way.");
  expect(asks()).toBe(true);
  await act(async () => calls[0]!.answer());
  expect(asks()).toBe(false);
});

test.each([
  ["the same conversation, with earlier messages", () => `/app/acme/inbox/${number}?messages=2`, false],
  ["another project's conversation of the same number", () => `/app/globex/inbox/${number}`, true],
])("a reply that couldn't be sent is said to be back in its box only once they've left it: on %s", async (_, address, said) => {
  const { send } = await conversation();
  await send("On its way.");
  window.history.replaceState(null, "", address());
  await act(async () => calls[0]!.fail());
  expect(toast.error.mock.calls).toEqual(said ? [[`Not sent: it's back in #${number}'s Reply tab`]] : []);
});

test("one back in the box, changed there, is a new message", async () => {
  const { field, type, send } = await conversation();
  await send("Reports");
  await act(async () => calls[0]!.fail());
  await act(async () => type(", then Export."));
  await send("");
  expect(calls[1]!.body).toBe("Reports, then Export.");
  expect(calls[1]!.requestId).not.toBe(calls[0]!.requestId);
  expect(field().value).toBe("");
});

test("one whose answer was lost, once the page has it, isn't left in the box: what's written since is", async () => {
  const { page, field, type, send, alerts } = await conversation();
  await send("On its way.");
  await act(async () => type("As a PDF too."));
  await act(async () => calls[0]!.fail());
  expect(field().value).toBe("On its way.\n\nAs a PDF too.");
  await page([calls[0]!.requestId]);
  expect(field().value).toBe("As a PDF too.");
  expect(alerts()).toEqual([]);
});

test("Back pressed while one's sending, which then fails: it's in the box when they return", async () => {
  const { send } = await conversation();
  await send("On its way.");
  await act(async () => root.unmount());
  await act(async () => calls[0]!.fail());
  const { field } = await conversation();
  expect(field().value).toBe("On its way.");
});

test("the page reloaded while two are sending: both back in the box, and sent again under their ids; saved, they're not found again", async () => {
  const { send } = await conversation();
  await send("Reports, then Export.");
  await send("Then pick PDF.");
  await reload();
  const { field, send: again } = await conversation();
  expect(field().value).toBe("Reports, then Export.\n\nThen pick PDF.");
  await again("");
  expect(calls[1]).toMatchObject({ body: "Reports, then Export.", requestId: calls[0]!.requestId });
  await act(async () => calls[1]!.answer());
  await act(async () => calls[2]!.answer());
  await reload();
  expect((await conversation()).field().value).toBe("");
});

test("what's kept in the browser of one sent and never answered goes after a week, whichever conversation they open", async () => {
  const kept = () => Object.keys(localStorage).filter((name) => name.startsWith("tuti-unsaved:"));
  const { send } = await conversation();
  await send("On its way.");
  expect(kept()).toHaveLength(1);
  vi.useFakeTimers({ now: Date.now() + 8 * 24 * 60 * 60_000, toFake: ["Date"] });
  number++;
  await reload();
  await conversation();
  expect(kept()).toEqual([]);
  vi.useRealTimers();
});

test("a translated reply sent before its preview is back waits for it, but not past 20 seconds from when it was asked for", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { type, send } = await conversation({ language: "de", teamLanguage: "en" });
  await act(async () => type("On its way."));
  await act(async () => vi.advanceTimersByTime(1_000));
  await send("");
  await act(async () => vi.advanceTimersByTime(19_000));
  expect(calls).toEqual([]);
  await act(async () => vi.advanceTimersByTime(2_000));
  expect(calls.map((call) => call.body)).toEqual(["On its way."]);
  vi.useRealTimers();
});
