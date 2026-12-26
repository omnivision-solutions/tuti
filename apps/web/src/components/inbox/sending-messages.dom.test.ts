// @vitest-environment happy-dom
import { act, createElement as h, useTransition } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/trpc", () => ({ useTRPCClient: () => ({}), errorMessage: String }));

const { SendingMessages, SendingReplies, useShowSending } = await import("./sending-messages");

afterEach(() => document.body.replaceChildren());

// Which refresh lands first is a race in the browser: here the page is given its messages while the save is held.
function conversation() {
  const saving = Promise.withResolvers<void>();
  function Send({ text }: { text: string }) {
    const show = useShowSending();
    const [, startTransition] = useTransition();
    return h("button", {
      onClick: () =>
        startTransition(async () => {
          show({ text, note: false });
          await saving.promise;
        }),
    });
  }
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  // The conversation as a refresh brings it, with these of their messages (their text, and which of it, as their id).
  const id = (saved: string[], i: number) => `${saved[i]} ${saved.slice(0, i).filter((text) => text === saved[i]).length}`;
  const page = (saved: string[]) =>
    act(async () =>
      root.render(
        h(SendingReplies, {
          mine: saved.map((body, i) => ({ id: id(saved, i), body })),
          children: h(
            "div",
            null,
            h("ol", null, ...saved.map((text, i) => h("li", { key: id(saved, i) }, text)), h(SendingMessages, { me: { id: "u1", name: "Olive" }, wait: null, projectSlug: "acme", number: 1 })),
            h(Send, { text: "Reports, then Export." }),
            h(Send, { text: "Then pick PDF." }),
          ),
        }),
      ),
    );
  const times = (text: string) => [...box.querySelectorAll("ol > li")].filter((li) => li.textContent.includes(text)).length;
  const [first, second] = [0, 1].map((i) => () => act(async () => box.querySelectorAll("button")[i]!.click()));
  return { saving, page, times, first: first!, second: second! };
}

test("a refresh asked for before a reply was sent, and answered with it, doesn't show it twice; the next one sent still shows", async () => {
  const { saving, page, times, first, second } = conversation();
  await page(["Hello"]);
  await first();
  expect(times("Reports, then Export.")).toBe(1);
  // Another of theirs, from their phone: this one's still on its way.
  await page(["Hello", "From my phone"]);
  expect(times("Reports, then Export.")).toBe(1);
  // Saved. A long conversation's page has its latest messages only: an older one of theirs has gone from it.
  await page(["From my phone", "Reports, then Export."]);
  expect(times("Reports, then Export.")).toBe(1);
  await second();
  expect(times("Then pick PDF.")).toBe(1);
  expect(times("Reports, then Export.")).toBe(1);
  // Saved: the page's own only (without the second here, so the one on its way is seen to go).
  await act(async () => saving.resolve());
  expect(times("Reports, then Export.")).toBe(1);
  expect(times("Then pick PDF.")).toBe(0);
});

test("the same words sent twice are two messages: the first one's copy isn't taken for the second", async () => {
  const { page, times, first } = conversation();
  const text = "Reports, then Export.";
  await page(["Hello"]);
  await first();
  await first();
  expect(times(text)).toBe(2);
  // The first saved, and shown by the page; the second still on its way.
  await page(["Hello", text]);
  expect(times(text)).toBe(2);
  await page(["Hello", text, text]);
  expect(times(text)).toBe(2);
});
