// @vitest-environment happy-dom
import { MESSAGES } from "@tuti/shared/messages";
import { NextIntlClientProvider } from "next-intl";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

// conversations.reply, each call held till the test answers it: which one goes when, and what's typed as it fails, are races in the browser.
const calls = vi.hoisted(() => [] as { body: string; note: boolean; answer: () => void; fail: () => void }[]);
vi.mock("@/components/trpc", () => ({
  useTRPCClient: () => ({
    conversations: {
      reply: { mutate: ({ body, note }: { body: string; note: boolean }) => new Promise((resolve, reject) => calls.push({ body, note, answer: () => resolve({}), fail: () => reject(new Error("offline")) })) },
    },
  }),
  errorMessage: (_: unknown, otherwise: string) => otherwise,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const { ReplyForm } = await import("./reply-form");
const { SendingMessages, SendingReplies } = await import("./sending-messages");

let number = 0;
let root: Root;
beforeEach(() => {
  calls.length = 0;
  toast.error.mockClear();
  // Drafts are kept by conversation.
  number++;
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

/** A conversation with nothing of theirs in it yet, and its reply box. */
async function conversation() {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () =>
    root.render(
      h(NextIntlClientProvider, { locale: "en", messages: MESSAGES.en, timeZone: "UTC" } as never, h(SendingReplies, {
        mine: [],
        children: [
          h("ol", { key: "messages" }, h(SendingMessages, { me: { id: "u1", name: "Olive" }, wait: null, projectSlug: "acme", number })),
          h(ReplyForm, { key: "form", projectSlug: "acme", number, userId: "u1", filesLastFor: 60_000 }),
        ],
      })),
    ),
  );
  const field = () => box.querySelector("textarea")!;
  const button = (name: string) => [...box.querySelectorAll<HTMLElement>("button, [role=tab]")].find((button) => button.textContent.trim() === name)!;
  /** What a key does: the browser's text in the box, with it, is what React is told. */
  const type = (text: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), field().value + text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  };
  return {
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
  // Sent again: as one, and the ones after it go as before.
  await send(" waiting.");
  expect(calls[1]!.body).toBe("Reports, then Export.\n\nThen pick PDF.\n\nThanks for waiting.");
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
